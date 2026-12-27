'use strict';

const { randomUUID, createHash } = require('node:crypto');
const { SUPABASE_URL, supabaseRest, enforceRateLimit } = require('./ghostlens-backend');
const { uploadAsset, assetUrl, getAssetPath, signedAssetUrl } = require('./template-admin');
const { moderateImagePath } = require('./image-moderation');

const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const catalogFields = 'id,type,slug,title,description,category,tags,model,aspect_ratio,thumbnail_url,preview_url,prompt,duration_seconds,resolution,price_credits,license_terms';
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

async function authenticatedUser(req) {
  const authorization = req.headers.authorization;
  if (!authorization || !/^Bearer \S+$/.test(authorization)) return null;
  const response = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: key, Authorization: authorization }
  });
  if (!response.ok) return null;
  const user = await response.json();
  return uuid.test(user.id) && !(Date.parse(user.banned_until) > Date.now()) ? user.id : null;
}

const clean = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';

function creatorRef(value) {
  return value ? createHash('sha256').update(String(value)).digest('hex').slice(0, 12) : null;
}

function publicTemplateRow(row, viewerId = null, editing = false) {
  const { metadata = {}, prompt, ...rest } = row;
  const ownerId = metadata.owner_user_id;
  const owned = Boolean(viewerId && ownerId === viewerId);
  const group = metadata.preset_group || 'image';
  const promptPublic = metadata.prompt_public === true;
  const protectedPrompt = Boolean(prompt && !promptPublic && group !== 'perspective');
  return {
    ...rest, price_credits: 0, owned, protected_prompt: protectedPrompt, prompt_public: promptPublic,
    prompt_contact_label: !promptPublic ? metadata.prompt_contact_label : undefined,
    prompt_contact_url: !promptPublic ? publicLink(metadata.prompt_contact_url) : undefined,
    thumbnail_url: (editing && owned) || metadata.sensitive_auto ? rest.thumbnail_url : (metadata.public_cover_url || rest.thumbnail_url),
    owner_name: metadata.owner_name || '',
    creator_ref: creatorRef(ownerId),
    preset_group: group, age_gate: Boolean(metadata.age_gate),
    perspective_kind: metadata.perspective_kind || null,
    community: Boolean(metadata.community), visibility: metadata.visibility || 'public',
    cover_review: owned ? metadata.cover_review : undefined,
    sensitive_auto: Boolean(metadata.sensitive_auto),
    blur_cover: Boolean(metadata.blur_cover || metadata.sensitive_auto),
    prompt: (editing && owned) || !protectedPrompt ? prompt : undefined
  };
}

function canUseTemplate(row, user) {
  const meta = row.metadata || {};
  if (meta.demo || meta.preset_group === 'modifier') return false;
  if (meta.owner_user_id === user) return true;
  return meta.visibility !== 'private' && (!meta.owner_user_id || (
    meta.community && meta.cover_review === 'approved'
  ));
}

function publicLink(value, hosts) {
  if (typeof value !== 'string' || value.length > 500) return null;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && url.hostname.includes('.') && (!hosts || hosts.includes(url.hostname)) &&
      !url.port && !url.username && !url.password) return url.href;
  } catch {}
  return null;
}

function profileLinks(profile) {
  if (Array.isArray(profile.social_links)) return profile.social_links;
  return [{ label: 'Instagram', url: profile.instagram }, { label: 'YouTube', url: profile.youtube }]
    .filter(item => item.url);
}

function promptOptions(body, previous = {}) {
  const label = clean(body.prompt_contact_label, 80);
  const url = publicLink(body.prompt_contact_url);
  return {
    prompt_public: typeof body.prompt_public === 'boolean' ? body.prompt_public : previous.prompt_public === true,
    prompt_contact_label: body.prompt_contact_label === undefined ? previous.prompt_contact_label : label,
    prompt_contact_url: body.prompt_contact_url === undefined ? previous.prompt_contact_url : url
  };
}

async function communityRanking() {
  return supabaseRest('rpc/ghost_community_top_creators', { method: 'POST', body: '{}' });
}

async function communityProfiles() {
  const [profiles, ranking] = await Promise.all([
    supabaseRest('ghost_community_profiles?select=*'),
    communityRanking()
  ]);
  const publicProfiles = Object.fromEntries(await Promise.all(profiles.map(async row => {
    const path = row.avatar_status === 'approved' && getAssetPath(row.avatar_path, 'covers');
    return [creatorRef(row.user_id), {
      name: row.name, bio: row.bio, links: profileLinks(row).map(x => ({ label: x.label, url: publicLink(x.url) })).filter(x => x.url),
      avatar: path && await signedAssetUrl(path, 600).catch(() => null)
    }];
  })));
  const top = await Promise.all(ranking.map(async (row, index) => {
    const profile = profiles.find(item => item.user_id === row.creator_id);
    const approved = profile?.highlight_status === 'approved';
    const coverPath = approved && getAssetPath(profile.highlight_public_cover || profile.highlight_cover, 'covers');
    return {
      ref: creatorRef(row.creator_id), position: index + 1, uses: row.uses,
      name: profile?.name || row.name || 'Criador',
      cover: coverPath ? await signedAssetUrl(coverPath, 300).catch(() => null) : row.cover,

      description: approved ? profile.highlight_description : null,
      blur_cover: false
    };
  }));
  return { profiles: publicProfiles, ranking: top };
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const action = req.query.action || 'templates_catalog';
  if (['template_market_purchase', 'template_purchase', 'template_checkout_test',
    'template_checkout_test_status', 'template_license_status', 'template_video_url'].includes(action)) {
    return res.status(410).json({ error: 'template_commerce_retired' });
  }
  try {
    const user = await authenticatedUser(req);
    if (req.method === 'GET' && action === 'templates_catalog') {
      const templates = await supabaseRest(`ghost_templates?select=${catalogFields},metadata&status=eq.active&order=sort_order.asc,created_at.asc`);
      const includeHot = String(req.query.include_hot || '') === '1';
      const visible = templates.filter(row => {
        const metadata = row.metadata || {};
        if (metadata.demo || (metadata.owner_user_id && (!metadata.community || metadata.cover_review !== 'approved'))) return false;
        if (metadata.visibility === 'private') return false;
        if (metadata.preset_group === 'hot' && !includeHot) return false;
        return true;
      });
      const promptPresets = visible
        .filter(row => row.metadata?.preset_group === 'modifier')
        .map(row => ({ id: row.id, name: row.title }));
      return res.status(200).json({
        templates: visible
          .filter(row => row.metadata?.preset_group !== 'modifier')
          .map(row => publicTemplateRow(row, user)),
        prompt_presets: promptPresets,
        ...await communityProfiles().catch(error => {
          console.warn('[community] profile catalog:', error.status || error.name);
          return { profiles: {}, ranking: [] };
        })
      });
    }
    if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
    if (!user) return res.status(401).json({ error: 'unauthorized' });

    if (['template_user_upload', 'template_user_save', 'template_user_publish', 'template_user_unpublish', 'template_user_delete'].includes(action)) {
      const rate = await enforceRateLimit(`template_user:${user}`, 30, 60);
      if (!rate.allowed) return res.status(429).json({ error: 'rate_limit' });
    }

    if (action === 'template_profile_get' || action === 'template_profile_save') {
      const [profile] = await supabaseRest(`ghost_community_profiles?select=*&user_id=eq.${user}`);
      const ranking = await communityRanking();
      const eligible = ranking.some(row => row.creator_id === user);
      if (action === 'template_profile_get') {
        const avatar = profile?.avatar_path && getAssetPath(profile.avatar_path, 'covers');
        return res.status(200).json({ profile: profile && { ...profile, links: profileLinks(profile),
          avatar: avatar && await signedAssetUrl(avatar, 600).catch(() => null) }, eligible });
      }
      const rate = await enforceRateLimit(`template_profile:${user}`, 15, 60);
      if (!rate.allowed) return res.status(429).json({ error: 'rate_limit' });
      const body = req.body || {};
      const name = clean(body.name, 80);
      if (!name) return res.status(400).json({ error: 'invalid_profile' });
      const row = { user_id: user, name };
      if (typeof body.bio === 'string') row.bio = clean(body.bio, 500);
      if (Array.isArray(body.links)) {
        if (body.links.length > 30) return res.status(400).json({ error: 'invalid_profile' });
        const links = body.links.map(item => ({ label: clean(item?.label, 40), url: publicLink(item?.url) }));
        if (links.some(item => !item.label || !item.url)) return res.status(400).json({ error: 'invalid_profile' });
        row.social_links = links;
      }
      if (body.avatar) {
        const avatar = getAssetPath(body.avatar, 'covers');
        if (!avatar || !avatar.startsWith(`covers/${user}-`)) return res.status(400).json({ error: 'invalid_cover' });
        row.avatar_path = avatar;
        row.avatar_status = 'approved';
        row.avatar_version = randomUUID();
      }
      if (body.cover) {
        const cover = getAssetPath(body.cover, 'covers');
        if (!eligible) return res.status(403).json({ error: 'top_ten_required' });
        if (!cover || !cover.startsWith(`covers/${user}-`)) return res.status(400).json({ error: 'invalid_cover' });
        const publicCover = getAssetPath(body.blurred_cover, 'covers');
        if (body.blur_cover === true && (!publicCover || publicCover === cover || !publicCover.startsWith(`covers/${user}-`))) {
          return res.status(400).json({ error: 'invalid_cover' });
        }
        row.highlight_cover = cover;
        row.highlight_public_cover = body.blur_cover === true ? publicCover : null;
        row.highlight_version = randomUUID();
        row.highlight_description = clean(body.description, 500);
        row.highlight_blur = body.blur_cover === true;
        row.highlight_status = 'pending';
      } else if (eligible && profile?.highlight_cover && typeof body.description === 'string') {
        const description = clean(body.description, 500);
        if (description !== (profile.highlight_description || '')) {
          row.highlight_description = description;
          row.highlight_version = randomUUID();
          row.highlight_status = profile.highlight_status === 'rejected' ? 'rejected' : 'pending';
        }
      }
      await supabaseRest('ghost_community_profiles?on_conflict=user_id', {
        method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
        body: JSON.stringify(row)
      });
      return res.status(200).json({ ok: true });
    }

    if (action === 'template_user_list') {
      const query = new URLSearchParams({
        select: '*',
        'metadata->>owner_user_id': 'eq.' + user,
        status: 'neq.archived',
        order: 'created_at.desc'
      });
      const mine = await supabaseRest('ghost_templates?' + query);
      const templates = await Promise.all(mine.map(async row => {
        const template = publicTemplateRow(row, user, true);
        if (template.thumbnail_url?.startsWith('/api/wavespeed_proxy?action=template_asset&asset=')) {
          const asset = new URL(template.thumbnail_url, 'https://www.ghostlens.cloud').searchParams.get('asset');
          const path = getAssetPath('covers/' + asset, 'covers');
          template.thumbnail_url = path ? await signedAssetUrl(path, 900).catch(() => null) : null;
        }
        if (template.type === 'video' && row.preview_url) {
          const preview = getAssetPath('previews/' + row.preview_url.split('/').at(-1), 'previews');
          template.preview_url = preview && await signedAssetUrl(preview, 900).catch(() => null);
        }
        return template;
      }));
      return res.status(200).json({ templates });
    }

    if (action === 'template_user_upload') {
      if (!['covers', 'originals', 'previews'].includes(req.body?.kind) || typeof req.body?.data !== 'string') {
        return res.status(400).json({ error: 'invalid_media' });
      }
      const path = await uploadAsset({ kind: req.body.kind, data: req.body.data }, user);
      if (!path) return res.status(400).json({ error: 'invalid_media' });
      return res.status(200).json({ path });
    }

    if (action === 'template_user_save') {
      const body = req.body || {};
      const id = body.id;
      if (id && !uuid.test(id)) return res.status(400).json({ error: 'invalid_template' });
      const [existing] = id ? await supabaseRest(`ghost_templates?select=*&id=eq.${id}&limit=1`) : [];
      if (id && (!existing || existing.status === 'archived' || existing.metadata?.owner_user_id !== user)) {
        return res.status(404).json({ error: 'unavailable' });
      }
      const title = clean(body.title, 140);
      const prompt = clean(body.prompt, 20000);
      const type = existing?.type || (body.type === 'video' ? 'video' : 'image');
      if (!title || (type === 'image' && !prompt)) return res.status(400).json({ error: 'invalid_fields' });
      const original = getAssetPath(body.original, 'originals');
      const preview = getAssetPath(body.preview, 'previews');
      const duration = Number(body.duration_seconds);
      if (type === 'video' && (!existing || body.original || body.preview) && (
        !original?.startsWith(`originals/${user}-`) || !preview?.startsWith(`previews/${user}-`) ||
        !Number.isFinite(duration) || duration <= 0 || duration > 120 || !body.cover
      )) return res.status(400).json({ error: 'invalid_media' });
      const group = body.preset_group === 'hot' ? 'hot' : 'image';
      const cover = getAssetPath(body.cover, 'covers');
      if (body.cover && (!cover || !cover.startsWith(`covers/${user}-`))) {
        return res.status(400).json({ error: 'invalid_cover' });
      }
      const blurredCover = getAssetPath(body.blurred_cover, 'covers');
      const hasBlurredFile = Boolean(cover && body.blur_cover === true && blurredCover && blurredCover !== cover && blurredCover.startsWith(`covers/${user}-`));
      const moderation = cover ? await moderateImagePath(cover, signedAssetUrl) : null;
      const autoSensitive = cover ? Boolean(moderation?.sensitive) : Boolean(existing?.metadata?.sensitive_auto);
      const blurEnabled = cover
        ? Boolean(body.blur_cover === true || autoSensitive || group === 'hot')
        : Boolean(existing?.metadata?.blur_cover || autoSensitive || group === 'hot');
      const metadata = {
        ...existing?.metadata,
        owner_user_id: user,
        owner_name: clean(body.owner_name, 80) || existing?.metadata?.owner_name || 'Criador',
        user_created: true,
        ...promptOptions(body, existing?.metadata),
        preset_group: group,
        age_gate: group === 'hot',
        price_credits: 0,
        sensitive_auto: autoSensitive,
        sensitive_categories: cover ? (moderation?.categories || []) : (existing?.metadata?.sensitive_categories || []),
        moderation_checked: cover ? Boolean(moderation?.checked) : Boolean(existing?.metadata?.moderation_checked),
        blur_cover: blurEnabled,
        cover_review: cover ? 'draft' : existing?.metadata?.cover_review,
        cover_version: cover ? randomUUID() : existing?.metadata?.cover_version,
        public_cover_url: cover ? (hasBlurredFile && !autoSensitive ? assetUrl(blurredCover) : null) : existing?.metadata?.public_cover_url,
        visibility: !cover && existing?.metadata?.visibility === 'public' ? 'public' : 'private',
        community: !cover && Boolean(existing?.metadata?.community)
      };
      const row = {
        type,
        title,
        status: 'active',
        description: clean(body.description, 1000),
        category: clean(body.category, 80),
        tags: Array.isArray(body.tags) ? body.tags.slice(0, 16).map(tag => clean(tag, 40)).filter(Boolean) : [],
        prompt,
        aspect_ratio: clean(body.aspect_ratio, 10),
        metadata
      };
      if (!existing) row.slug = `user-${randomUUID()}`;
      if (cover) row.thumbnail_url = assetUrl(cover);
      if (type === 'video' && original && preview) {
        row.source_object_path = original;
        row.preview_url = assetUrl(preview);
        row.duration_seconds = duration;
        row.resolution = clean(body.resolution, 50);
        row.license_terms = 'Uso dentro do GhostLens. Redistribuição do original proibida.';
        metadata.watermark_baked = true;
      }
      const editQuery = existing && new URLSearchParams({
        id: 'eq.' + id,
        status: 'neq.archived',
        'metadata->>cover_version': existing.metadata.cover_version ? 'eq.' + existing.metadata.cover_version : 'is.null',
        'metadata->>cover_review': existing.metadata.cover_review ? 'eq.' + existing.metadata.cover_review : 'is.null',
        'metadata->>visibility': existing.metadata.visibility ? 'eq.' + existing.metadata.visibility : 'is.null'
      });
      const [saved] = await supabaseRest(`ghost_templates${editQuery ? '?' + editQuery : ''}`, {
        method: existing ? 'PATCH' : 'POST',
        body: JSON.stringify(row)
      });
      if (!saved) return res.status(409).json({ error: 'cover_changed' });
      return res.status(200).json({ template: publicTemplateRow(saved, user, true) });
    }

    if (['template_user_publish', 'template_user_unpublish', 'template_user_delete'].includes(action)) {
      const body = req.body || {};
      if (!uuid.test(body.id)) return res.status(400).json({ error: 'invalid_template' });
      const [existing] = await supabaseRest(`ghost_templates?select=*&id=eq.${body.id}&limit=1`);
      if (!existing || existing.status === 'archived' || existing.metadata?.owner_user_id !== user) {
        return res.status(404).json({ error: 'unavailable' });
      }
      if (action === 'template_user_delete') {
        const [row] = await supabaseRest(`ghost_templates?id=eq.${body.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ status: 'archived' })
        });
        return res.status(200).json({ template: publicTemplateRow(row, user, true) });
      }
      if (action === 'template_user_publish' && (!existing.thumbnail_url || (existing.type === 'image' ? !existing.prompt : !existing.preview_url))) {
        return res.status(400).json({ error: 'publish_fields_required' });
      }
      if (action === 'template_user_publish' && existing.metadata.cover_review === 'rejected') {
        return res.status(409).json({ error: 'replace_rejected_cover' });
      }
      const publish = action === 'template_user_publish';
      const metadata = {
        ...existing.metadata,
        cover_review: publish ? 'approved' : (existing.metadata.cover_review === 'pending' ? 'draft' : existing.metadata.cover_review),
        cover_version: existing.metadata.cover_version || randomUUID(),
        visibility: publish ? 'public' : 'private',
        community: publish,
        published_at: publish ? new Date().toISOString() : null
      };
      const condition = new URLSearchParams({ id: 'eq.' + body.id, status: 'neq.archived',
        thumbnail_url: existing.thumbnail_url ? 'eq.' + existing.thumbnail_url : 'is.null',
        'metadata->>cover_version': existing.metadata.cover_version ? 'eq.' + existing.metadata.cover_version : 'is.null',
        'metadata->>cover_review': existing.metadata.cover_review ? 'eq.' + existing.metadata.cover_review : 'is.null' });
      const [row] = await supabaseRest(`ghost_templates?${condition}`, {
        method: 'PATCH',
        body: JSON.stringify({ metadata })
      });
      if (!row) return res.status(409).json({ error: 'cover_changed' });
      return res.status(200).json({ template: publicTemplateRow(row, user, true) });
    }

    return res.status(404).json({ error: 'unknown_action' });
  } catch (error) {
    console.error('Templates request failed', error.status || error.name);
    return res.status(503).json({ error: 'templates_unavailable' });
  }
};

module.exports.canUseTemplate = canUseTemplate;
module.exports.creatorRef = creatorRef;
module.exports.promptOptions = promptOptions;
