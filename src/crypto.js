const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: false });
const webCrypto = globalThis.crypto ?? (await import('node:' + 'crypto')).webcrypto;

export function bytesToBase64(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function base64ToBytes(base64) {
  const normalized = String(base64).replace(/\s+/g, '');
  const binary = atob(normalized);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function bytesToBase64Url(bytes) {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlToBytes(input) {
  const padded = String(input).replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return base64ToBytes(padded + '='.repeat(padLen));
}

export function utf8ToBase64(text) {
  return bytesToBase64(encoder.encode(String(text)));
}

export function base64ToUtf8(base64) {
  return decoder.decode(base64ToBytes(base64));
}

export function bytesToHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function randomUuid() {
  return webCrypto.randomUUID();
}

export function randomToken(byteLength = 24) {
  const bytes = new Uint8Array(byteLength);
  webCrypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

export function timingSafeEqualText(left, right) {
  const a = encoder.encode(String(left ?? ''));
  const b = encoder.encode(String(right ?? ''));
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export async function sha256Base64Url(text) {
  const digest = await webCrypto.subtle.digest('SHA-256', encoder.encode(String(text)));
  return bytesToBase64Url(new Uint8Array(digest));
}

async function deriveAesKey(secret, purpose) {
  const material = await webCrypto.subtle.digest(
    'SHA-256',
    encoder.encode(`purr-github-mcp:v2:${purpose}\0${secret}`),
  );
  return webCrypto.subtle.importKey('raw', material, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function sealJson(payload, secret, purpose) {
  if (!secret) throw new Error('OAuth secret is required for token sealing.');
  const key = await deriveAesKey(secret, purpose);
  const iv = new Uint8Array(12);
  webCrypto.getRandomValues(iv);
  const aad = encoder.encode(purpose);
  const plaintext = encoder.encode(JSON.stringify(payload));
  const encrypted = await webCrypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, plaintext);
  const combined = new Uint8Array(iv.length + encrypted.byteLength);
  combined.set(iv, 0);
  combined.set(new Uint8Array(encrypted), iv.length);
  return bytesToBase64Url(combined);
}

export async function unsealJson(token, secret, purpose) {
  if (!secret || typeof token !== 'string' || token.length < 24) {
    throw new Error('Malformed encrypted token.');
  }
  const combined = base64UrlToBytes(token);
  if (combined.length < 29) throw new Error('Encrypted token is truncated.');
  const iv = combined.subarray(0, 12);
  const ciphertext = combined.subarray(12);
  const key = await deriveAesKey(secret, purpose);
  const aad = encoder.encode(purpose);
  const decrypted = await webCrypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, ciphertext);
  return JSON.parse(decoder.decode(new Uint8Array(decrypted)));
}

export async function verifyGithubWebhookSignature(payload, signatureHeader, secret) {
  if (!secret || !signatureHeader || !signatureHeader.startsWith('sha256=')) {
    return false;
  }
  const key = await webCrypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sigBuffer = await webCrypto.subtle.sign('HMAC', key, encoder.encode(payload));
  const expected = `sha256=${bytesToHex(new Uint8Array(sigBuffer))}`;
  return timingSafeEqualText(signatureHeader, expected);
}
