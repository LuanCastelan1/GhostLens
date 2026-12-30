'use strict';
/**
 * GhostLens media storage — Cloudflare R2 (S3-compatible), zero dependencies.
 *
 * Why R2: private bucket, signed URLs, free egress. Metadata stays in
 * Supabase (ghost_media_history); only the bytes live in R2.
 *
 * Env (server only, never in client code/chat):
 *   R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY,
 *   R2_BUCKET (default ghostlens-media), R2_ENDPOINT (optional override)
 *
 * Object layout: users/<userId>/<yyyy>/<mm>/<sha256>.<ext>
 * Content-addressed keys make retries/dedup free: same bytes, same key.
 */
const crypto = require('crypto');

const MAX_BYTES = { image: 25 * 1024 * 1024, video: 250 * 1024 * 1024, audio: 50 * 1024 * 1024 };
const MIME_EXT = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
  'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov',
  'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/ogg': 'ogg'
};

function config(env = process.env) {
  const accountId = env.R2_ACCOUNT_ID || '';
  return {
    accountId,
    accessKeyId: env.R2_ACCESS_KEY_ID || '',
    secretAccessKey: env.R2_SECRET_ACCESS_KEY || '',
    bucket: env.R2_BUCKET || 'ghostlens-media',
    endpoint: (env.R2_ENDPOINT || (accountId ? `https://${accountId}.r2.cloudflarestorage.com` : '')).replace(/\/$/, ''),
    region: 'auto'
  };
}
function isConfigured(env) {
  const c = config(env);
  return Boolean(c.endpoint && c.accessKeyId && c.secretAccessKey && c.bucket);
}

const sha256hex = (data) => crypto.createHash('sha256').update(data).digest('hex');
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();

function sanitizeSegment(s) {
  return String(s || '').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'unknown';
}

function objectKey({ userId, sha256, ext, date = new Date() }) {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `users/${sanitizeSegment(userId)}/${y}/${m}/${sha256}.${sanitizeSegment(ext)}`;
}

/** AWS Signature V4 for R2. Returns { url, headers } for a presigned request. */
function presign({ method = 'GET', key, expiresSeconds = 900, contentType = null, now = new Date(), env }) {
  const c = config(env);
  if (!isConfigured(env)) throw new Error('media_storage_not_configured');
  const host = new URL(c.endpoint).host;
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const scope = `${dateStamp}/${c.region}/s3/aws4_request`;
  const canonicalUri = `/${c.bucket}/${key.split('/').map(encodeURIComponent).join('/')}`;
  const params = new URLSearchParams({
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${c.accessKeyId}/${scope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(Math.min(Math.max(expiresSeconds, 60), 7 * 24 * 3600)),
    'X-Amz-SignedHeaders': 'host'
  });
  const canonicalRequest = [method, canonicalUri, params.toString(), `host:${host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256hex(canonicalRequest)].join('\n');
  const kSigning = hmac(hmac(hmac(hmac(`AWS4${c.secretAccessKey}`, dateStamp), c.region), 's3'), 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');
  params.set('X-Amz-Signature', signature);
  const headers = contentType ? { 'Content-Type': contentType } : {};
  return { url: `${c.endpoint}${canonicalUri}?${params.toString()}`, headers, expiresAt: new Date(now.getTime() + expiresSeconds * 1000).toISOString() };
}

const signedGetUrl = (key, expiresSeconds = 900, env) => presign({ method: 'GET', key, expiresSeconds, env }).url;

async function putObject({ key, bytes, contentType, env, fetchImpl = fetch }) {
  const { url, headers } = presign({ method: 'PUT', key, expiresSeconds: 900, contentType, env });
  const res = await fetchImpl(url, { method: 'PUT', headers, body: bytes });
  if (!res.ok) throw new Error(`r2_put_failed_${res.status}`);
  return { key, bytes: bytes.length };
}

async function deleteObject({ key, env, fetchImpl = fetch }) {
  const { url } = presign({ method: 'DELETE', key, expiresSeconds: 300, env });
  const res = await fetchImpl(url, { method: 'DELETE' });
  if (!res.ok && res.status !== 404) throw new Error(`r2_delete_failed_${res.status}`);
  return { key, deleted: true };
}

function sniffMime(bytes, declared) {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
  if (bytes.length >= 8 && bytes.toString('hex', 0, 8) === '89504e470d0a1a0a') return 'image/png';
  if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (bytes.length >= 12 && bytes.toString('ascii', 4, 8) === 'ftyp') return 'video/mp4';
  if (bytes.length >= 4 && bytes.toString('hex', 0, 4) === '1a45dfa3') return 'video/webm';
  if (bytes.length >= 3 && bytes.toString('ascii', 0, 3) === 'ID3') return 'audio/mpeg';
  const clean = String(declared || '').split(';')[0].trim().toLowerCase();
  return MIME_EXT[clean] ? clean : null;
}

/**
 * Copy a provider result URL into our bucket. This is the core fix:
 * provider URLs expire; our copy does not.
 * SSRF guard: https only, no credentials, size cap, real media sniffing.
 */
async function archiveBytes({ userId, bytes, declaredMime, mediaType = 'image', env, fetchImpl = fetch }) {
  const cap = MAX_BYTES[mediaType] || MAX_BYTES.image;
  if (!bytes || !bytes.length || bytes.length > cap) throw new Error('media_too_large');
  const mime = sniffMime(bytes, null);
  if (!mime || (declaredMime && mime !== declaredMime)) throw new Error('unsupported_media_type');
  const sha256 = sha256hex(bytes);
  const key = objectKey({ userId, sha256, ext: MIME_EXT[mime] });
  await putObject({ key, bytes, contentType: mime, env, fetchImpl });
  return {
    storage_provider: 'r2', bucket: config(env).bucket, object_key: key,
    sha256, bytes: bytes.length, mime_type: mime,
    media_type: mime.startsWith('video/') ? 'video' : mime.startsWith('audio/') ? 'audio' : 'image'
  };
}

async function archiveRemoteMedia({ userId, sourceUrl, mediaType = 'image', env, fetchImpl = fetch }) {
  let parsed;
  try { parsed = new URL(sourceUrl); } catch { throw new Error('invalid_media_url'); }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new Error('invalid_media_url');
  const cap = MAX_BYTES[mediaType] || MAX_BYTES.image;
  const res = await fetchImpl(parsed.toString(), { signal: AbortSignal.timeout(60000), redirect: 'follow' });
  if (!res.ok) throw new Error(`source_fetch_failed_${res.status}`);
  const declared = Number(res.headers.get('content-length') || 0);
  if (declared > cap) throw new Error('media_too_large');
  const bytes = Buffer.from(await res.arrayBuffer());
  if (!bytes.length || bytes.length > cap) throw new Error('media_too_large');
  const mime = sniffMime(bytes, res.headers.get('content-type'));
  if (!mime) throw new Error('unsupported_media_type');
  const sha256 = sha256hex(bytes);
  const key = objectKey({ userId, sha256, ext: MIME_EXT[mime] });
  await putObject({ key, bytes, contentType: mime, env, fetchImpl });
  return {
    storage_provider: 'r2', bucket: config(env).bucket, object_key: key,
    sha256, bytes: bytes.length, mime_type: mime,
    media_type: mime.startsWith('video/') ? 'video' : mime.startsWith('audio/') ? 'audio' : 'image'
  };
}

/** Extract every result URL from a creator_status payload (all engine shapes). */
function extractResultUrls(payload = {}) {
  const urls = [];
  const push = (u, type) => { if (typeof u === 'string' && /^https:\/\//i.test(u)) urls.push({ url: u, type }); };
  push(payload.video_url, 'video');
  push(payload.image_url, 'image');
  if (Array.isArray(payload.media_urls)) payload.media_urls.forEach((u) => push(u, payload.media_type || 'image'));
  if (Array.isArray(payload.outputs)) payload.outputs.forEach((o) => push(typeof o === 'string' ? o : o && o.url, payload.media_type || 'image'));
  push(payload.url, payload.media_type || 'image');
  const seen = new Set();
  return urls.filter(({ url }) => !seen.has(url) && seen.add(url));
}

module.exports = {
  config, isConfigured, objectKey, presign, signedGetUrl, putObject, deleteObject,
  sniffMime, archiveBytes, archiveRemoteMedia, extractResultUrls, sha256hex, MAX_BYTES
};
