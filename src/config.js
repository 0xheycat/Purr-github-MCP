function readEnv(source, key, fallback = '') {
  const value = source?.[key];
  return value === undefined || value === null || value === '' ? fallback : String(value);
}

function readInt(source, key, fallback) {
  const raw = source?.[key];
  if (raw === undefined || raw === null || raw === '') return fallback;
  const parsed = Number.parseInt(String(raw), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function splitCsv(raw) {
  return String(raw ?? '')
    .split(/[ ,]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function loadConfig(envSource = globalThis.process?.env ?? {}) {
  const serverToken = readEnv(envSource, 'SERVER_TOKEN').trim();
  const githubToken = readEnv(envSource, 'GITHUB_TOKEN').trim();
  const publicBaseUrl = readEnv(envSource, 'PUBLIC_BASE_URL').trim().replace(/\/+$/, '');
  const githubAppClientId = readEnv(envSource, 'GITHUB_APP_CLIENT_ID').trim();
  const githubAppClientSecret = readEnv(envSource, 'GITHUB_APP_CLIENT_SECRET').trim();
  const githubAppWebhookSecret = readEnv(envSource, 'GITHUB_APP_WEBHOOK_SECRET').trim();

  return Object.freeze({
    host: readEnv(envSource, 'HOST', '0.0.0.0'),
    port: readInt(envSource, 'PORT', 3000),
    serverToken,
    githubToken,
    oauthOwnerCode: readEnv(envSource, 'OAUTH_OWNER_CODE').trim() || serverToken,
    publicBaseUrl,
    githubApiBase: readEnv(envSource, 'GITHUB_API_BASE', 'https://api.github.com').replace(/\/+$/, ''),
    corsOrigin: readEnv(envSource, 'CORS_ORIGIN', '*'),
    allowedRepos: splitCsv(readEnv(envSource, 'ALLOWED_REPOS')),
    protectedBranches: new Set(splitCsv(readEnv(envSource, 'PROTECTED_BRANCHES'))),
    requestBodyLimit: readInt(envSource, 'REQUEST_BODY_LIMIT', 10_000_000),
    accessTtlSeconds: readInt(envSource, 'OAUTH_TOKEN_TTL_SECONDS', 3600),
    refreshTtlSeconds: readInt(envSource, 'OAUTH_REFRESH_TOKEN_TTL_SECONDS', 30 * 24 * 3600),
    githubAppClientId,
    githubAppClientSecret,
    githubAppWebhookSecret,
    githubAppConfigured: Boolean(githubAppClientId && githubAppClientSecret),
  });
}

export function resolveOrigin(request, config) {
  if (config.publicBaseUrl) return config.publicBaseUrl;
  const forwardedProto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
  const forwardedHost = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
  if (forwardedHost) {
    return `${forwardedProto || 'https'}://${forwardedHost}`.replace(/\/+$/, '');
  }
  const url = new URL(request.url);
  return `${forwardedProto || url.protocol.replace(/:$/, '')}://${url.host}`.replace(/\/+$/, '');
}
