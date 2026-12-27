'use strict';

const { createHash, timingSafeEqual } = require('node:crypto');
const { supabaseRest } = require('./ghostlens-backend');

const table = 'ghostphone_checkout_admissions';
const prices = new Map([
  ['price_1Un4mVHhhsEqlGujExWZt9dA', 1],
  ['price_1Un4eQHhhsEqlGujEot2JLcK', 2],
  ['price_1Un4MBHhhsEqlGujXvg2vWoL', 5],
  ['price_1UNkfJHhhsEqlGuj79FjmOlb', 1],
  ['price_1UNknpHhhsEqlGujqzUzxWyH', 5]
]);
const occupying = new Set(['active', 'trialing', 'past_due', 'unpaid', 'paused', 'incomplete']);

async function stripe(path) {
  const response = await fetch('https://api.stripe.com/v1/' + path, {
    headers: { Authorization: 'Bearer ' + process.env.STRIPE_SECRET_KEY },
    signal: AbortSignal.timeout(5000)
  });
  if (!response.ok) throw Error('stripe_unavailable');
  return response.json();
}

async function billableSubscriptions() {
  const active = new Map();
  for (const [price, slots] of prices) {
    const query = new URLSearchParams({ price, status: 'all', limit: '100' });
    for (let page = 0; page < 10; page++) {
      const { data, has_more } = await stripe('subscriptions?' + query);
      for (const sub of data) {
        if (occupying.has(sub.status)) active.set(sub.id, Math.max(active.get(sub.id) || 0, slots));
      }
      if (!has_more) break;
      if (page === 9 || !data.length) throw Error('stripe_pagination_limit');
      query.set('starting_after', data.at(-1).id);
    }
  }
  return active;
}

function matchesGhostPhone(subscription) {
  return subscription.metadata?.product === 'ghostphone' ||
    (subscription.items?.data || []).some(item => prices.has(item.price?.id));
}

async function updateAdmission(row, changes) {
  const filter = { id: 'eq.' + row.id, state: 'eq.' + row.state };
  filter.checkout_id = row.checkout_id ? 'eq.' + row.checkout_id : 'is.null';
  filter.subscription_id = row.subscription_id ? 'eq.' + row.subscription_id : 'is.null';
  return supabaseRest(table + '?' + new URLSearchParams(filter), {
    method: 'PATCH', body: JSON.stringify(changes)
  });
}

async function reconcileAdmissions() {
  const rows = await supabaseRest(table +
    '?state=in.(held,paid)&select=id,state,slots,checkout_id,subscription_id,expires_at');
  const counted = new Map();
  let held = 0;
  const now = Date.now();
  for (const row of rows) {
    let id = row.subscription_id;
    if (!id && row.checkout_id) {
      const session = await stripe('checkout/sessions/' + encodeURIComponent(row.checkout_id));
      if (session.status === 'expired') {
        await updateAdmission(row, { state: 'released' });
        continue;
      }
      if (session.status === 'complete' && typeof session.subscription === 'string') id = session.subscription;
    }
    if (id) {
      const subscription = await stripe('subscriptions/' + encodeURIComponent(id));
      if (!occupying.has(subscription.status)) {
        await updateAdmission(row, { state: 'released' });
        continue;
      }
      if (row.state === 'held') await updateAdmission(row, { state: 'paid', subscription_id: id });
      counted.set(id, Math.max(counted.get(id) || 0, row.slots));
    } else if (row.checkout_id || Date.parse(row.expires_at) > now || row.state === 'paid') {
      held += row.slots;
    } else {
      await updateAdmission(row, { state: 'released' });
    }
  }
  return { counted, held };
}

async function notifyStarter() {
  if (!process.env.STRIPE_SECRET_KEY) return { error: 'waitlist_stripe_not_configured' };
  const { counted, held } = await reconcileAdmissions();
  const [next] = await supabaseRest(table +
    '?state=eq.waiting&plan=eq.solo&select=id,user_id,queued_at,notice_sent_at&order=queued_at.asc,id.asc&limit=1');
  if (!next || next.notice_sent_at) return { sent: false };
  if (!process.env.RESEND_API_KEY) return { error: 'waitlist_mail_not_configured' };
  const capacity = await supabaseRest('rpc/ghostphone_admin_capacity', { method: 'POST', body: '{}' });
  const slots = capacity.nodes.filter(node => Date.now() - Date.parse(node.sampled_at) < 120000)
    .reduce((total, node) => total + node.active_slots, 0);
  if (held >= slots) return { sent: false };
  for (const [id, slots] of await billableSubscriptions()) {
    counted.set(id, Math.max(counted.get(id) || 0, slots));
  }
  if (held + [...counted.values()].reduce((total, weight) => total + weight, 0) >= slots) return { sent: false };

  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const userResponse = await fetch(process.env.SUPABASE_URL.replace(/\/$/, '') + '/auth/v1/admin/users/' + next.user_id, {
    headers: { Authorization: 'Bearer ' + serviceKey, apikey: serviceKey }, signal: AbortSignal.timeout(5000)
  });
  if (!userResponse.ok) throw Error('waitlist_recipient_unavailable');
  const user = await userResponse.json();
  if (!user.email_confirmed_at || !user.email) return { sent: false };
  const filter = table + '?' + new URLSearchParams({
    id: 'eq.' + next.id, queued_at: 'eq.' + next.queued_at, state: 'eq.waiting', plan: 'eq.solo', notice_sent_at: 'is.null'
  });
  if (!(await supabaseRest(filter + '&select=id')).length) return { sent: false };
  const key = createHash('sha256').update(next.id + ':' + next.queued_at).digest('hex');
  const link = 'https://www.ghostlens.cloud/entrar?plano=solo';
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST', signal: AbortSignal.timeout(5000),
    headers: {
      Authorization: 'Bearer ' + process.env.RESEND_API_KEY,
      'Content-Type': 'application/json', 'Idempotency-Key': 'ghostphone-starter-' + key
    },
    body: JSON.stringify({
      from: process.env.GHOSTLENS_EMAIL_FROM || 'GhostLens <licencas@ghostlens.cloud>',
      to: [user.email], subject: 'Uma vaga abriu no GhostPhone Starter',
      text: 'Uma vaga apareceu para o GhostPhone Starter. Entre na sua conta para verificar a disponibilidade e abrir o checkout. A confirmação da vaga acontece ao iniciar o checkout. ' + link
    })
  });
  if (!response.ok) throw Error('waitlist_mail_failed');
  await supabaseRest(filter, { method: 'PATCH', body: JSON.stringify({ notice_sent_at: new Date().toISOString() }) });
  return { sent: true };
}

async function waitlistCron(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const secret = process.env.CRON_SECRET;
  const supplied = Buffer.from(req.headers.authorization || '');
  const expected = Buffer.from('Bearer ' + secret);
  if (!secret || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    return res.status(401).json({ error: 'unauthorized' });
  }
  try {
    const result = await notifyStarter();
    return res.status(result.error ? 503 : 200).json(result);
  } catch (err) {
    console.error('[ghostphone-waitlist]', err.message);
    return res.status(502).json({ error: 'waitlist_check_failed' });
  }
}

async function handleGhostPhoneEvent(event) {
  const object = event.data?.object || {};
  const completed = event.type === 'checkout.session.completed' ||
    event.type === 'checkout.session.async_payment_succeeded';
  const cancelled = event.type === 'customer.subscription.deleted';
  if (!completed && !cancelled) return false;
  if (completed && object.metadata?.product !== 'ghostphone') return false;
  if (cancelled && !matchesGhostPhone(object)) return false;
  const key = process.env.STRIPE_SECRET_KEY || '';
  if (!/^([sr]k)_(live|test)_/.test(key) || event.livemode !== key.includes('_live_')) {
    throw Error('ghostphone_stripe_mode_mismatch');
  }
  if (completed && (object.status !== 'complete' || typeof object.subscription !== 'string')) return true;
  const result = await notifyStarter();
  if (result.error) throw Error(result.error);
  return true;
}

module.exports = { waitlistCron, notifyStarter, handleGhostPhoneEvent };
