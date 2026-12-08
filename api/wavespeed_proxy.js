// registry-include-v3
// ============================================================================
// GhostLens • Proxy WaveSpeed (4K/8K)
// Rota: /api/wavespeed_proxy
//
// Mantém a chave WaveSpeed só no servidor. O navegador nunca recebe a chave.
// Requer login Supabase e licença ativa OU saldo na carteira (ou e-mail owner).
//
// POST { action: 'upload_ticket', filename, size }
// POST { action: 'infer', kind: 'fps'|'upscale', download_url }
// POST { action: 'poll', poll_url }
// POST { action: 'tts', text, voice, language, style }
// POST { action: 'fetch_audio', url }
// ============================================================================
'use strict';

const {
  setCors,
  enforceRateLimit,
  supabaseRest
} = require('../lib/ghostlens-backend');
const { generateCreatorImage, generateCreatorFromVision, planCarouselDirector, queryCreatorTask, getCreatorCatalog, getCreatorUsage, creatorConfigured, visionConfigured } = require('../lib/creator');
const { getRunningHubCatalog } = require('../lib/runninghub');

const WAVESPEED_API_KEY = process.env.WAVESPEED_API_KEY || '';
const RUNNINGHUB_API_KEY = process.env.RUNNINGHUB_API_KEY || '';
const RUNNINGHUB_BASE_URL = (process.env.RUNNINGHUB_BASE_URL || 'https://www.runninghub.ai').replace(/\/+$/, '');
const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY || '';
const OPENROUTER_VISION_MODEL = process.env.OPENROUTER_VISION_MODEL || 'google/gemini-2.5-flash-lite';
const OPENROUTER_API = 'https://openrouter.ai/api/v1/chat/completions';
const WAVESPEED_API = (process.env.WAVESPEED_API_BASE || 'https://api.wavespeed.ai/api/v3').replace(/\/+$/, '');
const SUPABASE_URL = (process.env.SUPABASE_URL || 'https://mbelyevitfksmknlyhgr.supabase.co').replace(/\/+$/, '');
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const OWNER_EMAILS = (process.env.GHOSTLENS_OWNER_EMAILS || 'luan@ghostlens.ai')
  .split(',')
  .map((e) => e.trim().toLowerCase())
  .filter(Boolean);

const TTS_MODEL = 'wavespeed-ai/qwen3-tts/text-to-speech';
const TTS_VOICES = new Set(['Vivian', 'Serena', 'Ono_Anna', 'Sohee', 'Uncle_Fu', 'Dylan', 'Eric', 'Ryan', 'Aiden']);
const TTS_LANGUAGES = new Set(['auto', 'Portuguese', 'English', 'Spanish', 'French', 'German', 'Italian', 'Japanese', 'Korean', 'Russian', 'Chinese']);
const TTS_MAX_CHARS = 2000;
const TTS_MAX_AUDIO_BYTES = 25 * 1024 * 1024;

async function getSupabaseUser(token) {
  const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: {
      apikey: SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${token}`
    }
  });
  if (!res.ok) return null;
  return res.json();
}

async function isEntitled(user) {
  const email = String(user.email || '').toLowerCase();
  if (!email) return false;
  if (user.app_metadata && user.app_metadata.role === 'admin') return true;
  if (OWNER_EMAILS.includes(email)) return true;

  const now = new Date().toISOString();
  try {
    const licenses = await supabaseRest(
      `ghost_licenses?email=eq.${encodeURIComponent(email)}&status=eq.active&expires_at=gt.${encodeURIComponent(now)}&select=key&limit=1`
    );
    if (Array.isArray(licenses) && licenses.length > 0) return true;
  } catch (err) {
    console.warn('[wavespeed_proxy] falha ao checar licença:', err.message);
  }

  try {
    const wallets = await supabaseRest(
      `ghost_wallets?user_id=eq.${encodeURIComponent(user.id)}&select=balance&limit=1`
    );
    if (Array.isArray(wallets) && wallets.length > 0 && Number(wallets[0].balance) > 0) {
      return true;
    }
  } catch (err) {
    console.warn('[wavespeed_proxy] falha ao checar carteira:', err.message);
  }

  return false;
}

const NEUTRAL_PERSONA_LORA = 'phone_photography_2025_krea2.safetensors';

function isAdminUser(user) {
  const email = String((user && user.email) || '').toLowerCase();
  return Boolean((user && user.app_metadata && user.app_metadata.role === 'admin') || OWNER_EMAILS.includes(email));
}

async function getPersonaForUser(user, clientKey) {
  const key = String(clientKey || '').trim().slice(0, 120);
  if (!key) return null;
  const rows = await supabaseRest(
    `personas?user_id=eq.${encodeURIComponent(user.id)}&client_key=eq.${encodeURIComponent(key)}&select=id,client_key,name,avatar_url,lora_name,lora_status&limit=1`
  );
  return Array.isArray(rows) && rows.length ? rows[0] : null;
}

async function findAuthUserByEmail(email) {
  const target = String(email || '').trim().toLowerCase();
  if (!target) return null;
  if (!SUPABASE_SERVICE_ROLE_KEY) throw new Error('supabase_not_configured');
  const res = await fetch(`${SUPABASE_URL}/auth/v1/admin/users?page=1&per_page=1000`, {
    headers: {
      apikey: SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`
    }
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!res.ok) throw new Error(`auth_admin_${res.status}`);
  const users = (data && Array.isArray(data.users)) ? data.users : [];
  return users.find((u) => String(u.email || '').toLowerCase() === target) || null;
}

async function listPersonasForUser(user) {
  const rows = await supabaseRest(
    `personas?user_id=eq.${encodeURIComponent(user.id)}&select=id,client_key,name,avatar_url,lora_status,lora_name,created_at&order=created_at.asc`
  );
  return (Array.isArray(rows) ? rows : []).map((row) => ({
    id: row.id,
    client_key: row.client_key,
    name: row.name,
    avatar_url: row.avatar_url,
    lora_status: row.lora_status,
    has_lora: Boolean(row.lora_name)
  }));
}

async function upsertPersonaForUser(user, body) {
  const clientKey = String(body.persona_id || body.client_key || '').trim().slice(0, 120);
  if (!clientKey) throw new Error('persona_id_required');
  const name = String(body.name || 'Musa').trim().slice(0, 80) || 'Musa';
  const avatarUrl = body.avatar_url ? String(body.avatar_url).slice(0, 500) : null;
  const existing = await getPersonaForUser(user, clientKey);
  if (existing) {
    const rows = await supabaseRest(`personas?id=eq.${encodeURIComponent(existing.id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ name, avatar_url: avatarUrl })
    });
    return rows && rows[0] ? rows[0] : existing;
  }
  const rows = await supabaseRest('personas', {
    method: 'POST',
    body: JSON.stringify({
      user_id: user.id,
      client_key: clientKey,
      name,
      avatar_url: avatarUrl,
      lora_status: 'none'
    })
  });
  return rows && rows[0] ? rows[0] : null;
}

function routeAutoLoraVariant(body) {
  const lora = String(body.lora_musa || body.lora_name || '');
  if (!lora.includes('api-lora-')) return;
  const key = String(body.workflow_key || body.model || '');
  if (key === 'eros_image_krea2') body.workflow_key = 'eros_image_krea2_rh';
  else if (key === 'eros_image_krea2_1k') body.workflow_key = 'eros_image_krea2_1k_rh';
}

function countZipImages(dataUrl) {
  try {
    const match = /^data:[^;]+;base64,(.+)$/i.exec(String(dataUrl || ''));
    if (!match) return 0;
    const buf = Buffer.from(match[1], 'base64');
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i -= 1) {
      if (buf.readUInt32LE(i) === 0x06054b50) {
        const total = buf.readUInt16LE(i + 10);
        return Math.max(0, Math.min(50, total));
      }
    }
  } catch {}
  return 0;
}

function estimateCreatorCredits(body) {
  const key = String(body.workflow_key || body.model || '').trim();
  const config = getRunningHubCatalog().find((m) => m.id === key);
  if (!config) return 0;

  if (key === 'eros_image_face_swap_mass') {
    const count = countZipImages(body.zip_file) || Number(body.num_photos) || 1;
    return (Number(config.creditsPerPhoto) || 10) * Math.max(1, Math.min(50, count));
  }

  if (config.creditsPerPhoto) {
    const count = Math.max(1, Math.min(4, Number(body.num_photos) || 4));
    return (Number(config.creditsPerPhoto) || 0) * count;
  }

  if (config.control === 'pose_extract') {
    const count = Math.max(1, Math.min(4, Number(body.num_photos) || 4));
    return (Number(config.credits) || 20) * count;
  }

  if (key === 'ghost_video_clone_t8') {
    const seconds = Math.max(1, Math.min(60, Number(body.duration_seconds || body.duration || 5) || 5));
    const quality = String(body.quality || '1mp').toLowerCase();
    const rate = quality === '480p' ? 25 : (quality === '720p' ? 35 : 45);
    return Math.ceil(seconds * rate);
  }

  if (key === 'ghost_video_replay') {
    const seconds = Math.max(1, Math.min(60, Number(body.duration_seconds || body.duration || 10) || 10));
    const quality = String(body.quality || '720p').toLowerCase();
    const rate = quality === '480p' ? 20 : (quality === '1k' ? 35 : (quality === '2k' ? 50 : 25));
    return Math.ceil(seconds * rate);
  }

  if (config.mode === 'video' || config.control === 'video' || config.control === 'motion') {
    const seconds = Math.max(1, Math.min(60, Number(body.duration_seconds || body.duration || 5) || 5));
    return Math.ceil(seconds * 35);
  }

  if (key === 'eros_image_upscale_4mp') {
    const megapixels = Number(body.megapixels) || 4;
    return megapixels >= 8 ? 30 : (Number(config.credits) || 20);
  }

  if (key === 'eros_image_inpaint_flux3') {
    const megapixels = Number(body.megapixels) || 2;
    return megapixels >= 4 ? 30 : 20;
  }

  return Number(config.credits) || 0;
}

async function debitCreatorCredits(user, credits, description) {
  const amount = Number((credits * 0.01).toFixed(2));
  if (!amount) return { ok: true, amount: 0, new_balance: null };
  const result = await supabaseRest('rpc/debit_ghost_wallet', {
    method: 'POST',
    body: JSON.stringify({
      p_amount: amount,
      p_description: description,
      p_user_id: user.id
    })
  });
  if (!result || result.success !== true) {
    return {
      ok: false,
      amount,
      error: (result && result.error) || 'debit_failed',
      balance: result && result.current_balance
    };
  }
  return { ok: true, amount, new_balance: result.new_balance };
}

async function refundCreatorCredits(user, amount, description) {
  if (!amount) return { ok: true };
  try {
    const result = await supabaseRest('rpc/credit_ghost_wallet', {
      method: 'POST',
      body: JSON.stringify({
        p_user_id_or_email: user.email,
        p_amount: amount,
        p_asaas_id: `refund-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      })
    });
    return { ok: Boolean(result && result.success === true), result };
  } catch (err) {
    console.error('[creator] refund failed:', err.message);
    return { ok: false, error: err.message };
  }
}

// Log de uso/custo por geração. Falha em silêncio se a tabela ainda não existe.
async function logGhostGenerationStart({ user, body, result, credits, freeAccess }) {
  if (!SUPABASE_SERVICE_ROLE_KEY) return;
  const payload = (result && result.payload) || {};
  const accepted = Boolean(result && result.status === 200 && payload.task_id);
  const doc = {
    user_id: user && user.id ? user.id : null,
    user_email: user && user.email ? String(user.email).toLowerCase() : null,
    persona_id: body.persona_id ? String(body.persona_id).slice(0, 120) : null,
    persona_name: body.persona_name ? String(body.persona_name).slice(0, 120) : null,
    workflow_key: String(body.workflow_key || body.model || 'unknown').slice(0, 120),
    provider: 'eros',
    task_id: payload.task_id ? String(payload.task_id) : null,
    status: accepted ? 'processing' : 'rejected',
    credits_charged: accepted ? (freeAccess ? 0 : Number(credits) || 0) : 0,
    instance_type: payload.instance_type || null,
    speed_mode: payload.speed_mode || body.speed_mode || null,
    error_message: accepted ? null : (payload.message || payload.error || null),
    metadata: {
      aspect_ratio: body.aspect_ratio || null,
      num_photos: body.num_photos || null,
      megapixels: body.megapixels || null,
      use_lora: body.use_lora === true || body.use_lora === 'true',
      duration_seconds: body.duration_seconds || null,
      free_access: Boolean(freeAccess)
    }
  };
  try {
    await supabaseRest('ghost_generations', {
      method: 'POST',
      body: JSON.stringify(doc)
    });
  } catch (err) {
    console.warn('[usage] start log:', err.message);
  }
}

async function logGhostGenerationFinish(taskId, payload) {
  if (!SUPABASE_SERVICE_ROLE_KEY || !taskId || !payload) return;
  if (payload.status !== 'success' && payload.status !== 'failed') return;
  const patch = {
    status: payload.status,
    provider_coins: payload.consume_coins !== undefined ? payload.consume_coins : null,
    provider_cost_usd: payload.consume_money !== undefined ? payload.consume_money : null,
    charged_point: payload.charged_point !== undefined ? payload.charged_point : null,
    task_cost_time: payload.task_cost_time !== undefined ? payload.task_cost_time : null,
    error_message: payload.status === 'failed' ? (payload.message || payload.error || null) : null,
    completed_at: new Date().toISOString()
  };
  try {
    await supabaseRest(`ghost_generations?task_id=eq.${encodeURIComponent(String(taskId))}`, {
      method: 'PATCH',
      body: JSON.stringify(patch)
    });
  } catch (err) {
    console.warn('[usage] finish log:', err.message);
  }
}

async function wavespeed(path, options = {}) {
  const res = await fetch(`${WAVESPEED_API}/${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${WAVESPEED_API_KEY}`,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!res.ok) {
    const err = new Error(`wavespeed_${res.status}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

function isAllowedDownloadUrl(value) {
  try {
    const parsed = new URL(String(value));
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host.endsWith('.cloudfront.net') || host.endsWith('.wavespeed.ai');
  } catch {
    return false;
  }
}

function isAllowedPollUrl(value) {
  try {
    const parsed = new URL(String(value));
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'api.wavespeed.ai' && parsed.pathname.startsWith('/api/v3/');
  } catch {
    return false;
  }
}


function isVisionImage(value) {
  return /^data:image\/(png|jpe?g|webp);base64,/i.test(String(value || ''));
}

function visionError(code, message, status = 502) {
  const err = new Error(message);
  err.code = code;
  err.status = status;
  return err;
}

async function enhanceCreatorPrompt(body) {
  if (!OPENROUTER_API_KEY) {
    throw visionError('vision_not_configured', 'O analisador de vídeo ainda não está configurado no servidor.', 503);
  }
  const museImage = isVisionImage(body.muse_image) ? body.muse_image : null;
  if (!museImage) throw visionError('muse_image_required', 'Envie a foto da musa para o analisador.', 400);
  const frames = (Array.isArray(body.frames) ? body.frames : []).filter(isVisionImage).slice(0, 3);
  if (!frames.length) throw visionError('video_frames_required', 'Não foi possível extrair frames do vídeo fonte.', 400);

  const outfitMode = ['video', 'picture1', 'picture2'].includes(String(body.outfit_mode))
    ? String(body.outfit_mode)
    : 'video';
  const outfitImage = outfitMode === 'picture2' && isVisionImage(body.outfit_image) ? body.outfit_image : null;
  const cleanSkin = body.clean_skin !== false;
  const forceSkinTone = body.force_skin_tone !== false;
  const wetBody = body.wet_body === true;
  const userPrompt = String(body.user_prompt || '').slice(0, 2000);

  const system = `You are the prompt compiler for a MiniMax H3 Ref2VA character-clone video workflow. Return ONLY one complete six-section prompt in English, starting exactly with "subject_definitions:". No markdown, no code fences, no commentary.

Required sections, in this exact order:
subject_definitions:
summary:
retention_analysis:
detailed_description:
overall_soundscape:
non_diegetic_music:

Hard rules:
- Use positive phrasing. Avoid negative words such as no, not, without, never. Say "clean untattooed skin", "empty hands", "single subject".
- List every source-person trait to erase inside reconstruction zones: face, facial identity, hair, skin tone, skin texture, body shape, body proportions, tattoos, ink markings, scars, piercings, accessories, and original outfit when the outfit mode changes.
- Never describe background, water, lighting details, props or camera motion. Always write: "Scene, lighting, light position, color palette, and background strictly follow the corresponding moments in <Video 1>."
- The target video starts exactly at the first frame of <Video 1>. <Picture 1> and <Picture 2> are identity/outfit references only and never appear as standalone frames.
- <Picture 1> is the muse identity reference. <Picture 2> is the optional outfit reference.
- Outfit mode "video": keep the exact outfit, garment or swimwear from <Video 1>.
- Outfit mode "picture1": use the exact outfit, garment or swimwear from <Picture 1>.
- Outfit mode "picture2": use the exact outfit, garment or swimwear from <Picture 2>.
- If clean_skin is true: replace all tattoos, ink, scars, markings and body piercings from the source person with clean, unmarked, tattoo-free, piercing-free natural skin matching the muse, across arms, forearms, wrists, shoulders, neck, chest, ribs, back, torso, waist, belly, navel, hips, thighs and legs.
- If force_skin_tone is true: use the muse's exact skin tone, complexion, ethnicity, skin texture and pores; replace the source person's skin tone completely.
- If wet_body is true: render the muse with wet, glistening skin and visible water droplets; her hair is wet; keep the wet skin and wet hair look consistent throughout the clip.
- Keep the exact motion, poses, choreography, hand gestures, timing and framing of <Video 1>.
- <Picture 1> and <Picture 2> tags may appear only in subject_definitions.`;

  const text = [
    `outfit_mode: ${outfitMode}`,
    `clean_skin: ${cleanSkin}`,
    `force_skin_tone: ${forceSkinTone}`,
    `wet_body: ${wetBody}`,
    `user_prompt: ${userPrompt || '(none)'}`,
    '',
    'Image order for this request:',
    '1) muse identity reference = <Picture 1>',
    outfitImage ? '2) outfit reference = <Picture 2>' : '2) no separate outfit image',
    `Next ${frames.length} image(s) = keyframes from <Video 1>.`,
    'Write the final prompt now.'
  ].join('\n');

  const content = [{ type: 'text', text }];
  content.push({ type: 'image_url', image_url: { url: museImage } });
  if (outfitImage) content.push({ type: 'image_url', image_url: { url: outfitImage } });
  for (const frame of frames) content.push({ type: 'image_url', image_url: { url: frame } });

  const res = await fetch(OPENROUTER_API, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${OPENROUTER_API_KEY}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': 'https://www.ghostlens.cloud',
      'X-Title': 'GhostLens Prompt Enhancer'
    },
    body: JSON.stringify({
      model: OPENROUTER_VISION_MODEL,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content }
      ],
      temperature: 0.2,
      max_tokens: 2400
    })
  });
  const raw = await res.text();
  let data = null;
  try { data = raw ? JSON.parse(raw) : null; } catch { data = null; }
  if (!res.ok || !data || data.error) {
    const providerMessage = data && data.error && (data.error.message || data.error.code);
    const needsCredits = res.status === 402 || (data && data.error && Number(data.error.code) === 402);
    console.warn('[vision] openrouter:', res.status, String(providerMessage || raw).slice(0, 240));
    throw visionError(
      needsCredits ? 'vision_credits_required' : 'vision_provider_error',
      needsCredits
        ? 'Adicione créditos no OpenRouter para usar o analisador de vídeo.'
        : 'O analisador de vídeo não respondeu agora. Tente novamente.',
      needsCredits ? 402 : 502
    );
  }
  const message = data.choices && data.choices[0] && data.choices[0].message;
  let prompt = message && message.content;
  if (Array.isArray(prompt)) prompt = prompt.map((part) => (part && part.text) || '').join('');
  prompt = String(prompt || '')
    .replace(/^```(?:text|markdown)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  if (!/^subject_definitions:/i.test(prompt)) {
    throw visionError('vision_invalid_prompt', 'O analisador retornou um prompt inválido. Tente novamente.', 502);
  }
  return { prompt, model: data.model || OPENROUTER_VISION_MODEL, usage: data.usage || null };
}

module.exports = async (req, res) => {
  setCors(res, 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') return res.status(200).end();

  if (req.method === 'GET') {
    const queryAction = String((req.query && req.query.action) || '').trim();
    if (queryAction === 'creator_catalog') {
      return res.status(200).json({ models: getCreatorCatalog() });
    }
    return res.status(200).json({
      status: 'online',
      service: 'GhostLens Media Proxy 1.2',
      wavespeed: WAVESPEED_API_KEY ? 'configured' : 'not_configured',
      creator: creatorConfigured ? 'configured' : 'not_configured',
      runninghub: process.env.RUNNINGHUB_API_KEY ? 'configured' : 'not_configured',
      prompt_enhancer: OPENROUTER_API_KEY ? 'configured' : 'not_configured',
      workflows_loaded: getRunningHubCatalog().length,
      vision: visionConfigured ? 'configured' : 'not_configured'
    });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'method_not_allowed' });
  }

  if (!SUPABASE_SERVICE_ROLE_KEY) {
    console.error('[wavespeed_proxy] Supabase não configurado');
    return res.status(503).json({ error: 'proxy_not_configured' });
  }

  try {
    const authHeader = String(req.headers.authorization || '');
    const token = authHeader.replace(/^Bearer\s+/i, '').trim();
    if (!token) return res.status(401).json({ error: 'unauthorized' });

    const user = await getSupabaseUser(token);
    if (!user || !user.email) return res.status(401).json({ error: 'unauthorized' });

    if (!(await isEntitled(user))) {
      return res.status(403).json({
        error: 'entitlement_required',
        message: 'É necessário ter uma licença ativa ou créditos na carteira para usar 4K/8K.'
      });
    }

    try {
      const limit = await enforceRateLimit(`wavespeed-user:${user.id}`, 120, 600);
      if (!limit.allowed) {
        return res.status(429).json({ error: 'rate_limited', reset_at: limit.reset_at });
      }
    } catch (rateErr) {
      console.warn('[wavespeed_proxy] rate limit indisponível:', rateErr.message);
    }

    const body = req.body || {};
    const action = String(body.action || '').trim();

    if (action === 'personas_list') {
      try {
        const personas = await listPersonasForUser(user);
        return res.status(200).json({ personas });
      } catch (err) {
        console.warn('[personas] list:', err.message);
        return res.status(503).json({ error: 'personas_not_configured', message: 'Rode o arquivo PERSONAS_LORA.sql no Supabase.' });
      }
    }

    if (action === 'personas_upsert') {
      try {
        const persona = await upsertPersonaForUser(user, body);
        return res.status(200).json({ persona });
      } catch (err) {
        console.warn('[personas] upsert:', err.message);
        return res.status(503).json({ error: 'personas_not_configured', message: 'Rode o arquivo PERSONAS_LORA.sql no Supabase.' });
      }
    }

    if (action === 'persona_lora_status') {
      try {
        const persona = await getPersonaForUser(user, body.persona_id || body.client_key);
        return res.status(200).json({
          has_lora: Boolean(persona && persona.lora_name),
          lora_status: (persona && persona.lora_status) || 'none',
          lora_name: isAdminUser(user) ? ((persona && persona.lora_name) || null) : undefined
        });
      } catch (err) {
        console.warn('[personas] lora_status:', err.message);
        return res.status(503).json({ error: 'personas_not_configured', message: 'Rode o arquivo PERSONAS_LORA.sql no Supabase.' });
      }
    }

    if (action === 'personas_delete') {
      const clientKey = String(body.persona_id || body.client_key || '').trim().slice(0, 120);
      if (!clientKey) return res.status(400).json({ error: 'persona_id_required' });
      try {
        await supabaseRest(`personas?user_id=eq.${encodeURIComponent(user.id)}&client_key=eq.${encodeURIComponent(clientKey)}`, { method: 'DELETE' });
        return res.status(200).json({ deleted: true });
      } catch (err) {
        console.warn('[personas] delete:', err.message);
        return res.status(503).json({ error: 'personas_not_configured', message: 'Rode o arquivo PERSONAS_LORA.sql no Supabase.' });
      }
    }

    if (action === 'persona_lora_upload_url') {
      if (!isAdminUser(user)) return res.status(403).json({ error: 'admin_required' });
      const loraName = String(body.lora_name || '').trim().slice(0, 180);
      const md5Hex = String(body.md5_hex || '').trim().toLowerCase();
      if (!loraName.toLowerCase().endsWith('.safetensors')) {
        return res.status(400).json({ error: 'invalid_lora_file', message: 'Envie um arquivo .safetensors.' });
      }
      if (!/^[a-f0-9]{32}$/.test(md5Hex)) {
        return res.status(400).json({ error: 'invalid_md5', message: 'MD5 inválido.' });
      }
      if (!RUNNINGHUB_API_KEY) {
        return res.status(503).json({ error: 'runninghub_not_configured', message: 'Servidor de LoRA não configurado.' });
      }
      try {
        const rhRes = await fetch(`${RUNNINGHUB_BASE_URL}/api/openapi/getLoraUploadUrl`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${RUNNINGHUB_API_KEY}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ apiKey: RUNNINGHUB_API_KEY, loraName, md5Hex })
        });
        const text = await rhRes.text();
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch { data = null; }
        if (!rhRes.ok || !data || data.code !== 0 || !data.data || !data.data.fileName) {
          console.warn('[lora] upload url:', rhRes.status, text.slice(0, 300));
          return res.status(502).json({ error: 'runninghub_upload_failed', message: (data && data.msg) || 'O servidor recusou a solicitação de upload.' });
        }
        return res.status(200).json({
          file_name: data.data.fileName,
          upload_url: data.data.url
        });
      } catch (err) {
        console.warn('[lora] upload url error:', err.message);
        return res.status(502).json({ error: 'runninghub_upload_failed', message: 'Não foi possível obter a URL de upload.' });
      }
    }

    if (action === 'admin_personas_list') {
      if (!isAdminUser(user)) return res.status(403).json({ error: 'admin_required' });
      try {
        const email = String(body.email || body.target_email || '').trim().toLowerCase();
        const target = email ? await findAuthUserByEmail(email) : user;
        if (!target) return res.status(404).json({ error: 'user_not_found', message: 'Cliente não encontrado pelo e-mail.' });
        const rows = await supabaseRest(
          `personas?user_id=eq.${encodeURIComponent(target.id)}&select=id,client_key,name,lora_name,lora_status,created_at&order=created_at.asc`
        );
        return res.status(200).json({
          user: { id: target.id, email: target.email || email },
          personas: (Array.isArray(rows) ? rows : []).map((row) => ({
            id: row.id,
            client_key: row.client_key,
            name: row.name,
            lora_name: row.lora_name,
            lora_status: row.lora_status,
            has_lora: Boolean(row.lora_name)
          }))
        });
      } catch (err) {
        console.warn('[personas] admin_list:', err.message);
        return res.status(503).json({ error: 'personas_not_configured', message: 'Rode o arquivo PERSONAS_LORA.sql no Supabase.' });
      }
    }

    if (action === 'persona_set_lora') {
      if (!isAdminUser(user)) return res.status(403).json({ error: 'admin_required' });
      const rowId = String(body.id || '').trim();
      const clientKey = String(body.client_key || body.persona_id || '').trim().slice(0, 120);
      const loraName = String(body.lora_name || '').trim().slice(0, 240);
      const loraStatus = loraName ? 'ready' : 'none';
      if (!rowId && !clientKey) return res.status(400).json({ error: 'persona_id_required' });
      try {
        const targetEmail = String(body.target_email || '').trim().toLowerCase();
        const ownEmail = String(user.email || '').trim().toLowerCase();
        let targetUserId = user.id;
        if (targetEmail && targetEmail !== ownEmail) {
          const target = await findAuthUserByEmail(targetEmail);
          if (!target) return res.status(404).json({ error: 'user_not_found', message: 'Cliente não encontrado pelo e-mail.' });
          targetUserId = target.id;
        }
        const filter = rowId
          ? `personas?id=eq.${encodeURIComponent(rowId)}&user_id=eq.${encodeURIComponent(targetUserId)}`
          : `personas?user_id=eq.${encodeURIComponent(targetUserId)}&client_key=eq.${encodeURIComponent(clientKey)}`;
        const rows = await supabaseRest(filter, {
          method: 'PATCH',
          body: JSON.stringify({ lora_name: loraName || null, lora_status: loraStatus })
        });
        if ((!rows || !rows.length) && clientKey && loraName) {
          const created = await supabaseRest('personas', {
            method: 'POST',
            body: JSON.stringify({
              user_id: targetUserId,
              client_key: clientKey,
              name: String(body.name || 'Musa').slice(0, 80),
              lora_name: loraName,
              lora_status: loraStatus
            })
          });
          return res.status(200).json({ persona: created && created[0] ? created[0] : null });
        }
        return res.status(200).json({ persona: rows && rows[0] ? rows[0] : null });
      } catch (err) {
        console.warn('[personas] set_lora:', err.message);
        return res.status(503).json({ error: 'personas_not_configured', message: 'Rode o arquivo PERSONAS_LORA.sql no Supabase.' });
      }
    }

    if (action === 'creator_usage') {
      const email = String(user.email || '').toLowerCase();
      const isAdmin = (user.app_metadata && user.app_metadata.role === 'admin') || OWNER_EMAILS.includes(email);
      if (!isAdmin) return res.status(403).json({ error: 'admin_required' });
      const usage = await getCreatorUsage();
      return res.status(usage.configured === false ? 503 : 200).json(usage);
    }

    if (action === 'creator_prompt_enhance') {
      try {
        const result = await enhanceCreatorPrompt(body);
        return res.status(200).json(result);
      } catch (err) {
        console.warn('[vision] enhance:', err.message);
        return res.status(err.status || 502).json({ error: err.code || 'vision_failed', message: err.message });
      }
    }

    if (action === 'creator_generate') {
      const email = String(user.email || '').toLowerCase();
      const freeAccess = (user.app_metadata && user.app_metadata.role === 'admin') || OWNER_EMAILS.includes(email);
      let persona = null;
      try {
        persona = await getPersonaForUser(user, body.persona_id);
      } catch (personaErr) {
        console.warn('[creator] persona lookup:', personaErr.message);
      }
      const dbLora = String((persona && persona.lora_name) || '');
      const bodyLora = String(body.lora_musa || body.lora_name || '');
      const workflowKey = String(body.workflow_key || body.model || '');
      // Workflows com LoRA opcional (Provador e Upscale 4 MP):
      // - "Sem LoRA": ignora qualquer LoRA do navegador.
      // - "Com LoRA": exige o LoRA de API calibrado da persona.
      const isOptionalLora = workflowKey === 'eros_image_outfit_ref' || workflowKey === 'eros_image_upscale_4mp' || workflowKey === 'eros_image_relight' || workflowKey === 'eros_image_face_swap' || workflowKey === 'eros_image_face_swap_mass' || workflowKey === 'eros_image_face_swap_hot' || workflowKey === 'eros_image_inpaint_flux3' || workflowKey === 'eros_image_upscale_skin' || workflowKey === 'ghost_video_fast' || workflowKey === 'ghost_video_hd';
      const useOptionalLora = body.use_lora === true || body.use_lora === 'true';
      if (isOptionalLora) {
        if (!useOptionalLora) {
          body.lora_musa = '';
          body.lora_name = '';
          body.lora_file = undefined;
        } else if (dbLora.includes('api-lora-')) {
          body.lora_musa = dbLora;
          body.lora_name = dbLora;
          body.lora_file = undefined;
        } else if (freeAccess && bodyLora.includes('api-lora-')) {
          // Admin/owner testando um arquivo da API diretamente.
        } else {
          return res.status(400).json({
            error: 'lora_not_ready',
            message: 'Esta persona não tem LoRA calibrado. Desmarque "Usar LoRA" ou calibre a persona antes de gerar.'
          });
        }
      } else if (dbLora.includes('api-lora-')) {
        body.lora_musa = dbLora;
        body.lora_name = dbLora;
        body.lora_file = undefined;
      } else if (freeAccess && bodyLora.includes('api-lora-')) {
        // Admin/owner testando um arquivo da API diretamente.
      } else {
        return res.status(400).json({
          error: 'lora_not_ready',
          message: 'Esta persona ainda não tem LoRA calibrado. Faça a calibração/upload antes de gerar.'
        });
      }
      routeAutoLoraVariant(body);
      const credits = estimateCreatorCredits(body);
      let debit = { ok: true, amount: 0, new_balance: null };

      if (credits > 0 && !freeAccess) {
        try {
          debit = await debitCreatorCredits(user, credits, `GhostCreator ${body.workflow_key || body.model || 'geração'} (${credits} créditos)`);
        } catch (debitErr) {
          console.error('[creator] debit:', debitErr.message);
          return res.status(502).json({ error: 'wallet_unavailable', message: 'Não foi possível debitar os créditos agora. Tente novamente.' });
        }
        if (!debit.ok) {
          return res.status(402).json({
            error: 'insufficient_credits',
            message: `Saldo insuficiente. Esta geração custa ${credits} créditos (R$ ${(credits * 0.01).toFixed(2).replace('.', ',')}).`,
            required_credits: credits,
            current_balance: debit.balance
          });
        }
      }

      try {
        const result = await generateCreatorImage(body, user);
        if (debit.amount > 0 && result.status !== 200) {
          await refundCreatorCredits(user, debit.amount, `Estorno GhostCreator (${credits} créditos)`);
        }
        if (result.payload && typeof result.payload === 'object') {
          result.payload.credits_charged = freeAccess ? 0 : credits;
          result.payload.new_balance = debit.new_balance;
        }
        await logGhostGenerationStart({ user, body, result, credits, freeAccess });
        return res.status(result.status).json(result.payload);
      } catch (genErr) {
        if (debit.amount > 0) {
          await refundCreatorCredits(user, debit.amount, `Estorno GhostCreator (${credits} créditos)`);
        }
        await logGhostGenerationStart({
          user,
          body,
          result: { status: 500, payload: { error: 'exception', message: genErr.message } },
          credits,
          freeAccess
        });
        throw genErr;
      }
    }

    if (action === 'creator_vision') {
      const result = await generateCreatorFromVision(body, user);
      return res.status(result.status).json(result.payload);
    }

    if (action === 'carousel_director') {
      const result = await planCarouselDirector(body);
      return res.status(result.status).json(result.payload);
    }

    if (action === 'creator_status') {
      const result = await queryCreatorTask(body.task_id);
      if (result.status === 200 && result.payload) {
        await logGhostGenerationFinish(body.task_id, result.payload);
      }
      return res.status(result.status).json(result.payload);
    }

    if (!WAVESPEED_API_KEY) {
      return res.status(503).json({
        error: 'provider_not_configured',
        message: 'WAVESPEED_API_KEY não configurada no servidor.'
      });
    }

    if (action === 'upload_ticket') {
      const filename = String(body.filename || 'ghostlens_video.mp4').slice(0, 180);
      const size = Number(body.size) || 0;
      if (!size || size > 250 * 1024 * 1024) {
        return res.status(400).json({ error: 'invalid_file_size' });
      }
      const data = await wavespeed('media/uploads', {
        method: 'POST',
        body: JSON.stringify({ filename, size })
      });
      return res.status(200).json({ data: data && data.data ? data.data : data });
    }

    if (action === 'infer') {
      const kind = String(body.kind || 'fps');
      const downloadUrl = String(body.download_url || '');
      if (!isAllowedDownloadUrl(downloadUrl)) {
        return res.status(400).json({ error: 'invalid_download_url' });
      }
      const endpoint = kind === 'upscale'
        ? 'wavespeed-ai/video-upscaler'
        : 'wavespeed-ai/video-fps-increaser';
      const payload = kind === 'upscale'
        ? { video: downloadUrl, target_resolution: '4k' }
        : { video: downloadUrl, target_fps: 60 };
      const data = await wavespeed(endpoint, {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      return res.status(200).json({ data: data && data.data ? data.data : data });
    }

    if (action === 'poll') {
      const pollUrl = String(body.poll_url || '');
      if (!isAllowedPollUrl(pollUrl)) {
        return res.status(400).json({ error: 'invalid_poll_url' });
      }
      const data = await wavespeed(pollUrl.replace(`${WAVESPEED_API}/`, ''), { method: 'GET' });
      return res.status(200).json(data);
    }

    if (action === 'tts') {
      const text = String(body.text || '').trim();
      if (!text || text.length > TTS_MAX_CHARS) {
        return res.status(400).json({ error: 'invalid_tts_text', max_chars: TTS_MAX_CHARS });
      }
      const voice = String(body.voice || 'Vivian');
      if (!TTS_VOICES.has(voice)) {
        return res.status(400).json({ error: 'invalid_tts_voice' });
      }
      const requestedLanguage = String(body.language || 'auto');
      const language = TTS_LANGUAGES.has(requestedLanguage) ? requestedLanguage : 'auto';
      const style = String(body.style || '').slice(0, 300).trim();

      try {
        const limit = await enforceRateLimit(`tts-user:${user.id}`, 10, 600);
        if (!limit.allowed) {
          return res.status(429).json({ error: 'rate_limited', reset_at: limit.reset_at });
        }
      } catch (rateErr) {
        console.warn('[wavespeed_proxy] rate limit TTS indisponível:', rateErr.message);
      }

      const payload = { text, voice, language };
      if (style) payload.style_instruction = style;
      const data = await wavespeed(TTS_MODEL, {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      return res.status(200).json({ data: data && data.data ? data.data : data });
    }

    if (action === 'fetch_audio') {
      const audioUrl = String(body.url || '');
      if (!isAllowedDownloadUrl(audioUrl)) {
        return res.status(400).json({ error: 'invalid_audio_url' });
      }
      const audioRes = await fetch(audioUrl);
      if (!audioRes.ok) {
        return res.status(502).json({ error: 'audio_unavailable' });
      }
      const contentLength = Number(audioRes.headers.get('content-length') || 0);
      if (contentLength > TTS_MAX_AUDIO_BYTES) {
        return res.status(413).json({ error: 'audio_too_large' });
      }
      const buffer = Buffer.from(await audioRes.arrayBuffer());
      if (buffer.length > TTS_MAX_AUDIO_BYTES) {
        return res.status(413).json({ error: 'audio_too_large' });
      }
      res.setHeader('Content-Type', audioRes.headers.get('content-type') || 'audio/mpeg');
      res.setHeader('Content-Length', String(buffer.length));
      return res.status(200).send(buffer);
    }

    return res.status(400).json({ error: 'invalid_action' });
  } catch (err) {
    console.error('[wavespeed_proxy] erro:', err.status || '', err.message);
    return res.status(502).json({ error: 'wavespeed_unavailable' });
  }
};
