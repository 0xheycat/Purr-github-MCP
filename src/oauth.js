import { resolveOrigin } from './config.js';
import {
  randomToken,
  sealJson,
  sha256Base64Url,
  timingSafeEqualText,
  unsealJson,
  verifyGithubWebhookSignature,
} from './crypto.js';
import { normalizeRequestedScopes, OAUTH_SCOPES, TOOLS_BY_SCOPE } from './tools/index.js';
import { renderApprovalPage } from './ui.js';

const AUTH_CODE_TTL_MS = 5 * 60 * 1_000;
const GITHUB_STATE_TTL_MS = 10 * 60 * 1_000;
const ACCESS_TOKEN_PREFIX = 'purr_at_';
const REFRESH_TOKEN_PREFIX = 'purr_rt_';

function validateRedirectUri(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2_000) {
    throw new Error('redirect_uri is invalid.');
  }
  const parsed = new URL(value);
  const isLoopback = ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname);
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback)) {
    throw new Error('redirect_uri must use HTTPS or loopback HTTP.');
  }
  if (parsed.username || parsed.password || parsed.hash) {
    throw new Error('redirect_uri must not contain credentials or hash.');
  }
  return parsed.toString();
}

function validatePkceChallenge(challenge, method) {
  if (method !== 'S256') throw new Error('code_challenge_method must be S256.');
  if (typeof challenge !== 'string' || !/^[A-Za-z0-9_-]{43,128}$/.test(challenge)) {
    throw new Error('code_challenge is invalid.');
  }
}

function parseRepoList(raw) {
  return String(raw ?? '')
    .split(/[ ,\n]+/)
    .map((item) => item.trim())
    .filter((item) => /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(item));
}

function resolveSessionAllowedRepos(input) {
  const fromSwitches = input.selected_repos === undefined
    ? []
    : (Array.isArray(input.selected_repos) ? input.selected_repos : [input.selected_repos])
      .flatMap((item) => parseRepoList(item));
  const fromText = parseRepoList(input.allowed_repos);
  return [...new Set([...fromSwitches, ...fromText])];
}

const REPO_CACHE_TTL_MS = 60_000;
const repoListCache = new Map();

async function fetchAvailableRepos(config) {
  const fallback = config.allowedRepos.map((fullName) => ({ fullName, isPrivate: false }));
  if (!config.githubToken || config.githubAppConfigured) return fallback;

  const cacheKey = `${config.githubApiBase}:${config.githubToken.slice(0, 12)}:${config.githubToken.length}`;
  const cached = repoListCache.get(cacheKey);
  if (cached && cached.exp > Date.now()) return cached.repos;

  try {
    const res = await fetch(`${config.githubApiBase}/user/repos?sort=updated&per_page=100&affiliation=owner,collaborator`, {
      signal: AbortSignal.timeout(2_500),
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${config.githubToken}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'purr-github-mcp/2.0',
      },
    });
    if (!res.ok) return fallback;
    const data = await res.json();
    if (!Array.isArray(data)) return fallback;

    const allowedSet = config.allowedRepos.length > 0
      ? new Set(config.allowedRepos.map((r) => r.toLowerCase()))
      : null;
    const seen = new Set();
    const repos = [];
    for (const item of data) {
      const fullName = String(item?.full_name ?? '').trim();
      if (!fullName || seen.has(fullName.toLowerCase())) continue;
      if (allowedSet && !allowedSet.has(fullName.toLowerCase())) continue;
      seen.add(fullName.toLowerCase());
      repos.push({ fullName, isPrivate: Boolean(item?.private) });
    }
    for (const item of fallback) {
      if (!seen.has(item.fullName.toLowerCase())) {
        seen.add(item.fullName.toLowerCase());
        repos.push(item);
      }
    }
    repoListCache.set(cacheKey, { exp: Date.now() + REPO_CACHE_TTL_MS, repos });
    return repos;
  } catch {
    return fallback;
  }
}

function resolveApprovedScopes(input, requestedScopes) {
  if (input.approved_scopes === undefined) return requestedScopes;
  const rawList = Array.isArray(input.approved_scopes)
    ? input.approved_scopes
    : [input.approved_scopes];
  const valid = rawList
    .map((s) => String(s ?? '').trim())
    .filter((s) => OAUTH_SCOPES.includes(s));
  const maxRequestedRank = Math.max(...requestedScopes.map((s) => OAUTH_SCOPES.indexOf(s)));
  const clamped = [...new Set(valid)].filter((s) => OAUTH_SCOPES.indexOf(s) <= maxRequestedRank);
  return clamped.sort((a, b) => OAUTH_SCOPES.indexOf(a) - OAUTH_SCOPES.indexOf(b));
}

export function oauthHeaders(config, contentType, extra = {}) {
  return {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Access-Control-Allow-Origin': config.corsOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept, Mcp-Session-Id',
    'Access-Control-Expose-Headers': 'Mcp-Session-Id, WWW-Authenticate',
    ...extra,
  };
}

export function jsonResponse(config, status, body, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: oauthHeaders(config, 'application/json; charset=utf-8', extraHeaders),
  });
}

export function htmlResponse(config, status, html, nonce) {
  return new Response(html, {
    status,
    headers: oauthHeaders(config, 'text/html; charset=utf-8', {
      'Content-Security-Policy': `default-src 'none'; style-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'`,
    }),
  });
}

function redirectResponse(config, location) {
  return new Response(null, {
    status: 302,
    headers: oauthHeaders(config, 'text/plain; charset=utf-8', { Location: location }),
  });
}

export function wwwAuthenticateHeader(origin, scope) {
  const parts = [
    'Bearer realm="purr-github-mcp"',
    `resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
  ];
  if (scope) parts.push(`scope="${scope}"`);
  return parts.join(', ');
}

function oauthMasterSecret(config) {
  return config.serverToken || config.githubAppClientSecret || '';
}

async function parseFormOrJson(request) {
  const contentType = request.headers.get('content-type') ?? '';
  const text = await request.text();
  if (contentType.includes('application/json')) {
    if (!text) return {};
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  }
  const params = new URLSearchParams(text);
  const result = {};
  for (const [key, value] of params.entries()) {
    if (key === 'approved_scopes' || key === 'selected_repos') {
      if (!Array.isArray(result[key])) result[key] = [];
      result[key].push(value);
    } else {
      result[key] = value;
    }
  }
  return result;
}

async function safeJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

async function issueTokens(config, { sub, clientId, resource, scopes, allowedRepos, githubToken, githubRefreshToken }) {
  const secret = oauthMasterSecret(config);
  const now = Date.now();
  const accessExp = now + config.accessTtlSeconds * 1_000;
  const refreshExp = now + config.refreshTtlSeconds * 1_000;
  const repoFilter = Array.isArray(allowedRepos) ? allowedRepos : [];

  const accessPayload = {
    typ: 'access',
    sub,
    cid: clientId,
    res: resource,
    scp: scopes,
    ar: repoFilter,
    gh: githubToken,
    exp: accessExp,
  };
  const refreshPayload = {
    typ: 'refresh',
    sub,
    cid: clientId,
    res: resource,
    scp: scopes,
    ar: repoFilter,
    gh: githubToken,
    ghr: githubRefreshToken ?? '',
    exp: refreshExp,
  };

  const [sealedAccess, sealedRefresh] = await Promise.all([
    sealJson(accessPayload, secret, 'oauth-access-token'),
    sealJson(refreshPayload, secret, 'oauth-refresh-token'),
  ]);

  return {
    access_token: `${ACCESS_TOKEN_PREFIX}${sealedAccess}`,
    refresh_token: `${REFRESH_TOKEN_PREFIX}${sealedRefresh}`,
    token_type: 'Bearer',
    expires_in: config.accessTtlSeconds,
    scope: scopes.join(' '),
  };
}

export async function verifyOAuthAccessToken(bearer, config) {
  if (!bearer.startsWith(ACCESS_TOKEN_PREFIX)) return null;
  const secret = oauthMasterSecret(config);
  if (!secret) return null;
  try {
    const payload = await unsealJson(bearer.slice(ACCESS_TOKEN_PREFIX.length), secret, 'oauth-access-token');
    if (payload?.typ !== 'access' || typeof payload.exp !== 'number' || Date.now() >= payload.exp) {
      return null;
    }
    const githubToken = payload.gh || config.githubToken;
    if (!githubToken) return null;
    return {
      githubToken,
      caller: 'oauth',
      subject: payload.sub ?? 'owner',
      scopes: Array.isArray(payload.scp) ? payload.scp : ['github.admin'],
      allowedRepos: Array.isArray(payload.ar) ? payload.ar : [],
    };
  } catch {
    return null;
  }
}

export function isOAuthPath(pathname) {
  return pathname === '/.well-known/oauth-protected-resource'
    || pathname === '/.well-known/oauth-protected-resource/mcp'
    || pathname === '/.well-known/oauth-authorization-server'
    || pathname.startsWith('/oauth/');
}

export async function handleOAuthRequest(request, url, config) {
  const origin = resolveOrigin(request, config);
  const resource = `${origin}/mcp`;

  if (
    request.method === 'GET'
    && (url.pathname === '/.well-known/oauth-protected-resource' || url.pathname === '/.well-known/oauth-protected-resource/mcp')
  ) {
    return jsonResponse(config, 200, {
      resource,
      resource_name: 'Purr GitHub MCP',
      bearer_methods_supported: ['header'],
      scopes_supported: OAUTH_SCOPES,
      authorization_servers: [origin],
    });
  }

  if (request.method === 'GET' && url.pathname === '/.well-known/oauth-authorization-server') {
    return jsonResponse(config, 200, {
      issuer: origin,
      authorization_endpoint: `${origin}/oauth/authorize`,
      token_endpoint: `${origin}/oauth/token`,
      registration_endpoint: `${origin}/oauth/register`,
      revocation_endpoint: `${origin}/oauth/revoke`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      scopes_supported: OAUTH_SCOPES,
      resource_indicators_supported: true,
    });
  }

  if (request.method === 'POST' && url.pathname === '/oauth/register') {
    const body = await parseFormOrJson(request);
    if (!body || typeof body !== 'object') return jsonResponse(config, 400, { error: 'invalid_request', error_description: 'Malformed JSON body.' });
    const redirectUris = Array.isArray(body.redirect_uris) ? body.redirect_uris.map(validateRedirectUri) : [];
    const clientId = typeof body.client_id === 'string' && body.client_id.trim()
      ? body.client_id.trim()
      : `purr_${randomToken(12)}`;
    return jsonResponse(config, 201, {
      client_id: clientId,
      client_name: typeof body.client_name === 'string' ? body.client_name : 'MCP Client',
      redirect_uris: redirectUris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    });
  }

  if (url.pathname === '/oauth/authorize' && (request.method === 'GET' || request.method === 'POST')) {
    const secret = oauthMasterSecret(config);
    if (!secret || (!config.githubAppConfigured && !config.githubToken)) {
      return jsonResponse(config, 503, {
        error: 'server_error',
        error_description: 'Configure SERVER_TOKEN + GITHUB_TOKEN or GITHUB_APP_CLIENT_ID + GITHUB_APP_CLIENT_SECRET.',
      });
    }

    const input = request.method === 'GET'
      ? Object.fromEntries(url.searchParams.entries())
      : await parseFormOrJson(request);
    if (!input || typeof input !== 'object') return jsonResponse(config, 400, { error: 'invalid_request', error_description: 'Malformed request body.' });

    let validatedRedirect;
    let requestedScopes;
    try {
      if (input.response_type !== 'code') throw new Error('response_type must be code.');
      if (!input.client_id) throw new Error('client_id is required.');
      validatedRedirect = validateRedirectUri(input.redirect_uri);
      validatePkceChallenge(input.code_challenge, input.code_challenge_method);
      requestedScopes = normalizeRequestedScopes(input.scope);
    } catch (error) {
      return jsonResponse(config, 400, { error: 'invalid_request', error_description: error.message });
    }

    const nonce = randomToken(16);
    if (request.method === 'GET') {
      const availableRepos = await fetchAvailableRepos(config);
      return htmlResponse(config, 200, renderApprovalPage({
        actionUrl: `${origin}/oauth/authorize`,
        origin,
        params: input,
        requestedScopes,
        selectedScopes: [],
        toolsByScope: TOOLS_BY_SCOPE,
        githubAppConfigured: config.githubAppConfigured,
        accessTtlSeconds: config.accessTtlSeconds,
        availableRepos,
        selectedRepos: [],
        allowedReposValue: '',
        errorMessage: '',
        nonce,
      }), nonce);
    }

    if (input.decision === 'deny') {
      const denied = new URL(validatedRedirect);
      denied.searchParams.set('error', 'access_denied');
      denied.searchParams.set('error_description', 'User cancelled authorization.');
      if (input.state) denied.searchParams.set('state', input.state);
      return redirectResponse(config, denied.toString());
    }

    const approvedScopes = resolveApprovedScopes(input, requestedScopes);
    const selectedRepoSwitches = input.selected_repos === undefined
      ? []
      : (Array.isArray(input.selected_repos) ? input.selected_repos : [input.selected_repos])
        .flatMap((item) => parseRepoList(item));
    const sessionAllowedRepos = resolveSessionAllowedRepos(input);

    if (approvedScopes.length === 0) {
      const availableRepos = await fetchAvailableRepos(config);
      return htmlResponse(config, 400, renderApprovalPage({
        actionUrl: `${origin}/oauth/authorize`,
        origin,
        params: input,
        requestedScopes,
        selectedScopes: [],
        toolsByScope: TOOLS_BY_SCOPE,
        githubAppConfigured: config.githubAppConfigured,
        accessTtlSeconds: config.accessTtlSeconds,
        availableRepos,
        selectedRepos: selectedRepoSwitches,
        allowedReposValue: String(input.allowed_repos ?? ''),
        errorMessage: 'Select at least one permission scope to authorize.',
        nonce,
      }), nonce);
    }

    if (config.githubAppConfigured) {
      const stateToken = await sealJson(
        {
          clientId: input.client_id,
          redirectUri: validatedRedirect,
          codeChallenge: input.code_challenge,
          state: input.state ?? '',
          resource: input.resource || resource,
          scopes: approvedScopes,
          allowedRepos: sessionAllowedRepos,
          exp: Date.now() + GITHUB_STATE_TTL_MS,
        },
        secret,
        'github-oauth-state',
      );
      const ghUrl = new URL('https://github.com/login/oauth/authorize');
      ghUrl.searchParams.set('client_id', config.githubAppClientId);
      ghUrl.searchParams.set('redirect_uri', `${origin}/oauth/github/callback`);
      ghUrl.searchParams.set('state', stateToken);
      return redirectResponse(config, ghUrl.toString());
    }

    const submittedCode = String(input.owner_code ?? '').trim();
    const codeMatches = timingSafeEqualText(submittedCode, config.oauthOwnerCode)
      || (Boolean(config.serverToken) && timingSafeEqualText(submittedCode, config.serverToken));
    if (!codeMatches) {
      const availableRepos = await fetchAvailableRepos(config);
      return htmlResponse(config, 401, renderApprovalPage({
        actionUrl: `${origin}/oauth/authorize`,
        origin,
        params: input,
        requestedScopes,
        selectedScopes: approvedScopes,
        toolsByScope: TOOLS_BY_SCOPE,
        githubAppConfigured: false,
        accessTtlSeconds: config.accessTtlSeconds,
        availableRepos,
        selectedRepos: selectedRepoSwitches,
        allowedReposValue: String(input.allowed_repos ?? ''),
        errorMessage: 'Invalid approval code. Check OAUTH_OWNER_CODE or SERVER_TOKEN.',
        nonce,
      }), nonce);
    }

    const code = await sealJson(
      {
        sub: 'owner',
        cid: input.client_id,
        red: validatedRedirect,
        ch: input.code_challenge,
        res: input.resource || resource,
        scp: approvedScopes,
        ar: sessionAllowedRepos,
        gh: '',
        exp: Date.now() + AUTH_CODE_TTL_MS,
      },
      secret,
      'oauth-auth-code',
    );
    const callback = new URL(validatedRedirect);
    callback.searchParams.set('code', code);
    if (input.state) callback.searchParams.set('state', input.state);
    return redirectResponse(config, callback.toString());
  }

  if (request.method === 'GET' && url.pathname === '/oauth/github/callback') {
    const secret = oauthMasterSecret(config);
    const ghCode = url.searchParams.get('code');
    const ghState = url.searchParams.get('state');
    if (!config.githubAppConfigured || !secret || !ghCode || !ghState) {
      return jsonResponse(config, 400, { error: 'invalid_request', error_description: 'Missing GitHub callback parameters.' });
    }
    let stateData;
    try {
      stateData = await unsealJson(ghState, secret, 'github-oauth-state');
      if (Date.now() >= stateData.exp) throw new Error('GitHub OAuth state expired.');
    } catch (error) {
      return jsonResponse(config, 400, { error: 'invalid_request', error_description: error.message });
    }

    const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      signal: AbortSignal.timeout(15_000),
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: config.githubAppClientId,
        client_secret: config.githubAppClientSecret,
        code: ghCode,
        redirect_uri: `${origin}/oauth/github/callback`,
      }),
    });
    const tokenJson = await safeJson(tokenRes);
    if (!tokenRes.ok || !tokenJson?.access_token) {
      return jsonResponse(config, 502, {
        error: 'server_error',
        error_description: tokenJson?.error_description ?? 'GitHub OAuth code exchange failed.',
      });
    }

    const userRes = await fetch(`${config.githubApiBase}/user`, {
      signal: AbortSignal.timeout(15_000),
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${tokenJson.access_token}`,
        'User-Agent': 'purr-github-mcp/2.0',
      },
    });
    const userJson = await safeJson(userRes);
    const subject = userJson?.login ? `github:${userJson.login}` : 'github:user';

    const code = await sealJson(
      {
        sub: subject,
        cid: stateData.clientId,
        red: stateData.redirectUri,
        ch: stateData.codeChallenge,
        res: stateData.resource,
        scp: stateData.scopes,
        ar: Array.isArray(stateData.allowedRepos) ? stateData.allowedRepos : [],
        gh: tokenJson.access_token,
        ghr: tokenJson.refresh_token ?? '',
        exp: Date.now() + AUTH_CODE_TTL_MS,
      },
      secret,
      'oauth-auth-code',
    );
    const callback = new URL(stateData.redirectUri);
    callback.searchParams.set('code', code);
    if (stateData.state) callback.searchParams.set('state', stateData.state);
    return redirectResponse(config, callback.toString());
  }

  if (request.method === 'POST' && url.pathname === '/oauth/token') {
    const secret = oauthMasterSecret(config);
    if (!secret) return jsonResponse(config, 503, { error: 'server_error', error_description: 'OAuth is not configured.' });
    const body = await parseFormOrJson(request);
    if (!body || typeof body !== 'object') return jsonResponse(config, 400, { error: 'invalid_request', error_description: 'Malformed request body.' });
    const grantType = body.grant_type;

    if (grantType === 'authorization_code') {
      let record;
      try {
        record = await unsealJson(body.code, secret, 'oauth-auth-code');
      } catch {
        return jsonResponse(config, 400, { error: 'invalid_grant', error_description: 'Authorization code is invalid.' });
      }
      if (Date.now() >= record.exp) {
        return jsonResponse(config, 400, { error: 'invalid_grant', error_description: 'Authorization code expired.' });
      }
      if (body.client_id && body.client_id !== record.cid) {
        return jsonResponse(config, 400, { error: 'invalid_grant', error_description: 'client_id mismatch.' });
      }
      if (body.redirect_uri && body.redirect_uri !== record.red) {
        return jsonResponse(config, 400, { error: 'invalid_grant', error_description: 'redirect_uri mismatch.' });
      }
      if (!body.code_verifier) {
        return jsonResponse(config, 400, { error: 'invalid_grant', error_description: 'code_verifier is required.' });
      }
      const computed = await sha256Base64Url(body.code_verifier);
      if (!timingSafeEqualText(computed, record.ch)) {
        return jsonResponse(config, 400, { error: 'invalid_grant', error_description: 'PKCE verification failed.' });
      }
      const tokens = await issueTokens(config, {
        sub: record.sub,
        clientId: record.cid,
        resource: record.res,
        scopes: record.scp,
        allowedRepos: record.ar,
        githubToken: record.gh,
        githubRefreshToken: record.ghr,
      });
      return jsonResponse(config, 200, tokens);
    }

    if (grantType === 'refresh_token') {
      const raw = String(body.refresh_token ?? '');
      if (!raw.startsWith(REFRESH_TOKEN_PREFIX)) {
        return jsonResponse(config, 400, { error: 'invalid_grant', error_description: 'Refresh token is invalid.' });
      }
      let record;
      try {
        record = await unsealJson(raw.slice(REFRESH_TOKEN_PREFIX.length), secret, 'oauth-refresh-token');
      } catch {
        return jsonResponse(config, 400, { error: 'invalid_grant', error_description: 'Refresh token is invalid.' });
      }
      if (record.typ !== 'refresh' || Date.now() >= record.exp) {
        return jsonResponse(config, 400, { error: 'invalid_grant', error_description: 'Refresh token expired.' });
      }

      let githubToken = record.gh;
      let githubRefreshToken = record.ghr;
      if (githubRefreshToken && config.githubAppConfigured) {
        const refreshRes = await fetch('https://github.com/login/oauth/access_token', {
          method: 'POST',
          signal: AbortSignal.timeout(15_000),
          headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify({
            client_id: config.githubAppClientId,
            client_secret: config.githubAppClientSecret,
            grant_type: 'refresh_token',
            refresh_token: githubRefreshToken,
          }),
        });
        const refreshed = await safeJson(refreshRes);
        if (refreshRes.ok && refreshed?.access_token) {
          githubToken = refreshed.access_token;
          githubRefreshToken = refreshed.refresh_token ?? githubRefreshToken;
        }
      }

      const tokens = await issueTokens(config, {
        sub: record.sub,
        clientId: record.cid,
        resource: record.res,
        scopes: record.scp,
        allowedRepos: record.ar,
        githubToken,
        githubRefreshToken,
      });
      return jsonResponse(config, 200, tokens);
    }

    return jsonResponse(config, 400, { error: 'unsupported_grant_type' });
  }

  if (request.method === 'POST' && url.pathname === '/oauth/revoke') {
    return jsonResponse(config, 200, { revoked: true });
  }

  if (request.method === 'POST' && url.pathname === '/oauth/github/webhooks') {
    if (!config.githubAppWebhookSecret) {
      return jsonResponse(config, 503, { error: 'webhook_not_configured' });
    }
    const payload = await request.text();
    const signature = request.headers.get('x-hub-signature-256') ?? '';
    const valid = await verifyGithubWebhookSignature(payload, signature, config.githubAppWebhookSecret);
    if (!valid) {
      return jsonResponse(config, 401, { error: 'invalid_signature' });
    }
    return jsonResponse(config, 200, { accepted: true, event: request.headers.get('x-github-event') ?? 'unknown' });
  }

  return jsonResponse(config, 404, { error: 'not_found' });
}
