import assert from 'node:assert/strict';
import test from 'node:test';
import { handleFetch } from '../src/app.js';
import { webcrypto } from 'node:crypto';
import { bytesToHex, randomToken, sha256Base64Url } from '../src/crypto.js';

const BASE = 'https://mcp.example.test';
const ENV = {
  SERVER_TOKEN: 'master-secret-key-for-tests-1234',
  GITHUB_TOKEN: 'test-owner-github-credential',
  OAUTH_OWNER_CODE: 'pin-9876',
  GITHUB_APP_WEBHOOK_SECRET: 'webhook-signing-secret',
};

test('unauthenticated /mcp returns 401 with RFC 9728 WWW-Authenticate resource_metadata', async () => {
  const res = await handleFetch(new Request(`${BASE}/mcp`, { method: 'POST', body: '{}' }), ENV);
  assert.equal(res.status, 401);
  const wwwAuth = res.headers.get('www-authenticate') ?? '';
  assert.ok(wwwAuth.includes('resource_metadata="https://mcp.example.test/.well-known/oauth-protected-resource"'));
});

test('OAuth 2.1 discovery, DCR, PKCE S256, token exchange, scope enforcement, and refresh rotation', async () => {
  const prmRes = await handleFetch(new Request(`${BASE}/.well-known/oauth-protected-resource`), ENV);
  assert.equal(prmRes.status, 200);
  const prm = await prmRes.json();
  assert.equal(prm.resource, `${BASE}/mcp`);
  assert.deepEqual(prm.authorization_servers, [BASE]);

  const asRes = await handleFetch(new Request(`${BASE}/.well-known/oauth-authorization-server`), ENV);
  assert.equal(asRes.status, 200);
  const asMeta = await asRes.json();
  assert.equal(asMeta.authorization_endpoint, `${BASE}/oauth/authorize`);
  assert.equal(asMeta.token_endpoint, `${BASE}/oauth/token`);
  assert.deepEqual(asMeta.code_challenge_methods_supported, ['S256']);

  const regRes = await handleFetch(new Request(`${BASE}/oauth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Claude Web',
      redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
    }),
  }), ENV);
  assert.equal(regRes.status, 201);
  const registered = await regRes.json();
  assert.ok(registered.client_id.startsWith('purr_'));

  const verifier = randomToken(32);
  const challenge = await sha256Base64Url(verifier);
  const redirectUri = 'https://claude.ai/api/mcp/auth_callback';

  const formBody = new URLSearchParams({
    response_type: 'code',
    client_id: registered.client_id,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    scope: 'github.read',
    state: 'xyz-state',
    owner_code: 'pin-9876',
  });
  const authRes = await handleFetch(new Request(`${BASE}/oauth/authorize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: formBody.toString(),
  }), ENV);
  assert.equal(authRes.status, 302);
  const location = new URL(authRes.headers.get('location'));
  assert.equal(location.searchParams.get('state'), 'xyz-state');
  const code = location.searchParams.get('code');
  assert.ok(code && code.length > 20);

  const badVerifierRes = await handleFetch(new Request(`${BASE}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: registered.client_id,
      redirect_uri: redirectUri,
      code,
      code_verifier: 'wrong-verifier-value',
    }).toString(),
  }), ENV);
  assert.equal(badVerifierRes.status, 400);

  const tokenRes = await handleFetch(new Request(`${BASE}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: registered.client_id,
      redirect_uri: redirectUri,
      code,
      code_verifier: verifier,
    }).toString(),
  }), ENV);
  assert.equal(tokenRes.status, 200);
  const tokens = await tokenRes.json();
  assert.ok(tokens.access_token.startsWith('purr_at_'));
  assert.ok(tokens.refresh_token.startsWith('purr_rt_'));
  assert.equal(tokens.scope, 'github.read');

  const listRes = await handleFetch(new Request(`${BASE}/mcp`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${tokens.access_token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  }), ENV);
  const listJson = await listRes.json();
  assert.ok(listJson.result.tools.length < 40);
  assert.ok(listJson.result.tools.every((tool) => tool.annotations?.readOnlyHint === true));

  const forbiddenRes = await handleFetch(new Request(`${BASE}/mcp`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${tokens.access_token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'delete_file', arguments: {} },
    }),
  }), ENV);
  const forbiddenJson = await forbiddenRes.json();
  assert.equal(forbiddenJson.error.code, -32001);

  const refreshRes = await handleFetch(new Request(`${BASE}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
    }).toString(),
  }), ENV);
  assert.equal(refreshRes.status, 200);
  const rotated = await refreshRes.json();
  assert.ok(rotated.access_token.startsWith('purr_at_'));
  assert.notEqual(rotated.access_token, tokens.access_token);
});

test('passthrough mode works with zero env variables', async () => {
  const res = await handleFetch(new Request(`${BASE}/mcp`, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer any-caller-pat',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: {} }),
  }), {});
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.deepEqual(json.result, {});
});

test('GitHub webhook verifies HMAC-SHA256 signature via Web Crypto', async () => {
  const payload = JSON.stringify({ action: 'revoked', sender: { id: 42 } });
  const key = await webcrypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(ENV.GITHUB_APP_WEBHOOK_SECRET),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = `sha256=${bytesToHex(new Uint8Array(await webcrypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload))))}`;

  const okRes = await handleFetch(new Request(`${BASE}/oauth/github/webhooks`, {
    method: 'POST',
    headers: { 'X-Hub-Signature-256': sig, 'X-GitHub-Event': 'github_app_authorization' },
    body: payload,
  }), ENV);
  assert.equal(okRes.status, 200);

  const badRes = await handleFetch(new Request(`${BASE}/oauth/github/webhooks`, {
    method: 'POST',
    headers: { 'X-Hub-Signature-256': 'sha256=deadbeef', 'X-GitHub-Event': 'github_app_authorization' },
    body: payload,
  }), ENV);
  assert.equal(badRes.status, 401);
});
