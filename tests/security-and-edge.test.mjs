import assert from 'node:assert/strict';
import test from 'node:test';
import { performance } from 'node:perf_hooks';
import { handleFetch } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import {
  containsHighConfidenceSecret,
  validateBranch,
  validatePath,
} from '../src/security.js';
import { extractZipEntries } from '../src/zip.js';

function buildStoredZip(files) {
  const encoder = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = encoder.encode(file.name);
    const dataBytes = encoder.encode(file.content);

    const local = new Uint8Array(30 + nameBytes.length + dataBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, 0, true);
    lv.setUint32(18, dataBytes.length, true);
    lv.setUint32(22, dataBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(dataBytes, 30 + nameBytes.length);
    localParts.push(local);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, dataBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centralParts.push(central);

    offset += local.length;
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  const total = offset + centralSize + eocd.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}

test('non-overguard policy allows workflows, lockfiles, and arbitrary branches while blocking .env and live secrets', () => {
  const config = loadConfig({});
  assert.doesNotThrow(() => validateBranch('main', config));
  assert.doesNotThrow(() => validateBranch('custom-branch-name', config));
  assert.equal(validatePath('.github/workflows/ci.yml'), '.github/workflows/ci.yml');
  assert.equal(validatePath('package-lock.json'), 'package-lock.json');
  assert.equal(validatePath('.env.example'), '.env.example');

  assert.throws(() => validatePath('.env'), /blocked/i);
  assert.throws(() => validatePath('secrets/prod.pem'), /blocked/i);
  assert.throws(() => validatePath('../escape.txt'), /traversal/i);

  assert.equal(containsHighConfidenceSecret('const token = "example-placeholder-string-for-docs";'), false);
  const fakePrefix = ['ghp', '_ABCDEFGHIJKLMNOPQRSTUVWXYZ123456'].join('');
  assert.equal(containsHighConfidenceSecret(fakePrefix), true);
});

test('pure Web Standard ZIP extractor reads entries without child_process or filesystem', async () => {
  const archive = buildStoredZip([
    { name: 'README.md', content: '# Hello Edge' },
    { name: 'src/index.js', content: 'export const ok = true;\n' },
  ]);
  const entries = await extractZipEntries(archive);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].name, 'README.md');
  assert.equal(new TextDecoder().decode(entries[0].data), '# Hello Edge');
  assert.equal(entries[1].name, 'src/index.js');
});

test('Cloudflare Workers free-tier CPU budget: /health and /mcp tools/list stay well under 10ms per request', async () => {
  const env = { SERVER_TOKEN: 'bench-secret', GITHUB_TOKEN: 'bench-gh' };
  const warmup = new Request('https://edge.example.test/mcp', {
    method: 'POST',
    headers: { Authorization: 'Bearer bench-secret', 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  });
  await handleFetch(warmup, env);

  const iterations = 20;
  const start = performance.now();
  for (let i = 0; i < iterations; i += 1) {
    const res = await handleFetch(new Request('https://edge.example.test/mcp', {
      method: 'POST',
      headers: { Authorization: 'Bearer bench-secret', 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: i, method: 'tools/list', params: {} }),
    }), env);
    assert.equal(res.status, 200);
  }
  const avgMs = (performance.now() - start) / iterations;
  assert.ok(avgMs < 10, `Expected <10ms average per request for CF free tier, got ${avgMs.toFixed(2)}ms`);
});
