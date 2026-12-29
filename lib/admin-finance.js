'use strict';

const { supabaseRest, enforceRateLimit } = require('./ghostlens-backend');
const { getCreatorCatalog, queryCreatorTask } = require('./creator');
const { getExternalCatalog } = require('./creator-external');
const { closingRate, actualKieUsage, estimateGhostPhoneVps } = require('./finance-sources');

const { getProviderOperations } = require('./provider-operations');

const stripeKey = process.env.STRIPE_SECRET_KEY;
const timezone = 'America/Sao_Paulo';
const localDate = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' });

function periodFor(scope, now = new Date()) {
  const d = new Date(`${localDate.format(now)}T00:00:00Z`);
  if (scope === 'week') d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  if (scope === 'month') d.setUTCDate(1);
  const date = d.toISOString().slice(0, 10);
  const zone = new Intl.DateTimeFormat('en', { timeZone: timezone, timeZoneName: 'longOffset' })
    .formatToParts(new Date(`${date}T12:00:00Z`)).find(part => part.type === 'timeZoneName').value;
  return new Date(`${date}T00:00:00${zone.replace('GMT', '')}`).toISOString();
}

async function readRefunds(since, until, userId) {
  // Inclui devoluções antigas que a carteira registrou como Pix.
  const { rows, limited } = await readRows('ghost_transactions', {
    select: 'valor', status: 'eq.concluido',
    or: '(tipo.eq.estorno,asaas_payment_id.like.refund-*)',
    and: `(created_at.${since},created_at.${until})`, order: 'created_at.asc,id.asc',
    ...(userId ? { user_id: 'eq.' + userId } : {})
  });
  return { count: rows.length, credits: rows.reduce((sum, row) =>
    sum + Math.round(Math.abs(Number(row.valor)) * 100), 0), limited };
}

async function readRows(table, fields) {
  const rows = [];
  for (let offset = 0; offset < 2500; offset += 500) {
    const query = new URLSearchParams({ ...fields, offset: String(offset), limit: '500' });
    const source = await supabaseRest(`${table}?${query}`);
    rows.push(...source);
    if (source.length < 500) return { rows, limited: false };
  }
  return { rows, limited: true };
}

function numberOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function creatorSummary(generations, external, kie = { byId: new Map(), usdPerCredit: null }) {
  const models = new Map();
  let chargedCredits = 0;
  let providerUsd = 0;
  let knownUsdJobs = 0;
  let unknownUsdJobs = 0;

  function collect(id, status, credits, cost, coins) {
    const item = models.get(id) ?? {
      id, successes: 0, charged_credits: 0, cost_usd: 0, known_cost_jobs: 0, pair_credits: 0, pair_usd: 0, paired: 0, peak_usd_per_credit: null
    };
    const charged = status === 'success' ? numberOrNull(credits) ?? 0 : 0;
    chargedCredits += charged;
    item.charged_credits += charged;
    if (status === 'success') item.successes++;
    if (cost !== null) {
      providerUsd += cost;
      item.cost_usd += cost;
      item.known_cost_jobs++;
    }
    if (cost === null || Number(coins) > 0) unknownUsdJobs++;
    else knownUsdJobs++;
    if (status === 'success' && charged > 0 && cost !== null && !(Number(coins) > 0)) {
      item.pair_credits += charged;
      item.pair_usd += cost;
      item.paired++;
      item.peak_usd_per_credit = Math.max(item.peak_usd_per_credit ?? 0, cost / charged);
    }
    models.set(id, item);
  }

  for (const row of generations.rows) {
    collect(row.workflow_key, row.status, row.credits_charged, numberOrNull(row.provider_cost_usd), row.provider_coins);
  }
  for (const row of external.rows) {
    const actual = kie.byId.get(row.provider_id);
    const cost = /^kie_/.test(row.model) && actual != null
      ? actual === 0 ? 0 : kie.usdPerCredit === null ? null : actual * kie.usdPerCredit
      : null;
    collect(row.model, row.state, row.credits, cost, null);
  }
  return {
    charged_credits: chargedCredits,
    provider_usd: providerUsd,
    known_usd_jobs: knownUsdJobs,
    unknown_usd_jobs: unknownUsdJobs,
    limited: generations.limited || external.limited,
    models: [...models.values()]
  };
}

function reserveSummary(wallets, catalog, creator, operations, kieRate, historyComplete) {
  const balances = wallets?.rows.map(row => numberOrNull(row.balance));
  const credits = balances?.every(balance => balance !== null) && !wallets.limited
    ? Math.round(balances.reduce((sum, balance) => sum + balance, 0) * 100)
    : null;
  const observations = new Map(creator.models.map(model => [model.id, model.peak_usd_per_credit]));
  const eligible = catalog.filter(model => model.metered);
  const missing = eligible.filter(model => observations.get(model.id) == null).length;
  const peaks = eligible.map(model => observations.get(model.id)).filter(value => value != null);
  const peak = peaks.length ? Math.max(...peaks) : null;
  const providers = ['eros_engine', 'kie', 'wavespeed', 'higgsfield'].map(id => {
    const balance = operations[id] || {};
    const models = eligible.filter(model => model.provider === id);
    const rates = models.map(model => observations.get(model.id)).filter(value => value != null);
    const scenario = credits !== null && rates.length ? credits * Math.max(...rates) : null;
    const available = id === 'kie'
      ? (kieRate !== null && numberOrNull(balance.available) !== null ? balance.available * kieRate : null)
      : (balance.currency === 'USD' ? numberOrNull(balance.money) : null);
    const pending = id === 'kie' && kieRate !== null && numberOrNull(balance.pending) !== null
      ? balance.pending * kieRate : null;
    // Kie's available balance already subtracts pending jobs.
    const canCompare = pending !== null || balance.running_tasks === 0;
    return {
      id, balance, available_usd: available, pending_usd: pending, scenario_usd: scenario,
      missing_models: models.length - rates.length,
      scenario_gap_usd: canCompare && scenario !== null && available !== null && historyComplete
        && models.length === rates.length ? Math.max(0, scenario - available) : null
    };
  });
  return { credits, observed_usd: credits !== null && peak !== null ? credits * peak : null,
    measured_models: peaks.length, missing_models: missing, history_complete: historyComplete,
    checked_at: new Date().toISOString(), providers };
}

async function stripeInvoice(id) {
  if (!stripeKey || !/^in_[a-zA-Z0-9]+$/.test(id)) return null;
  try {
    const response = await fetch(`https://api.stripe.com/v1/invoices/${id}`, {
      headers: { Authorization: `Bearer ${stripeKey}` },
      signal: AbortSignal.timeout(4500)
    });
    if (!response.ok) return null;
    const body = await response.json();
    if (body.status !== 'paid' || body.currency !== 'brl' || !Number.isSafeInteger(body.amount_paid) || body.amount_paid < 0) return null;
    return body.amount_paid;
  } catch {
    return null;
  }
}

async function phoneSummary(source) {
  const ids = [...new Set(source.rows.map(row => row.invoice_id))];
  const initial = { invoices: ids.length, paid_invoices: 0, gross_brl: null, limited: source.limited, costs_available: false };
  if (!ids.length) return initial;
  const amounts = [];
  for (let i = 0; i < Math.min(ids.length, 20); i += 5) {
    amounts.push(...await Promise.all(ids.slice(i, Math.min(i + 5, 20)).map(stripeInvoice)));
  }
  const paid = amounts.filter(amount => amount !== null);
  return {
    ...initial, paid_invoices: paid.length,
    gross_brl: paid.length ? paid.reduce((sum, amount) => sum + amount, 0) / 100 : null
  };
}

async function reconcilePendingRunningHubCosts() {
  try {
    const pending = await supabaseRest(
      'ghost_generations?select=task_id,created_at&provider=eq.eros&status=eq.processing&completed_at=is.null&task_id=not.is.null&order=created_at.desc&limit=10'
    );
    if (!Array.isArray(pending) || !pending.length) return;
    await Promise.allSettled(pending.map(async (row) => {
      const taskId = String(row.task_id || '');
      if (!/^\d+$/.test(taskId)) return;
      const result = await queryCreatorTask(taskId);
      const p = result && result.payload;
      if (!p || (p.status !== 'success' && p.status !== 'failed')) return;
      await supabaseRest(`ghost_generations?task_id=eq.${encodeURIComponent(taskId)}&completed_at=is.null`, {
        method: 'PATCH',
        body: JSON.stringify({
          status: p.status,
          provider_coins: p.consume_coins !== undefined ? p.consume_coins : null,
          provider_cost_usd: p.consume_money !== undefined ? p.consume_money : null,
          charged_point: p.charged_point !== undefined ? p.charged_point : null,
          task_cost_time: p.task_cost_time !== undefined ? p.task_cost_time : null,
          error_message: p.status === 'failed' ? (p.message || p.error || null) : null,
          completed_at: new Date().toISOString()
        })
      });
    }));
  } catch (err) {
    console.warn('[finance] reconcile pending runninghub:', err.message);
  }
}

async function adminFinance(req, res, ownerId) {
  const scope = req.body?.period;
  if (!['day', 'week', 'month'].includes(scope)) return res.status(400).json({ error: 'invalid_period' });
  try {
    const rate = await enforceRateLimit(`owner-finance:${ownerId}`, 25, 60);
    if (!rate.allowed) return res.status(429).json({ error: 'rate_limited' });
    await reconcilePendingRunningHubCosts();
    const now = new Date();
    const start = periodFor(scope, now);
    const since = `gte.${start}`;
    const until = `lte.${now.toISOString()}`;
    const [generationResult, externalResult, phoneResult, fxResult, vpsResult, walletResult, operationsResult, refundResult] = await Promise.allSettled([
      readRows('ghost_generations', {
        select: 'workflow_key,status,credits_charged,provider_cost_usd,provider_coins,completed_at',
        status: 'in.(success,failed)', and: `(completed_at.${since},completed_at.${until})`, order: 'completed_at.asc,id.asc'
      }),
      readRows('ghost_external_jobs', {
        select: 'model,state,credits,created_at,provider_id', state: 'in.(success,failed)',
        and: `(created_at.${since},created_at.${until})`, order: 'created_at.asc,user_id.asc,request_id.asc'
      }),
      readRows('ghostphone_eros_periods', {
        select: 'invoice_id,starts_at', and: `(starts_at.${since},starts_at.${until})`, order: 'starts_at.asc,invoice_id.asc'
      }),
      closingRate('USD', now),
      estimateGhostPhoneVps(start, now),
      readRows('ghost_wallets', { select: 'balance', balance: 'gt.0', order: 'user_id.asc' }),
      getProviderOperations(), readRefunds(since, until)
    ]);

    const empty = { rows: [], limited: false };
    const [kie, phone] = await Promise.all([
      actualKieUsage(externalResult.value?.rows || []),
      phoneResult.status === 'fulfilled' ? phoneSummary(phoneResult.value) : null
    ]);
    const catalog = [...getCreatorCatalog(), ...getExternalCatalog()].map(model => ({
      id: model.id, name: model.name, price_label: model.cost_label || '',
      provider: ({ runninghub: 'eros_engine', 'Kie.ai': 'kie', Higgsfield: 'higgsfield', WaveSpeed: 'wavespeed', wavespeed: 'wavespeed' })[model.provider] || null,
      metered: model.provider === 'runninghub' || Number(model.credits) > 0
    }));
    const creator = creatorSummary(generationResult.value || empty, externalResult.value || empty, kie);
    const historyComplete = generationResult.status === 'fulfilled' && externalResult.status === 'fulfilled'
      && !creator.limited && creator.unknown_usd_jobs === 0;
    return res.status(200).json({
      start,
      creator,
      refunds: refundResult.value ?? null,
      reserve: reserveSummary(walletResult.value, catalog, creator, operationsResult.value || {}, kie.usdPerCredit, historyComplete),
      kie: { ...kie.coverage, usd_per_credit_configured: kie.usdPerCredit !== null },
      exchange: fxResult.value ?? null,
      vps: vpsResult.value ?? { status: 'unavailable' },
      sources: { generations: generationResult.status === 'fulfilled', external: externalResult.status === 'fulfilled' },
      phone,
      catalog
    });
  } catch (error) {
    console.error('Finance report failed', error.status || error.name);
    return res.status(503).json({ error: 'finance_unavailable' });
  }
}

module.exports = { readRefunds, adminFinance, periodFor, creatorSummary, reserveSummary };
