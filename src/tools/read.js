import {
  encodePath,
  getFileContent,
  githubGraphqlRequest,
  githubRequest,
  githubTextRequest,
  paginationQuery,
  textResult,
  validatePullNumber,
} from '../github.js';
import { validatePath, validateRepo } from '../security.js';

const OPERATING_GUIDE = {
  name: 'Purr GitHub MCP Operating Guide',
  version: '2.0.0',
  serverRole: 'GitHub repository, branch, commit, issue, pull request, and file operations over MCP HTTP/OAuth.',
  workflow: [
    'Confirm target repo, branch, and goal.',
    'Inspect relevant files before modifying.',
    'Commit cleanly and open or update PRs as needed.',
    'Run build, lint, or tests in your local runner or CI.',
  ],
  safetyRules: [
    'Never commit .env files, private keys, or live secret tokens.',
    'Use GitHub branch protection or optional PROTECTED_BRANCHES env when restricting direct pushes.',
    'On write conflict, refetch branch HEAD and reconcile before retrying.',
  ],
};

function pullRequestSummary(pr) {
  return {
    number: pr.number,
    title: pr.title,
    body: pr.body,
    state: pr.state,
    draft: Boolean(pr.draft),
    merged: Boolean(pr.merged),
    mergeable: pr.mergeable,
    mergeable_state: pr.mergeable_state,
    rebaseable: pr.rebaseable,
    author: pr.user?.login,
    head: { ref: pr.head?.ref, sha: pr.head?.sha, repo: pr.head?.repo?.full_name },
    base: { ref: pr.base?.ref, sha: pr.base?.sha, repo: pr.base?.repo?.full_name },
    requested_reviewers: (pr.requested_reviewers ?? []).map((user) => user.login),
    requested_teams: (pr.requested_teams ?? []).map((team) => team.slug),
    labels: (pr.labels ?? []).map((label) => label.name),
    commits: pr.commits,
    changed_files: pr.changed_files,
    additions: pr.additions,
    deletions: pr.deletions,
    comments: pr.comments,
    review_comments: pr.review_comments,
    maintainer_can_modify: pr.maintainer_can_modify,
    created_at: pr.created_at,
    updated_at: pr.updated_at,
    closed_at: pr.closed_at,
    merged_at: pr.merged_at,
    html_url: pr.html_url,
  };
}

async function pullRequestReviewThreads(ctx, owner, repo, number, args = {}) {
  const first = Math.min(100, Math.max(1, Number.parseInt(args.per_page ?? 50, 10) || 50));
  const after = args.cursor ? String(args.cursor) : null;
  const query = `query($owner: String!, $repo: String!, $number: Int!, $first: Int!, $after: String) {
    repository(owner: $owner, name: $repo) {
      pullRequest(number: $number) {
        reviewThreads(first: $first, after: $after) {
          totalCount
          pageInfo { hasNextPage hasPreviousPage startCursor endCursor }
          nodes {
            id
            isResolved
            isOutdated
            isCollapsed
            comments(first: 100) {
              totalCount
              nodes {
                id
                body
                path
                line
                author { login }
                createdAt
                updatedAt
                url
              }
            }
          }
        }
      }
    }
  }`;
  const data = await githubGraphqlRequest(ctx, query, { owner, repo, number, first, after });
  const connection = data?.repository?.pullRequest?.reviewThreads;
  if (!connection) throw new Error('Pull request review threads are unavailable.');
  return {
    total_count: connection.totalCount ?? 0,
    threads: (connection.nodes ?? []).map((thread) => ({
      id: thread.id,
      resolved: Boolean(thread.isResolved),
      outdated: Boolean(thread.isOutdated),
      collapsed: Boolean(thread.isCollapsed),
      comments_total_count: thread.comments?.totalCount ?? 0,
      comments: (thread.comments?.nodes ?? []).map((comment) => ({
        id: comment.id,
        user: comment.author?.login,
        body: comment.body,
        path: comment.path,
        line: comment.line,
        created_at: comment.createdAt,
        updated_at: comment.updatedAt,
        html_url: comment.url,
      })),
    })),
    page_info: {
      has_next_page: Boolean(connection.pageInfo?.hasNextPage),
      has_previous_page: Boolean(connection.pageInfo?.hasPreviousPage),
      start_cursor: connection.pageInfo?.startCursor ?? null,
      end_cursor: connection.pageInfo?.endCursor ?? null,
    },
  };
}

export const readTools = [
  {
    name: 'read_operating_guide',
    description: 'Read the Purr GitHub MCP operating guide for recommended repository workflow and safety rules.',
    annotations: { readOnlyHint: true, idempotentHint: true },
    inputSchema: { type: 'object', properties: {} },
    handler: async () => textResult(OPERATING_GUIDE),
  },
  {
    name: 'get_authenticated_user',
    description: 'Return the GitHub account for the credential currently used by this MCP request.',
    annotations: { readOnlyHint: true, idempotentHint: true },
    inputSchema: { type: 'object', properties: {} },
    handler: async (_args, ctx) => {
      const user = await githubRequest(ctx, '/user');
      return textResult({ login: user.login, id: user.id, name: user.name, html_url: user.html_url });
    },
  },
  {
    name: 'get_repository',
    description: 'Fetch repository metadata for an owner/repo repository.',
    annotations: { readOnlyHint: true, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: { repo: { type: 'string', description: 'Repository in owner/repo format.' } },
      required: ['repo'],
    },
    handler: async (args, ctx) => {
      const { owner, repo } = validateRepo(args.repo, ctx.config);
      const data = await githubRequest(ctx, `/repos/${owner}/${repo}`);
      return textResult({
        full_name: data.full_name,
        private: data.private,
        default_branch: data.default_branch,
        description: data.description,
        open_issues_count: data.open_issues_count,
        stargazers_count: data.stargazers_count,
        html_url: data.html_url,
      });
    },
  },
  {
    name: 'list_issues',
    description: 'List repository issues. Pull requests are excluded from the returned list.',
    annotations: { readOnlyHint: true, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Repository in owner/repo format.' },
        state: { type: 'string', enum: ['open', 'closed', 'all'], default: 'open' },
        per_page: { type: 'number', default: 20 },
      },
      required: ['repo'],
    },
    handler: async (args, ctx) => {
      const { owner, repo } = validateRepo(args.repo, ctx.config);
      const state = args.state ?? 'open';
      const perPage = Math.min(Math.max(1, Number(args.per_page ?? 20) || 20), 100);
      const items = await githubRequest(ctx, `/repos/${owner}/${repo}/issues?state=${encodeURIComponent(state)}&per_page=${perPage}`);
      return textResult(
        items
          .filter((issue) => !issue.pull_request)
          .map((issue) => ({
            number: issue.number,
            title: issue.title,
            state: issue.state,
            user: issue.user?.login,
            html_url: issue.html_url,
          })),
      );
    },
  },
  {
    name: 'list_pull_requests',
    description: 'List pull requests for a repository.',
    annotations: { readOnlyHint: true, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Repository in owner/repo format.' },
        state: { type: 'string', enum: ['open', 'closed', 'all'], default: 'open' },
        per_page: { type: 'number', default: 20 },
      },
      required: ['repo'],
    },
    handler: async (args, ctx) => {
      const { owner, repo } = validateRepo(args.repo, ctx.config);
      const state = args.state ?? 'open';
      const perPage = Math.min(Math.max(1, Number(args.per_page ?? 20) || 20), 100);
      const prs = await githubRequest(ctx, `/repos/${owner}/${repo}/pulls?state=${encodeURIComponent(state)}&per_page=${perPage}`);
      return textResult(
        prs.map((pr) => ({
          number: pr.number,
          title: pr.title,
          state: pr.state,
          draft: pr.draft,
          head: pr.head?.ref,
          base: pr.base?.ref,
          html_url: pr.html_url,
        })),
      );
    },
  },
  {
    name: 'get_pull_request',
    description: 'Read pull request details, diff, files, commits, status, checks, reviews, review threads, comments, or requested reviewers.',
    annotations: { readOnlyHint: true, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Repository in owner/repo format.' },
        number: { type: 'number', description: 'Pull request number.' },
        method: {
          type: 'string',
          enum: [
            'get', 'get_diff', 'get_files', 'get_commits', 'get_status',
            'get_check_runs', 'get_reviews', 'get_review_comments', 'get_comments', 'get_requested_reviewers',
          ],
          default: 'get',
        },
        page: { type: 'number', default: 1 },
        per_page: { type: 'number', default: 50 },
        cursor: { type: 'string', description: 'GraphQL cursor for get_review_comments pagination.' },
      },
      required: ['repo', 'number'],
    },
    handler: async (args, ctx) => {
      const { owner, repo } = validateRepo(args.repo, ctx.config);
      const number = validatePullNumber(args.number);
      const method = args.method ?? 'get';
      const base = `/repos/${owner}/${repo}/pulls/${number}`;
      const pagination = paginationQuery(args);

      if (method === 'get') return textResult(pullRequestSummary(await githubRequest(ctx, base)));
      if (method === 'get_diff') {
        const diff = await githubTextRequest(ctx, base, { headers: { Accept: 'application/vnd.github.diff' } });
        return textResult({ repo: `${owner}/${repo}`, number, diff });
      }
      if (method === 'get_files') {
        const files = await githubRequest(ctx, `${base}/files?${pagination}`);
        return textResult(files.map((file) => ({
          sha: file.sha,
          filename: file.filename,
          status: file.status,
          additions: file.additions,
          deletions: file.deletions,
          changes: file.changes,
          previous_filename: file.previous_filename,
          patch: file.patch,
          blob_url: file.blob_url,
          raw_url: file.raw_url,
        })));
      }
      if (method === 'get_commits') {
        const commits = await githubRequest(ctx, `${base}/commits?${pagination}`);
        return textResult(commits.map((commit) => ({
          sha: commit.sha,
          message: commit.commit?.message,
          author: commit.author?.login ?? commit.commit?.author?.name,
          authored_at: commit.commit?.author?.date,
          committed_at: commit.commit?.committer?.date,
          html_url: commit.html_url,
        })));
      }
      if (method === 'get_reviews') {
        const reviews = await githubRequest(ctx, `${base}/reviews?${pagination}`);
        return textResult(reviews.map((review) => ({
          id: review.id,
          user: review.user?.login,
          body: review.body,
          state: review.state,
          commit_id: review.commit_id,
          submitted_at: review.submitted_at,
          html_url: review.html_url,
        })));
      }
      if (method === 'get_review_comments') {
        return textResult(await pullRequestReviewThreads(ctx, owner, repo, number, args));
      }
      if (method === 'get_comments') {
        const comments = await githubRequest(ctx, `/repos/${owner}/${repo}/issues/${number}/comments?${pagination}`);
        return textResult(comments.map((comment) => ({
          id: comment.id,
          user: comment.user?.login,
          body: comment.body,
          created_at: comment.created_at,
          updated_at: comment.updated_at,
          html_url: comment.html_url,
        })));
      }
      if (method === 'get_requested_reviewers') {
        const requested = await githubRequest(ctx, `${base}/requested_reviewers`);
        return textResult({
          users: (requested.users ?? []).map((user) => ({ login: user.login, html_url: user.html_url })),
          teams: (requested.teams ?? []).map((team) => ({ name: team.name, slug: team.slug, html_url: team.html_url })),
        });
      }

      const pr = await githubRequest(ctx, base);
      const headSha = pr.head?.sha;
      if (!headSha) throw new Error('Pull request head SHA is unavailable.');
      if (method === 'get_status') {
        const status = await githubRequest(ctx, `/repos/${owner}/${repo}/commits/${encodeURIComponent(headSha)}/status`);
        return textResult({
          sha: status.sha,
          state: status.state,
          total_count: status.total_count,
          statuses: (status.statuses ?? []).map((item) => ({
            context: item.context,
            state: item.state,
            description: item.description,
            target_url: item.target_url,
            created_at: item.created_at,
            updated_at: item.updated_at,
          })),
        });
      }
      if (method === 'get_check_runs') {
        const checks = await githubRequest(ctx, `/repos/${owner}/${repo}/commits/${encodeURIComponent(headSha)}/check-runs?${pagination}`);
        return textResult({
          sha: headSha,
          total_count: checks.total_count,
          check_runs: (checks.check_runs ?? []).map((run) => ({
            id: run.id,
            name: run.name,
            status: run.status,
            conclusion: run.conclusion,
            started_at: run.started_at,
            completed_at: run.completed_at,
            details_url: run.details_url,
            app: run.app?.slug,
          })),
        });
      }
      throw new Error(`Unsupported get_pull_request method "${method}".`);
    },
  },
  {
    name: 'get_file',
    description: 'Read a text file from a repository branch or ref.',
    annotations: { readOnlyHint: true, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Repository in owner/repo format.' },
        path: { type: 'string', description: 'File path to read.' },
        ref: { type: 'string', description: 'Optional branch, tag, or SHA.' },
      },
      required: ['repo', 'path'],
    },
    handler: async (args, ctx) => {
      const { owner, repo } = validateRepo(args.repo, ctx.config);
      const safePath = validatePath(args.path);
      return textResult(await getFileContent(ctx, owner, repo, safePath, args.ref));
    },
  },
  {
    name: 'list_directory',
    description: 'List files and folders at a repository path.',
    annotations: { readOnlyHint: true, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Repository in owner/repo format.' },
        path: { type: 'string', description: 'Directory path. Empty string means repository root.', default: '' },
        ref: { type: 'string', description: 'Optional branch, tag, or SHA.' },
      },
      required: ['repo'],
    },
    handler: async (args, ctx) => {
      const { owner, repo } = validateRepo(args.repo, ctx.config);
      const safePath = args.path ? validatePath(args.path) : '';
      const encoded = safePath ? `/${encodePath(safePath)}` : '';
      const ref = args.ref ? `?ref=${encodeURIComponent(args.ref)}` : '';
      const data = await githubRequest(ctx, `/repos/${owner}/${repo}/contents${encoded}${ref}`);
      if (!Array.isArray(data)) throw new Error(`Path "${safePath}" is not a directory.`);
      return textResult(data.map((item) => ({
        name: item.name,
        path: item.path,
        type: item.type,
        size: item.size,
        html_url: item.html_url,
      })));
    },
  },
  {
    name: 'get_files_batch',
    description: 'Read multiple text files from one repository ref in a single call.',
    annotations: { readOnlyHint: true, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Repository in owner/repo format.' },
        paths: { type: 'array', items: { type: 'string' } },
        ref: { type: 'string', description: 'Optional branch, tag, or SHA.' },
      },
      required: ['repo', 'paths'],
    },
    handler: async (args, ctx) => {
      const { owner, repo } = validateRepo(args.repo, ctx.config);
      if (!Array.isArray(args.paths) || args.paths.length === 0) {
        throw new Error('paths must be a non-empty array.');
      }
      const paths = args.paths.map((rawPath) => validatePath(rawPath));
      const files = await Promise.all(paths.map((path) => getFileContent(ctx, owner, repo, path, args.ref)));
      return textResult({ repo: `${owner}/${repo}`, ref: args.ref ?? null, files });
    },
  },
  {
    name: 'list_tree',
    description: 'List repository tree entries for a branch/ref/SHA, optionally recursive.',
    annotations: { readOnlyHint: true, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Repository in owner/repo format.' },
        ref: { type: 'string', default: 'main' },
        recursive: { type: 'boolean', default: true },
      },
      required: ['repo'],
    },
    handler: async (args, ctx) => {
      const { owner, repo } = validateRepo(args.repo, ctx.config);
      const ref = encodeURIComponent(String(args.ref ?? 'main'));
      const recursive = args.recursive === false ? '' : '?recursive=1';
      const data = await githubRequest(ctx, `/repos/${owner}/${repo}/git/trees/${ref}${recursive}`);
      return textResult({
        sha: data.sha,
        truncated: Boolean(data.truncated),
        tree: (data.tree ?? []).map((item) => ({
          path: item.path,
          type: item.type,
          mode: item.mode,
          size: item.size,
          sha: item.sha,
        })),
      });
    },
  },
  {
    name: 'compare_refs',
    description: 'Compare two refs and return commits plus changed file summaries.',
    annotations: { readOnlyHint: true, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Repository in owner/repo format.' },
        base: { type: 'string' },
        head: { type: 'string' },
        include_patch: { type: 'boolean', default: false },
      },
      required: ['repo', 'base', 'head'],
    },
    handler: async (args, ctx) => {
      const { owner, repo } = validateRepo(args.repo, ctx.config);
      const data = await githubRequest(
        ctx,
        `/repos/${owner}/${repo}/compare/${encodeURIComponent(args.base)}...${encodeURIComponent(args.head)}`,
      );
      return textResult({
        status: data.status,
        ahead_by: data.ahead_by,
        behind_by: data.behind_by,
        commits: (data.commits ?? []).map((commit) => ({
          sha: commit.sha,
          message: commit.commit?.message,
          html_url: commit.html_url,
        })),
        files: (data.files ?? []).map((file) => ({
          filename: file.filename,
          status: file.status,
          additions: file.additions,
          deletions: file.deletions,
          changes: file.changes,
          ...(args.include_patch ? { patch: file.patch } : {}),
        })),
      });
    },
  },
  {
    name: 'list_commits',
    description: 'List commits on a branch or ref, optionally filtered by file path.',
    annotations: { readOnlyHint: true, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Repository in owner/repo format.' },
        sha: { type: 'string', description: 'Branch, tag, or commit SHA to start from.' },
        path: { type: 'string', description: 'Only commits touching this path.' },
        per_page: { type: 'number', default: 20 },
      },
      required: ['repo'],
    },
    handler: async (args, ctx) => {
      const { owner, repo } = validateRepo(args.repo, ctx.config);
      const params = new URLSearchParams();
      if (args.sha) params.set('sha', String(args.sha));
      if (args.path) params.set('path', String(args.path));
      params.set('per_page', String(Math.min(Math.max(1, Number(args.per_page ?? 20) || 20), 100)));
      const commits = await githubRequest(ctx, `/repos/${owner}/${repo}/commits?${params.toString()}`);
      return textResult(commits.map((c) => ({
        sha: c.sha,
        message: c.commit?.message,
        author: c.commit?.author?.name,
        date: c.commit?.author?.date,
        html_url: c.html_url,
      })));
    },
  },
  {
    name: 'get_commit',
    description: 'Get a single commit including changed files and patch stats.',
    annotations: { readOnlyHint: true, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Repository in owner/repo format.' },
        ref: { type: 'string', description: 'Commit SHA or ref.' },
      },
      required: ['repo', 'ref'],
    },
    handler: async (args, ctx) => {
      const { owner, repo } = validateRepo(args.repo, ctx.config);
      const c = await githubRequest(ctx, `/repos/${owner}/${repo}/commits/${encodeURIComponent(String(args.ref))}`);
      return textResult({
        sha: c.sha,
        message: c.commit?.message,
        author: c.commit?.author,
        stats: c.stats,
        files: (c.files ?? []).map((f) => ({
          filename: f.filename,
          status: f.status,
          additions: f.additions,
          deletions: f.deletions,
          patch: f.patch,
        })),
        html_url: c.html_url,
      });
    },
  },
  {
    name: 'list_branches',
    description: 'List branches for a repository with protection flag.',
    annotations: { readOnlyHint: true, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Repository in owner/repo format.' },
        per_page: { type: 'number', default: 50 },
      },
      required: ['repo'],
    },
    handler: async (args, ctx) => {
      const { owner, repo } = validateRepo(args.repo, ctx.config);
      const perPage = Math.min(Math.max(1, Number(args.per_page ?? 50) || 50), 100);
      const branches = await githubRequest(ctx, `/repos/${owner}/${repo}/branches?per_page=${perPage}`);
      return textResult(branches.map((b) => ({ name: b.name, protected: b.protected, sha: b.commit?.sha })));
    },
  },
  {
    name: 'list_pull_request_files',
    description: 'List files changed in a pull request with patch and status.',
    annotations: { readOnlyHint: true, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Repository in owner/repo format.' },
        number: { type: 'number', description: 'Pull request number.' },
        per_page: { type: 'number', default: 50 },
      },
      required: ['repo', 'number'],
    },
    handler: async (args, ctx) => {
      const { owner, repo } = validateRepo(args.repo, ctx.config);
      const number = validatePullNumber(args.number);
      const perPage = Math.min(Math.max(1, Number(args.per_page ?? 50) || 50), 100);
      const files = await githubRequest(ctx, `/repos/${owner}/${repo}/pulls/${number}/files?per_page=${perPage}`);
      return textResult(files.map((f) => ({
        filename: f.filename,
        status: f.status,
        additions: f.additions,
        deletions: f.deletions,
        patch: f.patch,
      })));
    },
  },
  {
    name: 'search_code',
    description: 'Search code within a repository using GitHub code search syntax.',
    annotations: { readOnlyHint: true, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Repository in owner/repo format.' },
        query: { type: 'string', description: 'Search terms (GitHub code search qualifiers allowed).' },
        per_page: { type: 'number', default: 20 },
      },
      required: ['repo', 'query'],
    },
    handler: async (args, ctx) => {
      const { owner, repo } = validateRepo(args.repo, ctx.config);
      const perPage = Math.min(Math.max(1, Number(args.per_page ?? 20) || 20), 100);
      const q = `${String(args.query)} repo:${owner}/${repo}`;
      const data = await githubRequest(ctx, `/search/code?q=${encodeURIComponent(q)}&per_page=${perPage}`);
      return textResult((data.items ?? []).map((i) => ({ path: i.path, name: i.name, html_url: i.html_url })));
    },
  },
];
