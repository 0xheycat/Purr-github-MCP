import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { handleFetch, VERSION } from './app.js';
import { loadConfig } from './config.js';
import { ALL_TOOLS } from './tools/index.js';

function logEvent(event, fields = {}) {
  process.stderr.write(`${JSON.stringify({ ts: new Date().toISOString(), service: 'purr-github-mcp', event, ...fields })}\n`);
}

function toWebRequest(req, config) {
  const proto = String(req.headers['x-forwarded-proto'] ?? 'http').split(',')[0].trim() || 'http';
  const host = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? `localhost:${config.port}`).split(',')[0].trim();
  const url = `${proto}://${host}${req.url ?? '/'}`;
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item);
    } else if (value !== undefined) {
      headers.set(key, String(value));
    }
  }
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
  return new Request(url, {
    method: req.method,
    headers,
    ...(hasBody ? { body: Readable.toWeb(req), duplex: 'half' } : {}),
  });
}

async function writeWebResponse(webRes, res) {
  const headers = {};
  webRes.headers.forEach((value, key) => {
    headers[key] = value;
  });
  res.writeHead(webRes.status, headers);
  if (!webRes.body) {
    res.end();
    return;
  }
  const buffer = Buffer.from(await webRes.arrayBuffer());
  res.end(buffer);
}

export function createNodeServer(envSource = process.env) {
  const config = loadConfig(envSource);
  return createServer((req, res) => {
    const webRequest = toWebRequest(req, config);
    handleFetch(webRequest, envSource)
      .then((webResponse) => writeWebResponse(webResponse, res))
      .catch((error) => {
        logEvent('request_error', { message: error?.message ?? String(error) });
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'internal_error', message: error?.message ?? 'Unexpected server error.' }));
      });
  });
}

const isMain = process.argv[1] && new URL(import.meta.url).pathname === process.argv[1];
if (isMain) {
  const config = loadConfig(process.env);
  const server = createNodeServer(process.env);
  server.listen(config.port, config.host, () => {
    logEvent('server_started', {
      version: VERSION,
      host: config.host,
      port: config.port,
      tools: ALL_TOOLS.length,
      oauth_ready: Boolean(config.serverToken || config.githubAppConfigured),
      github_app: config.githubAppConfigured,
    });
  });

  const shutdown = (signal) => {
    logEvent('server_stopping', { signal });
    server.close(() => process.exit(0));
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}
