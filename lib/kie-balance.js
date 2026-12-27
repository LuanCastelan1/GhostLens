'use strict';

async function getKieBalance(key = process.env.KIE_API_KEY) {
  if (!key) throw new Error('kie_not_configured');

  const observedAt = new Date().toISOString();
  const response = await fetch('https://api.kie.ai/api/v1/chat/credit', {
    headers: { Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(5000)
  });
  if (!response.ok) throw new Error(`kie_balance_http_${response.status}`);
  const result = await response.json();
  if (result.code !== 200 || !Number.isFinite(result.data) || result.data < 0) {
    throw new Error('kie_balance_unavailable');
  }
  return { balance: result.data, observedAt };
}

module.exports = { getKieBalance };
