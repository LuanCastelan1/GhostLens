'use strict';

const { enforceRateLimit } = require('./ghostlens-backend');
const { storeAudio } = require('./storage');
const voices = require('./fish-review-voices.json');

async function handleFishVoiceReview(req, res, user) {
  if (req.body.action === 'fish_voice_review') return res.status(200).json({voices});
  const voice = voices.find(item => item.id === req.body.voice_id);
  if (!voice) return res.status(404).json({error: 'voice_not_found'});
  const key = process.env.FISH_API_KEY || process.env['FISH AUDIO'];
  if (!key) return res.status(503).json({error: 'fish_not_configured', message: 'Prévia de voz indisponível.'});

  try {
    const limit = await enforceRateLimit('fish-voice-preview:' + user.id, 25, 60);
    if (!limit.allowed) return res.status(429).json({error: 'rate_limited', message: 'Aguarde um instante para ouvir outra voz.'});
    const response = await fetch('https://api.fish.audio/model/' + voice.id, {
      headers: {Authorization: 'Bearer ' + key},
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) throw Error('fish_voice_unavailable');
    const model = await response.json();
    const sample = model.samples?.find(sample => typeof sample.audio === 'string')?.audio;
    if (model.dmca_taken_down || !sample || new URL(sample).protocol !== 'https:') throw Error('fish_preview_unavailable');
    return res.status(200).json({url: sample});
  } catch {
    return res.status(502).json({error: 'fish_preview_unavailable', message: 'A prévia dessa voz está indisponível.'});
  }
}

async function generateFishVoice({ voiceId, text, reference, engine='standard' }) {
  const key = process.env.FISH_API_KEY || process.env['FISH AUDIO'];
  if (!key) throw new Error('Fish Audio indisponível.');
  const response = await fetch('https://api.fish.audio/v1/tts', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': reference ? 'application/msgpack' : 'application/json', model: engine==='drama'?'drama-3':'s3-pro' },
    body: reference
      ? require('@msgpack/msgpack').encode({ text, references:[reference], format:'mp3' })
      : JSON.stringify({ text, reference_id: voiceId, format: 'mp3' }),
    signal: AbortSignal.timeout(45000)
  });
  if (!response.ok || !response.headers.get('content-type')?.startsWith('audio/')) {
    throw new Error('O Fish Audio não conseguiu gerar com essa voz.');
  }
  return storeAudio(Buffer.from(await response.arrayBuffer()), 'audio/mpeg');
}

module.exports = { handleFishVoiceReview, generateFishVoice, voices };
