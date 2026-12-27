// ============================================================================
// GhostLens • ElevenLabs voice adapter
//
// Server-side only. A chave nunca vai para o navegador.
// TTS, Voice Changer (speech-to-speech), listagem e clonagem instantânea.
// ============================================================================
'use strict';

const { storeAudio } = require('./storage');

const API = 'https://api.elevenlabs.io';
const API_KEY = process.env.ELEVENLABS_API_KEY || '';
const ENABLED = Boolean(API_KEY);
const DEFAULT_TTS_MODEL = process.env.ELEVENLABS_TTS_MODEL || 'eleven_multilingual_v2';
const DEFAULT_STS_MODEL = process.env.ELEVENLABS_STS_MODEL || 'eleven_voice_changer_v2';
const VOICE_ID = /^[A-Za-z0-9_-]{8,80}$/;
const MODEL_ID = /^[A-Za-z0-9._-]{3,80}$/;
const AUDIO_FORMAT = 'mp3_44100_128';
const OUTPUT_FORMATS = new Set(['mp3_44100_128', 'mp3_44100_192', 'mp3_22050_32', 'mp3_44100_32']);
const MAX_TEXT = 5000;
const MAX_AUDIO_BYTES = 3 * 1024 * 1024;
const CLONE_CREDITS = 250;

class VoiceError extends Error {
  constructor(code, message, status = 502) {
    super(message);
    this.name = 'VoiceError';
    this.code = code;
    this.status = status;
  }
}

let cache = { at: 0, voices: null, models: null, subscription: null };

function configured() {
  return ENABLED;
}

function requireConfigured() {
  if (!ENABLED) {
    throw new VoiceError('voice_not_configured', 'A voz ainda não está configurada no servidor. Adicione ELEVENLABS_API_KEY.', 503);
  }
}

function validVoiceId(value) {
  return VOICE_ID.test(String(value || ''));
}

function validModelId(value) {
  return MODEL_ID.test(String(value || ''));
}

function parseAudioDataUrl(value) {
  const match = /^data:(audio\/(?:mpeg|mp3|wav|x-wav|ogg|opus|webm|mp4|aac));base64,([A-Za-z0-9+/=]+)$/i.exec(String(value || ''));
  if (!match) throw new VoiceError('invalid_audio', 'Envie um áudio MP3, WAV, OGG, WEBM ou M4A válido.', 400);
  const buffer = Buffer.from(match[2], 'base64');
  if (!buffer.length || buffer.length > MAX_AUDIO_BYTES) {
    throw new VoiceError('audio_too_large', 'O áudio deve ter no máximo 3 MB. Corte um trecho menor e tente de novo.', 413);
  }
  return { buffer, contentType: match[1].toLowerCase() };
}

function normalizeVoiceSettings(settings) {
  const input = settings && typeof settings === 'object' ? settings : {};
  const num = (value, fallback, min, max) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
  };
  return {
    stability: num(input.stability, 0.5, 0, 1),
    similarity_boost: num(input.similarity_boost, 0.75, 0, 1),
    style: num(input.style, 0, 0, 1),
    use_speaker_boost: input.use_speaker_boost !== false,
    speed: num(input.speed, 1, 0.7, 1.2)
  };
}

function providerMessage(payload, fallback) {
  if (!payload) return fallback;
  if (typeof payload.detail === 'string') return payload.detail;
  if (payload.detail && typeof payload.detail === 'object') {
    if (typeof payload.detail.message === 'string') return payload.detail.message;
    if (Array.isArray(payload.detail) && payload.detail[0] && payload.detail[0].msg) return payload.detail[0].msg;
  }
  if (typeof payload.message === 'string') return payload.message;
  return fallback;
}

async function eleven(path, options = {}) {
  requireConfigured();
  const response = await fetch(`${API}${path}`, {
    ...options,
    headers: {
      'xi-api-key': API_KEY,
      ...(options.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...(options.headers || {})
    },
    signal: AbortSignal.timeout(Number(options.timeout) || 60000)
  });
  if (response.ok) return response;

  let payload = null;
  try { payload = await response.json(); } catch { payload = null; }
  const message = providerMessage(payload, 'O serviço de voz não respondeu agora.');
  const permission = /missing the permission\s+([a-z_]+)/i.exec(message);
  const planRequired = /not available on your current plan|upgrade your subscription|current plan/i.test(message);
  const code = planRequired ? 'voice_plan_required'
    : response.status === 401
      ? (permission ? 'voice_missing_permission' : 'voice_invalid_key')
      : response.status === 402 || response.status === 403 ? 'voice_quota_or_plan'
      : response.status === 429 ? 'voice_rate_limited'
      : 'voice_provider_error';
  const friendly = planRequired
    ? 'As vozes clonadas exigem um plano pago da ElevenLabs. Faça upgrade para Starter ou superior e tente novamente.'
    : permission
      ? `A chave da ElevenLabs não tem a permissão "${permission[1]}". Edite a chave no painel da ElevenLabs e ative voices_read, user_read, text_to_speech, speech_to_speech e voices_write.`
      : (response.status === 401 ? 'A chave da ElevenLabs no servidor está inválida.' : message);
  throw new VoiceError(
    code,
    friendly,
    planRequired ? 402 : (response.status === 429 ? 429 : (response.status === 401 || response.status === 402 || response.status === 403 ? 403 : 502))
  );
}

async function json(path, options = {}) {
  const response = await eleven(path, options);
  return response.json();
}

async function getSubscription(force = false) {
  const now = Date.now();
  if (!force && cache.subscription && now - cache.at < 60000) return cache.subscription;
  const user = await json('/v1/user');
  const subscription = user && user.subscription ? user.subscription : null;
  if (!subscription) throw new VoiceError('voice_usage_unavailable', 'Não foi possível ler o plano de voz.', 502);
  cache.subscription = subscription;
  cache.at = now;
  return subscription;
}

async function listVoices(force = false) {
  const now = Date.now();
  if (!force && cache.voices && now - cache.at < 60000) return cache.voices;
  const data = await json('/v1/voices');
  const voices = (Array.isArray(data && data.voices) ? data.voices : []).map((voice) => ({
    voice_id: voice.voice_id,
    name: voice.name,
    category: voice.category || 'custom',
    description: voice.description || '',
    labels: voice.labels && typeof voice.labels === 'object' ? voice.labels : {},
    preview_url: voice.preview_url || null
  })).filter((voice) => validVoiceId(voice.voice_id));
  cache.voices = voices;
  cache.at = now;
  return voices;
}

async function listModels(force = false) {
  const now = Date.now();
  if (!force && cache.models && now - cache.at < 60000) return cache.models;
  const data = await json('/v1/models');
  const models = (Array.isArray(data) ? data : []).map((model) => ({
    model_id: model.model_id,
    name: model.name || model.model_id,
    can_do_text_to_speech: Boolean(model.can_do_text_to_speech),
    can_do_voice_conversion: Boolean(model.can_do_voice_conversion),
    maximum_text_length_per_request: model.maximum_text_length_per_request || 0
  })).filter((model) => validModelId(model.model_id));
  cache.models = models;
  cache.at = now;
  return models;
}

async function getVoiceCatalog(force = false) {
  requireConfigured();
  const [voices, models, subscription] = await Promise.all([
    listVoices(force),
    listModels(force).catch(() => []),
    getSubscription(force).catch(() => null)
  ]);
  return { voices, models, subscription };
}

async function textToSpeech({ voiceId, text, modelId, voiceSettings, outputFormat }) {
  requireConfigured();
  if (!validVoiceId(voiceId)) throw new VoiceError('invalid_voice', 'Escolha uma voz válida.', 400);
  const clean = String(text || '').trim();
  if (!clean || clean.length > MAX_TEXT) {
    throw new VoiceError('invalid_text', `O texto deve ter entre 1 e ${MAX_TEXT} caracteres.`, 400);
  }
  const model = validModelId(modelId) ? modelId : DEFAULT_TTS_MODEL;
  const format = OUTPUT_FORMATS.has(outputFormat) ? outputFormat : AUDIO_FORMAT;
  const response = await eleven(`/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=${encodeURIComponent(format)}`, {
    method: 'POST',
    body: JSON.stringify({
      text: clean,
      model_id: model,
      voice_settings: normalizeVoiceSettings(voiceSettings)
    }),
    timeout: 90000
  });
  const buffer = Buffer.from(await response.arrayBuffer());
  if (!buffer.length) throw new VoiceError('empty_audio', 'A ElevenLabs não retornou áudio.', 502);
  const contentType = response.headers.get('content-type') || 'audio/mpeg';
  return { buffer, contentType, characters: clean.length, model };
}

async function voiceChanger({ voiceId, audio, modelId, voiceSettings }) {
  requireConfigured();
  if (!validVoiceId(voiceId)) throw new VoiceError('invalid_voice', 'Escolha uma voz válida.', 400);
  const parsed = parseAudioDataUrl(audio);
  const model = validModelId(modelId) ? modelId : DEFAULT_STS_MODEL;
  const form = new FormData();
  form.append('audio', new Blob([parsed.buffer], { type: parsed.contentType }), `voice-source.${parsed.contentType.includes('wav') ? 'wav' : parsed.contentType.includes('ogg') ? 'ogg' : parsed.contentType.includes('webm') ? 'webm' : 'mp3'}`);
  form.append('model_id', model);
  form.append('voice_settings', JSON.stringify(normalizeVoiceSettings(voiceSettings)));
  form.append('remove_background_noise', 'false');

  // Endpoint novo. O antigo /v1/speech-to-speech ainda funciona em várias contas.
  let response;
  try {
    response = await eleven(`/v1/voice-changer/${encodeURIComponent(voiceId)}?output_format=${AUDIO_FORMAT}`, {
      method: 'POST', body: form, timeout: 120000
    });
  } catch (err) {
    if (err.status === 404 || err.status === 502) {
      response = await eleven(`/v1/speech-to-speech/${encodeURIComponent(voiceId)}?output_format=${AUDIO_FORMAT}`, {
        method: 'POST', body: form, timeout: 120000
      });
    } else {
      throw err;
    }
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (!buffer.length) throw new VoiceError('empty_audio', 'A ElevenLabs não retornou áudio.', 502);
  return { buffer, contentType: response.headers.get('content-type') || 'audio/mpeg', model };
}

async function createVoice({ name, description, samples, removeBackgroundNoise }) {
  requireConfigured();
  const cleanName = String(name || '').trim().slice(0, 120);
  if (cleanName.length < 2) throw new VoiceError('invalid_voice_name', 'Dê um nome para a voz.', 400);
  const files = (Array.isArray(samples) ? samples : []).slice(0, 3).map(parseAudioDataUrl);
  if (!files.length) throw new VoiceError('voice_samples_required', 'Envie pelo menos uma amostra de áudio.', 400);
  const total = files.reduce((sum, file) => sum + file.buffer.length, 0);
  if (total > MAX_AUDIO_BYTES) throw new VoiceError('audio_too_large', 'As amostras somam mais de 3 MB. Envie arquivos menores.', 413);

  const form = new FormData();
  files.forEach((file, index) => {
    const ext = file.contentType.includes('wav') ? 'wav' : file.contentType.includes('ogg') ? 'ogg' : file.contentType.includes('webm') ? 'webm' : 'mp3';
    form.append('files', new Blob([file.buffer], { type: file.contentType }), `sample-${index + 1}.${ext}`);
  });
  form.append('name', cleanName);
  if (description) form.append('description', String(description).slice(0, 500));
  form.append('remove_background_noise', removeBackgroundNoise === true ? 'true' : 'false');
  form.append('labels', JSON.stringify({ source: 'ghostlens' }));

  const data = await json('/v1/voices/add', { method: 'POST', body: form, timeout: 120000 });
  if (!data || !validVoiceId(data.voice_id)) throw new VoiceError('voice_clone_failed', 'A ElevenLabs não retornou o ID da voz.', 502);
  cache.at = 0;
  return { voice_id: data.voice_id, name: cleanName };
}

async function deleteVoice(voiceId) {
  requireConfigured();
  if (!validVoiceId(voiceId)) throw new VoiceError('invalid_voice', 'Voz inválida.', 400);
  await eleven(`/v1/voices/${encodeURIComponent(voiceId)}`, { method: 'DELETE' });
  cache.at = 0;
  return { deleted: true };
}

function estimateCredits({ mode, text, seconds }) {
  if (mode === 'clone') return CLONE_CREDITS;
  if (mode === 'sts') {
    const duration = Math.max(1, Math.min(300, Number(seconds) || 0));
    return Math.max(10, Math.ceil((duration * 100) / 60));
  }
  const chars = String(text || '').trim().length;
  return Math.max(5, Math.ceil(chars / 10));
}

function estimateProviderCostUsd({ mode, text, seconds }) {
  if (mode === 'clone') return 0;
  if (mode === 'sts') {
    const duration = Math.max(1, Math.min(300, Number(seconds) || 0));
    return Number((duration * (0.12 / 60)).toFixed(6));
  }
  const chars = String(text || '').trim().length;
  return Number((chars * 0.00008).toFixed(6));
}

function catalogModels() {
  return [
    {
      id: 'elevenlabs_tts', name: 'Eros Voice — Texto para Voz', provider: 'Eros Voice',
      mode: 'audio', control: 'audio', status: ENABLED ? 'live' : 'draft',
      tags: ['TTS', 'Vozes ElevenLabs', 'MP3'], credits: 5,
      cost_label: '1 crédito / 10 caracteres (mín. 5)',
      badge: 'Eros Voice TTS', button: 'Gerar voz', result_mode: 'audio'
    },
    {
      id: 'elevenlabs_sts', name: 'Eros Voice — Áudio para Voz', provider: 'Eros Voice',
      mode: 'audio', control: 'audio', status: ENABLED ? 'live' : 'draft',
      tags: ['Voice Changer', 'Speech to Speech', 'MP3'], credits: 10,
      cost_label: '~1,7 crédito / segundo de áudio',
      badge: 'Eros Voice Changer', button: 'Converter voz', result_mode: 'audio'
    },
    {
      id: 'elevenlabs_clone', name: 'Eros Voice — Criar Voz', provider: 'Eros Voice',
      mode: 'audio', control: 'audio', status: ENABLED ? 'live' : 'draft',
      tags: ['Instant Clone', 'Voz própria', 'Amostras'], credits: CLONE_CREDITS,
      cost_label: `${CLONE_CREDITS} créditos / voz`,
      badge: 'Eros Voice Clone', button: 'Criar voz', result_mode: 'audio'
    }
  ];
}

async function getOperations(force = false) {
  if (!ENABLED) return { provider: 'ElevenLabs', status: 'not_configured' };
  try {
    const [subscription, voices] = await Promise.all([getSubscription(force), listVoices(force).catch(() => [])]);
    const resetUnix = Number(subscription.next_character_count_reset_unix);
    const planPrices = { free: 0, starter: 6, creator: 22, pro: 99, scale: 299, business: 990 };
    const tierKey = String(subscription.tier || '').toLowerCase();
    const charactersUsed = Number(subscription.character_count) || 0;
    const characterLimit = Number(subscription.character_limit) || 0;
    const planPrice = Object.prototype.hasOwnProperty.call(planPrices, tierKey) ? planPrices[tierKey] : null;
    const estimatedSpend = planPrice !== null && characterLimit > 0
      ? Number(((planPrice * charactersUsed) / characterLimit).toFixed(2))
      : null;
    return {
      provider: 'ElevenLabs',
      status: 'available',
      tier: subscription.tier || 'unknown',
      characters_used: charactersUsed,
      character_limit: characterLimit,
      estimated_spend_usd: estimatedSpend,
      voices_used: Number(subscription.voice_slots_used) || voices.length,
      voice_limit: Number(subscription.voice_limit) || 0,
      pvc_used: Number(subscription.professional_voice_slots_used) || 0,
      pvc_limit: Number(subscription.professional_voice_limit) || 0,
      reset_at: Number.isFinite(resetUnix) && resetUnix > 0 ? new Date(resetUnix * 1000).toISOString() : null,
      models_count: 0
    };
  } catch (err) {
    return { provider: 'ElevenLabs', status: 'unavailable', message: err.code || 'voice_usage_unavailable' };
  }
}

module.exports = {
  configured,
  VoiceError,
  getVoiceCatalog,
  getSubscription,
  listVoices,
  listModels,
  textToSpeech,
  voiceChanger,
  createVoice,
  deleteVoice,
  estimateCredits,
  estimateProviderCostUsd,
  catalogModels,
  getOperations,
  storeAudio,
  CLONE_CREDITS
};
