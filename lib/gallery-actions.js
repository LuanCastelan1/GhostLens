'use strict';
/**
 * Gallery actions to wire into api/wavespeed_proxy.js (same auth as today).
 * Inject supabaseRest + user; storage bytes in R2, metadata in Supabase.
 *
 * New actions:
 *   media_gallery_list    { persona_id?, media_type?, favorite?, cursor?, limit? }
 *   media_gallery_delete  { id }                 (soft delete + R2 delete)
 *   media_gallery_favorite{ id, favorite }
 *   media_history_save    (existing) now archives bytes to R2 before insert
 *   media_history_clear   (existing) now also deletes R2 objects
 *
 * Quotas (bytes per client): Starter 5 GB, Pro 20 GB, Enterprise 50 GB.
 * Over quota: generation still works, archiving pauses with a clear notice —
 * never lose a paid generation silently.
 */
const storage = require('./ghost-media-storage');

const QUOTA_BYTES = { starter: 5e9, pro: 20e9, enterprise: 50e9, admin: Infinity };

async function usageBytes(supabaseRest, userId) {
  const rows = await supabaseRest(
    `ghost_media_history?user_id=eq.${encodeURIComponent(userId)}&select=bytes`
  ).catch(() => []);
  return (Array.isArray(rows) ? rows : []).reduce((sum, r) => sum + (Number(r.bytes) || 0), 0);
}

/** Archive one provider URL + upsert metadata. Idempotent by sha256. */
async function archiveAndSave(args) {
  const { supabaseRest, user, sourceUrl, mediaType, meta = {}, plan = 'starter', env } = args;
  return archiveAndSaveInternal({ supabaseRest, user, sourceUrl, mediaType, meta, plan, env });
}

async function archiveBytesAndSave({ supabaseRest, user, bytes, declaredMime, mediaType = 'image', meta = {}, plan = 'starter', env }) {
  return archiveAndSaveInternal({ supabaseRest, user, bytes, declaredMime, mediaType, meta, plan, env });
}

async function archiveAndSaveInternal({ supabaseRest, user, sourceUrl, bytes, declaredMime, mediaType, meta = {}, plan = 'starter', env }) {
  if (!storage.isConfigured(env)) {
    // Fallback = today's behaviour (URL only), flagged so UI can warn it may expire.
    return { archived: false, reason: 'storage_not_configured', media_url: sourceUrl || null };
  }
  const used = await usageBytes(supabaseRest, user.id);
  if (used >= (QUOTA_BYTES[plan] ?? QUOTA_BYTES.starter)) {
    return { archived: false, reason: 'quota_exceeded', media_url: sourceUrl || null, bytes_used: used };
  }
  const archived = bytes
    ? await storage.archiveBytes({ userId: user.id, bytes, declaredMime, mediaType, env })
    : await storage.archiveRemoteMedia({ userId: user.id, sourceUrl, mediaType, env });
  const doc = {
    user_id: user.id,
    persona_id: meta.persona_id ? String(meta.persona_id).slice(0, 120) : null,
    persona_name: meta.persona_name ? String(meta.persona_name).slice(0, 120) : null,
    media_url: sourceUrl || `r2://${archived.object_key}`, // gallery serves signed R2 URL
    media_type: archived.media_type,
    model: meta.model ? String(meta.model).slice(0, 120) : null,
    prompt: meta.prompt ? String(meta.prompt).slice(0, 2000) : null,
    source_task_id: meta.task_id ? String(meta.task_id).slice(0, 160) : null,
    ...archived,
    status: 'ready'
  };
  const existing = await supabaseRest(
    `ghost_media_history?user_id=eq.${encodeURIComponent(user.id)}&sha256=eq.${archived.sha256}&select=id,object_key,media_url,media_type,persona_name,created_at&limit=1`
  ).catch(() => []);
  if (Array.isArray(existing) && existing.length) {
    return { archived: true, deduped: true, item: present(existing[0], env) };
  }
  try {
    const inserted = await supabaseRest('ghost_media_history', { method: 'POST', body: JSON.stringify(doc) });
    const row = Array.isArray(inserted) ? inserted[0] : inserted;
    return { archived: true, item: present(row || doc, env) };
  } catch (err) {
    // SQL migration not run yet: legacy columns only. media_url = r2://<key>
    // keeps the gallery working today; present() signs it per listing.
    const legacyUrl = `r2://${archived.object_key}`;
    const dup = await supabaseRest(
      `ghost_media_history?user_id=eq.${encodeURIComponent(user.id)}&media_url=eq.${encodeURIComponent(legacyUrl)}&select=id,media_url,media_type,persona_name,created_at&limit=1`
    ).catch(() => []);
    if (Array.isArray(dup) && dup.length) {
      return { archived: true, deduped: true, item: present(dup[0], env) };
    }
    const legacyDoc = {
      user_id: doc.user_id, persona_id: doc.persona_id, persona_name: doc.persona_name,
      media_url: legacyUrl, media_type: doc.media_type, model: doc.model, prompt: doc.prompt
    };
    const inserted = await supabaseRest('ghost_media_history', { method: 'POST', body: JSON.stringify(legacyDoc) });
    const row = Array.isArray(inserted) ? inserted[0] : inserted;
    return { archived: true, legacy_schema: true, item: present(row || legacyDoc, env) };
  }
}

/** Server-side hook: on creator_status success, archive every output even if
 *  the browser already closed. Call once per task; dedup makes repeats safe. */
async function archiveGenerationOutputs({ supabaseRest, user, payload, meta = {}, plan, env }) {
  if (!payload || payload.status !== 'success') return [];
  const results = [];
  for (const { url, type } of storage.extractResultUrls(payload)) {
    try {
      results.push(await archiveAndSave({ supabaseRest, user, sourceUrl: url, mediaType: type, meta, plan, env }));
    } catch (err) {
      results.push({ archived: false, reason: err.message, media_url: url });
    }
  }
  return results;
}

function present(row, env) {
  if (!row) return row;
  const { object_key, thumb_key, ...rest } = row;
  // Legacy rows (before the SQL migration) store media_url as r2://<key>.
  const legacyKey = typeof row.media_url === 'string' && row.media_url.startsWith('r2://')
    ? row.media_url.slice(5) : null;
  const key = object_key || legacyKey;
  return {
    ...rest,
    archived: Boolean(key),
    // Private bucket: short-lived signed URL, regenerated per listing.
    media_url: key && storage.isConfigured(env)
      ? storage.signedGetUrl(key, 900, env)
      : row.media_url,
    thumb_url: thumb_key && storage.isConfigured(env)
      ? storage.signedGetUrl(thumb_key, 900, env)
      : null
  };
}

async function listGallery({ supabaseRest, user, body = {}, env }) {
  const limit = Math.min(Math.max(Number(body.limit) || 60, 1), 120);
  const filters = [
    `user_id=eq.${encodeURIComponent(user.id)}`,
    'deleted_at=is.null',
    'order=created_at.desc,id.desc',
    `limit=${limit + 1}`
  ];
  if (body.persona_id) filters.push(`persona_id=eq.${encodeURIComponent(String(body.persona_id).slice(0, 120))}`);
  if (['image', 'video', 'audio'].includes(body.media_type)) filters.push(`media_type=eq.${body.media_type}`);
  if (body.favorite === true) filters.push('favorite=eq.true');
  if (body.cursor) filters.push(`created_at=lt.${encodeURIComponent(String(body.cursor))}`);
  let rows;
  try {
    rows = await supabaseRest(
      `ghost_media_history?select=id,media_url,media_type,model,prompt,persona_id,persona_name,object_key,thumb_key,bytes,mime_type,favorite,created_at&${filters.join('&')}`
    );
  } catch {
    // Pre-migration schema: no storage/favorite/deleted_at columns yet.
    const legacyFilters = filters.filter((f) => !f.startsWith('deleted_at') && !f.startsWith('favorite'));
    rows = await supabaseRest(
      `ghost_media_history?select=id,media_url,media_type,model,prompt,persona_id,persona_name,created_at&${legacyFilters.join('&')}`
    );
    if (body.favorite === true) rows = [];
  }
  const items = (Array.isArray(rows) ? rows : []).slice(0, limit).map((r) => present(r, env));
  const nextCursor = Array.isArray(rows) && rows.length > limit ? rows[limit - 1].created_at : null;
  return { items, next_cursor: nextCursor, storage_ready: storage.isConfigured(env) };
}

async function deleteItem({ supabaseRest, user, id, env }) {
  let rows;
  try {
    rows = await supabaseRest(
      `ghost_media_history?id=eq.${encodeURIComponent(id)}&user_id=eq.${encodeURIComponent(user.id)}&select=id,media_url,object_key,thumb_key&limit=1`
    );
  } catch {
    rows = await supabaseRest(
      `ghost_media_history?id=eq.${encodeURIComponent(id)}&user_id=eq.${encodeURIComponent(user.id)}&select=id,media_url&limit=1`
    );
  }
  const row = Array.isArray(rows) && rows[0];
  if (!row) return { ok: false, error: 'not_found' };
  try {
    await supabaseRest(`ghost_media_history?id=eq.${encodeURIComponent(id)}&user_id=eq.${encodeURIComponent(user.id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ deleted_at: new Date().toISOString(), status: 'deleted' })
    });
  } catch {
    await supabaseRest(`ghost_media_history?id=eq.${encodeURIComponent(id)}&user_id=eq.${encodeURIComponent(user.id)}`, { method: 'DELETE' });
  }
  if (storage.isConfigured(env)) {
    const legacyKey = typeof row.media_url === 'string' && row.media_url.startsWith('r2://') ? row.media_url.slice(5) : null;
    const key = row.object_key || legacyKey;
    if (key) await storage.deleteObject({ key, env }).catch(() => {});
    if (row.thumb_key) await storage.deleteObject({ key: row.thumb_key, env }).catch(() => {});
  }
  return { ok: true };
}

async function clearGallery({ supabaseRest, user, env }) {
  let rows = [];
  try {
    rows = await supabaseRest(`ghost_media_history?user_id=eq.${encodeURIComponent(user.id)}&select=id,media_url,object_key,thumb_key&limit=500`);
  } catch {
    rows = await supabaseRest(`ghost_media_history?user_id=eq.${encodeURIComponent(user.id)}&select=id,media_url&limit=500`).catch(() => []);
  }
  await supabaseRest(`ghost_media_history?user_id=eq.${encodeURIComponent(user.id)}`, { method: 'DELETE' });
  if (storage.isConfigured(env) && Array.isArray(rows)) {
    for (const row of rows) {
      const legacyKey = typeof row.media_url === 'string' && row.media_url.startsWith('r2://') ? row.media_url.slice(5) : null;
      const key = row.object_key || legacyKey;
      if (key) await storage.deleteObject({ key, env }).catch(() => {});
      if (row.thumb_key) await storage.deleteObject({ key: row.thumb_key, env }).catch(() => {});
    }
  }
  return { ok: true, cleared: Array.isArray(rows) ? rows.length : 0 };
}

async function setFavorite({ supabaseRest, user, id, favorite }) {
  await supabaseRest(`ghost_media_history?id=eq.${encodeURIComponent(id)}&user_id=eq.${encodeURIComponent(user.id)}`, {
    method: 'PATCH', body: JSON.stringify({ favorite: favorite === true })
  });
  return { ok: true, favorite: favorite === true };
}

module.exports = { archiveAndSave, archiveBytesAndSave, archiveGenerationOutputs, listGallery, deleteItem, clearGallery, setFavorite, present, QUOTA_BYTES };
