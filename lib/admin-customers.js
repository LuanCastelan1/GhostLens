'use strict';

const { randomUUID } = require('node:crypto');
const { SUPABASE_URL, supabaseRest, enforceRateLimit } = require('./ghostlens-backend');

const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const appUrl = 'https://www.ghostlens.cloud';
const emailShape = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function authRequest(path, options = {}) {
  const response = await fetch(`${SUPABASE_URL}/auth/v1/${path}`, {
    method: options.method || 'GET',
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: options.body ? JSON.stringify(options.body) : undefined
  });
  if (response.status === 404 && !options.method) return null;
  if (!response.ok) throw Object.assign(new Error('auth_request_failed'), { status: response.status });
  const data = (await response.json().catch(() => null)) ?? {};
  const total = response.headers.get('x-total-count');
  return Array.isArray(data.users) ? { ...data, ...(total !== null ? { total: Number(total) } : {}) } : data.user ?? data;
}

function query(table, fields) {
  return supabaseRest(`${table}?${new URLSearchParams(fields)}`);
}

function statusFor(user) {
  return Date.parse(user.banned_until) > Date.now() ? 'suspended' : 'active';
}

async function listCustomers(body) {
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (email && (email.length > 254 || !emailShape.test(email))) return { error: 'invalid_email' };
  const page = body.page ?? 1;
  if (!Number.isSafeInteger(page) || page < 1 || page > 1000000) return { error: 'invalid_page' };

  const perPage = 25;
  let authUsers;
  let total;
  if (email) {
    const id = await supabaseRest('rpc/admin_customer_by_email', {
      method: 'POST', body: JSON.stringify({ p_email: email })
    });
    const user = typeof id === 'string' && uuid.test(id) ? await authRequest(`admin/users/${id}`) : null;
    authUsers = user?.email && !user.deleted_at ? [user] : [];
    total = authUsers.length;
  } else {
    const result = await authRequest(`admin/users?page=${page}&per_page=${perPage}`);
    authUsers = result.users || [];
    total = Number.isInteger(result.total) && result.total >= 0 ? result.total : null;
  }

  const users = authUsers.filter(user => typeof user.email === 'string' && user.email && !user.deleted_at && uuid.test(user.id));
  const hasNext = !email && (total === null ? authUsers.length === perPage : page * perPage < total);
  if (!users.length) return { customers: [], page, total, has_next: hasNext };

  const filter = { user_id: `in.(${users.map(user => user.id).join(',')})` };
  const now = new Date().toISOString();
  const [wallets, periods] = await Promise.all([
    query('ghost_wallets', { ...filter, select: 'user_id,balance,total_spent' }),
    query('ghostphone_eros_periods', { ...filter, select: 'user_id,plan,starts_at,ends_at', starts_at: `lte.${now}`, ends_at: `gt.${now}`, order: 'starts_at.desc' })
  ]);
  const walletById = new Map(wallets.map(wallet => [wallet.user_id, wallet]));
  const planById = new Map();
  for (const period of periods) {
    if (!planById.has(period.user_id)) planById.set(period.user_id, period.plan);
  }
  const customers = users.map(user => {
    const wallet = walletById.get(user.id);
    const name = user.user_metadata?.full_name || user.user_metadata?.name;
    return {
      id: user.id, email: user.email, name: typeof name === 'string' ? name.slice(0, 200) : '',
      status: statusFor(user), email_confirmed: Boolean(user.email_confirmed_at),
      plan: planById.get(user.id) || null, balance: Number(wallet?.balance ?? 0),
      spent: Number(wallet?.total_spent ?? 0)
    };
  });
  return { customers, page, total, has_next: hasNext };
}

async function details(user, protectedAccount) {
  const filter = { user_id: `eq.${user.id}` };
  const [[wallet], periods, personas, events, orders] = await Promise.all([
    query('ghost_wallets', { ...filter, select: 'balance,total_spent', limit: 1 }),
    query('ghostphone_eros_periods', { ...filter, select: 'plan,starts_at,ends_at', order: 'ends_at.desc', limit: 15 }),
    query('personas', { ...filter, select: 'id,name,lora_name,lora_status', order: 'created_at.asc' }),
    query('ghost_customer_admin_events', {
      customer_id: `eq.${user.id}`, select: 'id,kind,actor_id,amount_cents,reason,created_at',
      order: 'created_at.desc', limit: 50
    }),
    query('ghost_customer_lora_orders', { customer_id: `eq.${user.id}`, select: 'payment_reference,quantity,recorded_at', order: 'recorded_at.desc' })
  ]);
  const activePeriod = periods.find(period => Date.parse(period.starts_at) <= Date.now() && Date.parse(period.ends_at) > Date.now());
  return {
    id: user.id, email: user.email, status: statusFor(user), protected: protectedAccount,
    ghostphone: activePeriod || periods[0] || null, ghostphone_active: Boolean(activePeriod),
    balance: Number(wallet?.balance ?? 0), spent: Number(wallet?.total_spent ?? 0),
    personas, loras_linked: new Set(personas.map(p => p.lora_name).filter(Boolean)).size,
    loras_purchased: orders.reduce((sum, row) => sum + row.quantity, 0), orders, events
  };
}

async function handler(req, res, actor, isProtected) {
  res.setHeader('Cache-Control', 'private, no-store');
  const body = req.body || {};
  const action = body.action;
  try {
    if (action === 'admin_customer_list') {
      const rate = await enforceRateLimit(`customer-list:${actor.id}`, 60, 60);
      if (!rate.allowed) return res.status(429).json({ error: 'rate_limited' });
      const result = await listCustomers(body);
      return res.status(result.error ? 400 : 200).json(result);
    }
    if (action === 'admin_customer_search') {
      const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      if (email.length > 254 || !emailShape.test(email)) return res.status(400).json({ error: 'invalid_email' });
      const rate = await enforceRateLimit(`customer-search:${actor.id}`, 60, 60);
      if (!rate.allowed) return res.status(429).json({ error: 'rate_limited' });
      const id = await supabaseRest('rpc/admin_customer_by_email', {
        method: 'POST', body: JSON.stringify({ p_email: email })
      });
      if (!id || !uuid.test(id)) return res.status(404).json({ error: 'customer_not_found' });
      const user = await authRequest(`admin/users/${id}`);
      if (!user?.email || user.deleted_at) return res.status(404).json({ error: 'customer_not_found' });
      return res.status(200).json(await details(user, isProtected(user)));
    }

    const id = typeof body.id === 'string' ? body.id : '';
    if (!uuid.test(id)) return res.status(400).json({ error: 'invalid_customer' });
    const user = await authRequest(`admin/users/${id}`);
    if (!user?.email || user.deleted_at) return res.status(404).json({ error: 'customer_not_found' });
    if (isProtected(user)) return res.status(403).json({ error: 'protected_account' });

    if (action === 'admin_customer_credit') {
      const cents = body.cents;
      const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
      if (!Number.isInteger(cents) || cents < 1 || cents > 1000000 || reason.length < 3 || reason.length > 300
        || !uuid.test(body.request_id || '')) return res.status(400).json({ error: 'invalid_credit' });
      const result = await supabaseRest('rpc/admin_credit_partner', {
        method: 'POST', body: JSON.stringify({ p_actor: actor.id, p_customer: id, p_request: body.request_id, p_cents: cents, p_reason: reason })
      });
      return res.status(result.error ? 409 : 200).json(result);
    }

    if (action === 'admin_customer_lora_order') {
      const reference = typeof body.reference === 'string' ? body.reference.trim().toLowerCase() : '';
      if (reference.length < 3 || reference.length > 160 || !Number.isInteger(body.quantity) || body.quantity < 1 || body.quantity > 100) {
        return res.status(400).json({ error: 'invalid_order' });
      }
      const [existing] = await query('ghost_customer_lora_orders', {
        payment_reference: `eq.${reference}`, select: 'customer_id,quantity', limit: 1
      });
      if (existing) {
        const same = existing.customer_id === id && existing.quantity === body.quantity;
        return res.status(same ? 200 : 409).json(same ? { ok: true } : { error: 'duplicate_order' });
      }
      try {
        await supabaseRest('ghost_customer_lora_orders', {
          method: 'POST', body: JSON.stringify({ payment_reference: reference, customer_id: id, actor_id: actor.id, quantity: body.quantity })
        });
      } catch (error) {
        if (error.status === 409) return res.status(409).json({ error: 'duplicate_order' });
        throw error;
      }
      return res.status(200).json({ ok: true });
    }

    const email = user.email.toLowerCase();
    const confirmed = typeof body.confirm_email === 'string' && body.confirm_email.trim().toLowerCase() === email;
    if (['admin_customer_suspend', 'admin_customer_delete'].includes(action) && !confirmed) {
      return res.status(400).json({ error: 'confirmation_required' });
    }

    let kind;
    if (action === 'admin_customer_recovery') {
      const rate = await enforceRateLimit(`admin-recovery:${id}`, 2, 600);
      if (!rate.allowed) return res.status(429).json({ error: 'rate_limited' });
      await authRequest(`recover?redirect_to=${encodeURIComponent(`${appUrl}/studio`)}`, {
        method: 'POST', body: { email }
      });
      kind = 'recovery_sent';
    } else if (action === 'admin_customer_suspend' || action === 'admin_customer_reactivate') {
      const suspend = action === 'admin_customer_suspend';
      await authRequest(`admin/users/${id}`, {
        method: 'PUT', body: { ban_duration: suspend ? '876000h' : 'none' }
      });
      kind = suspend ? 'suspended' : 'reactivated';
    } else if (action === 'admin_customer_delete') {
      await authRequest(`admin/users/${id}`, { method: 'DELETE', body: { should_soft_delete: true } });
      kind = 'deleted';
    } else {
      return res.status(400).json({ error: 'invalid_action' });
    }

    try {
      await supabaseRest('ghost_customer_admin_events', {
        method: 'POST', body: JSON.stringify({ id: randomUUID(), actor_id: actor.id, customer_id: id, kind })
      });
    } catch {
      console.error('Customer admin audit write failed', kind);
      return res.status(200).json({ ok: true, audit_pending: true });
    }
    return res.status(200).json({ ok: true });
  } catch (error) {
    console.error('Customer admin request failed', error.status || error.name);
    if (error.status === 429) return res.status(429).json({ error: 'rate_limited' });
    return res.status(503).json({ error: 'customers_unavailable' });
  }
}

module.exports = handler;
