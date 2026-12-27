(() => {
  'use strict';

  const panel = document.getElementById('adminTabUsers');
  if (!panel) return;
  const find = panel.querySelector('[data-find-customer]');
  const credit = panel.querySelector('[data-partner-credit]');
  const order = panel.querySelector('[data-lora-order]');
  const dialog = panel.querySelector('dialog');
  const confirmation = dialog.querySelector('form');
  const message = panel.querySelector('[role="status"]:not([data-customer-list-status])');
  const listStatus = panel.querySelector('[data-customer-list-status]');
  const table = panel.querySelector('.admin-customer-table');
  const pagination = panel.querySelector('[data-customer-pagination]');
  const prev = pagination.querySelector('[data-customer-prev]');
  const next = pagination.querySelector('[data-customer-next]');
  const planNames = { starter: 'Starter', pro: 'Pro', agency: 'Enterprise' };
  const record = panel.querySelector('[data-customer-record]');
  const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
  const date = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
  const actionNames = {
    recovery: 'Enviar link de redefinição de senha',
    suspend: 'Suspender conta',
    reactivate: 'Reativar conta',
    delete: 'Excluir conta'
  };
  const eventNames = {
    partner_credit: 'Crédito de parceiro',
    recovery_sent: 'Redefinição de senha enviada',
    suspended: 'Conta suspensa',
    reactivated: 'Conta reativada',
    deleted: 'Conta excluída'
  };
  const errors = {
    unauthorized: 'Entre novamente na sua conta.',
    mfa_required: 'Confirme o Google Authenticator em Operações de API.',
    forbidden: 'Sua conta não tem acesso a Clientes.',
    invalid_email: 'Informe um e-mail válido.',
    customer_not_found: 'Nenhuma conta encontrada com esse e-mail.',
    protected_account: 'Esta é uma conta administrativa protegida.',
    invalid_credit: 'Informe o valor e um motivo de pelo menos três caracteres.',
    confirmation_required: 'Digite o e-mail da conta para confirmar.',
    invalid_order: 'Informe o identificador do pagamento confirmado e a quantidade.',
    duplicate_order: 'Essa referência já está registrada com outros dados.',
    request_conflict: 'Os dados mudaram. Confira o saldo antes de tentar de novo.',
    rate_limited: 'Limite de tentativas atingido. Aguarde alguns minutos.'
  };
  let customer;
  let busy = false;
  let creditRequest;
  let action;
  let page = 1;
  let filter = '';

  async function request(kind, fields) {
    const token = await getSupabaseAccessToken();
    if (!token) throw new Error('unauthorized');
    const response = await fetch('/api/wavespeed_proxy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ action: `admin_customer_${kind}`, ...fields })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    return result;
  }

  function listItems(selector, values, empty) {
    const rows = values.length ? values : [empty];
    record.querySelector(selector).replaceChildren(...rows.map(text => {
      const li = document.createElement('li');
      li.textContent = text;
      return li;
    }));
  }

  function render() {
    record.hidden = !customer;
    if (!customer) return;
    const plan = customer.ghostphone;
    const planName = planNames[plan?.plan] || plan?.plan;
    const data = {
      email: customer.email,
      status: customer.status === 'suspended' ? 'Suspensa' : 'Ativa',
      plan: plan
        ? `${planName} · ${customer.ghostphone_active ? 'Vigente até' : 'Último período até'} ${date.format(new Date(plan.ends_at))}`
        : 'Nenhum período registrado',
      balance: currency.format(customer.balance),
      spent: currency.format(customer.spent),
      loras: `${customer.loras_linked} vinculado(s) · ${customer.loras_purchased} comprado(s) com registro`
    };
    for (const [key, value] of Object.entries(data)) record.querySelector(`[data-customer-${key}]`).textContent = value;
    listItems('[data-customer-personas]', customer.personas.map(p =>
      `${p.name || 'Persona'} · ${p.lora_name ? `LoRA vinculado (${p.lora_status || 'sem status'})` : 'sem LoRA'}`
    ), 'Nenhuma persona cadastrada.');
    listItems('[data-customer-events]', customer.events.map(event => [
      date.format(new Date(event.created_at)), eventNames[event.kind] || event.kind,
      event.amount_cents && currency.format(event.amount_cents / 100), event.reason, `Admin ${event.actor_id}`
    ].filter(Boolean).join(' · ')), 'Nenhuma ação administrativa registrada.');
    listItems('[data-customer-orders]', customer.orders.map(item =>
      `${date.format(new Date(item.recorded_at))} · ${item.quantity} LoRA(s) · ${item.payment_reference}`
    ), 'Nenhuma compra registrada. Compras antigas ainda precisam de conferência.');
    credit.hidden = customer.protected;
    order.hidden = customer.protected;
    record.querySelector('[data-customer-actions]').hidden = customer.protected;
    record.querySelector('[data-customer-action="suspend"]').hidden = customer.status === 'suspended';
    record.querySelector('[data-customer-action="reactivate"]').hidden = customer.status !== 'suspended';
  }

  async function run(task) {
    if (busy) return;
    busy = true;
    panel.setAttribute('aria-busy', 'true');
    try {
      await task();
    } catch (error) {
      message.textContent = errors[error.message] || 'Não foi possível concluir. Confira o histórico antes de repetir a ação.';
    } finally {
      busy = false;
      panel.removeAttribute('aria-busy');
    }
  }

  async function refresh(email, notice) {
    customer = await request('search', { email });
    render();
    message.textContent = notice || '';
  }

  async function refreshAfterMutation(notice) {
    try {
      await refresh(customer.email, notice);
      await loadList(page);
    } catch {
      message.textContent = `${notice} Busque a conta novamente para atualizar a ficha.`;
    }
  }

  function closeRecord() {
    customer = null;
    creditRequest = null;
    credit.reset();
    order.reset();
    render();
  }

  function buildCustomerRow(item) {
    const row = document.createElement('tr');
    const identity = row.insertCell();
    const email = document.createElement('strong');
    email.textContent = item.email;
    identity.append(email);
    if (item.name) {
      const name = document.createElement('small');
      name.textContent = item.name;
      identity.append(name);
    }
    for (const value of [
      item.status === 'suspended' ? 'Suspensa' : item.email_confirmed ? 'Ativa' : 'E-mail pendente',
      planNames[item.plan] || item.plan || 'Sem plano vigente',
      currency.format(item.balance),
      currency.format(item.spent)
    ]) row.insertCell().textContent = value;

    const open = document.createElement('button');
    open.type = 'button';
    open.textContent = 'Ver ficha';
    open.setAttribute('aria-label', `Ver ficha de ${item.email}`);
    open.addEventListener('click', () => run(async () => {
      if (customer?.email !== item.email) closeRecord();
      message.textContent = 'Abrindo ficha…';
      await refresh(item.email);
      record.scrollIntoView({ block: 'nearest' });
    }));
    row.insertCell().append(open);
    return row;
  }

  async function loadList(requestedPage) {
    listStatus.textContent = 'Carregando clientes…';
    table.hidden = true;
    pagination.hidden = true;
    try {
      const data = await request('list', { page: requestedPage, email: filter });
      page = data.page;
      table.tBodies[0].replaceChildren(...data.customers.map(buildCustomerRow));
      table.hidden = !data.customers.length;
      const count = data.customers.length;
      listStatus.textContent = count
        ? data.total === null ? `${count} conta(s) nesta página` : `${data.total} conta(s)`
        : filter ? 'Nenhuma conta encontrada para este e-mail.' : 'Nenhuma conta nesta página.';
      pagination.hidden = Boolean(filter) || !(page > 1 || data.has_next);
      pagination.querySelector('[data-customer-page]').textContent = `Página ${page}`;
      prev.disabled = page <= 1;
      next.disabled = !data.has_next;
    } catch (error) {
      listStatus.textContent = errors[error.message] || 'Não foi possível carregar a lista de clientes.';
    }
  }

  window.loadAdminCustomers = () => run(() => loadList(page));
  prev.addEventListener('click', () => run(() => loadList(page - 1)));
  next.addEventListener('click', () => run(() => loadList(page + 1)));
  find.addEventListener('submit', event => {
    event.preventDefault();
    run(async () => {
      filter = find.elements.email.value.trim();
      closeRecord();
      message.textContent = '';
      await loadList(1);
    });
  });
  find.querySelector('[data-customer-clear]').addEventListener('click', () => run(async () => {
    find.reset();
    filter = '';
    closeRecord();
    message.textContent = '';
    await loadList(1);
  }));

  credit.addEventListener('submit', event => {
    event.preventDefault();
    if (!customer || busy) return;
    const amount = credit.elements.amount.value;
    const cents = Math.round(Number(amount) * 100);
    const reason = credit.elements.reason.value.trim();
    if (!window.confirm(`Adicionar ${currency.format(cents / 100)} de saldo de parceiro para ${customer.email}?`)) return;
    const fingerprint = JSON.stringify([customer.id, cents, reason]);
    if (creditRequest?.fingerprint !== fingerprint) creditRequest = { fingerprint, id: crypto.randomUUID() };
    run(async () => {
      message.textContent = 'Registrando crédito…';
      await request('credit', { id: customer.id, cents, reason, request_id: creditRequest.id });
      creditRequest = null;
      credit.reset();
      await refreshAfterMutation('Crédito registrado.');
    });
  });

  order.addEventListener('submit', event => {
    event.preventDefault();
    if (!customer || busy) return;
    const reference = order.elements.reference.value.trim();
    const quantity = Number(order.elements.quantity.value);
    run(async () => {
      await request('lora_order', { id: customer.id, reference, quantity });
      order.reset();
      await refreshAfterMutation('Compra registrada.');
    });
  });

  record.querySelector('[data-customer-actions]').addEventListener('click', event => {
    const button = event.target.closest('[data-customer-action]');
    if (!button || button.disabled || !customer || busy) return;
    action = button.dataset.customerAction;
    const explanation = action === 'delete'
      ? 'A exclusão do acesso é definitiva. Os registros financeiros são preservados e a cobrança externa precisa ser tratada separadamente.'
      : action === 'suspend' ? 'A suspensão bloqueia novos acessos. Sessões existentes podem durar até a expiração do token.'
      : action === 'recovery' ? 'O cliente receberá o link no e-mail cadastrado.' : 'A conta poderá entrar novamente.';
    confirmation.reset();
    dialog.querySelector('h3').textContent = actionNames[action];
    dialog.querySelector('[data-confirm-info]').textContent = `${customer.email} — ${explanation}`;
    const typed = action === 'delete' || action === 'suspend';
    dialog.querySelector('[data-confirm-email]').hidden = !typed;
    confirmation.elements.confirm_email.required = typed;
    dialog.showModal();
  });

  confirmation.addEventListener('submit', event => {
    event.preventDefault();
    if (!customer || busy) return;
    const confirmEmail = confirmation.elements.confirm_email.value.trim();
    if (confirmation.elements.confirm_email.required && confirmEmail.toLowerCase() !== customer.email.toLowerCase()) {
      confirmation.elements.confirm_email.setCustomValidity('Digite o e-mail da conta selecionada.');
      confirmation.reportValidity();
      return;
    }
    const operation = action;
    dialog.close();
    run(async () => {
      message.textContent = 'Processando solicitação…';
      const result = await request(operation, { id: customer.id, confirm_email: confirmEmail });
      const notice = result.audit_pending ? 'Ação concluída. O registro no histórico falhou.' : `${actionNames[operation]} · concluído.`;
      if (operation === 'delete') {
        customer = null;
        render();
        message.textContent = 'A conta foi excluída. ' + (result.audit_pending ? notice : '');
        await loadList(page);
      } else {
        await refreshAfterMutation(notice);
      }
    });
  });

  confirmation.elements.confirm_email.addEventListener('input', event => event.target.setCustomValidity(''));
  confirmation.querySelector('[data-cancel]').addEventListener('click', () => dialog.close());
})();
