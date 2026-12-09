import { utf8ToBase64 } from '../crypto.js';
import {
  createBinaryBlob,
  createBranchRef,
  createCommitFromTreeEntries,
  createPullRequestRecord,
  createTreeEntriesForTextFiles,
  downloadUrlBytes,
  encodePath,
  getBranchSha,
  getFileContentOrNull,
  GITHUB_LARGE_FILE_WARNING_BYTES,
  githubRequest,
  textResult,
} from '../github.js';
import {
  containsHighConfidenceSecret,
  sampleLooksBinary,
  validateBranch,
  validatePath,
  validateRepo,
  validateRepoName,
  validateTextFiles,
  validateZipEntry,
} from '../security.js';
import { extractZipEntries } from '../zip.js';

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

function parseUnifiedDiff(diff) {
  const lines = String(diff).replace(/\r\n/g, '\n').split('\n');
  const files = [];
  let current = null;
  let hunk = null;

  for (const line of lines) {
    if (line.startsWith('--- ')) {
      current = { oldPath: line.slice(4).trim().replace(/^a\//, ''), newPath: null, hunks: [] };
      files.push(current);
      hunk = null;
      continue;
    }
    if (current && line.startsWith('+++ ')) {
      current.newPath = line.slice(4).trim().replace(/^b\//, '');
      continue;
    }
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (current && match) {
      hunk = { oldStart: Number(match[1]), lines: [] };
      current.hunks.push(hunk);
      continue;
    }
    if (hunk && (/^[ +\-]/.test(line) || line === '\\ No newline at end of file')) {
      if (!line.startsWith('\\')) hunk.lines.push(line);
    }
  }
  return files.filter((file) => file.newPath && file.hunks.length > 0);
}

function applyDiffHunks(original, hunks, path) {
  const hadFinalNewline = original.endsWith('\n');
  const originalLines = hadFinalNewline
    ? original.slice(0, -1).split('\n')
    : (original ? original.split('\n') : []);
  const output = [];
  let cursor = 0;

  for (const hunk of hunks) {
    const target = Math.max(hunk.oldStart - 1, 0);
    while (cursor < target) output.push(originalLines[cursor++]);
    for (const rawLine of hunk.lines) {
      const op = rawLine[0];
      const text = rawLine.slice(1);
      if (op === ' ') {
        if (originalLines[cursor] !== text) throw new Error(`Patch context mismatch in "${path}".`);
        output.push(originalLines[cursor++]);
      } else if (op === '-') {
        if (originalLines[cursor] !== text) throw new Error(`Patch removal mismatch in "${path}".`);
        cursor += 1;
      } else if (op === '+') {
        output.push(text);
      }
    }
  }

  while (cursor < originalLines.length) output.push(originalLines[cursor++]);
  return `${output.join('\n')}${hadFinalNewline ? '\n' : ''}`;
}

function normalizeUploadedArchive(value) {
  const files = Array.isArray(value) ? value : [value];
  if (files.length !== 1) throw new Error('archive_file must contain exactly one ZIP file.');
  const file = files[0];
  if (typeof file === 'string' && /^https?:\/\//i.test(file)) {
    return { downloadUrl: file, name: 'archive.zip' };
  }
  if (!file || typeof file !== 'object') throw new Error('archive_file must be a URL or file reference object.');
  const downloadUrl = file.download_url ?? file.download_link ?? file.url;
  if (typeof downloadUrl !== 'string' || !downloadUrl) throw new Error('archive_file is missing download_url.');
  const name = typeof file.file_name === 'string' && file.file_name
    ? file.file_name
    : (typeof file.name === 'string' && file.name ? file.name : 'archive.zip');
  if (!name.toLowerCase().endsWith('.zip')) throw new Error('archive_file must be a .zip archive.');
  return { downloadUrl, name };
}

async function handleCommitZipArchive(args, ctx) {
  const { owner, repo } = validateRepo(args.repo, ctx.config);
  validateBranch(args.branch, ctx.config);
  const archive = normalizeUploadedArchive(args.archive_file);
  const expectedHead = args.expected_head ? String(args.expected_head) : null;
  if (expectedHead) {
    const currentHead = await getBranchSha(ctx, owner, repo, args.branch);
    if (currentHead !== expectedHead) {
      throw new Error(`Branch HEAD mismatch. Expected ${expectedHead}, found ${currentHead}.`);
    }
  }

  const downloaded = await downloadUrlBytes(archive.downloadUrl);
  const entries = await extractZipEntries(downloaded.bytes);
  if (entries.length === 0) throw new Error('ZIP archive contains no files.');
  if (args.expected_file_count !== undefined && entries.length !== Number(args.expected_file_count)) {
    throw new Error(`ZIP file count mismatch. Expected ${Number(args.expected_file_count)}, found ${entries.length}.`);
  }

  const seen = new Set();
  const treeEntries = [];
  let totalBytes = 0;

  for (const entry of entries) {
    const normalized = validateZipEntry(entry.name);
    const safePath = validatePath(normalized);
    if (seen.has(safePath)) throw new Error(`ZIP contains duplicate path "${safePath}".`);
    seen.add(safePath);

    totalBytes += entry.data.length;
    if (!sampleLooksBinary(entry.data)) {
      const text = utf8Decoder.decode(entry.data);
      if (containsHighConfidenceSecret(text)) {
        throw new Error(`ZIP entry "${safePath}" appears to contain a live secret token or private key.`);
      }
    }
    const blob = await createBinaryBlob(ctx, owner, repo, entry.data);
    treeEntries.push({ path: safePath, mode: '100644', type: 'blob', sha: blob.sha });
  }

  if (expectedHead) {
    const currentHead = await getBranchSha(ctx, owner, repo, args.branch);
    if (currentHead !== expectedHead) {
      throw new Error(`Branch HEAD changed during upload. Expected ${expectedHead}, found ${currentHead}.`);
    }
  }

  const commit = await createCommitFromTreeEntries(ctx, owner, repo, args.branch, treeEntries, String(args.commit_message));
  return textResult({
    success: true,
    repo: `${owner}/${repo}`,
    branch: args.branch,
    archive: archive.name,
    files_committed: treeEntries.map((entry) => entry.path),
    file_count: treeEntries.length,
    bytes: totalBytes,
    ...commit,
  });
}

export const writeTools = [
  {
    name: 'create_issue',
    description: 'Create a GitHub issue.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Repository in owner/repo format.' },
        title: { type: 'string' },
        body: { type: 'string' },
        labels: { type: 'array', items: { type: 'string' } },
      },
      required: ['repo', 'title'],
    },
    handler: async (args, ctx) => {
      const { owner, repo } = validateRepo(args.repo, ctx.config);
      const data = await githubRequest(ctx, `/repos/${owner}/${repo}/issues`, {
        method: 'POST',
        body: JSON.stringify({
          title: String(args.title),
          body: String(args.body ?? ''),
          labels: Array.isArray(args.labels) ? args.labels : undefined,
        }),
      });
      return textResult({ number: data.number, title: data.title, html_url: data.html_url });
    },
  },
  {
    name: 'create_repository',
    description: 'Create a new GitHub repository for the authenticated user or an organization.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Repository name.' },
        owner: { type: 'string', description: 'Optional org owner. Omit to create under authenticated user.' },
        private: { type: 'boolean', default: true },
        description: { type: 'string' },
        auto_init: { type: 'boolean', default: false },
        gitignore_template: { type: 'string' },
        license_template: { type: 'string' },
      },
      required: ['name'],
    },
    handler: async (args, ctx) => {
      const name = validateRepoName(args.name);
      const owner = args.owner ? String(args.owner) : '';
      if (owner && !/^[A-Za-z0-9_.-]+$/.test(owner)) throw new Error('Invalid owner.');
      const endpoint = owner ? `/orgs/${encodeURIComponent(owner)}/repos` : '/user/repos';
      const data = await githubRequest(ctx, endpoint, {
        method: 'POST',
        body: JSON.stringify({
          name,
          private: args.private !== false,
          description: args.description ? String(args.description) : undefined,
          auto_init: Boolean(args.auto_init),
          gitignore_template: args.gitignore_template ? String(args.gitignore_template) : undefined,
          license_template: args.license_template ? String(args.license_template) : undefined,
        }),
      });
      return textResult({
        success: true,
        full_name: data.full_name,
        private: data.private,
        default_branch: data.default_branch,
        html_url: data.html_url,
        clone_url: data.clone_url,
      });
    },
  },
  {
    name: 'create_branch',
    description: 'Create a new branch from an existing base branch.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Repository in owner/repo format.' },
        base_branch: { type: 'string', default: 'main' },
        new_branch: { type: 'string', description: 'New branch name.' },
      },
      required: ['repo', 'new_branch'],
    },
    handler: async (args, ctx) => {
      const { owner, repo } = validateRepo(args.repo, ctx.config);
      const base = args.base_branch ?? 'main';
      validateBranch(base, ctx.config, { checkProtected: false });
      validateBranch(args.new_branch, ctx.config, { checkProtected: false });
      await createBranchRef(ctx, owner, repo, base, args.new_branch);
      return textResult({ success: true, repo: `${owner}/${repo}`, base_branch: base, new_branch: args.new_branch });
    },
  },
  {
    name: 'commit_small_text_files',
    description: 'Commit UTF-8 text files to an existing branch in a single atomic Git commit.',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string' },
        branch: { type: 'string' },
        files: {
          type: 'array',
          items: {
            type: 'object',
            properties: { path: { type: 'string' }, content: { type: 'string' } },
            required: ['path', 'content'],
          },
        },
        commit_message: { type: 'string' },
      },
      required: ['repo', 'branch', 'files', 'commit_message'],
    },
    handler: async (args, ctx) => {
      const { owner, repo } = validateRepo(args.repo, ctx.config);
      validateBranch(args.branch, ctx.config);
      const files = validateTextFiles(args.files);
      const entries = await createTreeEntriesForTextFiles(ctx, owner, repo, files);
      const commit = await createCommitFromTreeEntries(ctx, owner, repo, args.branch, entries, String(args.commit_message));
      return textResult({
        success: true,
        repo: `${owner}/${repo}`,
        branch: args.branch,
        files_committed: files.map((file) => file.path),
        ...commit,
      });
    },
  },
  {
    name: 'create_branch_and_commit',
    description: 'Create a new branch from a base branch and commit UTF-8 text files.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string' },
        base_branch: { type: 'string', default: 'main' },
        new_branch: { type: 'string' },
        files: {
          type: 'array',
          items: {
            type: 'object',
            properties: { path: { type: 'string' }, content: { type: 'string' } },
            required: ['path', 'content'],
          },
        },
        commit_message: { type: 'string' },
      },
      required: ['repo', 'new_branch', 'files', 'commit_message'],
    },
    handler: async (args, ctx) => {
      const { owner, repo } = validateRepo(args.repo, ctx.config);
      const base = args.base_branch ?? 'main';
      validateBranch(base, ctx.config, { checkProtected: false });
      validateBranch(args.new_branch, ctx.config, { checkProtected: false });
      const files = validateTextFiles(args.files);
      await createBranchRef(ctx, owner, repo, base, args.new_branch);
      const entries = await createTreeEntriesForTextFiles(ctx, owner, repo, files);
      const commit = await createCommitFromTreeEntries(ctx, owner, repo, args.new_branch, entries, String(args.commit_message));
      return textResult({
        success: true,
        repo: `${owner}/${repo}`,
        base_branch: base,
        new_branch: args.new_branch,
        files_committed: files.map((file) => file.path),
        ...commit,
      });
    },
  },
  {
    name: 'commit_files',
    description: 'Commit multiple UTF-8 text files in one call, optionally creating a new branch first.',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string' },
        branch: { type: 'string' },
        base_branch: { type: 'string', default: 'main' },
        new_branch: { type: 'string' },
        files: {
          type: 'array',
          items: {
            type: 'object',
            properties: { path: { type: 'string' }, content: { type: 'string' } },
            required: ['path', 'content'],
          },
        },
        commit_message: { type: 'string' },
      },
      required: ['repo', 'files', 'commit_message'],
    },
    handler: async (args, ctx) => {
      const { owner, repo } = validateRepo(args.repo, ctx.config);
      const targetBranch = args.new_branch ? String(args.new_branch) : String(args.branch ?? '');
      if (!targetBranch) throw new Error('branch or new_branch is required.');
      if (args.new_branch) {
        const base = args.base_branch ?? 'main';
        validateBranch(base, ctx.config, { checkProtected: false });
        validateBranch(targetBranch, ctx.config, { checkProtected: false });
        await createBranchRef(ctx, owner, repo, base, targetBranch);
      } else {
        validateBranch(targetBranch, ctx.config);
      }
      const files = validateTextFiles(args.files);
      const entries = await createTreeEntriesForTextFiles(ctx, owner, repo, files);
      const commit = await createCommitFromTreeEntries(ctx, owner, repo, targetBranch, entries, String(args.commit_message));
      return textResult({
        success: true,
        repo: `${owner}/${repo}`,
        branch: targetBranch,
        files_committed: files.map((file) => file.path),
        ...commit,
      });
    },
  },
  {
    name: 'apply_unified_diff',
    description: 'Apply a unified diff to text files and commit once.',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string' },
        branch: { type: 'string' },
        diff: { type: 'string' },
        commit_message: { type: 'string' },
      },
      required: ['repo', 'branch', 'diff', 'commit_message'],
    },
    handler: async (args, ctx) => {
      const { owner, repo } = validateRepo(args.repo, ctx.config);
      validateBranch(args.branch, ctx.config);
      const patches = parseUnifiedDiff(args.diff);
      if (patches.length === 0) throw new Error('No file hunks found in diff.');
      const files = [];
      const treeEntries = [];
      for (const patch of patches) {
        const deleting = patch.newPath === '/dev/null';
        const path = validatePath(deleting ? patch.oldPath : patch.newPath);
        if (deleting) {
          treeEntries.push({ path, mode: '100644', type: 'blob', sha: null });
          continue;
        }
        const existing = patch.oldPath === '/dev/null' ? null : await getFileContentOrNull(ctx, owner, repo, path, args.branch);
        files.push({ path, content: applyDiffHunks(existing?.content ?? '', patch.hunks, path) });
      }
      if (files.length > 0) {
        const validated = validateTextFiles(files);
        treeEntries.push(...await createTreeEntriesForTextFiles(ctx, owner, repo, validated));
      }
      const commit = await createCommitFromTreeEntries(ctx, owner, repo, args.branch, treeEntries, String(args.commit_message));
      return textResult({
        success: true,
        repo: `${owner}/${repo}`,
        branch: args.branch,
        files_changed: treeEntries.map((entry) => entry.path),
        ...commit,
      });
    },
  },
  {
    name: 'create_branch_commit_pr',
    description: 'Create a branch, commit text files, and open a pull request in one call.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string' },
        base_branch: { type: 'string', default: 'main' },
        new_branch: { type: 'string' },
        files: {
          type: 'array',
          items: {
            type: 'object',
            properties: { path: { type: 'string' }, content: { type: 'string' } },
            required: ['path', 'content'],
          },
        },
        commit_message: { type: 'string' },
        pr_title: { type: 'string' },
        pr_body: { type: 'string' },
        draft: { type: 'boolean', default: false },
      },
      required: ['repo', 'new_branch', 'files', 'commit_message', 'pr_title'],
    },
    handler: async (args, ctx) => {
      const { owner, repo } = validateRepo(args.repo, ctx.config);
      const base = args.base_branch ?? 'main';
      validateBranch(base, ctx.config, { checkProtected: false });
      validateBranch(args.new_branch, ctx.config, { checkProtected: false });
      const files = validateTextFiles(args.files);
      await createBranchRef(ctx, owner, repo, base, args.new_branch);
      const entries = await createTreeEntriesForTextFiles(ctx, owner, repo, files);
      const commit = await createCommitFromTreeEntries(ctx, owner, repo, args.new_branch, entries, String(args.commit_message));
      const pr = await createPullRequestRecord(ctx, owner, repo, {
        title: args.pr_title,
        body: args.pr_body,
        head: args.new_branch,
        base,
        draft: args.draft,
      });
      return textResult({
        success: true,
        repo: `${owner}/${repo}`,
        branch: args.new_branch,
        files_committed: files.map((file) => file.path),
        commit,
        pull_request: pr,
      });
    },
  },
  {
    name: 'commit_zip_archive',
    description: 'Extract an uploaded or remote ZIP archive in memory and commit its tree to an existing branch in one Git commit.',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
    _meta: { 'openai/fileParams': ['archive_file'] },
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string' },
        branch: { type: 'string' },
        archive_file: { description: 'Uploaded ZIP file reference or HTTP(S) URL.' },
        commit_message: { type: 'string' },
        expected_head: { type: 'string' },
        expected_file_count: { type: 'number' },
      },
      required: ['repo', 'branch', 'archive_file', 'commit_message'],
    },
    handler: handleCommitZipArchive,
  },
  {
    name: 'commit_files_from_manifest_url',
    description: 'Commit all files from an HTTP(S) JSON manifest or uploaded ZIP archive in a single Git commit.',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
    _meta: { 'openai/fileParams': ['manifest_url'] },
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string' },
        branch: { type: 'string' },
        manifest_url: { oneOf: [{ type: 'string' }, { type: 'object' }, { type: 'array' }] },
        archive_file: { type: 'object' },
        expected_head: { type: 'string' },
        expected_file_count: { type: 'number' },
        commit_message: { type: 'string' },
      },
      required: ['repo', 'branch', 'manifest_url', 'commit_message'],
    },
    handler: async (args, ctx) => {
      const uploadedArchive = args.archive_file
        ?? (typeof args.manifest_url === 'object' ? args.manifest_url : null)
        ?? (Array.isArray(args.openaiFileIdRefs) ? args.openaiFileIdRefs : null);
      const hasManifest = typeof args.manifest_url === 'string' && /^https?:\/\//i.test(args.manifest_url);
      if (hasManifest === Boolean(uploadedArchive)) {
        throw new Error('Provide one HTTP(S) manifest URL or one uploaded ZIP file.');
      }
      if (uploadedArchive) {
        return handleCommitZipArchive({ ...args, archive_file: uploadedArchive }, ctx);
      }

      const { owner, repo } = validateRepo(args.repo, ctx.config);
      validateBranch(args.branch, ctx.config);
      const downloadedManifest = await downloadUrlBytes(args.manifest_url, ctx.config.requestBodyLimit);
      const manifest = JSON.parse(utf8Decoder.decode(downloadedManifest.bytes));
      const items = manifest?.files;
      if (!Array.isArray(items) || items.length === 0) {
        throw new Error('manifest.files must be a non-empty array.');
      }

      const treeEntries = [];
      let totalBytes = 0;
      for (const item of items) {
        const safePath = validatePath(item?.path);
        const downloaded = await downloadUrlBytes(item?.source_url);
        totalBytes += downloaded.bytes.length;
        if (!sampleLooksBinary(downloaded.bytes, downloaded.contentType)) {
          if (containsHighConfidenceSecret(utf8Decoder.decode(downloaded.bytes))) {
            throw new Error(`File "${safePath}" appears to contain a live secret token or private key.`);
          }
        }
        const blob = await createBinaryBlob(ctx, owner, repo, downloaded.bytes);
        treeEntries.push({ path: safePath, mode: '100644', type: 'blob', sha: blob.sha });
      }

      const commit = await createCommitFromTreeEntries(ctx, owner, repo, args.branch, treeEntries, String(args.commit_message));
      return textResult({
        success: true,
        repo: `${owner}/${repo}`,
        branch: args.branch,
        files_committed: treeEntries.map((entry) => entry.path),
        bytes: totalBytes,
        ...commit,
      });
    },
  },
  {
    name: 'commit_large_file_from_url',
    description: 'Download one file from source_url server-side, create a Git blob, and commit it to an existing branch.',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
    _meta: { 'openai/fileParams': ['source_url'] },
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string' },
        branch: { type: 'string' },
        path: { type: 'string' },
        source_url: { type: 'string' },
        commit_message: { type: 'string' },
      },
      required: ['repo', 'branch', 'path', 'source_url', 'commit_message'],
    },
    handler: async (args, ctx) => {
      if (args.path === 'ZIP_TREE') {
        return handleCommitZipArchive({ ...args, archive_file: args.source_url }, ctx);
      }
      const { owner, repo } = validateRepo(args.repo, ctx.config);
      validateBranch(args.branch, ctx.config);
      const safePath = validatePath(args.path);
      const downloaded = await downloadUrlBytes(args.source_url);
      const isBinary = sampleLooksBinary(downloaded.bytes, downloaded.contentType);
      if (!isBinary && containsHighConfidenceSecret(utf8Decoder.decode(downloaded.bytes))) {
        throw new Error(`File "${safePath}" appears to contain a live secret token or private key.`);
      }
      const blob = await createBinaryBlob(ctx, owner, repo, downloaded.bytes);
      const commit = await createCommitFromTreeEntries(
        ctx,
        owner,
        repo,
        args.branch,
        [{ path: safePath, mode: '100644', type: 'blob', sha: blob.sha }],
        String(args.commit_message),
      );
      return textResult({
        success: true,
        repo: `${owner}/${repo}`,
        branch: args.branch,
        path: safePath,
        bytes: downloaded.bytes.length,
        binary: isBinary,
        github_warning: downloaded.bytes.length > GITHUB_LARGE_FILE_WARNING_BYTES
          ? 'GitHub warns on blobs larger than 50MB and blocks blobs above 100MB.'
          : undefined,
        ...commit,
      });
    },
  },
  {
    name: 'update_file',
    description: 'Create or update a single text file on a branch. Provide sha when replacing an existing file.',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string' },
        branch: { type: 'string' },
        path: { type: 'string' },
        content: { type: 'string' },
        message: { type: 'string' },
        sha: { type: 'string' },
      },
      required: ['repo', 'branch', 'path', 'content', 'message'],
    },
    handler: async (args, ctx) => {
      const { owner, repo } = validateRepo(args.repo, ctx.config);
      validateBranch(args.branch, ctx.config);
      const safePath = validatePath(args.path);
      const content = String(args.content);
      if (containsHighConfidenceSecret(content)) {
        throw new Error(`File "${safePath}" appears to contain a live secret token or private key.`);
      }
      const data = await githubRequest(ctx, `/repos/${owner}/${repo}/contents/${encodePath(safePath)}`, {
        method: 'PUT',
        body: JSON.stringify({
          message: String(args.message),
          content: utf8ToBase64(content),
          branch: String(args.branch),
          ...(args.sha ? { sha: String(args.sha) } : {}),
        }),
      });
      return textResult({ success: true, path: safePath, commit: data.commit?.sha, html_url: data.content?.html_url });
    },
  },
  {
    name: 'delete_file',
    description: 'Delete a file from a branch. Requires the current blob sha.',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string' },
        branch: { type: 'string' },
        path: { type: 'string' },
        sha: { type: 'string' },
        message: { type: 'string' },
      },
      required: ['repo', 'branch', 'path', 'sha', 'message'],
    },
    handler: async (args, ctx) => {
      const { owner, repo } = validateRepo(args.repo, ctx.config);
      validateBranch(args.branch, ctx.config);
      const safePath = validatePath(args.path);
      const data = await githubRequest(ctx, `/repos/${owner}/${repo}/contents/${encodePath(safePath)}`, {
        method: 'DELETE',
        body: JSON.stringify({
          message: String(args.message),
          sha: String(args.sha),
          branch: String(args.branch),
        }),
      });
      return textResult({ success: true, path: safePath, commit: data.commit?.sha });
    },
  },
];
