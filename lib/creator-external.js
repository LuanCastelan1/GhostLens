'use strict';

const { createHash } = require('node:crypto');
const { supabaseRest } = require('./ghostlens-backend');
const { getKieBalance } = require('./kie-balance');
const { storeImage, storeMedia } = require('./storage');

const API_KEY = process.env.KIE_API_KEY || '';
const MAGNIFIC_KEY = process.env.MAGNIFIC_API_KEY || process.env.FREEPIK_API_KEY || '';
const ENABLED = Boolean(API_KEY && process.env.GHOST_EXTERNAL_MODELS_ENABLED === 'true');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const standardImageRatios = ['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3', '21:9'];
const MODELS = {
  kie_nano_banana_3: {
    id: 'kie_nano_banana_3', name: 'Nano Banana 3', provider: 'Kie.ai',
    mode: 'image', credits: 29, cost_label: '29 créditos · 1K',
    tags: ['1K', 'Editar foto'], button: 'Gerar com Nano Banana 3',
    upstream: 'nano-banana-3', providerCredits: 4, maxImageRefs: 4,
    aspectRatios: ['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3', '4:5'],
    promptLimits: [1, 4000]
  },
  kie_kling_image_40: {
    id: 'kie_kling_image_40', name: 'Kling Image 4.0', provider: 'Kie.ai',
    mode: 'image', credits: 67, cost_label: '67 créditos · 2K',
    tags: ['2K', 'Texto para imagem'], button: 'Gerar com Kling Image',
    upstream: 'kling-4-0/image', providerCredits: 12, maxImageRefs: 0,
    aspectRatios: standardImageRatios, promptLimits: [1, 2500],
    imageInput: { resolution: '2k', mode: 'default', count: 1 }
  },
  kie_grok_image_20: {
    id: 'kie_grok_image_20', name: 'Grok Imagine Image 2.0', provider: 'Kie.ai',
    mode: 'image', credits: 23, cost_label: '23 créditos · 1 imagem',
    tags: ['Texto ou foto'], button: 'Gerar com Grok Imagine',
    upstream: 'grok-imagine-image-2-0/text-to-image', editUpstream: 'grok-imagine-image-2-0/image-edit',
    providerCredits: 4, maxImageRefs: 1, aspectRatios: ['1:1', '2:3', '3:2', '16:9', '9:16'],
    imageInput: {}
  },
  kie_seedream_55: {
    id: 'kie_seedream_55', name: 'Seedream 5.5', provider: 'Kie.ai',
    mode: 'image', credits: 39, cost_label: '39 créditos · 2K',
    tags: ['2K', 'Texto para imagem'], button: 'Gerar com Seedream 5.5',
    upstream: 'seedream/5-5-text-to-image', providerCredits: 7, maxImageRefs: 0,
    aspectRatios: standardImageRatios, promptLimits: [5, 5000],
    imageInput: { size: '2K', output_format: 'png' }
  },
  kie_seedream_50_lite: {
    id: 'kie_seedream_50_lite', name: 'Seedream 5.0 Lite', provider: 'Kie.ai',
    mode: 'image', credits: 34, cost_label: '34 créditos · 2K',
    tags: ['2K', 'Texto ou foto'], button: 'Gerar com Seedream 5.0 Lite',
    upstream: 'seedream/5-lite-text-to-image', editUpstream: 'seedream/5-lite-image-to-image',
    providerCredits: 6, maxImageRefs: 1, aspectRatios: ['1:1', '16:9', '9:16'],
    promptLimits: [4, 2995], imageInput: { quality: 'basic', output_format: 'png' }
  },
  kie_gpt_image_26: {
    id: 'kie_gpt_image_26', name: 'GPT Image 2.6 Economy', provider: 'Kie.ai',
    mode: 'image', credits: 28, cost_label: '28 créditos · 1K',
    tags: ['1K', 'Texto ou foto'], button: 'Gerar com GPT Image',
    upstream: 'gpt-image-2-6/economy-text-to-image', editUpstream: 'gpt-image-2-6/economy-image-to-image',
    providerCredits: 5, maxImageRefs: 1, aspectRatios: ['1:1', '16:9', '9:16', '3:2', '2:3', '21:9', '4:3'],
    imageInput: { output_format: 'png' }, imageReferenceField: 'input_urls'
  },
  kie_topaz_2k: {
    id: 'kie_topaz_2k', name: 'Topaz Upscaler (Foto) · até 2K', provider: 'Kie.ai',
    mode: 'image', credits: 56, cost_label: '56 créditos · até 2K',
    tags: ['2×', 'Até 2K'], button: 'Ampliar com Topaz',
    upstream: 'topaz/image-upscale', providerCredits: 10, maxImageRefs: 1,
    upscaleInput: [1, 1024]
  },
  kie_topaz_4k: {
    id: 'kie_topaz_4k', name: 'Topaz Upscaler (Foto) · até 4K', provider: 'Kie.ai',
    mode: 'image', credits: 111, cost_label: '111 créditos · até 4K',
    tags: ['2×', 'Até 4K'], button: 'Ampliar com Topaz',
    upstream: 'topaz/image-upscale', providerCredits: 20, maxImageRefs: 1,
    upscaleInput: [1025, 2048]
  },
  kie_topaz_video_2x: {
    id: 'kie_topaz_video_2x', name: 'Topaz Video Upscaler · 2×', provider: 'Kie.ai',
    mode: 'video', credits: 220, creditsPerSecond: 44, providerCredits: 40, providerCreditsPerSecond: 8,
    cost_label: '44 créditos/s · 2×',
    tags: ['2×', 'Vídeo MP4'], button: 'Ampliar vídeo (Topaz 2×)',
    upstream: 'topaz/video-upscale', upscaleVideo: '2', maxImageRefs: 0, promptLimits: [0, 0]
  },
  kie_topaz_video_4x: {
    id: 'kie_topaz_video_4x', name: 'Topaz Video Upscaler · 4×', provider: 'Kie.ai',
    mode: 'video', credits: 390, creditsPerSecond: 78, providerCredits: 70, providerCreditsPerSecond: 14,
    cost_label: '78 créditos/s · 4×',
    tags: ['4×', 'Vídeo MP4'], button: 'Ampliar vídeo (Topaz 4×)',
    upstream: 'topaz/video-upscale', upscaleVideo: '4', maxImageRefs: 0, promptLimits: [0, 0]
  },
  magnific_upscale_precision: {
    id: 'magnific_upscale_precision', name: 'Magnific Precision', provider: 'Magnific',
    mode: 'image', credits: Number(process.env.MAGNIFIC_PRECISION_CREDITS),
    tags: ['Fidelidade'], button: 'Ampliar com Magnific Precision',
    upstream: 'image-upscaler-precision', maxImageRefs: 1, upscaleInput: [1, 1024]
  },
  magnific_upscale_creative: {
    id: 'magnific_upscale_creative', name: 'Magnific Creative', provider: 'Magnific',
    mode: 'image', credits: Number(process.env.MAGNIFIC_CREATIVE_CREDITS),
    tags: ['Reconstruir detalhes', '2×'], button: 'Ampliar com Magnific Creative',
    upstream: 'image-upscaler', maxImageRefs: 1, upscaleInput: [1, 1024]
  },
  kie_grok_video: {
    id: 'kie_grok_video', name: 'Grok Imagine Video 1.5', provider: 'Kie.ai',
    mode: 'video', credits: 149, cost_label: '149 créditos · 720p · 6 s',
    tags: ['720p', '6 s', 'Animar foto'], button: 'Animar foto com Grok',
    upstream: 'grok-imagine-video-1-5-preview', providerCredits: 27
  },
  kie_gemini_omni: {
    id: 'kie_gemini_omni', name: 'Gemini Omni 1.2 Flash', provider: 'Kie.ai',
    mode: 'video', credits: 249, cost_label: '249 créditos · 720p · até 5 s',
    tags: ['720p', 'Gerar ou editar vídeo'], button: 'Gerar com Gemini Omni',
    upstream: 'google/gemini-omni-flash-1-2', providerCredits: 45
  },
  kie_kling_30_video: {
    id: 'kie_kling_30_video', name: 'Kling 3.0 Video', provider: 'Kie.ai',
    mode: 'video', credits: 422, cost_label: '422 créditos · 720p · 5 s',
    tags: ['720p', 'Texto ou foto', 'Sem áudio'], button: 'Gerar com Kling Video',
    upstream: 'kling-3.0/video', providerCredits: 76
  },
  kie_kling_30_motion: {
    id: 'kie_kling_30_motion', name: 'Kling 3.0 Motion Control', provider: 'Kie.ai',
    mode: 'video', credits: 632, cost_label: '632 créditos · 720p · até 5 s',
    tags: ['720p', 'Foto e vídeo guia'], button: 'Transferir movimento com Kling',
    upstream: 'kling-3.0/motion-control', providerCredits: 114, requiresGuide: true
  },
  kie_kling_26_motion: {
    id: 'kie_kling_26_motion', name: 'Kling 2.6 Motion Control', provider: 'Kie.ai',
    mode: 'video', credits: 349, cost_label: '349 créditos · 720p · até 5 s',
    tags: ['720p', 'Foto e vídeo guia'], button: 'Transferir movimento com Kling',
    upstream: 'kling-2.6/motion-control', providerCredits: 63, requiresGuide: true
  },
  kie_muse_video_20: {
    id: 'kie_muse_video_20', name: 'Muse Video 2.0 (UGC)', provider: 'Kie.ai',
    mode: 'video', credits: 140, creditsPerSecond: 14, providerCreditsPerSecond: 6,
    cost_label: '14 créditos/seg · 720p · Áudio nativo',
    tags: ['UGC', '4–30 s', 'Diálogo PT-BR'], button: 'Gerar UGC com Muse 2.0',
    upstream: 'muse/video-2-0', providerCredits: 60, maxImageRefs: 10,
    aspectRatios: ['9:16', '16:9', '1:1', '3:4', '4:3'], promptLimits: [1, 16000]
  }
};

function modelEnabled(model) {
  if (model.provider === 'Magnific') {
    return Boolean(MAGNIFIC_KEY && Number.isSafeInteger(model.credits) && model.credits > 0 && model.credits <= 10000);
  }
  return ENABLED;
}

function getExternalCatalog() {
  return Object.values(MODELS).filter(modelEnabled).map(({
    upstream, editUpstream, providerCredits, requiresGuide, imageInput, imageReferenceField, promptLimits, ...model
  }) => ({
    ...model, cost_label: model.cost_label || `${model.credits} créditos · por foto`, status: 'live'
  }));
}

function modelFor(key) {
  return Object.hasOwn(MODELS, key) ? MODELS[key] : null;
}

function jobPath(user, request) {
  return `ghost_external_jobs?user_id=eq.${user.id}&request_id=eq.${request}`;
}

function rpc(name, body) {
  return supabaseRest(`rpc/${name}`, { method: 'POST', body: JSON.stringify(body) });
}

async function kie(path, options = {}) {
  const response = await fetch(`https://api.kie.ai/api/v1/jobs/${path}`, {
    ...options,
    headers: { Authorization: `Bearer ${API_KEY}`, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(15000)
  });
  return { status: response.status, data: await response.json() };
}

async function magnific(path, body) {
  const response = await fetch(`https://api.magnific.com/v1/ai/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'x-magnific-api-key': MAGNIFIC_KEY, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000)
  });
  const data = await response.json().catch(() => null);
  return { status: response.status, data };
}

function reply(status, payload) {
  return { status, payload };
}

function jobResponse(job) {
  if (job.state === 'failed') return reply(200, { status: 'failed', message: 'A geração falhou. Os créditos foram devolvidos.' });
  if (job.state !== 'success') return reply(200, { status: 'processing', task_id: `kie:${job.request_id}`, credits_charged: job.credits });
  const mediaType = MODELS[job.model].mode;
  return reply(200, {
    status: 'success', media_type: mediaType, [`${mediaType}_url`]: job.media_url,
    credits_charged: job.credits
  });
}

function providerUnavailable() {
  return reply(503, {
    error: 'provider_capacity_unavailable',
    message: 'Este fornecedor está temporariamente indisponível. Nenhum crédito foi debitado.'
  });
}

function repeatedJob(job, matches) {
  return matches ? jobResponse(job) : reply(409, {
    error: 'request_conflict', message: 'O identificador desta geração já está em uso.'
  });
}

async function getKieOperations() {
  const { balance, observedAt } = await getKieBalance(API_KEY);
  const pending = Number(await rpc('kie_pending_credits', { p_observed_at: observedAt }));
  const available = Math.max(0, balance - pending);
  return {
    provider: 'Kie.ai', balance, pending, available, observed_at: observedAt,
    models: Object.values(MODELS).filter(model => model.provider === 'Kie.ai').map(model => ({
      name: model.name, price_ghostlens_credits: model.credits, budget_kie_credits: model.providerCredits,
      estimated_runs: Math.floor(available / model.providerCredits)
    }))
  };
}

async function finish(user, request, url) {
  return jobResponse(await rpc('finish_ghost_external_job', {
    p_user: user.id, p_request: request, p_success: Boolean(url), p_media_url: url || null
  }));
}

function httpsUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch {
    return false;
  }
}

async function referenceUrl(value) {
  if (httpsUrl(value)) return value;
  const [, type, data] = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(value) || [];
  if (!data) throw new Error('invalid_reference_image');
  return storeImage(Buffer.from(data, 'base64'), type);
}

function upscaleJpeg(reference, [minimum, maximum]) {
  const match = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(reference || '');
  if (!match || reference.length > 3800000) return null;
  const bytes = Buffer.from(match[1], 'base64');
  if (bytes.length < 4 || bytes.readUInt16BE(0) !== 0xffd8) return null;

  for (let offset = 2; offset + 4 <= bytes.length;) {
    const marker = bytes.readUInt16BE(offset);
    if (marker < 0xffc0 || marker === 0xffda) return null;
    const length = bytes.readUInt16BE(offset + 2);
    if (length < 2 || offset + 2 + length > bytes.length) return null;
    if ([0xffc0, 0xffc1, 0xffc2].includes(marker) && length >= 8) {
      const height = bytes.readUInt16BE(offset + 5);
      const width = bytes.readUInt16BE(offset + 7);
      const side = Math.max(width, height);
      return width && height && side >= minimum && side <= maximum ? match[1] : null;
    }
    offset += 2 + length;
  }
  return null;
}

function mp4Boxes(buffer, start = 0, end = buffer.length) {
  const boxes = [];
  while (start + 8 <= end) {
    const size = buffer.readUInt32BE(start);
    if (size < 8 || start + size > end) return [];
    boxes.push({ type: buffer.toString('ascii', start + 4, start + 8), start: start + 8, end: start + size });
    start += size;
  }
  return start === end ? boxes : [];
}

function readMp4WithDuration(source, minSeconds, maxSeconds) {
  if (typeof source !== 'string' || source.length > 2800000) return null;
  const [, encoded] = /^data:video\/mp4;base64,([A-Za-z0-9+/=]+)$/.exec(source) || [];
  if (!encoded) return null;
  const buffer = Buffer.from(encoded, 'base64');
  if (buffer.length > 2 * 1024 * 1024) return null;
  const boxes = mp4Boxes(buffer);
  const movie = boxes.find(({ type }) => type === 'moov');
  if (!movie || !boxes.some(({ type }) => type === 'mdat') || boxes.some(({ type }) => type === 'moof')) return null;
  const children = mp4Boxes(buffer, movie.start, movie.end);
  const header = children.find(({ type }) => type === 'mvhd');
  if (!header || header.end - header.start < 20) return null;
  const version = buffer[header.start];
  const timeStart = header.start + (version === 1 ? 20 : 12);
  if (version > 1 || timeStart + (version === 1 ? 12 : 8) > header.end) return null;
  const scale = buffer.readUInt32BE(timeStart);
  const ticks = version === 1 ? Number(buffer.readBigUInt64BE(timeStart + 4)) : buffer.readUInt32BE(timeStart + 4);
  if (!scale) return null;
  const seconds = ticks / scale;
  return seconds >= minSeconds && seconds <= maxSeconds ? { buffer, seconds } : null;
}

function readGuideVideo(source) {
  return readMp4WithDuration(source, 3, 5)?.buffer || null;
}

function readUpscaleVideo(source) {
  return readMp4WithDuration(source, 1, 60);
}

function buildExternalInput(model, { prompt, aspect, images, videoUrl, durationSeconds }) {
  if (model.upscaleVideo) return { video_url: videoUrl, upscale_factor: model.upscaleVideo };
  if (model.upscaleInput) return { image_url: images[0], upscale_factor: '2' };
  if (model.id === 'kie_muse_video_20') {
    const dur = Math.max(4, Math.min(30, Math.round(Number(durationSeconds) || 10)));
    return {
      prompt,
      ratio: aspect,
      duration: dur,
      resolution: '720p',
      ...(images.length ? { image_urls: images } : {})
    };
  }
  if (model.imageInput) {
    const input = { prompt, aspect_ratio: aspect, ...model.imageInput };
    if (images.length) input[model.imageReferenceField ?? 'image_urls'] = images;
    return input;
  }
  if (model.id === 'kie_kling_30_video') {
    return {
      prompt, ...(images.length ? { image_urls: images } : { aspect_ratio: aspect }),
      duration: '5', mode: 'std', sound: false, multi_shots: false
    };
  }
  if (model.requiresGuide) {
    return { prompt, input_urls: images, video_urls: [videoUrl], mode: '720p', character_orientation: 'image' };
  }
  if (model.id === 'kie_gemini_omni') {
    const input = { prompt, aspect_ratio: aspect === '1:1' ? 'auto' : aspect, resolution: '720p', image_urls: images };
    return videoUrl ? { ...input, video_list: [videoUrl] } : { ...input, duration: 5 };
  }
  if (model.id === 'kie_grok_video') {
    return { prompt, image_urls: images, aspect_ratio: aspect, resolution: '720p', duration: 6 };
  }
  return { prompt, image_input: images, aspect_ratio: aspect, resolution: '1K', background: 'auto' };
}

async function generateExternal(body, user, model) {
  if (!modelEnabled(model)) return reply(503, { error: 'provider_not_configured', message: 'Este modelo ainda não está disponível.' });
  const request = String(body.request_id || '');
  const prompt = String(body.prompt || '').trim();
  const refs = Array.isArray(body.references) ? body.references : [];
  const isMagnific = model.provider === 'Magnific';
  const upscaleImage = model.upscaleInput && refs.length === 1 && upscaleJpeg(refs[0], model.upscaleInput);
  if (model.upscaleInput && !upscaleImage) {
    const [min, max] = model.upscaleInput;
    return reply(400, { error: 'invalid_upscale_image', message: `Envie uma foto cujo lado maior tenha entre ${min} e ${max} pixels.` });
  }
  const kling = model.requiresGuide === true;
  const klingVideo = model.id === 'kie_kling_30_video';
  const grok = model.id === 'kie_grok_video';
  const omni = model.id === 'kie_gemini_omni';
  const supportedRatios = model.aspectRatios ?? ['9:16', '16:9', '1:1'];
  const aspect = supportedRatios.includes(body.aspect_ratio) ? body.aspect_ratio : supportedRatios[0];
  const source = (kling || omni || model.upscaleVideo) ? body.source_video : undefined;
  const upscaleVideo = model.upscaleVideo ? readUpscaleVideo(source) : null;
  if (model.upscaleVideo && !upscaleVideo) {
    return reply(400, { error: 'invalid_source_video', message: 'Envie um vídeo MP4 de 1 a 60 segundos com até 2 MB.' });
  }
  const guide = !model.upscaleVideo && source ? readGuideVideo(source) : null;
  if (!model.upscaleVideo && (kling || source) && !guide) {
    return reply(400, { error: 'invalid_source_video', message: 'Envie um MP4 de 3 a 5 segundos com até 2 MB.' });
  }
  const museSeconds = model.id === 'kie_muse_video_20' ? Math.max(4, Math.min(30, Math.round(Number(body.duration_seconds) || 10))) : 0;
  const videoSeconds = upscaleVideo ? Math.max(1, Math.ceil(upscaleVideo.seconds)) : museSeconds;
  const chargeCredits = videoSeconds ? videoSeconds * model.creditsPerSecond : model.credits;
  const chargeProviderCredits = videoSeconds ? videoSeconds * model.providerCreditsPerSecond : model.providerCredits;
  const needsImage = kling || grok;
  const [minPrompt, maxPrompt] = model.promptLimits ?? [model.upscaleInput ? 0 : 1, kling ? 2500 : 4000];
  const maxRefs = model.maxImageRefs ?? (needsImage ? 1 : klingVideo ? 2 : 4);
  if (!UUID.test(request) || prompt.length < minPrompt || prompt.length > maxPrompt || refs.length > maxRefs ||
      (needsImage && refs.length !== 1) || refs.some(ref => typeof ref !== 'string' || ref.length > 3800000 ||
        (!httpsUrl(ref) && !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(ref))) ||
      (guide && refs.reduce((sum, ref) => sum + ref.length, source.length) > 3950000)) {
    return reply(400, { error: 'invalid_input', message: model.imageInput ? `Envie um prompt de ${minPrompt} a ${maxPrompt} caracteres. ${maxRefs ? 'Uma foto opcional em JPEG, PNG ou WebP é aceita.' : 'Este modelo recebe apenas texto.'}` : needsImage ? 'Envie uma foto JPEG ou PNG e um prompt válido. Reduza o tamanho da foto se o envio exceder o limite.' : `Envie um prompt de até 4.000 caracteres e até ${klingVideo ? 'duas' : 'quatro'} fotos. Reduza o tamanho das referências se necessário.` });
  }
  const fingerprint = createHash('sha256').update(JSON.stringify(source ? [model.id, prompt, aspect, refs, source] : [model.id, prompt, aspect, refs])).digest('hex');
  const [existingJob] = await supabaseRest(jobPath(user, request));
  if (existingJob) return repeatedJob(existingJob, existingJob.fingerprint === fingerprint);

  const walletRequest = {
    p_user: user.id, p_request: request, p_model: model.id, p_fingerprint: fingerprint, p_credits: chargeCredits
  };
  let reservation;
  if (isMagnific) {
    reservation = await rpc('reserve_ghost_external_job', walletRequest);
  } else {
    let funding;
    try {
      funding = await getKieBalance(API_KEY);
    } catch {
      return providerUnavailable();
    }
    reservation = await rpc('reserve_kie_external_job', {
      ...walletRequest, p_provider_credits: chargeProviderCredits,
      p_provider_balance: funding.balance, p_observed_at: funding.observedAt
    });
  }
  if (reservation.provider_insufficient || reservation.provider_unavailable) return providerUnavailable();
  if (reservation.insufficient) return reply(402, {
    error: 'insufficient_credits', required_credits: chargeCredits,
    message: `Saldo insuficiente. Esta geração custa ${chargeCredits} créditos.`
  });
  if (reservation.existing) return repeatedJob(reservation.job, reservation.matches);

  let input;
  try {
    if (isMagnific) {
      input = { image: upscaleImage };
      if (model.id === 'magnific_upscale_creative') input.scale_factor = '2x';
    } else {
      const videoBuffer = upscaleVideo?.buffer || guide;
      const [images, video] = await Promise.all([
        Promise.all(refs.map(referenceUrl)),
        videoBuffer ? storeMedia(videoBuffer, 'video/mp4') : null
      ]);
      input = buildExternalInput(model, { prompt, aspect, images, videoUrl: video?.url, durationSeconds: museSeconds || 10 });
    }
  } catch {
    return finish(user, request);
  }

  let submitted;
  try {
    submitted = isMagnific
      ? await magnific(model.upstream, input)
      : await kie('createTask', { method: 'POST', body: JSON.stringify({ model: (refs.length && model.editUpstream) || model.upstream, input }) });
  } catch {
    // A submissão pode ter sido aceita. Não reenvie nem estorne até conciliá-la.
    return jobResponse(reservation.job);
  }
  const providerId = isMagnific ? submitted.data?.data?.task_id : submitted.data?.data?.taskId;
  const accepted = isMagnific ? submitted.status >= 200 && submitted.status < 300 : submitted.data?.code === 200;
  if (accepted && typeof providerId === 'string' && providerId) {
    await supabaseRest(jobPath(user, request), {
      method: 'PATCH', body: JSON.stringify({ state: 'processing', provider_id: providerId, provider_submitted_at: new Date().toISOString() })
    });
  } else if ([400, 401, 402, 403, 404, 422, 429].includes(Number(submitted.data?.code || submitted.status))) {
    return finish(user, request);
  }
  return jobResponse(reservation.job);
}

async function queryExternal(taskId, user) {
  const request = taskId.slice(4);
  if (!UUID.test(request)) return reply(404, { error: 'task_not_found' });
  const [job] = await supabaseRest(jobPath(user, request));
  if (!job) return reply(404, { error: 'task_not_found' });
  if (job.state === 'submitting' && Date.now() - Date.parse(job.created_at) > 60000) {
    return reply(200, { status: 'failed', message: `O fornecedor não confirmou o envio. A reserva precisa ser conciliada. Referência: ${request}.` });
  }
  if (job.state !== 'processing') return jobResponse(job);

  const model = modelFor(job.model);
  if (model?.provider === 'Magnific') {
    if (!MAGNIFIC_KEY) return jobResponse(job);
    const { data } = await magnific(`${model.upstream}/${encodeURIComponent(job.provider_id)}`);
    const result = data?.data;
    if (['FAILED', 'ERROR', 'CANCELED', 'CANCELLED'].includes(result?.status)) return finish(user, request);
    if (result?.status !== 'COMPLETED') return jobResponse(job);
    const url = result.generated?.[0];
    return finish(user, request, httpsUrl(url) ? url : null);
  }

  const { data } = await kie(`recordInfo?taskId=${encodeURIComponent(job.provider_id)}`);
  const result = data?.data;
  if (data?.code !== 200 || !result) return jobResponse(job);
  if (result.state === 'fail') return finish(user, request);
  if (result.state !== 'success') return jobResponse(job);

  let url;
  try { url = JSON.parse(result.resultJson).resultUrls?.[0]; } catch {}
  return finish(user, request, httpsUrl(url) ? url : null);
}

module.exports = { getExternalCatalog, modelFor, generateExternal, queryExternal, getKieOperations };
