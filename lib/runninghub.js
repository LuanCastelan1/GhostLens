// ============================================================================
// GhostLens • RunningHub workflow adapter
//
// Cada IA do GhostCreator é um workflow publicado no RunningHub.
// O cliente nunca vê workflowId, ComfyUI, nodeId ou safetensors.
//
// Env:
//   RUNNINGHUB_API_KEY        chave da API
//   RUNNINGHUB_BASE_URL       default https://www.runninghub.cn
//   RUNNINGHUB_WORKFLOWS      JSON inline (opcional)
//   RUNNINGHUB_WORKFLOWS_FILE caminho do JSON (default RUNNINGHUB_WORKFLOWS.json)
// ============================================================================
'use strict';

const fs = require('fs');
const path = require('path');
const { storeMedia } = require('./storage');

const RUNNINGHUB_API_KEY = process.env.RUNNINGHUB_API_KEY || '';
const RUNNINGHUB_BASE_URL = (process.env.RUNNINGHUB_BASE_URL || 'https://www.runninghub.cn').replace(/\/+$/, '');
const DEFAULT_INSTANCE = process.env.RUNNINGHUB_INSTANCE_TYPE || 'plus';

// GhostFlash = prioridade alta (fila pessoal/instância maior)
// GhostLite  = fila econômica (instância padrão)
const SPEED_MODE_CONFIG = {
  ghostflash: { instanceType: 'ultra', usePersonalQueue: true },
  ghostlite: { instanceType: 'default', usePersonalQueue: false }
};

function parseRegistry(raw) {
  if (!raw || !String(raw).trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (err) {
    console.warn('[runninghub] registry inválido:', err.message);
    return {};
  }
}

let DEFAULT_WORKFLOWS = {};
try {
  DEFAULT_WORKFLOWS = require('../RUNNINGHUB_WORKFLOWS.default.json');
} catch (err) {
  console.warn('[runninghub] registry default indisponível:', err.message);
}

function loadRegistry() {
  let registry = { ...DEFAULT_WORKFLOWS };
  try {
    const file = process.env.RUNNINGHUB_WORKFLOWS_FILE || path.join(process.cwd(), 'RUNNINGHUB_WORKFLOWS.json');
    if (fs.existsSync(file)) {
      registry = { ...registry, ...parseRegistry(fs.readFileSync(file, 'utf8')) };
    }
  } catch (err) {
    console.warn('[runninghub] registry file:', err.message);
  }
  if (process.env.RUNNINGHUB_WORKFLOWS) {
    registry = { ...registry, ...parseRegistry(process.env.RUNNINGHUB_WORKFLOWS) };
  }
  return registry;
}

function getRunningHubCatalog() {
  const registry = loadRegistry();
  return Object.entries(registry).map(([id, cfg]) => ({
    id,
    name: cfg.name || id,
    provider: 'runninghub',
    mode: cfg.mode || 'image',
    tags: Array.isArray(cfg.tags) ? cfg.tags : [],
    credits: Number(cfg.credits) || 0,
    creditsPerPhoto: Number(cfg.creditsPerPhoto) || 0,
    cost_label: cfg.cost_label || `${Number(cfg.credits) || 0} créditos`,
    status: (cfg.workflowId || Object.values(cfg.workflowIdsByCount || {}).some(Boolean)) ? 'live' : 'draft',
    hidden: Boolean(cfg.hidden),
    badge: cfg.badge || cfg.name || id,
    button: cfg.button || 'Gerar',
    control: cfg.control || '',
    description: cfg.description || '',
    speed_modes: Array.isArray(cfg.speedModes) ? cfg.speedModes : ['ghostflash', 'ghostlite'],
    default_speed_mode: cfg.defaultSpeedMode || 'ghostflash',
    speed_mode_credits: cfg.speedModeCredits || {},
    speed_instance_types: cfg.speedInstanceTypes || {},
    supports_swap: Boolean(cfg.swapInputs),
    vision_ready: Boolean(cfg.vision && cfg.vision.enabled !== false),
    result_mode: cfg.resultMode || 'image',
    required_assets: Array.isArray(cfg.requiredAssets) ? cfg.requiredAssets : []
  }));
}

function parseAssetDataUrl(dataUrl) {
  const match = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,(.+)$/i.exec(String(dataUrl || ''));
  if (!match) throw new Error('invalid_asset');
  const contentType = match[1].toLowerCase();
  const buffer = Buffer.from(match[2], 'base64');
  if (!buffer.length) throw new Error('invalid_asset_size');
  return { buffer, contentType };
}

function extensionFor(contentType) {
  if (contentType === 'image/png') return 'png';
  if (contentType === 'image/webp') return 'webp';
  if (contentType === 'video/mp4') return 'mp4';
  if (contentType === 'video/webm') return 'webm';
  if (contentType === 'video/quicktime') return 'mov';
  if (contentType === 'audio/mpeg' || contentType === 'audio/mp3') return 'mp3';
  if (contentType === 'audio/wav' || contentType === 'audio/wave' || contentType === 'audio/x-wav') return 'wav';
  if (contentType === 'audio/ogg') return 'ogg';
  if (contentType === 'audio/mp4' || contentType === 'audio/x-m4a' || contentType === 'audio/m4a') return 'm4a';
  if (contentType === 'audio/aac') return 'aac';
  if (contentType === 'audio/flac') return 'flac';
  if (contentType === 'application/zip' || contentType === 'application/x-zip-compressed') return 'zip';
  return 'jpg';
}

function makeForm(buffer, contentType, filename) {
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: contentType }), filename);
  return form;
}

async function resolveAssetBuffer(dataUrlOrUrl) {
  const raw = String(dataUrlOrUrl || '').trim();
  if (/^https?:\/\//i.test(raw)) {
    const remote = await fetch(raw);
    if (!remote.ok) throw new Error(`asset_fetch_failed_${remote.status}`);
    const contentType = String(remote.headers.get('content-type') || 'application/octet-stream').split(';')[0].trim().toLowerCase();
    const buffer = Buffer.from(await remote.arrayBuffer());
    if (!buffer.length) throw new Error('invalid_asset_size');
    return { buffer, contentType };
  }
  return parseAssetDataUrl(raw);
}

async function uploadAsset(dataUrl, kind = 'image', needsFileName = false) {
  const { buffer, contentType } = await resolveAssetBuffer(dataUrl);
  const limit = kind === 'video' ? 100 * 1024 * 1024 : (kind === 'zip' ? 50 * 1024 * 1024 : 20 * 1024 * 1024);
  if (buffer.length > limit) throw new Error('asset_too_large');
  const filename = `ghostlens-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.${extensionFor(contentType)}`;

  // v2 upload: retorna download_url (para nós LoadImageFromUrl)
  const res = await fetch(`${RUNNINGHUB_BASE_URL}/openapi/v2/media/upload/binary`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${RUNNINGHUB_API_KEY}` },
    body: makeForm(buffer, contentType, filename)
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (res.ok && data && data.code === 0 && data.data) {
    const value = data.data.download_url || data.data.fileName || data.data.file_name;
    if (value && (!needsFileName || data.data.fileName || data.data.file_name)) {
      return {
        value,
        url: data.data.download_url || value,
        fileName: data.data.fileName || data.data.file_name || null,
        contentType
      };
    }
  }

  // Fallback legacy: retorna fileName (para nós LoadImage / VHS_LoadVideo / RHUploadZip)
  const legacy = await fetch(`${RUNNINGHUB_BASE_URL}/task/openapi/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${RUNNINGHUB_API_KEY}` },
    body: makeForm(buffer, contentType, filename)
  });
  const legacyText = await legacy.text();
  let legacyData = null;
  try { legacyData = legacyText ? JSON.parse(legacyText) : null; } catch { legacyData = null; }
  if (legacy.ok && legacyData && legacyData.code === 0 && legacyData.data) {
    const value = legacyData.data.fileName || legacyData.data.file_name || legacyData.data.download_url;
    if (value && (!needsFileName || legacyData.data.fileName || legacyData.data.file_name)) {
      return {
        value,
        url: legacyData.data.download_url || value,
        fileName: legacyData.data.fileName || legacyData.data.file_name || null,
        contentType
      };
    }
  }

  throw new Error(`upload_failed_${res.status}`);
}

function pickAsset(assets, key) {
  return assets[key] || null;
}

function assetValueFor(mapping, asset) {
  if (!asset) return undefined;
  return mapping.assetValue === 'fileName' ? asset.fileName : asset.value;
}

function aspectDimensions(value) {
  const ratio = String(value || '').trim();
  const map = {
    '1:1': { width: 1024, height: 1024 },
    '3:4': { width: 896, height: 1152 },
    '4:5': { width: 896, height: 1120 },
    '9:16': { width: 768, height: 1344 },
    '4:3': { width: 1152, height: 896 },
    '16:9': { width: 1344, height: 768 }
  };
  return map[ratio] || null;
}

function aspectDimensions2K(value) {
  const ratio = String(value || '').trim();
  const map = {
    '1:1': { width: 1568, height: 1568 },
    '3:4': { width: 1344, height: 1792 },
    '4:5': { width: 1408, height: 1760 },
    '9:16': { width: 1152, height: 2048 },
    '4:3': { width: 1792, height: 1344 },
    '16:9': { width: 2048, height: 1152 }
  };
  return map[ratio] || null;
}

function buildCloneT8Prompt(body) {
  const custom = String(body.prompt || body.user_prompt || '').trim();
  const customIsFullPrompt = /^subject_definitions:/i.test(custom);

  const outfitMode = String(body.outfit_mode || 'ref1');
  const useVideoOutfit = outfitMode === 'video';
  const cleanSkin = body.clean_skin !== false;
  const forceSkin = body.force_skin_tone !== false;
  const wetBody = body.wet_body === true;

  const outfitLine = useVideoOutfit
    ? 'Use the exact outfit, garment or swimwear worn by the original woman in <Video 1>.'
    : 'Use the exact outfit, garment or swimwear shown in <Picture 1>, including its colors, print, cut, straps and hardware.';

  const summary = `summary:
[video editing + full-body character replacement] The target video starts exactly at the first frame of <Video 1>. Replace the ENTIRE woman in <Video 1> — face, facial identity, hair, skin tone, skin texture, body shape and body proportions — with <Subject 1> from <Picture 1>. <Picture 1> is the complete identity and outfit reference: face, hair, skin, body and the exact outfit. ${outfitLine} Preserve the exact pose, choreography, movements, hand gestures, camera framing, camera movement, timing, lighting and background environment of <Video 1>.`;

  const startRules = `start_frame_rules:
- Output frame 1 is <Video 1> frame 1 with <Subject 1> replacing the original woman.
- The first frame composition, camera angle, background, setting and lighting come from <Video 1>, never from <Picture 1>.
- <Picture 1> is an identity and outfit reference only; never use it as the first frame, background or scene.`;

  const rules = [
    'skin_and_body_rules:',
    '- Face, facial identity, hair, skin tone, skin texture, freckles, body shape and body proportions come from <Picture 1>.',
    `- ${outfitLine}`,
    cleanSkin ? '- REMOVE all tattoos, tattoo ink, scars, markings and body piercings belonging to the original woman in <Video 1>. Reconstruct clean natural unmarked skin matching <Subject 1>\'s skin tone and pores.' : '',
    forceSkin ? '- Use <Subject 1>\'s exact skin tone, complexion, ethnicity and skin texture from <Picture 1>; replace the original person\'s skin tone completely.' : '',
    wetBody ? '- WET BODY LOOK: <Subject 1>\'s skin is wet and glistening with visible water droplets; her hair is wet; keep the wet skin and wet hair look consistent throughout the clip.' : '',
    '- Keep the exact background, lighting and camera of <Video 1>.',
    '- No identity drift, no face morphing, no extra people, no distorted hands, no plastic skin.'
  ].filter(Boolean).join('\n');

  const negative = 'negative_constraints:\nNo frame from <Picture 1>, no background from <Picture 1>, no tattoos from <Video 1>, no piercings from <Video 1>, no original outfit from <Video 1>, no original face from <Video 1>, no original hair from <Video 1>, no original skin tone from <Video 1>, no original body from <Video 1>, no cuts.';

  const extra = custom && !customIsFullPrompt ? `\n\nadditional_instructions:\n${custom}` : '';
  return `${summary}\n\n${startRules}\n\n${rules}\n\n${negative}${extra}`;
}

function buildReplayPrompt(body) {
  const custom = String(body.prompt || '').trim();
  if (custom) return custom;
  if (String(body.outfit_mode || 'ref1') !== 'video') return '';
  return `body_swap: subject_definitions: <Subject 1> is the adult woman shown in <Picture 1>, whose complete identity, face, facial structure, head, hair, skin, body shape and proportions define the replacement character. The guide video provides the original scene, the original clothing, and the performance: preserve its background, environment, lighting, camera, framing, timing, body pose, hand and arm movements, head rotation, gaze direction, lip movement and facial expressions frame by frame. Only the original woman tracked in the guide video is replaced: her face, hair and body become <Subject 1>, while her original clothing from the guide video stays unchanged. summary: [video generation + reference] Replace the original woman in the guide video with <Subject 1>, keeping the original scene, camera, original clothing and complete motion and performance. detailed_description: [Shot 1] <Subject 1> takes the exact place of the original woman and follows the same timing, body pose, gestures, head motion, gaze and expressions, while retaining the complete identity from <Picture 1> and wearing the exact original outfit from the guide video in every frame. Do not retain any part of the original woman's face, hair or body appearance. Preserve the original clothing, background, lighting, colors and camera. Prevent identity drift, clothing changes, texture crawling, flicker and face blending.`;
}

function buildNodeInfoList(config, body, assets) {
  const list = [];
  const inputs = config.inputs || {};
  const requestedCount = Math.max(1, Math.min(4, Number(body.num_photos !== undefined ? body.num_photos : body.batch_size) || 4));
  const dims = config.dimensionPreset === '2k'
    ? aspectDimensions2K(body.aspect_ratio)
    : aspectDimensions(body.aspect_ratio);
  if (dims) {
    if (body.width === undefined || body.width === null || body.width === '') body.width = dims.width;
    if (body.height === undefined || body.height === null || body.height === '') body.height = dims.height;
  }

  for (const [key, mapping] of Object.entries(inputs)) {
    if (!mapping || !mapping.nodeId || !mapping.fieldName) continue;
    // Só preenche os nós das variantes ativas (1X, 2X, 3X ou 4X).
    if (mapping.minPhotos && requestedCount < Number(mapping.minPhotos)) continue;
    let value;

    if (mapping.source === 'prompt' || key === 'prompt') {
      value = body.prompt;
      if (value && config.promptSuffix) value = `${value}, ${config.promptSuffix}`;
    } else if (mapping.source && /^prompt_\d+$/.test(mapping.source)) {
      const promptIndex = Number(mapping.source.split('_')[1]) - 1;
      const prompts = Array.isArray(body.prompts) ? body.prompts : [];
      value = prompts[promptIndex] || body[mapping.source] || '';
      if (value && config.promptSuffix) value = `${value}, ${config.promptSuffix}`;
    } else if (mapping.source === 'negative_prompt' || key === 'negative_prompt') {
      value = body.negative_prompt;
    } else if (mapping.source === 'persona_lora') {
      value = body.lora_musa || body.lora_file || body.lora_name || mapping.default || '';
    } else if (mapping.presets) {
      const presetKey = mapping.presetKey || 'lens';
      const presetValue = body[presetKey] || (presetKey === 'lens' ? body.checkpoint : '') || body[key] || '';
      value = mapping.presets[presetValue] || presetValue || mapping.default || '';
    } else if (mapping.assetKey) {
      value = assetValueFor(mapping, pickAsset(assets, mapping.assetKey));
    } else if (mapping.asset === 'image' || key === 'image') {
      value = assetValueFor(mapping, assets.image || assets.reference_1);
    } else if (key.startsWith('reference_')) {
      value = assetValueFor(mapping, assets[key] || assets[`reference_${Number(key.split('_')[1]) || 1}`]);
    } else if (mapping.asset === 'zip' || key === 'zip') {
      value = assetValueFor(mapping, assets.zip);
    } else if (mapping.asset === 'video' || key === 'video' || key === 'motion_video') {
      value = assetValueFor(mapping, assets.motion_video || assets.video);
    } else if (mapping.asset === 'lora' || key === 'lora' || key === 'lora_name') {
      value = body.lora_file || body.lora_name || config.defaultLora || '';
    } else if (key === 'lora_weight' || key === 'strength_model') {
      value = body.lora_weight !== undefined ? Number(body.lora_weight) : (config.defaultLoraWeight || 1.0);
    } else if (key === 'seed') {
      value = body.seed !== undefined ? Number(body.seed) : Math.floor(Math.random() * 1000000000);
    } else {
      value = body[key];
    }

    if ((value === undefined || value === null || value === '') && mapping.default !== undefined) {
      value = mapping.default;
    }

    if (mapping.weightField) {
      const weightKey = key === 'lora_base' ? 'realism_weight' : `${key}_weight`;
      const weight = body[weightKey] !== undefined
        ? Number(body[weightKey])
        : (mapping.defaultWeight !== undefined ? Number(mapping.defaultWeight) : 1);
      if (value !== undefined && value !== null && value !== '') {
        list.push({ nodeId: String(mapping.nodeId), fieldName: String(mapping.fieldName), fieldValue: String(value) });
      }
      list.push({ nodeId: String(mapping.nodeId), fieldName: String(mapping.weightField), fieldValue: weight });
      continue;
    }

    if ((value === undefined || value === null || value === '') && config.workflowId === '2134794901874380801') {
      if (['reference_image_2', 'reference_image_3', 'reference_image_4', 'reference_image_5', 'reference_image_6', 'audio_1', 'audio_2', 'audio_3'].includes(key)) {
        value = 'None';
      }
    }

    if (value === undefined || value === null || value === '') continue;
    if (mapping.type === 'number' || ['lora_weight', 'seed', 'width', 'height', 'length', 'duration', 'batch_size', 'steps', 'control_strength', 'cfg'].includes(key)) {
      value = Number(value);
    }
    list.push({ nodeId: String(mapping.nodeId), fieldName: String(mapping.fieldName), fieldValue: value });
  }

  // Flags de swap/retoque definidas no workflow (remove_tattoos, remove_watermark etc.)
  if (config.swapInputs && typeof config.swapInputs === 'object') {
    for (const [flag, mapping] of Object.entries(config.swapInputs)) {
      if (!mapping || !mapping.nodeId || !mapping.fieldName) continue;
      if (body[flag] === undefined) continue;
      list.push({
        nodeId: String(mapping.nodeId),
        fieldName: String(mapping.fieldName),
        fieldValue: Boolean(body[flag])
      });
    }
  }

  // Overrides estáticos opcionais (presets de lente, sampler etc.)
  if (Array.isArray(config.extraNodes)) {
    for (const node of config.extraNodes) {
      if (node && node.nodeId && node.fieldName) {
        list.push({ nodeId: String(node.nodeId), fieldName: String(node.fieldName), fieldValue: node.fieldValue });
      }
    }
  }

  return list;
}

async function buildAssets(config, body) {
  const assets = {};
  if (config.assets && typeof config.assets === 'object') {
    for (const [assetKey, spec] of Object.entries(config.assets)) {
      const bodyKey = spec.bodyKey || assetKey;
      const raw = body[bodyKey];
      if (!raw) continue;
      const needsFileName = Object.values(config.inputs || {}).some(
        (mapping) => mapping?.assetKey === assetKey && mapping.assetValue === 'fileName'
      );
      assets[assetKey] = await uploadAsset(raw, spec.type || 'image', needsFileName);
    }
  }

  const references = Array.isArray(body.references) ? body.references : [];
  for (let index = 0; index < references.length; index += 1) {
    const key = `reference_${index + 1}`;
    if (!assets[key]) assets[key] = await uploadAsset(references[index], 'image');
  }
  if (config.defaultAssetAliases && typeof config.defaultAssetAliases === 'object') {
    for (const [target, source] of Object.entries(config.defaultAssetAliases)) {
      if (!assets[target] && assets[source]) assets[target] = assets[source];
    }
  }
  if (!assets.image && assets.reference_1) assets.image = assets.reference_1;
  return assets;
}

async function getRunningHubAccountStatus() {
  if (!RUNNINGHUB_API_KEY) return { configured: false, error: 'not_configured' };
  try {
    const res = await fetch(`${RUNNINGHUB_BASE_URL}/uc/openapi/accountStatus`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${RUNNINGHUB_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ apikey: RUNNINGHUB_API_KEY }),
      signal: AbortSignal.timeout(5000)
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!res.ok || !data || data.code !== 0) {
      return {
        configured: true,
        error: 'account_status_failed',
        status: res.status,
        message: data && data.msg ? data.msg : 'Falha ao consultar a conta do servidor.'
      };
    }
    const d = data.data || {};
    return {
      configured: true,
      remain_coins: d.remainCoins,
      remain_money: d.remainMoney,
      current_tasks: d.currentTaskCounts,
      currency: d.currency,
      api_type: d.apiType
    };
  } catch (err) {
    return { configured: true, error: 'account_status_failed', message: err.message };
  }
}

function costFields(data) {
  const d = (data && data.data) || {};
  const usage = (data && data.usage)
    || (d && d.usage)
    || (Array.isArray(data && data.taskUsageList) && data.taskUsageList[0] && data.taskUsageList[0].usage)
    || {};
  return {
    consume_coins: (data && data.consumeCoins) ?? (d.consumeCoins) ?? usage.consumeCoins ?? null,
    consume_money: (data && data.consumeMoney) ?? (d.consumeMoney) ?? usage.consumeMoney ?? null,
    task_cost_time: (data && data.taskCostTime) ?? (d.taskCostTime) ?? usage.taskCostTime ?? null,
    charged_point: (data && data.chargedPoint) ?? (d.chargedPoint) ?? usage.chargedPoint ?? null
  };
}

async function startRunningHubWorkflow(body, user) {
  if (!RUNNINGHUB_API_KEY) {
    return {
      status: 503,
      payload: { error: 'provider_not_configured', message: 'Servidor de geração não configurado.' }
    };
  }

  const registry = loadRegistry();
  const key = String(body.engine_key || body.workflow_key || body.model || '').trim();
  const config = registry[key];

  if (['ghost_video_fast', 'ghost_video_hd'].includes(key) && body.video_resolution !== undefined) {
    const presets = new Map([
      ['720p', { '3:4': [960, 1280], '9:16': [704, 1280], '16:9': [1280, 704], '1:1': [704, 704] }],
      ['1080p', { '3:4': [1440, 1920], '9:16': [1088, 1920], '16:9': [1920, 1088], '1:1': [1088, 1088] }],
      ['2k', { '3:4': [1536, 2048], '9:16': [1152, 2048], '16:9': [2048, 1152], '1:1': [2048, 2048] }]
    ]);
    const ratio = String(body.aspect_ratio || '9:16');
    const resolution = presets.get(body.video_resolution)?.[ratio];
    if (!Array.isArray(resolution)) {
      return { status: 400, payload: { error: 'invalid_resolution', message: 'Selecione uma proporção e resolução de vídeo válidas.' } };
    }
    [body.width, body.height] = resolution;
  }

  if (config && config.promptBuilder === 'clone_t8') {
    body.prompt = buildCloneT8Prompt(body);
    const useVideoOutfit = String(body.outfit_mode || 'ref1') === 'video';
    body.t8_reference_context = [
      'Mapping table:',
      '<Picture 1> -> identity and outfit reference only: face, facial identity, hair, skin tone, skin texture, body shape, body proportions and exact outfit. It is never a standalone frame and its background/setting never appears in the output.',
      `<Video 1> -> source footage: output frame 1 is exactly Video 1 frame 1 with Subject 1 replacing the original woman. Video 1 supplies pose, choreography, camera, background, lighting and audio. The original woman in <Video 1> is fully replaced by Subject 1.`,
      useVideoOutfit ? 'Outfit: the exact outfit worn by the original woman in <Video 1>.' : 'Outfit: the exact outfit shown in <Picture 1>, kept constant throughout.'
    ].join('\n');
    body.t8_constraints = useVideoOutfit
      ? 'Output frame 1 = Video 1 frame 1 with Subject 1 replacing the original woman. Picture 1 is identity/outfit reference only; its background and setting never appear. Subject 1 face, identity, hair and skin come from Picture 1. The outfit comes from Video 1. Video 1 supplies motion, pose, camera, background and audio.'
      : 'Output frame 1 = Video 1 frame 1 with Subject 1 replacing the original woman. Picture 1 is identity/outfit reference only; its background and setting never appear. Subject 1 face, identity, hair, skin and outfit come from Picture 1. Video 1 supplies motion, pose, camera, background and audio.';
  }

  if (config && config.promptBuilder === 'replay') {
    const replayPrompt = buildReplayPrompt(body);
    if (replayPrompt) body.prompt = replayPrompt;
    const replayDuration = Math.max(1, Math.min(15, Number(body.duration_seconds || body.duration || 10) || 10));
    body.duration_seconds = replayDuration;
    body.trim_time = String(replayDuration);
    if (body.keep_audio === undefined) body.keep_audio = true;
  }

  if (config && config.qualityOptions) {
    const qualityKey = String(body.quality || config.defaultQuality || '').trim();
    const quality = config.qualityOptions[qualityKey];
    if (quality) {
      if (body.megapixels === undefined || body.megapixels === null || body.megapixels === '') {
        body.megapixels = quality.megapixels;
      }
      if (config.inputs && config.inputs.megapixels_2) {
        body.megapixels_2 = quality.megapixels;
      }
      body.quality_credits_per_second = quality.creditsPerSecond;
    }
  }

  const rawCount = body.num_photos !== undefined && body.num_photos !== ''
    ? body.num_photos
    : (body.batch_size !== undefined ? body.batch_size : 4);
  const requestedCount = Math.max(1, Math.min(4, Number(rawCount) || 4));
  const variantId = config && config.workflowIdsByCount && config.workflowIdsByCount[String(requestedCount)];
  const workflowId = variantId || (requestedCount === 4 ? (config && config.workflowId) : '');
  if (!config || !workflowId) {
    return {
      status: 503,
      payload: { error: 'engine_not_configured', message: `O motor "${key}" ainda não está disponível.` }
    };
  }

  try {
    const assets = await buildAssets(config, body);

    const requiredAssets = Array.isArray(config.requiredAssets) ? config.requiredAssets : [];
    for (const required of requiredAssets) {
      if (!assets[required]) {
        return {
          status: 400,
          payload: { error: 'missing_asset', asset: required, message: `Envie o arquivo obrigatório: ${required}.` }
        };
      }
    }
    if (config.control === 'pose_extract') {
      for (let i = 1; i <= requestedCount; i += 1) {
        const poseKey = `pose_${i}`;
        if (!assets[poseKey]) {
          return {
            status: 400,
            payload: { error: 'missing_asset', asset: poseKey, message: `Envie a referência de pose ${i}.` }
          };
        }
      }
    }

    const references = Array.isArray(body.references) ? body.references : [];
    if (!references.length && !Object.keys(assets).length && config.requiresReference !== false) {
      return {
        status: 400,
        payload: { error: 'reference_required', message: 'Envie ao menos uma foto de referência da musa.' }
      };
    }

    const nodeInfoList = buildNodeInfoList(config, body, assets);
    if (!nodeInfoList.length) {
      return {
        status: 400,
        payload: { error: 'engine_inputs_not_configured', message: 'O motor não está configurado corretamente.' }
      };
    }

    const speedMode = String(body.speed_mode || config.defaultSpeedMode || 'ghostflash').toLowerCase();
    const speed = SPEED_MODE_CONFIG[speedMode] || {};
    const resolvedInstance = (config.speedInstanceTypes && config.speedInstanceTypes[speedMode])
      || config.instanceType
      || speed.instanceType
      || DEFAULT_INSTANCE;

    const submitRes = await fetch(`${RUNNINGHUB_BASE_URL}/task/openapi/create`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${RUNNINGHUB_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        apiKey: RUNNINGHUB_API_KEY,
        workflowId: String(workflowId),
        nodeInfoList,
        instanceType: resolvedInstance,
        usePersonalQueue: speed.usePersonalQueue !== undefined
          ? speed.usePersonalQueue
          : Boolean(config.usePersonalQueue)
      })
    });
    const submitText = await submitRes.text();
    let submitData = null;
    try { submitData = submitText ? JSON.parse(submitText) : null; } catch { submitData = null; }

    if (!submitRes.ok || !submitData || submitData.code !== 0 || !submitData.data || !submitData.data.taskId) {
      console.error('[runninghub] submit:', submitRes.status, submitText.slice(0, 300));
      return {
        status: 502,
        payload: {
          error: 'provider_error',
          message: (submitData && (submitData.msg || submitData.message)) || 'O servidor recusou a renderização.'
        }
      };
    }

    return {
      status: 200,
      payload: {
        provider: 'eros',
        status: 'processing',
        task_id: String(submitData.data.taskId),
        engine_key: key,
        speed_mode: speedMode,
        instance_type: resolvedInstance,
        speed_mode_credits: config.speedModeCredits ? Number(config.speedModeCredits[speedMode]) || 0 : 0,
        credits: Number(config.credits) || 0,
        result_mode: config.resultMode || 'image',
        provider_cost: submitData.data.consumeCoins || submitData.data.consumeMoney || null
      }
    };
  } catch (err) {
    console.error('[runninghub] start:', err.message);
    return {
      status: 502,
      payload: { error: 'generation_failed', message: err.message || 'Falha ao iniciar a renderização.' }
    };
  }
}

function extractUrls(results) {
  const urls = [];
  if (!Array.isArray(results)) return urls;
  for (const item of results) {
    if (!item) continue;
    if (typeof item === 'string' && /^https?:\/\//.test(item)) {
      urls.push(item);
      continue;
    }
    const value = item.url || item.outputUrl || item.fileUrl;
    if (value && /^https?:\/\//.test(value)) urls.push(value);
  }
  return [...new Set(urls)];
}

async function downloadAndStore(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`download_${res.status}`);
  const contentType = String(res.headers.get('content-type') || '').split(';')[0].toLowerCase();
  const buffer = Buffer.from(await res.arrayBuffer());
  const stored = await storeMedia(buffer, contentType || 'application/octet-stream');
  return { ...stored, source_url: url };
}

async function queryRunningHubTask(taskId) {
  if (!RUNNINGHUB_API_KEY) {
    return { status: 503, payload: { error: 'provider_not_configured', message: 'Servidor de geração não configurado.' } };
  }
  if (!taskId) {
    return { status: 400, payload: { error: 'task_id_required' } };
  }

  try {
    const res = await fetch(`${RUNNINGHUB_BASE_URL}/openapi/v2/query`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${RUNNINGHUB_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ taskId: String(taskId) })
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }

    if (!res.ok || !data) {
      return { status: 502, payload: { error: 'provider_error', message: 'Falha ao consultar o motor EROS.' } };
    }

    const status = String(data.status || (data.data && data.data.taskStatus) || data.taskStatus || '').toUpperCase();
    const results = data.results || (data.data && data.data.results) || [];
    const usage = data.usage || (data.data && data.data.usage) || (Array.isArray(data.taskUsageList) && data.taskUsageList[0] && data.taskUsageList[0].usage) || {};
    const providerCost = data.consumeCoins || data.consumeMoney || (data.data && (data.data.consumeCoins || data.data.consumeMoney)) || usage.consumeMoney || usage.consumeCoins || null;

    if (status === 'SUCCESS') {
      let urls = extractUrls(results).slice(0, 20);
      if (!urls.length) {
        const outputs = await fetch(`${RUNNINGHUB_BASE_URL}/task/openapi/outputs`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${RUNNINGHUB_API_KEY}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ apiKey: RUNNINGHUB_API_KEY, taskId: String(taskId) })
        });
        if (outputs.ok) {
          const legacy = await outputs.json().catch(() => null);
          if (legacy?.code === 0) urls = extractUrls(legacy.data).slice(0, 20);
        }
      }
      if (!urls.length) {
        return { status: 502, payload: { error: 'empty_result', message: 'O motor EROS marcou a tarefa como concluída, mas não retornou arquivo. Tente novamente.', task_id: taskId } };
      }

      const media = [];
      for (const url of urls) {
        if (/\.(ply|spz|glb|gltf)(\?|$)/i.test(url)) {
          media.push({ url, media_type: '3d', content_type: 'application/octet-stream', source_url: url });
          continue;
        }
        try {
          media.push(await downloadAndStore(url));
        } catch (err) {
          console.warn('[runninghub] download/storage:', err.message);
          const guessedType = /\.(mp4|webm|mov)(\?|$)/i.test(url) ? 'video' : 'image';
          media.push({ url, media_type: guessedType, content_type: '', source_url: url });
        }
      }

      const first3d = media.find((m) => m.media_type === '3d');
      const firstImage = media.find((m) => m.media_type === 'image');
      const firstVideo = media.find((m) => m.media_type === 'video');

      return {
        status: 200,
        payload: {
          status: 'success',
          task_id: String(taskId),
          media,
          media_urls: media.map((m) => m.url),
          model_url: first3d ? first3d.url : undefined,
          image_url: firstImage ? firstImage.url : (first3d ? first3d.url : undefined),
          video_url: firstVideo ? firstVideo.url : undefined,
          media_type: first3d ? '3d' : (firstVideo ? 'video' : 'image'),
          provider_cost: providerCost,
          ...costFields(data)
        }
      };
    }

    if (status === 'FAILED' || status === 'CANCEL') {
      return {
        status: 200,
        payload: {
          status: 'failed',
          task_id: String(taskId),
          error: 'render_failed',
          message: data.msg || (data.data && data.data.errorMessage) || 'A renderização falhou.',
          ...costFields(data)
        }
      };
    }

    return {
      status: 200,
      payload: { status: 'processing', task_id: String(taskId), task_status: status || 'QUEUED', provider_cost: providerCost, ...costFields(data) }
    };
  } catch (err) {
    console.error('[runninghub] query:', err.message);
    return { status: 502, payload: { error: 'query_failed', message: err.message } };
  }
}

module.exports = {
  getRunningHubCatalog,
  _buildCloneT8Prompt: buildCloneT8Prompt,
  _buildReplayPrompt: buildReplayPrompt,
  _buildNodeInfoList: buildNodeInfoList,
  startRunningHubWorkflow,
  queryRunningHubTask,
  getRunningHubAccountStatus,
  runningHubConfigured: Boolean(RUNNINGHUB_API_KEY)
};
