(() => {
  'use strict';

  const panel = document.getElementById('adminTabFinance');
  const nav = document.getElementById('tabAdminBtnFinance');
  if (!panel || !nav) return;

  const status = panel.querySelector('[role="status"]');
  const periods = panel.querySelector('[name="period"]');
  const exchange = panel.querySelector('[name="exchange"]');
  const phoneCosts = panel.querySelector('[name="phone_costs"]');
  const phonePlans = [
    { name: 'Starter', price: 97 },
    { name: 'Pro Criador', price: 197 },
    { name: 'Enterprise', price: 497 }
  ];
  const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
  const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 4 });
  const percent = new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 1 });
  const day = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short' });
  const missing = 'Pendente';
  let report;
  let revision = 0;
  let manualExchange = false;

  function readAmount(input) {
    return input.value.trim() && input.validity.valid ? Number(input.value) : null;
  }

  function exchangeRate() {
    return readAmount(exchange) ?? report?.exchange?.rate ?? null;
  }

  async function request(action, fields = {}) {
    const token = await getSupabaseAccessToken();
    if (!token) throw new Error('unauthorized');
    const response = await fetch('/api/wavespeed_proxy', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ action, ...fields }), cache: 'no-store'
    });
    const json = await response.json();
    if (!response.ok) throw new Error(json.error);
    return json;
  }

  window.checkAdminFinanceAccess = async () => {
    nav.hidden = true;
    try {
      nav.hidden = (await request('admin_finance_access')).allowed !== true;
    } catch {}
  };

  function updateCards(fx) {
    const creator = report.creator;
    const phone = report.phone;
    const phoneCost = readAmount(phoneCosts);
    const validPhoneRevenue = phone?.gross_brl !== null && phone?.gross_brl !== undefined;
    const fullPhone = validPhoneRevenue && !phone.limited && phone.invoices === phone.paid_invoices;
    const creatorCost = fx && creator.known_usd_jobs > 0 ? creator.provider_usd * fx : null;
    const completeCreator = report.sources.generations && report.sources.external
      && !creator.limited && creator.unknown_usd_jobs === 0 && creatorCost !== null;
    const total = creator.charged_credits / 100;
    const vps = report.vps;
    const hasVpsEstimate = vps?.status === 'estimated' && vps.brl !== null;
    const phoneEstimate = fullPhone && hasVpsEstimate ? phone.gross_brl - vps.brl : null;
    const kie = report.kie;
    const fields = {
      'creator-revenue': report.sources.generations || report.sources.external ? `${brl.format(total)} em créditos (${creator.charged_credits})` : missing,
      refunds: report.refunds
        ? `Estornos de créditos · ${report.refunds.count} no período · ${report.refunds.credits} CR devolvidos${report.refunds.limited ? ' (parcial)' : ''} · fora da receita`
        : 'Estornos indisponíveis',
      'creator-cost': creator.known_usd_jobs > 0
        ? `${usd.format(creator.provider_usd)}${creatorCost === null ? '' : ' · ' + brl.format(creatorCost)}`
        : missing,
      'creator-profit': completeCreator ? brl.format(total - creatorCost) : missing,
      'creator-coverage': `${creator.known_usd_jobs} com custo em USD identificado · ${creator.unknown_usd_jobs} sem custo completo`,
      'phone-revenue': validPhoneRevenue ? brl.format(phone.gross_brl) : missing,
      'phone-profit': fullPhone && phoneCost !== null
        ? brl.format(phone.gross_brl - phoneCost)
        : phoneEstimate !== null ? `${brl.format(phoneEstimate)} · projeção com VPS` : missing,
      'phone-coverage': phone ? `${phone.paid_invoices} de ${phone.invoices} faturas conciliadas` : 'Fonte de faturas indisponível',
      vps: vpsSummary(vps, hasVpsEstimate),
      kie: kie?.total
        ? `Kie · ${kie.credits} créditos efetivamente reportados em ${kie.verified} de ${kie.total} tarefas${kie.usd_per_credit_configured ? '' : ' · conversão em dólares pendente'}.`
        : '',
      'exchange-source': manualExchange ? 'Cotação informada para esta simulação.'
        : report.exchange ? `${report.exchange.source} de ${report.exchange.date.split('-').reverse().join('/')} · cotação de referência para o período.`
        : 'PTAX indisponível no momento. É possível informar uma cotação para simular.' 
    };
    for (const [name, value] of Object.entries(fields)) panel.querySelector(`[data-finance-${name}]`).textContent = value;
    panel.querySelector('[data-finance-warnings]').textContent = creator.limited || phone?.limited || !report.sources.generations || !report.sources.external
      ? 'Algumas fontes estão indisponíveis ou ultrapassaram o limite de leitura. Confira a cobertura antes de usar os totais.'
      : '';
  }

  function vpsSummary(vps, hasBrl) {
    if (vps?.status === 'estimated') {
      const selection = vps.automatic_selection ? 'Única VPS identificada automaticamente' : `${vps.servers} servidor(es) selecionado(s)`;
      return `VPS · ${selection}: ${vps.currency} ${vps.amount.toFixed(2)}${hasBrl ? ' · ' + brl.format(vps.brl) : ''}. Projeção sem recursos extras ou taxas da fatura.`;
    }
    if (vps?.status === 'selection_required') {
      const options = vps.available_servers.map(server => `${server.name} (ID ${server.id})`).join(', ');
      return `Selecione na Vercel os IDs das VPS do GhostPhone em GHOST_FINANCE_HETZNER_SERVER_IDS. Encontrados: ${options}.`;
    }
    if (vps?.status === 'invalid_selection') return 'Confira os IDs da VPS na Vercel. Use números separados por vírgula.';
    if (vps?.status === 'no_servers') return 'O projeto Hetzner desse token não tem servidores.';
    if (vps?.status === 'unavailable') return 'Inventário ou tarifas da VPS indisponíveis.';
    return 'Token Hetzner de leitura indisponível no deploy de produção.';
  }

  function dual(value, fx) {
    return `${brl.format(value)}${fx ? ' · ' + usd.format(value / fx) : ''}`;
  }

  function cells(row, values) {
    for (const value of values) row.insertCell().textContent = value;
  }

  function drawCreatorPricing(fx) {
    const list = panel.querySelector('[data-finance-creator-table]');
    list.replaceChildren();
    const observations = new Map(report.creator.models.map(row => [row.id, row]));
    const configured = new Map(report.catalog.map(model => [model.id, model]));
    const models = [...configured.values(), ...[...observations.values()].filter(row => !configured.has(row.id))
      .map(row => ({ id: row.id, name: row.id, price_label: 'Histórico' }))];
    for (const model of models) {
      const row = list.insertRow();
      const data = observations.get(model.id);
      const paired = data?.paired ?? 0;
      const avgSale = paired ? data.pair_credits / (100 * paired) : null;
      const avgCost = paired ? data.pair_usd / paired : null;
      const margin = paired && fx ? (avgSale - avgCost * fx) : null;
      const quoted = /^(\d+)\s+créditos\b/i.exec(model.price_label || '');
      const label = quoted ? `${model.price_label} · ${dual(Number(quoted[1]) / 100, fx)}` : model.price_label || 'Variável';
      cells(row, [model.name, label,
        avgSale === null ? '—' : dual(avgSale, fx),
        avgCost === null ? '—' : `${usd.format(avgCost)}${fx ? ' · ' + brl.format(avgCost * fx) : ''}`,
        margin === null ? '—' : `${dual(margin, fx)} · ${percent.format(margin / avgSale)}`,
        String(paired)]);
    }
  }

  function drawReserve(fx) {
    const reserve = report.reserve;
    if (!reserve) return;
    const format = value => value === null ? missing : usd.format(value) + (fx ? ' · ' + brl.format(value * fx) : '');
    const balance = reserve.credits === null ? 'Saldo da carteira pendente'
      : reserve.credits.toLocaleString('pt-BR') + ' créditos nas carteiras';
    panel.querySelector('[data-finance-reserve-summary]').textContent = [
      balance,
      'Reserva pelo maior custo observado: ' + format(reserve.observed_usd),
      reserve.measured_models + ' modelos medidos · ' + reserve.missing_models + ' sem amostra',
      'Estimativa do período selecionado. O custo futuro pode ser maior.',
      'Consulta: ' + new Date(reserve.checked_at).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })
    ].join(' · ');
    const table = panel.querySelector('[data-finance-reserve-table]');
    table.replaceChildren();
    const labels = { eros_engine: 'RunningHub', kie: 'Kie', wavespeed: 'WaveSpeed', higgsfield: 'Higgsfield' };
    for (const item of reserve.providers) {
      const provider = item.balance;
      const native = item.id === 'kie' && provider.available != null ? provider.available + ' créditos disponíveis'
        : provider.money != null ? provider.money + ' ' + (provider.currency || '· moeda pendente')
        : provider.coins != null ? provider.coins + ' moedas' : missing;
      const pending = item.pending_usd !== null ? format(item.pending_usd)
        : provider.pending != null ? provider.pending + ' créditos'
        : provider.running_tasks != null ? provider.running_tasks + ' tarefas'
        : missing;
      cells(table.insertRow(), [
        labels[item.id], item.available_usd === null ? native : format(item.available_usd),
        pending, format(item.scenario_usd), format(item.scenario_gap_usd)
      ]);
    }
  }

  function addPhoneRows() {
    const list = panel.querySelector('[data-finance-phone-table]');
    for (const plan of phonePlans) {
      const row = list.insertRow();
      cells(row, [plan.name, brl.format(plan.price)]);
      const input = document.createElement('input');
      input.type = 'number';
      input.min = '0';
      input.max = '100000';
      input.step = '0.0001';
      input.placeholder = 'Custo em USD';
      input.setAttribute('aria-label', `Custo mensal em dólares do plano ${plan.name}`);
      row.insertCell().append(input);
      cells(row, ['—', '—']);
      input.addEventListener('input', updatePhonePricing);
    }
  }

  function updatePhonePricing() {
    const fx = exchangeRate();
    const rows = panel.querySelector('[data-finance-phone-table]').rows;
    phonePlans.forEach((plan, index) => {
      const row = rows[index];
      const cost = readAmount(row.querySelector('input'));
      const margin = cost !== null && fx ? plan.price - cost * fx : null;
      row.cells[1].textContent = dual(plan.price, fx);
      row.cells[3].textContent = cost !== null && fx ? brl.format(cost * fx) : '—';
      row.cells[4].textContent = margin !== null ? `${dual(margin, fx)} · ${percent.format(margin / plan.price)}` : '—';
    });
  }

  function redraw() {
    updatePhonePricing();
    if (!report) return;
    const fx = exchangeRate();
    updateCards(fx);
    drawCreatorPricing(fx);
    drawReserve(fx);
  }

  window.loadAdminFinance = async () => {
    const current = ++revision;
    report = null;
    panel.querySelector('[data-finance-result]').hidden = true;
    status.textContent = 'Consultando lançamentos…';
    try {
      const result = await request('admin_finance_report', { period: periods.value });
      if (current !== revision) return;
      report = result;
      if (!manualExchange) exchange.value = result.exchange ? String(result.exchange.rate) : '';
      panel.querySelector('[data-finance-result]').hidden = false;
      status.textContent = `Período a partir de ${day.format(new Date(result.start))} · horário de Brasília`;
      redraw();
    } catch (error) {
      if (current !== revision) return;
      status.textContent = error.message === 'mfa_required'
        ? 'Confirme o Google Authenticator em Operações de API para abrir o Financeiro.'
        : 'Não foi possível consultar o Financeiro nesta sessão.';
    }
  };

  addPhoneRows();
  exchange.addEventListener('input', () => {
    manualExchange = Boolean(exchange.value.trim());
    redraw();
  });
  phoneCosts.addEventListener('input', redraw);
  periods.addEventListener('change', () => {
    phoneCosts.value = '';
    window.loadAdminFinance();
  });
  panel.querySelector('[data-finance-refresh]').addEventListener('click', () => window.loadAdminFinance());
})();
