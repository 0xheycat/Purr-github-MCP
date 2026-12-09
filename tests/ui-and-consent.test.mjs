import assert from 'node:assert/strict';
import test from 'node:test';
import { handleFetch } from '../src/app.js';
import { sha256Base64Url } from '../src/crypto.js';

const BASE_ENV = {
  SERVER_TOKEN: 'super-secret-server-token-1234567890',
  GITHUB_TOKEN: 'ghp_super_secret_github_token_1234567890',
  OAUTH_OWNER_CODE: 'pin-987654',
};

test('GET / returns macOS Root Status Dashboard for browsers and never leaks secrets', async () => {
  const res = await handleFetch(
    new Request('https://mcp.example.com/', {
      headers: { Accept: 'text/html,application/xhtml+xml' },
    }),
    BASE_ENV,
  );
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /text\/html/);
  assert.match(res.headers.get('content-security-policy') ?? '', /default-src 'none'/);
  const html = await res.text();
  assert.match(html, /Purr GitHub MCP/);
  assert.match(html, /https:\/\/mcp\.example\.com\/mcp/);
  assert.match(html, /https:\/\/mcp\.example\.com\/oauth\/github\/callback/);
  assert.match(html, /Active/);
  assert.doesNotMatch(html, /super-secret-server-token-1234567890/);
  assert.doesNotMatch(html, /ghp_super_secret_github_token_1234567890/);
  assert.doesNotMatch(html, /pin-987654/);
});

test('GET / returns JSON for non-browser API clients', async () => {
  const res = await handleFetch(
    new Request('https://mcp.example.com/', {
      headers: { Accept: 'application/json' },
    }),
    BASE_ENV,
  );
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /application\/json/);
  const data = await res.json();
  assert.equal(data.name, 'purr-github-mcp');
  assert.equal(data.tools, 40);
});

test('OAuth Consent UI supports Cancel (access_denied) and granular scope + repo approval', async () => {
  const verifier = 'a'.repeat(48);
  const challenge = await sha256Base64Url(verifier);
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: 'chatgpt-web',
    redirect_uri: 'https://chat.openai.com/aip/callback',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    scope: 'github.admin',
    state: 'xyz-state',
  });

  // 1. GET renders Cloudflare-style consent UI with 4 scope checkboxes
  const getRes = await handleFetch(new Request(`https://mcp.example.com/oauth/authorize?${query}`), BASE_ENV);
  assert.equal(getRes.status, 200);
  const html = await getRes.text();
  assert.match(html, /Permissions/);
  assert.match(html, /value="github\.read"/);
  assert.match(html, /value="github\.admin"/);
  assert.match(html, /name="allowed_repos"/);

  // 2. POST decision=deny redirects with access_denied
  const denyForm = new URLSearchParams(query);
  denyForm.set('decision', 'deny');
  const denyRes = await handleFetch(
    new Request('https://mcp.example.com/oauth/authorize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: denyForm.toString(),
    }),
    BASE_ENV,
  );
  assert.equal(denyRes.status, 302);
  const denyLoc = new URL(denyRes.headers.get('location'));
  assert.equal(denyLoc.searchParams.get('error'), 'access_denied');
  assert.equal(denyLoc.searchParams.get('state'), 'xyz-state');

  // 3. POST approve with only github.read + github.write (no github.admin) + repo restriction
  const approveForm = new URLSearchParams(query);
  approveForm.set('decision', 'approve');
  approveForm.set('owner_code', BASE_ENV.OAUTH_OWNER_CODE);
  approveForm.append('approved_scopes', 'github.read');
  approveForm.append('approved_scopes', 'github.write');
  approveForm.set('allowed_repos', '0xheycat/Purr-github-MCP');
  const approveRes = await handleFetch(
    new Request('https://mcp.example.com/oauth/authorize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: approveForm.toString(),
    }),
    BASE_ENV,
  );
  assert.equal(approveRes.status, 302);
  const code = new URL(approveRes.headers.get('location')).searchParams.get('code');
  assert.ok(code);

  // 4. Exchange code for token
  const tokenRes = await handleFetch(
    new Request('https://mcp.example.com/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        client_id: 'chatgpt-web',
        redirect_uri: 'https://chat.openai.com/aip/callback',
        code_verifier: verifier,
      }).toString(),
    }),
    BASE_ENV,
  );
  assert.equal(tokenRes.status, 200);
  const tokens = await tokenRes.json();
  assert.equal(tokens.scope, 'github.read github.write');

  // 5. Calling admin tool (merge_pull_request) is rejected with Insufficient scope
  const adminCall = await handleFetch(
    new Request('https://mcp.example.com/mcp', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokens.access_token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'merge_pull_request', arguments: { owner: '0xheycat', repo: 'Purr-github-MCP', pull_number: 1 } },
      }),
    }),
    BASE_ENV,
  );
  const adminJson = await adminCall.json();
  assert.match(adminJson.error.message, /Insufficient scope/);

  // 6. Calling read tool on a disallowed repo is blocked by session allowed_repos
  const repoCall = await handleFetch(
    new Request('https://mcp.example.com/mcp', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokens.access_token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'get_repository', arguments: { repo: 'other/secret-repo' } },
      }),
    }),
    BASE_ENV,
  );
  const repoJson = await repoCall.json();
  assert.match(repoJson.error.message, /not allowed|ALLOWED_REPOS/i);
});

test('GitHub App mode renders Consent UI first without owner_code and redirects to GitHub on POST', async () => {
  const ghEnv = {
    GITHUB_APP_CLIENT_ID: 'Iv1.testclientid',
    GITHUB_APP_CLIENT_SECRET: 'super-secret-gh-app-secret',
  };
  const verifier = 'b'.repeat(48);
  const challenge = await sha256Base64Url(verifier);
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: 'claude-web',
    redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    scope: 'github.write',
  });

  const getRes = await handleFetch(new Request(`https://mcp.example.com/oauth/authorize?${query}`), ghEnv);
  assert.equal(getRes.status, 200);
  const html = await getRes.text();
  assert.match(html, /Continue with GitHub/);
  assert.doesNotMatch(html, /name="owner_code"/);

  const postForm = new URLSearchParams(query);
  postForm.set('decision', 'approve');
  postForm.append('approved_scopes', 'github.read');
  const postRes = await handleFetch(
    new Request('https://mcp.example.com/oauth/authorize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: postForm.toString(),
    }),
    ghEnv,
  );
  assert.equal(postRes.status, 302);
  const loc = new URL(postRes.headers.get('location'));
  assert.equal(loc.origin, 'https://github.com');
  assert.equal(loc.pathname, '/login/oauth/authorize');
  assert.equal(loc.searchParams.get('client_id'), 'Iv1.testclientid');
});
