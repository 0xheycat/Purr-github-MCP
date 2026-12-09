import { loadConfig, resolveOrigin } from './config.js';
import { randomToken, randomUuid, timingSafeEqualText } from './crypto.js';
import {
  decorateGithubInitialize,
  decorateGithubToolResult,
  listGithubMcpAppResources,
  readGithubMcpAppResource,
} from './mcp-app.js';
import {
  handleOAuthRequest,
  htmlResponse,
  isOAuthPath,
  jsonResponse,
  oauthHeaders,
  verifyOAuthAccessToken,
  wwwAuthenticateHeader,
} from './oauth.js';
import {
  ALL_TOOLS,
  requiredScopeForTool,
  scopeAllows,
  TOOL_MAP,
  toolDefinitionsForScopes,
  TOOLS_BY_SCOPE,
} from './tools/index.js';
import { renderRootDashboard } from './ui.js';

export const VERSION = '2.0.0';
const MCP_PROTOCOL_VERSION = '2024-11-05';

function jsonRpcResult(id, result) {
  return { jsonrpc: '2.0', id: id ?? null, result };
}

function jsonRpcError(id, code, message, data) {
  return {
    jsonrpc: '2.0',
    id: id ?? null,
    error: { code, message, ...(data ? { data } : {}) },
  };
}

function parseBearer(request) {
  const header = request.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return match ? match[1].trim() : '';
}

function mergeAllowedRepos(configAllowed, sessionAllowed) {
  if (!Array.isArray(sessionAllowed) || sessionAllowed.length === 0) return configAllowed;
  if (!Array.isArray(configAllowed) || configAllowed.length === 0) return sessionAllowed;
  const base = new Set(configAllowed.map((r) => r.toLowerCase()));
  return sessionAllowed.filter((r) => base.has(r.toLowerCase()));
}

async function authenticateRequest(request, config, origin) {
  const bearer = parseBearer(request);
  if (!bearer) {
    return {
      ok: false,
      status: 401,
      error: 'Missing Authorization header. Use Bearer token or OAuth 2.1.',
      headers: { 'WWW-Authenticate': wwwAuthenticateHeader(origin) },
    };
  }

  const oauthSession = await verifyOAuthAccessToken(bearer, config);
  if (oauthSession) {
    return { ok: true, ...oauthSession };
  }

  if (config.serverToken) {
    if (timingSafeEqualText(bearer, config.serverToken)) {
      if (!config.githubToken) {
        return {
          ok: false,
          status: 500,
          error: 'SERVER_TOKEN is set, but GITHUB_TOKEN is missing.',
          headers: {},
        };
      }
      return {
        ok: true,
        githubToken: config.githubToken,
        caller: 'server_token',
        subject: 'owner',
        scopes: ['github.admin'],
        allowedRepos: [],
      };
    }
    return {
      ok: false,
      status: 401,
      error: 'Invalid or expired Bearer token.',
      headers: { 'WWW-Authenticate': wwwAuthenticateHeader(origin) },
    };
  }

  return {
    ok: true,
    githubToken: bearer,
    caller: 'passthrough',
    subject: 'passthrough',
    scopes: ['github.admin'],
    allowedRepos: [],
  };
}

async function handleRpcMessage(msg, ctx) {
  if (Array.isArray(msg)) {
    const responses = [];
    for (const item of msg) {
      const res = await handleRpcMessage(item, ctx);
      if (res) responses.push(res);
    }
    return responses;
  }

  const id = msg?.id;
  const method = msg?.method;

  try {
    if (!method) {
      return jsonRpcError(id, -32600, 'Invalid JSON-RPC request. Missing method.');
    }

    if (method === 'initialize') {
      return jsonRpcResult(id, decorateGithubInitialize({
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: 'purr-github-mcp', version: VERSION },
      }));
    }

    if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
      return null;
    }

    if (method === 'ping') {
      return jsonRpcResult(id, {});
    }

    if (method === 'resources/list') {
      return jsonRpcResult(id, { resources: listGithubMcpAppResources() });
    }

    if (method === 'resources/read') {
      const uri = msg?.params?.uri ?? '';
      const resource = readGithubMcpAppResource(uri, ctx.origin);
      if (!resource) return jsonRpcError(id, -32002, `Resource not found: ${uri}`);
      return jsonRpcResult(id, resource);
    }

    if (method === 'tools/list') {
      return jsonRpcResult(id, { tools: toolDefinitionsForScopes(ctx.scopes) });
    }

    if (method === 'tools/call') {
      const toolName = msg?.params?.name;
      const args = msg?.params?.arguments ?? {};
      const tool = TOOL_MAP.get(toolName);
      if (!tool) return jsonRpcError(id, -32602, `Unknown tool: ${toolName}`);
      const required = requiredScopeForTool(tool);
      if (!scopeAllows(ctx.scopes, required)) {
        return jsonRpcError(id, -32001, `Insufficient scope for "${toolName}". Requires "${required}".`);
      }
      const result = await tool.handler(args, ctx);
      return jsonRpcResult(id, decorateGithubToolResult(toolName, result));
    }

    return jsonRpcError(id, -32601, `Method not found: ${method}`);
  } catch (error) {
    return jsonRpcError(id, -32000, error?.message ?? String(error));
  }
}

export async function handleFetch(request, envSource = globalThis.process?.env ?? {}) {
  const config = loadConfig(envSource);
  const url = new URL(request.url);
  const origin = resolveOrigin(request, config);

  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: oauthHeaders(config, 'text/plain; charset=utf-8'),
    });
  }

  if (url.pathname === '/' && request.method === 'GET') {
    const accept = request.headers.get('accept') ?? '';
    if (accept.includes('text/html')) {
      const nonce = randomToken(16);
      return htmlResponse(config, 200, renderRootDashboard({
        origin,
        version: VERSION,
        config,
        toolsByScope: TOOLS_BY_SCOPE,
        totalTools: ALL_TOOLS.length,
        nonce,
      }), nonce);
    }
    return jsonResponse(config, 200, {
      name: 'purr-github-mcp',
      version: VERSION,
      runtime: 'edge-compatible',
      tools: ALL_TOOLS.length,
      auth: {
        oauth_discovery: `${origin}/.well-known/oauth-protected-resource`,
        github_app_login: config.githubAppConfigured,
        owner_bearer: Boolean(config.serverToken && config.githubToken),
        passthrough_pat: !config.serverToken,
      },
      endpoints: {
        health: 'GET /health',
        mcp: 'POST /mcp',
        sse: 'GET /mcp',
        oauth_authorize: 'GET /oauth/authorize',
        oauth_token: 'POST /oauth/token',
      },
    });
  }

  if (url.pathname === '/health' && request.method === 'GET') {
    return jsonResponse(config, 200, {
      status: 'ok',
      name: 'purr-github-mcp',
      version: VERSION,
      tools: ALL_TOOLS.length,
      oauth_ready: Boolean(config.serverToken || config.githubAppConfigured),
    });
  }

  if (isOAuthPath(url.pathname)) {
    return handleOAuthRequest(request, url, config);
  }

  if (url.pathname !== '/mcp') {
    return jsonResponse(config, 404, {
      error: 'not_found',
      available_endpoints: ['/', '/health', '/mcp', '/.well-known/oauth-protected-resource'],
    });
  }

  if (request.method === 'DELETE') {
    return jsonResponse(config, 200, { status: 'closed' });
  }

  if (request.method === 'GET') {
    const auth = await authenticateRequest(request, config, origin);
    if (!auth.ok) {
      return jsonResponse(config, auth.status, { error: auth.error }, auth.headers);
    }
    const sessionId = randomUuid();
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(`event: endpoint\ndata: /mcp?sessionId=${sessionId}\n\n`));
        controller.close();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: oauthHeaders(config, 'text/event-stream; charset=utf-8', {
        'Mcp-Session-Id': sessionId,
      }),
    });
  }

  if (request.method !== 'POST') {
    return jsonResponse(config, 405, { error: 'method_not_allowed' });
  }

  const auth = await authenticateRequest(request, config, origin);
  if (!auth.ok) {
    return jsonResponse(config, auth.status, { error: auth.error }, auth.headers);
  }

  const rawBody = await request.text();
  if (rawBody.length > config.requestBodyLimit) {
    return jsonResponse(config, 413, { error: `Request body exceeds ${config.requestBodyLimit} bytes.` });
  }

  let body;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return jsonResponse(config, 400, { error: 'Invalid JSON body.' });
  }

  const effectiveAllowedRepos = mergeAllowedRepos(config.allowedRepos, auth.allowedRepos);
  const effectiveConfig = effectiveAllowedRepos === config.allowedRepos
    ? config
    : Object.freeze({ ...config, allowedRepos: effectiveAllowedRepos });

  const ctx = {
    githubToken: auth.githubToken,
    caller: auth.caller,
    subject: auth.subject,
    scopes: auth.scopes,
    origin,
    config: effectiveConfig,
  };

  const rpcResponse = await handleRpcMessage(body, ctx);
  const sessionId = url.searchParams.get('sessionId') || request.headers.get('mcp-session-id');
  const extraHeaders = sessionId ? { 'Mcp-Session-Id': sessionId } : {};

  if (rpcResponse === null) {
    return jsonResponse(config, 202, { status: 'accepted' }, extraHeaders);
  }

  return jsonResponse(config, 200, rpcResponse, extraHeaders);
}
