import { base64ToUtf8, bytesToBase64 } from './crypto.js';

const REQUEST_TIMEOUT_MS = 25_000;
export const GITHUB_BLOB_HARD_LIMIT_BYTES = 100_000_000;
export const GITHUB_LARGE_FILE_WARNING_BYTES = 50_000_000;

export function encodePath(path) {
  return encodeURIComponent(path).replace(/%2F/g, '/');
}

export async function githubFetch(token, url, options = {}) {
  return fetch(url, {
    ...options,
    signal: options.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'purr-github-mcp/2.0',
      ...(options.headers ?? {}),
    },
  });
}

export async function githubRequest(ctx, route, options = {}) {
  const res = await githubFetch(ctx.githubToken, `${ctx.config.githubApiBase}${route}`, options);
  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(`GitHub API ${res.status}: expected JSON response.`);
    }
  }
  if (!res.ok) {
    const message = data?.message ?? `${res.status} ${res.statusText}`;
    throw new Error(`GitHub API ${res.status}: ${message}`);
  }
  return data;
}

export async function githubTextRequest(ctx, route, options = {}) {
  const res = await githubFetch(ctx.githubToken, `${ctx.config.githubApiBase}${route}`, options);
  const text = await res.text();
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`;
    if (text) {
      try {
        message = JSON.parse(text)?.message ?? message;
      } catch {
        message = `${res.status} ${res.statusText}`;
      }
    }
    throw new Error(`GitHub API ${res.status}: ${message}`);
  }
  return text;
}

function graphqlEndpoint(apiBase) {
  return /\/api\/v3$/i.test(apiBase)
    ? apiBase.replace(/\/api\/v3$/i, '/api/graphql')
    : `${apiBase}/graphql`;
}

export async function githubGraphqlRequest(ctx, query, variables) {
  const res = await githubFetch(ctx.githubToken, graphqlEndpoint(ctx.config.githubApiBase), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(`GitHub GraphQL ${res.status}: expected JSON response.`);
    }
  }
  if (!res.ok || data?.errors?.length) {
    const message = data?.errors?.map((error) => error.message).filter(Boolean).join('; ')
      || data?.message
      || `${res.status} ${res.statusText}`;
    throw new Error(`GitHub GraphQL ${res.status}: ${message}`);
  }
  return data?.data;
}

export function validatePullNumber(value) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) {
    throw new Error('number must be a positive integer.');
  }
  return number;
}

export function paginationQuery(args) {
  const page = Math.max(1, Number.parseInt(args.page ?? 1, 10) || 1);
  const perPage = Math.min(100, Math.max(1, Number.parseInt(args.per_page ?? 50, 10) || 50));
  return `page=${page}&per_page=${perPage}`;
}

export function textResult(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  return { content: [{ type: 'text', text }] };
}

export async function getBranchSha(ctx, owner, repo, branch) {
  const data = await githubRequest(ctx, `/repos/${owner}/${repo}/branches/${encodeURIComponent(branch)}`);
  return data.commit.sha;
}

export async function createBranchRef(ctx, owner, repo, baseBranch, newBranch) {
  const sha = await getBranchSha(ctx, owner, repo, baseBranch);
  await githubRequest(ctx, `/repos/${owner}/${repo}/git/refs`, {
    method: 'POST',
    body: JSON.stringify({ ref: `refs/heads/${newBranch}`, sha }),
  });
  return sha;
}

export async function getFileContent(ctx, owner, repo, path, ref) {
  const refQuery = ref ? `?ref=${encodeURIComponent(ref)}` : '';
  const data = await githubRequest(ctx, `/repos/${owner}/${repo}/contents/${encodePath(path)}${refQuery}`);
  if (Array.isArray(data) || data.type !== 'file') {
    throw new Error(`Path "${path}" is not a file.`);
  }
  return {
    path: data.path,
    sha: data.sha,
    size: data.size,
    content: data.encoding === 'base64' ? base64ToUtf8(data.content) : String(data.content ?? ''),
  };
}

export async function getFileContentOrNull(ctx, owner, repo, path, ref) {
  try {
    return await getFileContent(ctx, owner, repo, path, ref);
  } catch (error) {
    if (String(error?.message ?? '').includes('GitHub API 404')) return null;
    throw error;
  }
}

export async function createTextBlob(ctx, owner, repo, content) {
  return githubRequest(ctx, `/repos/${owner}/${repo}/git/blobs`, {
    method: 'POST',
    body: JSON.stringify({ content, encoding: 'utf-8' }),
  });
}

export async function createBinaryBlob(ctx, owner, repo, bytes) {
  return githubRequest(ctx, `/repos/${owner}/${repo}/git/blobs`, {
    method: 'POST',
    body: JSON.stringify({ content: bytesToBase64(bytes), encoding: 'base64' }),
  });
}

export async function createTreeEntriesForTextFiles(ctx, owner, repo, files) {
  return Promise.all(files.map(async (file) => {
    const blob = await createTextBlob(ctx, owner, repo, file.content);
    return { path: file.path, mode: '100644', type: 'blob', sha: blob.sha };
  }));
}

export async function createCommitFromTreeEntries(ctx, owner, repo, branch, treeEntries, commitMessage) {
  const parentSha = await getBranchSha(ctx, owner, repo, branch);
  const parentCommit = await githubRequest(ctx, `/repos/${owner}/${repo}/git/commits/${parentSha}`);
  const tree = await githubRequest(ctx, `/repos/${owner}/${repo}/git/trees`, {
    method: 'POST',
    body: JSON.stringify({ base_tree: parentCommit.tree.sha, tree: treeEntries }),
  });
  const commit = await githubRequest(ctx, `/repos/${owner}/${repo}/git/commits`, {
    method: 'POST',
    body: JSON.stringify({ message: commitMessage, tree: tree.sha, parents: [parentSha] }),
  });
  await githubRequest(ctx, `/repos/${owner}/${repo}/git/refs/heads/${encodeURIComponent(branch)}`, {
    method: 'PATCH',
    body: JSON.stringify({ sha: commit.sha, force: false }),
  });
  return {
    commitSha: commit.sha,
    commitUrl: commit.html_url ?? `https://github.com/${owner}/${repo}/commit/${commit.sha}`,
  };
}

export async function createPullRequestRecord(ctx, owner, repo, args) {
  const pr = await githubRequest(ctx, `/repos/${owner}/${repo}/pulls`, {
    method: 'POST',
    body: JSON.stringify({
      title: String(args.title),
      body: String(args.body ?? ''),
      head: String(args.head),
      base: String(args.base ?? 'main'),
      draft: Boolean(args.draft),
    }),
  });
  return { number: pr.number, title: pr.title, html_url: pr.html_url, state: pr.state };
}

export async function downloadUrlBytes(sourceUrl, maxBytes = GITHUB_BLOB_HARD_LIMIT_BYTES) {
  let parsed;
  try {
    parsed = new URL(String(sourceUrl));
  } catch {
    throw new Error('source_url must be a valid http(s) URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('source_url must use http or https.');
  }
  const res = await fetch(parsed, { redirect: 'follow', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!res.ok) {
    throw new Error(`Download failed: ${res.status} ${res.statusText}`);
  }
  const declared = Number.parseInt(res.headers.get('content-length') ?? '', 10);
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error(`Remote payload (${declared} bytes) exceeds limit of ${maxBytes} bytes.`);
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length > maxBytes) {
    throw new Error(`Remote payload (${bytes.length} bytes) exceeds limit of ${maxBytes} bytes.`);
  }
  return {
    bytes,
    contentType: res.headers.get('content-type') ?? '',
  };
}
