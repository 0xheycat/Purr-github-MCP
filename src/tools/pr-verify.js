import {
  createPullRequestRecord,
  getFileContentOrNull,
  githubGraphqlRequest,
  githubRequest,
  textResult,
  validatePullNumber,
} from '../github.js';
import { validateBranch, validateRepo } from '../security.js';

function safeParseJson(text, fallback = {}) {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

function packageManagerFromFiles(files) {
  const paths = new Set(files.map((file) => file.path));
  if (paths.has('bun.lockb') || paths.has('bun.lock')) return 'bun';
  if (paths.has('pnpm-lock.yaml')) return 'pnpm';
  if (paths.has('yarn.lock')) return 'yarn';
  return 'npm';
}

function verificationCommands(packageManager, scripts = {}) {
  const run = packageManager === 'npm' ? 'npm run' : `${packageManager} run`;
  const install = packageManager === 'bun' ? 'bun install --frozen-lockfile'
    : packageManager === 'pnpm' ? 'pnpm install --frozen-lockfile'
      : packageManager === 'yarn' ? 'yarn install --frozen-lockfile'
        : 'npm ci';
  const commands = [install];
  for (const name of ['check', 'lint', 'typecheck', 'test', 'build']) {
    if (scripts[name]) commands.push(`${run} ${name}`);
  }
  if (commands.length === 1 && scripts.start) commands.push(`${run} start`);
  return commands;
}

async function listRootTree(ctx, owner, repo, ref = 'main') {
  const data = await githubRequest(ctx, `/repos/${owner}/${repo}/git/trees/${encodeURIComponent(ref)}`);
  return data.tree ?? [];
}

export const prAndVerifyTools = [
  {
    name: 'create_pull_request',
    description: 'Open a pull request from an existing head branch into a base branch.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string' },
        title: { type: 'string' },
        body: { type: 'string' },
        head: { type: 'string' },
        base: { type: 'string', default: 'main' },
        draft: { type: 'boolean', default: false },
      },
      required: ['repo', 'title', 'head'],
    },
    handler: async (args, ctx) => {
      const { owner, repo } = validateRepo(args.repo, ctx.config);
      validateBranch(args.head, ctx.config, { checkProtected: false });
      validateBranch(args.base ?? 'main', ctx.config, { checkProtected: false });
      return textResult(await createPullRequestRecord(ctx, owner, repo, args));
    },
  },
  {
    name: 'update_pull_request',
    description: 'Update pull request title, body, base branch, or open/closed state.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string' },
        number: { type: 'number' },
        title: { type: 'string' },
        body: { type: 'string' },
        base: { type: 'string' },
        state: { type: 'string', enum: ['open', 'closed'] },
      },
      required: ['repo', 'number'],
    },
    handler: async (args, ctx) => {
      const { owner, repo } = validateRepo(args.repo, ctx.config);
      const number = validatePullNumber(args.number);
      const data = await githubRequest(ctx, `/repos/${owner}/${repo}/pulls/${number}`, {
        method: 'PATCH',
        body: JSON.stringify({
          ...(args.title ? { title: String(args.title) } : {}),
          ...(args.body !== undefined ? { body: String(args.body) } : {}),
          ...(args.base ? { base: String(args.base) } : {}),
          ...(args.state ? { state: String(args.state) } : {}),
        }),
      });
      return textResult({ number: data.number, title: data.title, state: data.state, html_url: data.html_url });
    },
  },
  {
    name: 'update_pull_request_draft_state',
    description: 'Convert a pull request to draft or mark it ready for review.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string' },
        number: { type: 'number' },
        draft: { type: 'boolean' },
      },
      required: ['repo', 'number', 'draft'],
    },
    handler: async (args, ctx) => {
      const { owner, repo } = validateRepo(args.repo, ctx.config);
      const number = validatePullNumber(args.number);
      if (typeof args.draft !== 'boolean') throw new Error('draft must be a boolean.');
      const current = await githubRequest(ctx, `/repos/${owner}/${repo}/pulls/${number}`);
      if (Boolean(current.draft) === args.draft) {
        return textResult({ number: current.number, draft: args.draft, changed: false, html_url: current.html_url });
      }
      if (!current.node_id) throw new Error('Pull request GraphQL node id is unavailable.');
      const mutationName = args.draft ? 'convertPullRequestToDraft' : 'markPullRequestReadyForReview';
      const query = `mutation($pullRequestId: ID!) {
        ${mutationName}(input: { pullRequestId: $pullRequestId }) {
          pullRequest { number isDraft url }
        }
      }`;
      const result = await githubGraphqlRequest(ctx, query, { pullRequestId: current.node_id });
      const updated = result?.[mutationName]?.pullRequest;
      if (!updated) throw new Error(`GitHub GraphQL did not return ${mutationName} result.`);
      return textResult({ number: updated.number, draft: Boolean(updated.isDraft), changed: true, html_url: updated.url });
    },
  },
  {
    name: 'request_pull_request_reviewers',
    description: 'Request pull request reviews from GitHub users and/or organization teams.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string' },
        number: { type: 'number' },
        reviewers: { type: 'array', items: { type: 'string' } },
        team_reviewers: { type: 'array', items: { type: 'string' } },
      },
      required: ['repo', 'number'],
    },
    handler: async (args, ctx) => {
      const { owner, repo } = validateRepo(args.repo, ctx.config);
      const number = validatePullNumber(args.number);
      const reviewers = Array.isArray(args.reviewers) ? [...new Set(args.reviewers.map(String).filter(Boolean))] : [];
      const teamReviewers = Array.isArray(args.team_reviewers) ? [...new Set(args.team_reviewers.map(String).filter(Boolean))] : [];
      if (reviewers.length === 0 && teamReviewers.length === 0) {
        throw new Error('Provide at least one reviewer or team_reviewer.');
      }
      const data = await githubRequest(ctx, `/repos/${owner}/${repo}/pulls/${number}/requested_reviewers`, {
        method: 'POST',
        body: JSON.stringify({ reviewers, team_reviewers: teamReviewers }),
      });
      return textResult({
        number,
        requested_reviewers: (data.requested_reviewers ?? []).map((user) => user.login),
        requested_teams: (data.requested_teams ?? []).map((team) => team.slug),
        html_url: data.html_url,
      });
    },
  },
  {
    name: 'update_pull_request_branch',
    description: 'Update a pull request head branch with the latest changes from its base branch.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string' },
        number: { type: 'number' },
        expected_head_sha: { type: 'string' },
      },
      required: ['repo', 'number'],
    },
    handler: async (args, ctx) => {
      const { owner, repo } = validateRepo(args.repo, ctx.config);
      const number = validatePullNumber(args.number);
      const data = await githubRequest(ctx, `/repos/${owner}/${repo}/pulls/${number}/update-branch`, {
        method: 'PUT',
        body: JSON.stringify(args.expected_head_sha ? { expected_head_sha: String(args.expected_head_sha) } : {}),
      });
      return textResult({ number, message: data.message, url: data.url });
    },
  },
  {
    name: 'comment_pull_request',
    description: 'Add a top-level conversation comment to a pull request.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string' },
        number: { type: 'number' },
        body: { type: 'string' },
      },
      required: ['repo', 'number', 'body'],
    },
    handler: async (args, ctx) => {
      const { owner, repo } = validateRepo(args.repo, ctx.config);
      const number = validatePullNumber(args.number);
      const data = await githubRequest(ctx, `/repos/${owner}/${repo}/issues/${number}/comments`, {
        method: 'POST',
        body: JSON.stringify({ body: String(args.body) }),
      });
      return textResult({ id: data.id, html_url: data.html_url });
    },
  },
  {
    name: 'merge_pull_request',
    description: 'Merge a pull request. Merge method defaults to merge.',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string' },
        number: { type: 'number' },
        merge_method: { type: 'string', enum: ['merge', 'squash', 'rebase'], default: 'merge' },
        commit_title: { type: 'string' },
        commit_message: { type: 'string' },
      },
      required: ['repo', 'number'],
    },
    handler: async (args, ctx) => {
      const { owner, repo } = validateRepo(args.repo, ctx.config);
      const number = validatePullNumber(args.number);
      const data = await githubRequest(ctx, `/repos/${owner}/${repo}/pulls/${number}/merge`, {
        method: 'PUT',
        body: JSON.stringify({
          merge_method: args.merge_method ?? 'merge',
          ...(args.commit_title ? { commit_title: String(args.commit_title) } : {}),
          ...(args.commit_message ? { commit_message: String(args.commit_message) } : {}),
        }),
      });
      return textResult({ merged: data.merged, sha: data.sha, message: data.message });
    },
  },
  {
    name: 'get_verification_plan',
    description: 'Inspect repository metadata and suggest local verification commands without executing code.',
    annotations: { readOnlyHint: true, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string' },
        ref: { type: 'string', default: 'main' },
      },
      required: ['repo'],
    },
    handler: async (args, ctx) => {
      const { owner, repo } = validateRepo(args.repo, ctx.config);
      const ref = args.ref ?? 'main';
      const [tree, packageFile] = await Promise.all([
        listRootTree(ctx, owner, repo, ref),
        getFileContentOrNull(ctx, owner, repo, 'package.json', ref),
      ]);
      const pkg = packageFile ? safeParseJson(packageFile.content) : {};
      const packageManager = packageManagerFromFiles(tree);
      return textResult({
        repo: `${owner}/${repo}`,
        ref,
        package_manager: packageManager,
        engines: pkg.engines ?? {},
        scripts: pkg.scripts ?? {},
        recommended_commands: packageFile ? verificationCommands(packageManager, pkg.scripts ?? {}) : [],
        notes: packageFile
          ? 'Run these locally or in CI because this MCP server does not execute shell commands.'
          : 'No package.json found at repository root.',
      });
    },
  },
  {
    name: 'verify_mcp_deploy',
    description: 'Verify a live MCP-over-HTTP endpoint: root, health, initialize, tools/list, and annotation sanity.',
    annotations: { readOnlyHint: true, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Base MCP endpoint URL, e.g. https://host/mcp.' },
        bearer_token: { type: 'string', description: 'Optional Bearer token for authenticated endpoints.' },
      },
      required: ['url'],
    },
    handler: async (args) => {
      const mcpUrl = new URL(String(args.url));
      const rootUrl = new URL('/', mcpUrl);
      const healthUrl = new URL('/health', mcpUrl);
      const token = args.bearer_token ? String(args.bearer_token) : 'mcp-verification-probe';
      const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
      const signal = AbortSignal.timeout(15_000);
      const [root, health, init, list] = await Promise.all([
        fetch(rootUrl, { signal }),
        fetch(healthUrl, { signal }),
        fetch(mcpUrl, {
          method: 'POST',
          headers,
          signal,
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
        }),
        fetch(mcpUrl, {
          method: 'POST',
          headers,
          signal,
          body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
        }),
      ]);
      const [rootBody, healthBody, initText, listText] = await Promise.all([
        root.text(),
        health.text(),
        init.text(),
        list.text(),
      ]);
      let initBody = { raw: initText };
      let listBody = { raw: listText };
      try {
        initBody = JSON.parse(initText);
      } catch {
        initBody = { raw: initText };
      }
      try {
        listBody = JSON.parse(listText);
      } catch {
        listBody = { raw: listText };
      }
      const listedTools = listBody.result?.tools ?? [];
      const readTools = listedTools.filter((tool) => tool.annotations?.readOnlyHint === true).map((tool) => tool.name);
      const writeTools = listedTools.filter((tool) => tool.annotations?.readOnlyHint === false).map((tool) => tool.name);
      return textResult({
        url: String(mcpUrl),
        root: { status: root.status, ok: root.ok, body_preview: rootBody.slice(0, 500) },
        health: { status: health.status, ok: health.ok, body_preview: healthBody.slice(0, 500) },
        initialize: { status: init.status, ok: init.ok, serverInfo: initBody.result?.serverInfo ?? null },
        tools_list: { status: list.status, ok: list.ok, count: listedTools.length },
        read_only_tools: readTools,
        write_tools: writeTools,
        annotations_ok: listedTools.length > 0 && readTools.length > 0,
      });
    },
  },
  {
    name: 'compare_and_verify_pr',
    description: 'Compare base/head refs and suggest verification commands for changed files without running code.',
    annotations: { readOnlyHint: true, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string' },
        base: { type: 'string', default: 'main' },
        head: { type: 'string' },
      },
      required: ['repo', 'head'],
    },
    handler: async (args, ctx) => {
      const { owner, repo } = validateRepo(args.repo, ctx.config);
      const base = args.base ?? 'main';
      const [compare, tree, packageFile] = await Promise.all([
        githubRequest(ctx, `/repos/${owner}/${repo}/compare/${encodeURIComponent(base)}...${encodeURIComponent(args.head)}`),
        listRootTree(ctx, owner, repo, args.head),
        getFileContentOrNull(ctx, owner, repo, 'package.json', args.head),
      ]);
      const pkg = packageFile ? safeParseJson(packageFile.content) : {};
      const packageManager = packageManagerFromFiles(tree);
      const files = (compare.files ?? []).map((file) => file.filename);
      return textResult({
        repo: `${owner}/${repo}`,
        base,
        head: args.head,
        status: compare.status,
        ahead_by: compare.ahead_by,
        changed_files: files,
        package_manager: packageManager,
        recommended_commands: packageFile ? verificationCommands(packageManager, pkg.scripts ?? {}) : [],
        extra_checks: {
          docs_only: files.length > 0 && files.every((file) => file.endsWith('.md') || file.startsWith('docs/')),
          package_changed: files.some((file) => ['package.json', 'package-lock.json', 'pnpm-lock.yaml', 'bun.lockb', 'bun.lock', 'yarn.lock'].includes(file)),
          server_changed: files.some((file) => file.startsWith('src/') || file.startsWith('scripts/')),
        },
      });
    },
  },
  {
    name: 'create_verification_comment',
    description: 'Post a pull request comment with manually supplied verification results.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string' },
        number: { type: 'number' },
        summary: { type: 'string' },
        commands: { type: 'array', items: { type: 'string' } },
        results: { type: 'array', items: { type: 'string' } },
      },
      required: ['repo', 'number', 'summary'],
    },
    handler: async (args, ctx) => {
      const { owner, repo } = validateRepo(args.repo, ctx.config);
      const number = validatePullNumber(args.number);
      const commands = Array.isArray(args.commands) ? args.commands : [];
      const results = Array.isArray(args.results) ? args.results : [];
      const body = [
        '## Verification',
        String(args.summary),
        commands.length ? `Commands:\n${commands.map((cmd) => `- \`${cmd}\``).join('\n')}` : '',
        results.length ? `Results:\n${results.map((item) => `- ${item}`).join('\n')}` : '',
      ].filter(Boolean).join('\n\n');
      const data = await githubRequest(ctx, `/repos/${owner}/${repo}/issues/${number}/comments`, {
        method: 'POST',
        body: JSON.stringify({ body }),
      });
      return textResult({ id: data.id, html_url: data.html_url });
    },
  },
];
