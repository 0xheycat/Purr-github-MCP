const HIGH_CONFIDENCE_SECRET_PATTERNS = [
  /ghp_[A-Za-z0-9_]{20,}/,
  /github_pat_[A-Za-z0-9_]{20,}/,
  /sk-[A-Za-z0-9]{20,}/,
  /xox[baprs]-[A-Za-z0-9-]{20,}/,
  /-----BEGIN (RSA |EC |OPENSSH |PRIVATE )?PRIVATE KEY-----/,
];

const DENIED_EXACT_PATHS = new Set([
  '.env',
  '.env.local',
  '.env.production',
  '.env.development',
  '.env.test',
]);

const DENIED_PREFIXES = ['.ssh/', '.aws/'];
const DENIED_SUFFIXES = ['.pem', '.key', '.p12', '.pfx'];

export function validateRepo(repo, config) {
  if (typeof repo !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
    throw new Error('Invalid repo. Expected "owner/repo".');
  }
  if (config.allowedRepos.length > 0 && !config.allowedRepos.includes(repo)) {
    throw new Error(`Repository "${repo}" is not allowed by ALLOWED_REPOS.`);
  }
  const [owner, name] = repo.split('/');
  return { owner, repo: name };
}

export function validateRepoName(name) {
  if (typeof name !== 'string' || !/^[A-Za-z0-9_.-]{1,100}$/.test(name)) {
    throw new Error('Invalid repository name. Use 1-100 characters: letters, numbers, dot, underscore, or dash.');
  }
  if (name.startsWith('.') || name.endsWith('.')) {
    throw new Error('Invalid repository name: cannot start or end with a dot.');
  }
  return name;
}

export function validateBranch(branch, config, { checkProtected = true } = {}) {
  if (typeof branch !== 'string' || branch.length < 1 || branch.length > 255) {
    throw new Error('Invalid branch name.');
  }
  if (branch.includes('..') || branch.startsWith('/') || branch.endsWith('/') || branch.includes('\\')) {
    throw new Error('Invalid branch name: unsafe path sequence.');
  }
  if (checkProtected && config.protectedBranches.size > 0 && config.protectedBranches.has(branch)) {
    throw new Error(`Branch "${branch}" is listed in PROTECTED_BRANCHES. Use another branch or clear PROTECTED_BRANCHES.`);
  }
}

export function validatePath(filePath) {
  if (typeof filePath !== 'string' || !filePath.trim()) {
    throw new Error('File path is required.');
  }
  const normalized = filePath.replace(/^\/+/, '');
  if (!normalized || normalized.includes('\0') || normalized.includes('\\')) {
    throw new Error(`Path "${filePath}" is invalid.`);
  }
  const segments = normalized.split('/');
  if (segments.some((segment) => segment === '..')) {
    throw new Error(`Path "${filePath}" contains directory traversal.`);
  }
  const lower = normalized.toLowerCase();
  const baseName = segments[segments.length - 1].toLowerCase();
  if (
    DENIED_EXACT_PATHS.has(baseName)
    || baseName.startsWith('.env.') && baseName !== '.env.example' && baseName !== '.env.sample' && baseName !== '.env.template'
    || DENIED_PREFIXES.some((prefix) => lower.startsWith(prefix))
    || DENIED_SUFFIXES.some((suffix) => lower.endsWith(suffix))
  ) {
    throw new Error(`Path "${filePath}" is blocked to prevent leaking secrets or private keys.`);
  }
  return normalized;
}

export function containsHighConfidenceSecret(content) {
  const text = String(content ?? '');
  return HIGH_CONFIDENCE_SECRET_PATTERNS.some((pattern) => pattern.test(text));
}

export function validateTextFiles(files) {
  if (!Array.isArray(files) || files.length === 0) {
    throw new Error('files must be a non-empty array.');
  }
  const seen = new Set();
  return files.map((file) => {
    const path = validatePath(file?.path);
    if (seen.has(path)) {
      throw new Error(`Duplicate file path "${path}" is not allowed in one commit.`);
    }
    seen.add(path);
    const content = String(file?.content ?? '');
    if (content.includes('\0')) {
      throw new Error(`File "${path}" contains null bytes. Use URL or ZIP tools for binary files.`);
    }
    if (containsHighConfidenceSecret(content)) {
      throw new Error(`File "${path}" appears to contain a live secret token or private key. Commit blocked.`);
    }
    return { path, content };
  });
}

export function validateZipEntry(rawEntry) {
  if (typeof rawEntry !== 'string' || !rawEntry) throw new Error('ZIP contains an empty path.');
  if (rawEntry.includes('\0') || rawEntry.includes('\\')) throw new Error(`ZIP path "${rawEntry}" is unsafe.`);
  if (rawEntry.startsWith('/') || /^[A-Za-z]:/.test(rawEntry)) throw new Error(`ZIP path "${rawEntry}" is absolute.`);
  const segments = rawEntry.split('/');
  if (segments.some((segment) => segment === '..')) throw new Error(`ZIP path "${rawEntry}" contains traversal.`);
  const cleaned = rawEntry.endsWith('/') ? rawEntry.slice(0, -1) : rawEntry;
  if (!cleaned || cleaned.split('/').some((segment) => !segment || segment === '.')) {
    throw new Error(`ZIP path "${rawEntry}" is not normalized.`);
  }
  return cleaned;
}

export function sampleLooksBinary(bytes, contentType = '') {
  if (/^(image|audio|video|application\/(zip|gzip|x-7z|octet-stream|pdf))/i.test(contentType)) {
    return true;
  }
  const limit = Math.min(bytes.length, 8192);
  for (let i = 0; i < limit; i += 1) {
    if (bytes[i] === 0) return true;
  }
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, limit));
    return false;
  } catch {
    return true;
  }
}
