(() => {
  'use strict';
  const panel = document.getElementById('adminTabPhoneCapacity');
  const tab = document.getElementById('tabAdminBtnPhoneCapacity');
  if (!panel || !tab) return;

  const el = key => panel.querySelector(`[data-capacity-${key}]`);
  const status = panel.querySelector('[role="status"]');
  const form = el('form');
  const budget = form.elements.budget;
  let report;
  const messages = {
    mfa_required: 'Valide o Google Authenticator em Operações de API e volte para esta aba.',
    quote_unavailable: 'A cotação da Hetzner está indisponível.',
    budget_invalid: 'Informe um teto mensal igual ou maior que a cotação.',
    quote_changed: 'O preço mudou. Atualize e prepare uma solicitação com o valor atual.',
    queue_empty: 'A fila está vazia. Aguarde demanda antes de expandir.',
    node_dns_unavailable: 'Verifique o acesso do GhostPhone ao DNS da Vercel.',
    node_dns_pending: 'A VPS foi criada. Revise o registro DNS antes de liberar o nó.',
    execution_unavailable: 'A contratação ainda precisa da configuração segura da Hetzner.',
    provider_order_pending_review: 'Confira a solicitação no console da Hetzner antes de qualquer nova tentativa.',
    request_open: 'Já existe uma solicitação aberta.',
    request_unavailable: 'Esta solicitação já mudou de status. Atualize o painel.'
  };

  async function request(action, fields = {}) {
    const token = await getSupabaseAccessToken();
    if (!token) throw Error('unauthorized');
    const response = await fetch('/api/wavespeed_proxy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ action, ...fields }),
      signal: AbortSignal.timeout(20000)
    });
    const data = await response.json();
    if (!response.ok) throw Error(data.error || 'unavailable');
    return data;
  }

  function money(cents, currency) {
    return new Intl.NumberFormat('pt-BR', { style: 'currency', currency }).format(cents / 100);
  }

  function render() {
    const { capacity, quote, request: expansion, executionReady, bootstrapReady } = report;
    const demand = capacity.waiting + (capacity.sales_waiting || 0);
    const nodes = capacity.nodes;
    const fresh = nodes.length > 0 && nodes.every(node => Date.now() - Date.parse(node.sampled_at) < 120000);
    const sum = field => nodes.reduce((total, node) => total + node[field], 0);
    el('managed').textContent = fresh ? sum('managed_running') : capacity.ready + capacity.starting;
    el('legacy').textContent = fresh ? sum('legacy_running') : 'Indisponível';
    el('running').textContent = fresh ? sum('managed_running') + sum('legacy_running') : 'Indisponível';
    el('slots').textContent = fresh ? sum('active_slots') : 'Indisponível';
    el('waiting').textContent = capacity.waiting;
    el('sales-waiting').textContent = capacity.sales_waiting || 0;
    el('starting').textContent = capacity.starting;
    el('provisioning').textContent = capacity.provisioning;
    el('last-sample').textContent = fresh ? 'Telemetria da VPS atualizada.' : 'Sem telemetria recente. O número gerenciado vem da fila.';
    el('oldest').textContent = capacity.oldest_wait ?
      `Pedido mais antigo às ${new Date(capacity.oldest_wait).toLocaleTimeString('pt-BR')}` : 'Fila vazia.';
    el('quote').textContent = quote
      ? `${money(quote.monthly_cost_cents, quote.currency)}/mês para VPS e IPv4. Backups e volumes à parte.`
      : 'Preço atual indisponível.';
    el('currency').textContent = quote ? `(${quote.currency})` : '';
    if (quote) budget.min = (quote.monthly_cost_cents / 100).toFixed(2);
    const approved = expansion?.status === 'approved';
    const open = expansion?.status === 'pending' || (approved && !expansion.hetzner_server_id);
    form.hidden = open;
    form.querySelector('button').disabled = !quote || demand < 1;
    const installedNode = expansion?.id && nodes.some(node => node.node_id === 'cax41-' + expansion.id &&
      Date.now() - Date.parse(node.sampled_at) < 120000);
    el('request').textContent = expansion?.hetzner_server_id
      ? `Servidor contratado na Hetzner. ID ${expansion.hetzner_server_id}. ${installedNode ? 'Nó ativo na fila.' : 'Aguardando instalação e Tela HD.'}`
      : open
        ? `${approved ? 'Aprovação registrada' : 'Aguardando aprovação'}. Teto de ${money(expansion.budget_cents, expansion.currency)}/mês.` +
          (expansion.execution_started_at ? ' Contratação iniciada. Confira o resultado na Hetzner.' :
            approved && !executionReady ? (bootstrapReady ? ' Contratação disponível após configurar a Hetzner.' :
              ' Falta configurar as credenciais da instalação automática.') : '')
        : demand < 1 ? 'A solicitação fica disponível quando houver fila.' : 'Prepare uma solicitação para ampliar a capacidade.';
    el('approve').hidden = expansion?.status !== 'pending';
    el('approve').disabled = !quote || demand < 1;
    el('cancel').hidden = !open || Boolean(expansion.execution_started_at);
    el('execute').hidden = !approved || !executionReady || Boolean(expansion.execution_started_at);
    const withinApprovedQuote = quote && expansion && quote.currency === expansion.currency &&
      quote.monthly_cost_cents === expansion.monthly_cost_cents && quote.monthly_cost_cents <= expansion.budget_cents;
    el('execute').disabled = !withinApprovedQuote || demand < 1;
    if (!el('execute').hidden && !withinApprovedQuote) {
      el('request').textContent += ' A cotação precisa ser conferida e aprovada novamente.';
    }
    el('content').hidden = false;
  }

  async function load(message) {
    status.textContent = 'Consultando capacidade…';
    try {
      report = await request('admin_ghostphone_capacity');
      render();
      status.textContent = typeof message === 'string' ? message : '';
    } catch (error) {
      el('content').hidden = true;
      status.textContent = messages[error.message] || 'Capacidade indisponível.';
    }
  }

  async function change(button, action, fields, message) {
    button.disabled = true;
    try {
      await request(action, fields);
      await load(message);
    } catch (error) {
      status.textContent = messages[error.message] || 'Não foi possível atualizar a solicitação.';
    } finally {
      if (report) render();
    }
  }

  window.checkAdminPhoneCapacityAccess = async () => {
    tab.hidden = true;
    try { tab.hidden = !(await request('admin_finance_access')).allowed; } catch {}
  };
  window.loadAdminPhoneCapacity = load;
  el('refresh').onclick = () => load();
  el('dns').onclick = async () => {
    const button = el('dns');
    button.disabled = true;
    status.textContent = 'Verificando criação e remoção de DNS…';
    try {
      const result = await request('admin_ghostphone_dns_check');
      status.textContent = result.ok ? 'DNS validado. Registro de teste criado e removido.' :
        result.status === 'cleanup_pending' ? `Remova o registro de teste ${result.name} na Vercel.` :
          result.status === 403 ? 'A Vercel recusou a escrita no DNS. A instalação usará HTTPS com certificado para o IPv4 do novo nó.' :
            `A Vercel recusou a escrita no DNS (HTTP ${result.status}).`;
    } catch (error) {
      status.textContent = messages[error.message] || 'Não foi possível verificar o DNS.';
    } finally {
      button.disabled = false;
    }
  };
  form.onsubmit = event => {
    event.preventDefault();
    if (!report?.quote) return;
    change(form.querySelector('button'), 'admin_ghostphone_expansion_request',
      { budget_cents: Math.round(budget.valueAsNumber * 100), currency: report.quote.currency }, 'Solicitação preparada.');
  };
  el('approve').onclick = () => {
    if (!report?.request || !confirm('Aprovar este teto mensal para a solicitação do CAX41?')) return;
    change(el('approve'), 'admin_ghostphone_expansion_approve', { id: report.request.id }, 'Aprovação registrada.');
  };
  el('execute').onclick = () => {
    if (!report?.request || !report.quote ||
        !confirm(`Contratar um CAX41 por ${money(report.quote.monthly_cost_cents, report.quote.currency)}/mês?`)) return;
    change(el('execute'), 'admin_ghostphone_expansion_execute', { id: report.request.id, confirm: true }, 'Contratação registrada.');
  };
  el('cancel').onclick = () => {
    if (!report?.request) return;
    change(el('cancel'), 'admin_ghostphone_expansion_cancel', { id: report.request.id }, 'Solicitação cancelada.');
  };
})();
