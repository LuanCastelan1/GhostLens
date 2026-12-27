'use strict';

const SENSITIVE_CATEGORIES = [
  'sexual',
  'sexual/minors',
  'violence/graphic'
];
const SEXUAL_SCORE_THRESHOLD = 0.35;

const OPENROUTER_MODERATION_MODEL = process.env.OPENROUTER_MODERATION_MODEL || process.env.OPENROUTER_VISION_MODEL || 'google/gemini-2.5-flash-lite';

async function moderateWithOpenAI(dataUrl, apiKey) {
  const response = await fetch('https://api.openai.com/v1/moderations', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model: 'omni-moderation-latest',
      input: [
        {
          type: 'image_url',
          image_url: { url: dataUrl }
        }
      ]
    }),
    signal: AbortSignal.timeout(8000)
  });

  if (!response.ok) {
    console.warn('[moderation] OpenAI status:', response.status);
    return { checked: false, sensitive: false, categories: [] };
  }

  const payload = await response.json();
  const result = payload?.results?.[0];
  if (!result || typeof result !== 'object') {
    return { checked: false, sensitive: false, categories: [] };
  }

  const categories = result.categories || {};
  const scores = result.category_scores || {};
  const matched = SENSITIVE_CATEGORIES.filter(name => categories[name] === true);
  if (!matched.includes('sexual') && Number(scores.sexual || 0) >= SEXUAL_SCORE_THRESHOLD) {
    matched.push('sexual');
  }

  return {
    checked: true,
    sensitive: matched.length > 0,
    categories: matched,
    provider: 'openai'
  };
}

async function moderateWithOpenRouter(dataUrl, apiKey) {
  const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model: OPENROUTER_MODERATION_MODEL,
      temperature: 0,
      max_tokens: 60,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: 'Classify whether this image contains sensitive/NSFW content (nudity, explicit sexual content, suggestive lingerie/adult pose, or graphic violence). Reply ONLY with JSON: {"sensitive":true,"categories":["sexual"]} or {"sensitive":false,"categories":[]}.'
            },
            {
              type: 'image_url',
              image_url: { url: dataUrl }
            }
          ]
        }
      ]
    }),
    signal: AbortSignal.timeout(8000)
  });

  if (!response.ok) {
    console.warn('[moderation] OpenRouter status:', response.status);
    return { checked: false, sensitive: false, categories: [] };
  }

  const payload = await response.json();
  const raw = String(payload?.choices?.[0]?.message?.content || '').trim();
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) return { checked: false, sensitive: false, categories: [] };

  const parsed = JSON.parse(match[0]);
  const categories = Array.isArray(parsed.categories)
    ? parsed.categories.map(c => String(c).trim()).filter(Boolean).slice(0, 6)
    : [];
  const sensitive = parsed.sensitive === true;
  return {
    checked: true,
    sensitive,
    categories: sensitive && !categories.length ? ['sensitive'] : categories,
    provider: 'openrouter'
  };
}

async function moderateImageBuffer(bytes, mimeType = 'image/jpeg') {
  const openaiKey = process.env.OPENAI_API_KEY;
  const openrouterKey = process.env.OPENROUTER_API_KEY;
  if ((!openaiKey && !openrouterKey) || !Buffer.isBuffer(bytes) || bytes.length < 16) {
    return { checked: false, sensitive: false, categories: [] };
  }

  try {
    const dataUrl = `data:${mimeType};base64,${bytes.toString('base64')}`;
    if (openaiKey) return await moderateWithOpenAI(dataUrl, openaiKey);
    return await moderateWithOpenRouter(dataUrl, openrouterKey);
  } catch (error) {
    console.warn('[moderation] failed:', error.name || 'error');
    return { checked: false, sensitive: false, categories: [] };
  }
}

async function moderateImagePath(objectPath, signedAssetUrlFn) {
  if (!objectPath || (!process.env.OPENAI_API_KEY && !process.env.OPENROUTER_API_KEY)) {
    return { checked: false, sensitive: false, categories: [] };
  }
  try {
    const url = await signedAssetUrlFn(objectPath, 120);
    const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) {
      console.warn('[moderation] cover fetch status:', response.status);
      return { checked: false, sensitive: false, categories: [] };
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    return await moderateImageBuffer(bytes, 'image/jpeg');
  } catch (error) {
    console.warn('[moderation] cover fetch failed:', error.name || 'error');
    return { checked: false, sensitive: false, categories: [] };
  }
}

module.exports = {
  moderateImageBuffer,
  moderateImagePath,
  SENSITIVE_CATEGORIES,
  SEXUAL_SCORE_THRESHOLD
};
