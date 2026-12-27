'use strict';

const ptaxBase = 'https://olinda.bcb.gov.br/olinda/servico/PTAX/versao/v1/odata';
const dateInBrazil = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' });
const maxKieLookups = 24;

function positiveNumber(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

async function closingRate(currency, now = new Date()) {
  const recent = new Date(now.getTime() - 15 * 86400000);
  const requestDate = date => dateInBrazil.format(date).replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$2-$3-$1');
  const params = new URLSearchParams({
    '@moeda': `'${currency}'`,
    '@dataInicial': `'${requestDate(recent)}'`,
    '@dataFinalCotacao': `'${requestDate(now)}'`,
    '$format': 'json',
    '$top': '100'
  });
  try {
    const response = await fetch(`${ptaxBase}/CotacaoMoedaPeriodo(moeda=@moeda,dataInicial=@dataInicial,dataFinalCotacao=@dataFinalCotacao)?${params}`, {
      signal: AbortSignal.timeout(4500)
    });
    if (!response.ok) return null;
    const payload = await response.json();
    const rows = Array.isArray(payload.value) ? payload.value : [];
    const closing = rows.filter(row => /^fechamento(?: ptax)?$/i.test(row.tipoBoletim)
      && positiveNumber(row.cotacaoVenda) && /^\d{4}-\d{2}-\d{2}/.test(row.dataHoraCotacao))
      .sort((a, b) => b.dataHoraCotacao.localeCompare(a.dataHoraCotacao))[0];
    return closing ? { currency, date: closing.dataHoraCotacao.slice(0, 10), rate: Number(closing.cotacaoVenda), source: 'BCB PTAX venda' } : null;
  } catch {
    return null;
  }
}

async function actualKieUsage(rows) {
  const key = process.env.KIE_API_KEY;
  const usdPerCredit = positiveNumber(process.env.GHOST_FINANCE_KIE_USD_PER_CREDIT);
  const jobs = rows.filter(row => /^kie_/.test(row.model) && typeof row.provider_id === 'string'
    && /^[\w-]{10,120}$/.test(row.provider_id)).reverse();
  const ids = [...new Set(jobs.map(row => row.provider_id))];
  const byId = new Map();
  if (key) {
    for (let i = 0; i < Math.min(ids.length, maxKieLookups); i += 6) {
      await Promise.all(ids.slice(i, Math.min(i + 6, maxKieLookups)).map(async id => {
        try {
          const response = await fetch(`https://api.kie.ai/api/v1/jobs/recordInfo?taskId=${encodeURIComponent(id)}`, {
            headers: { Authorization: `Bearer ${key}` },
            signal: AbortSignal.timeout(3500)
          });
          if (!response.ok) return;
          const payload = await response.json();
          const data = payload.data;
          const raw = data?.creditsConsumed;
          const value = positiveNumber(raw) ?? (raw === 0 || raw === '0' ? 0 : null);
          if (payload.code !== 200 || (data?.taskId && data.taskId !== id) || !['success', 'fail'].includes(data?.state) || value === null) return;
          byId.set(id, value);
        } catch {}
      }));
    }
  }
  return { byId, usdPerCredit, coverage: { total: ids.length, verified: byId.size, credits: [...byId.values()].reduce((a, b) => a + b, 0) } };
}

async function estimateGhostPhoneVps(start, now) {
  const token = process.env.HETZNER_CLOUD_READ_TOKEN || process.env.HCLOUD_TOKEN;
  if (!token) return { status: 'not_configured' };
  const ids = [...new Set((process.env.GHOST_FINANCE_HETZNER_SERVER_IDS || '').split(',').map(value => value.trim()).filter(Boolean))];
  if (ids.length > 10 || ids.some(value => !/^\d+$/.test(value))) return { status: 'invalid_selection' };

  async function read(path) {
    const response = await fetch(`https://api.hetzner.cloud/v1/${path}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(4500)
    });
    if (!response.ok) throw new Error('hetzner_unavailable');
    return response.json();
  }

  try {
    let servers;
    if (ids.length) {
      servers = (await Promise.all(ids.map(id => read(`servers/${id}`)))).map(row => row.server);
    } else {
      const inventory = await read('servers?per_page=25');
      servers = inventory.servers;
      if (!Array.isArray(servers) || !servers.length) return { status: 'no_servers' };
      const multiple = servers.length > 1 || Boolean(inventory.meta?.pagination?.next_page);
      if (multiple) {
        return {
          status: 'selection_required',
          available_servers: servers.map(server => ({ id: server.id, name: server.name }))
        };
      }
    }

    const pricing = await read('pricing');
    const currency = pricing.pricing?.currency;
    if (!['USD', 'EUR'].includes(currency)) return { status: 'unavailable' };
    const rates = [];
    for (const server of servers) {
      const location = server?.location?.name || server?.datacenter?.location?.name;
      const type = pricing.pricing?.server_types?.find(row => row.name === server?.server_type?.name);
      const price = type?.prices?.find(row => row.location === location);
      const hourly = positiveNumber(price?.price_hourly?.gross);
      const monthly = positiveNumber(price?.price_monthly?.gross);
      const created = Date.parse(server?.created);
      if (hourly === null || monthly === null || !Number.isFinite(created)) return { status: 'unavailable' };
      const hours = Math.max(0, (now.getTime() - Math.max(Date.parse(start), created)) / 3600000);
      const month = new Date(now.getTime());
      const daysInMonth = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 0)).getUTCDate();
      rates.push(hours * Math.min(hourly, monthly / (24 * daysInMonth)));
    }
    const fx = await closingRate(currency, now);
    const amount = rates.reduce((sum, value) => sum + value, 0);
    return { status: 'estimated', currency, amount, brl: fx ? amount * fx.rate : null, servers: rates.length, automatic_selection: ids.length === 0 };
  } catch {
    return { status: 'unavailable' };
  }
}

module.exports = { closingRate, actualKieUsage, estimateGhostPhoneVps };
