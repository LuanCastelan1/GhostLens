'use strict';

const { normalizeTemplateVideo } = require('./template-video');
const { randomUUID } = require('node:crypto');
const { SUPABASE_URL, supabaseRest } = require('./ghostlens-backend');

const bucket = 'ghost-templates';
const assetId = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
const uuid = new RegExp(`^${assetId}$`, 'i');
const storedPath = new RegExp(`^(?:originals|previews|covers)/(?:admin|${assetId})-${assetId}\\.(?:mp4|jpg)$`);
const publicPath = new RegExp(`^(?:admin|${assetId})-${assetId}\\.(?:mp4|jpg)$`);
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

function storage(path, options) {
  return fetch(`${SUPABASE_URL}/storage/v1/${path}`, {
    ...options,
    headers: { apikey: key, Authorization: `Bearer ${key}`, ...options.headers }
  });
}

async function signedAssetUrl(objectPath, expiresIn = 90) {
  const response = await storage(`object/sign/${bucket}/${objectPath}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expiresIn })
  });
  if (!response.ok) throw new Error('storage_sign_failed');
  const { signedURL } = await response.json();
  if (typeof signedURL !== 'string' || !signedURL.startsWith(`/object/sign/${bucket}/`)) throw new Error('storage_sign_invalid');
  return `${SUPABASE_URL}/storage/v1${signedURL}`;
}

function assetUrl(path = '') {
  const asset = path.split('/').at(-1);
  if (!publicPath.test(asset)) return null;
  return path.startsWith('previews/')
    ? `/templates/previews/${asset}`
    : `/api/wavespeed_proxy?action=template_asset&asset=${asset}`;
}

async function serveTemplateAsset(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const asset = req.query.asset;
  if (req.method !== 'GET' || typeof asset !== 'string' || !publicPath.test(asset)) {
    return res.status(404).json({ error: 'unavailable' });
  }
  const video = asset.endsWith('.mp4');
  const path = `${video ? 'previews' : 'covers'}/${asset}`;
  const url = assetUrl(path);
  const query = new URLSearchParams({
    select: 'id,metadata,thumbnail_url',
    status: 'eq.active',
    ...(video ? { preview_url: 'eq.' + url } : { or: `(thumbnail_url.eq."${url}",metadata->>public_cover_url.eq."${url}")` }),
    limit: '100'
  });
  try {
    const rows = await supabaseRest(`ghost_templates?${query}`);
    const available = rows.some(({ metadata, thumbnail_url }) => {
      if (metadata?.demo || metadata?.visibility === 'private') return false;
      if (!metadata?.owner_user_id) return true;
      return metadata.community && metadata.cover_review === 'approved'
        && (video || url === (metadata.sensitive_auto ? thumbnail_url : (metadata.public_cover_url || thumbnail_url)));
    });
    if (!available) return res.status(404).json({ error: 'unavailable' });
    return res.redirect(302, await signedAssetUrl(path));
  } catch {
    return res.status(503).json({ error: 'templates_unavailable' });
  }
}

async function uploadAsset(body, owner = 'admin') {
  const { kind, data } = body;
  if (!['originals', 'previews', 'covers'].includes(kind) || typeof data !== 'string'
    || data.length > 4 * 1024 * 1024 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return null;
  let bytes = Buffer.from(data, 'base64');
  const image = kind === 'covers';
  if (bytes.length < 16 || (image
    ? bytes[0] !== 255 || bytes[1] !== 216 || bytes[2] !== 255
    : bytes.toString('ascii', 4, 8) !== 'ftyp')) return null;
  if (!image) {
    try { bytes = await normalizeTemplateVideo(bytes, kind === 'previews'); }
    catch (error) {
      console.warn('[templates] video normalization:', error.code || error.name);
      return null;
    }
  }
  const path = `${kind}/${owner}-${randomUUID()}.${image ? 'jpg' : 'mp4'}`;
  const response = await storage(`object/${bucket}/${path}`, {
    method: 'POST', headers: { 'Content-Type': image ? 'image/jpeg' : 'video/mp4' }, body: bytes
  });
  if (!response.ok) throw new Error('template_upload_failed');
  return path;
}

const clean = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';

function getAssetPath(value, folder) {
  if (typeof value !== 'string' || !storedPath.test(value) || !value.startsWith(`${folder}/`) ||
    !value.endsWith(folder === 'covers' ? '.jpg' : '.mp4')) return null;
  return value;
}

function mergedCoverNeedsReview(existing, cover, body) {
  return Boolean(existing?.status === 'draft' && (cover || existing.thumbnail_url) && body.cover_reviewed !== true);
}

async function saveTemplate(body, res) {
  const id = body.id;
  if (id && !uuid.test(id)) return res.status(400).json({ error: 'invalid_template' });
  const [existing] = id ? await supabaseRest(`ghost_templates?select=*&id=eq.${id}&limit=1`) : [];
  if (id && (!existing || existing.metadata?.owner_user_id)) return res.status(404).json({ error: 'unavailable' });
  const title = clean(body.title, 140);
  const type = existing?.type || body.type;
  const status = body.status;
  if (!title || !['image', 'video'].includes(type) || !['draft', 'active', 'archived'].includes(status)) {
    return res.status(400).json({ error: 'invalid_fields' });
  }

  const row = {
    type, title, status,
    description: clean(body.description, 1000),
    category: clean(body.category, 80),
    tags: clean(body.tags, 400).split(',').map(tag => tag.trim()).filter(Boolean).slice(0, 16),
    prompt: clean(body.prompt, 20000),
    aspect_ratio: clean(body.aspect_ratio, 10),
    metadata: { ...existing?.metadata, ...require('./templates').promptOptions(body, existing?.metadata) }
  };
  if (type === 'image') {
    const group = ['image', 'hot', 'perspective', 'modifier'].includes(body.preset_group)
      ? body.preset_group
      : (existing?.metadata?.preset_group || 'image');
    row.metadata.preset_group = group;
    row.metadata.age_gate = group === 'hot';
    if (group === 'perspective') {
      row.metadata.perspective_kind = body.perspective_kind === 'angle' ? 'angle' : 'framing';
    }
  }
  if (!existing) row.slug = `template-${randomUUID()}`;
  const cover = getAssetPath(body.cover, 'covers');
  const preview = getAssetPath(body.preview, 'previews');
  const original = getAssetPath(body.original, 'originals');
  if (cover && (!cover.startsWith('covers/admin-') || (status === 'active' && body.cover_reviewed !== true))) {
    return res.status(400).json({ error: 'cover_review_required' });
  }
  if (cover) row.thumbnail_url = assetUrl(cover);
  if (status === 'active' && mergedCoverNeedsReview(existing, cover, body)) {
    return res.status(400).json({ error: 'cover_review_required' });
  }
  if (type === 'video') {
    row.price_credits = 0;
    row.duration_seconds = Number(body.duration_seconds) || null;
    row.resolution = clean(body.resolution, 50);
    row.license_terms = clean(body.license_terms, 20000);
    if (preview) {
      row.preview_url = assetUrl(preview);
      row.metadata.watermark_baked = true;
    }
    if (original) {
      if (!preview) return res.status(400).json({ error: 'preview_required' });
      row.source_object_path = original;
    }
  }
  const merged = { ...existing, ...row };
  const isPerspective = type === 'image' && merged.metadata?.preset_group === 'perspective';
  const isModifier = type === 'image' && merged.metadata?.preset_group === 'modifier';
  if (status === 'active' && (type === 'image'
    ? !merged.prompt || (!isPerspective && !isModifier && !merged.thumbnail_url)
    : !merged.thumbnail_url || !merged.source_object_path || !merged.preview_url || !merged.metadata.watermark_baked
      || !merged.license_terms || !(merged.duration_seconds > 0))) {
    return res.status(400).json({ error: 'publish_fields_required' });
  }
  const response = await supabaseRest(`ghost_templates${existing ? `?id=eq.${id}` : ''}`, {
    method: existing ? 'PATCH' : 'POST', body: JSON.stringify(row)
  });
  return res.status(200).json({ template: response[0] });
}

async function seedPresets(body, res) {
  const items = Array.isArray(body.items) ? body.items.slice(0, 120) : [];
  const rows = [];
  for (const item of items) {
    const title = clean(item.title, 140);
    const prompt = clean(item.prompt, 20000);
    if (!title || !prompt) continue;
    const group = ['image', 'hot', 'perspective'].includes(item.preset_group) ? item.preset_group : 'image';
    const metadata = {
      preset_group: group,
      age_gate: group === 'hot',
      seed_id: clean(item.seed_id, 180)
    };
    if (group === 'perspective') metadata.perspective_kind = item.perspective_kind === 'angle' ? 'angle' : 'framing';
    rows.push({
      type: 'image',
      slug: `preset-${randomUUID()}`,
      status: 'active',
      title,
      description: clean(item.description, 1000),
      category: clean(item.category, 80),
      tags: Array.isArray(item.tags) ? item.tags.slice(0, 16).map(tag => clean(tag, 40)).filter(Boolean) : [],
      prompt,
      aspect_ratio: clean(item.aspect_ratio, 10),
      thumbnail_url: null,
      metadata
    });
  }
  if (!rows.length) return res.status(400).json({ error: 'invalid_fields' });
  const existing = await supabaseRest('ghost_templates?select=metadata&type=eq.image&limit=1000');
  const existingIds = new Set(existing.map(row => row.metadata?.seed_id).filter(Boolean));
  const fresh = rows.filter(row => !row.metadata.seed_id || !existingIds.has(row.metadata.seed_id));
  if (!fresh.length) return res.status(200).json({ templates: [], inserted: 0, skipped: rows.length });
  const inserted = await supabaseRest('ghost_templates', { method: 'POST', body: JSON.stringify(fresh) });
  return res.status(200).json({ templates: inserted, inserted: fresh.length, skipped: rows.length - fresh.length });
}

async function adminTemplates(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const body = req.body || {};
  try {
    if (body.action === 'template_admin_list') {
      const templates = await supabaseRest('ghost_templates?select=*&order=created_at.desc&limit=300');
      return res.status(200).json({ templates });
    }
    if (body.action === 'template_admin_cover_queue') {
      const templates = [];
      const highlights = await supabaseRest('ghost_community_profiles?select=user_id,name,highlight_cover,highlight_public_cover,highlight_version,highlight_description&highlight_status=eq.pending&limit=100').catch(() => []);
      for (const row of highlights) {
        templates.push({ id: row.user_id, highlight: true, title: row.name, description: row.highlight_description,
          version: row.highlight_version, url: await signedAssetUrl(row.highlight_cover, 900),
          blurred: row.highlight_public_cover && await signedAssetUrl(row.highlight_public_cover, 900) });
      }
      return res.status(200).json({ templates });
    }
    if (body.action === 'template_admin_cover_review' && uuid.test(body.id) && ['approved', 'rejected'].includes(body.decision)) {
      if (!uuid.test(body.version)) return res.status(409).json({ error: 'cover_changed' });
      if (body.avatar === true) {
        const query = new URLSearchParams({ user_id: 'eq.' + body.id, avatar_status: 'eq.pending', avatar_version: 'eq.' + body.version });
        const rows = await supabaseRest('ghost_community_profiles?' + query, {
          method: 'PATCH', body: JSON.stringify({ avatar_status: body.decision })
        });
        return res.status(rows.length ? 200 : 409).json(rows.length ? { ok: true } : { error: 'cover_changed' });
      }
      if (body.highlight === true) {
        const query = new URLSearchParams({ user_id: 'eq.' + body.id, highlight_status: 'eq.pending',
          highlight_version: 'eq.' + body.version });
        const rows = await supabaseRest('ghost_community_profiles?' + query, {
          method: 'PATCH', body: JSON.stringify({ highlight_status: body.decision })
        });
        return res.status(rows.length ? 200 : 409).json(rows.length ? { ok: true } : { error: 'cover_changed' });
      }
      const query = new URLSearchParams({ id: 'eq.' + body.id, status: 'eq.active',
        'metadata->>cover_version': 'eq.' + body.version, 'metadata->>cover_review': 'eq.pending' });
      const [row] = await supabaseRest('ghost_templates?' + query);
      if (!row?.metadata?.owner_user_id) return res.status(409).json({ error: 'cover_changed' });
      const approved = body.decision === 'approved';
      const rows = await supabaseRest('ghost_templates?' + query, {
        method: 'PATCH', body: JSON.stringify({ metadata: { ...row.metadata, cover_review: body.decision,
          community: approved, visibility: approved ? 'public' : 'private',
          published_at: approved ? new Date().toISOString() : null } })
      });
      return res.status(rows.length ? 200 : 409).json(rows.length ? { ok: true } : { error: 'cover_changed' });
    }
    if (body.action === 'template_admin_preview_play' && uuid.test(body.id)) {
      const [row] = await supabaseRest(`ghost_templates?select=preview_url&id=eq.${body.id}&limit=1`);
      const objectPath = row?.preview_url && getAssetPath('previews/' + row.preview_url.split('/').at(-1), 'previews');
      if (!objectPath) return res.status(404).json({ error: 'unavailable' });
      const upstream = await fetch(await signedAssetUrl(objectPath), { signal: AbortSignal.timeout(10000) });
      if (!upstream.ok) return res.status(404).json({ error: 'unavailable' });
      const bytes = Buffer.from(await upstream.arrayBuffer());
      const playback = await normalizeTemplateVideo(bytes, true);
      res.setHeader('Content-Type', 'video/mp4');
      return res.status(200).send(playback);
    }
    if (body.action === 'template_admin_upload') {
      const path = await uploadAsset(body);
      if (!path) return res.status(400).json({ error: 'invalid_media' });
      return res.status(200).json({ path });
    }
    if (body.action === 'template_admin_save') return await saveTemplate(body, res);
    if (body.action === 'template_admin_seed_presets') return await seedPresets(body, res);
    if (body.action === 'template_admin_archive' && uuid.test(body.id)) {
      const [template] = await supabaseRest(`ghost_templates?id=eq.${body.id}`, {
        method: 'PATCH', body: JSON.stringify({ status: 'archived' })
      });
      if (!template) return res.status(404).json({ error: 'unavailable' });
      return res.status(200).json({ template });
    }
    return res.status(400).json({ error: 'invalid_action' });
  } catch (error) {
    console.error('Template admin request failed', error.status || error.name);
    return res.status(503).json({ error: 'templates_unavailable' });
  }
}

module.exports = { adminTemplates, serveTemplateAsset, uploadAsset, assetUrl, getAssetPath, signedAssetUrl };
