'use strict';

const { getKieOperations } = require('./creator-external');
const { getRunningHubAccountStatus } = require('./runninghub');
const { getOperations: getElevenLabsOperations } = require('./elevenlabs');

function numberOrNull(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0 ? amount : null;
}

async function readKie() {
  if (!process.env.KIE_API_KEY) return { status: 'not_configured' };
  return { status: 'available', ...await getKieOperations() };
}

async function readRunningHub() {
  const result = await getRunningHubAccountStatus();
  if (!result.configured) return { status: 'not_configured' };
  if (result.error) return { status: 'unavailable' };

  const coins = numberOrNull(result.remain_coins);
  const money = numberOrNull(result.remain_money);
  if (coins === null && money === null) return { status: 'unavailable' };
  return {
    status: 'available', coins, money,
    currency: /^[A-Z]{3}$/.test(result.currency) ? result.currency : null,
    running_tasks: numberOrNull(result.current_tasks)
  };
}

async function readWaveSpeed() {
  const key = process.env.WAVESPEED_API_KEY;
  if (!key) return { status: 'not_configured' };

  const response = await fetch('https://api.wavespeed.ai/api/v3/balance', {
    headers: { Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(5000)
  });
  if (!response.ok) return { status: 'unavailable' };
  const payload = await response.json();
  const money = numberOrNull(payload.data?.balance);
  return payload.code === 200 && money !== null
    ? { status: 'available', money, currency: 'USD' }
    : { status: 'unavailable' };
}

async function readElevenLabs() {
  return getElevenLabsOperations();
}

async function getProviderOperations() {
  const readers = { kie: readKie, eros_engine: readRunningHub, wavespeed: readWaveSpeed, elevenlabs: readElevenLabs };
  const names = Object.keys(readers);
  const results = await Promise.allSettled(names.map(name => readers[name]()));
  const providers = Object.fromEntries(results.map((result, index) => [
    names[index], result.status === 'fulfilled' ? result.value : { status: 'unavailable' }
  ]));
  return { ...providers, higgsfield: { status: 'provider_console' } };
}

module.exports = { getProviderOperations };
