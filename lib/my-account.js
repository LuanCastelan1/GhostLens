'use strict';

const { supabaseRest } = require('./ghostlens-backend');
const { modelFor } = require('./creator-external');
const { getCreatorCatalog } = require('./creator');
const { getRunningHubCatalog } = require('./runninghub');

const plansByPrice = new Map([
  ['price_1Un4mVHhhsEqlGujExWZt9dA', 'Starter'],
  ['price_1Un4eQHhhsEqlGujEot2JLcK', 'Pro Criador'],
  ['price_1Un4MBHhhsEqlGujXvg2vWoL', 'Enterprise'],
  ['price_1UNkfJHhhsEqlGuj79FjmOlb', 'Starter'],
  ['price_1UNknpHhhsEqlGujqzUzxWyH', 'Enterprise']
]);

async function stripe(path, options = {}) {
  const response = await fetch('https://api.stripe.com/v1/' + path, {
    ...options,
    headers: { Authorization: 'Bearer ' + process.env.STRIPE_SECRET_KEY, ...options.headers },
    signal: AbortSignal.timeout(9000)
  });
  if (!response.ok) throw Error('stripe_request_failed');
  return response.json();
}

async function billingAccounts(user) {
  const email = String(user.email || '');
  if (!user.email_confirmed_at || !email || !process.env.STRIPE_SECRET_KEY) return [];
  const escapedEmail = email.replace(/[\\']/g, '\\$&');
  const query = new URLSearchParams({query: `metadata['user_email']:'${escapedEmail}'`, limit: '100'});
  const result = await stripe('subscriptions/search?' + query);
  const accounts = new Map();
  for (const subscription of result.data || []) {
    if (subscription.metadata?.user_email !== email || !/^cus_[a-zA-Z0-9]+$/.test(subscription.customer)) continue;
    const plans = (subscription.items?.data || []).map(item => plansByPrice.get(item.price?.id)).filter(Boolean);
    if (!plans.length) continue;
    const account = accounts.get(subscription.customer) || {id: subscription.customer, plans: new Set(), subscriptions: []};
    plans.forEach(plan => account.plans.add(plan));
    if (/^sub_[a-zA-Z0-9]+$/.test(subscription.id)) {
      account.subscriptions.push({
        id: subscription.id, label: plans.join(', '), status: subscription.status,
        cancel_scheduled: Boolean(subscription.cancel_at_period_end || subscription.cancel_at)
      });
    }
    accounts.set(subscription.customer, account);
  }
  return [...accounts.values()].map(({id, plans, subscriptions}) => ({id, label: [...plans].join(', '), subscriptions}));
}

async function myAccount(req, res, user) {
  const action = req.body?.action;
  if (action === 'account_billing' || action === 'account_billing_portal') {
    const accounts = await billingAccounts(user);
    if (action === 'account_billing') return res.status(200).json({accounts});
    const account = accounts.find(entry => entry.id === req.body.account_id);
    if (!account) return res.status(404).json({error: 'billing_account_not_found'});

    const returnUrl = 'https://www.ghostlens.cloud/studio#minha-conta';
    const body = new URLSearchParams({customer: account.id, return_url: returnUrl, locale: 'pt-BR'});
    if (req.body.subscription_id) {
      const subscription = account.subscriptions.find(entry => entry.id === req.body.subscription_id);
      if (!subscription || !['active', 'trialing', 'past_due', 'unpaid'].includes(subscription.status) || subscription.cancel_scheduled) {
        return res.status(404).json({error: 'subscription_not_available'});
      }
      body.set('flow_data[type]', 'subscription_cancel');
      body.set('flow_data[subscription_cancel][subscription]', subscription.id);
      body.set('flow_data[after_completion][type]', 'redirect');
      body.set('flow_data[after_completion][redirect][return_url]', returnUrl);
    }

    const session = await stripe('billing_portal/sessions', {
      method: 'POST',
      headers: {'Content-Type': 'application/x-www-form-urlencoded'},
      body
    });
    return res.status(200).json({url: session.url});
  }
  if (action !== 'account_generations') return res.status(400).json({error: 'unknown_action'});
  const filter = {user_id: 'eq.' + user.id, order: 'created_at.desc', limit: '30'};
  const [generations, external] = await Promise.allSettled([
    supabaseRest('ghost_generations?' + new URLSearchParams({...filter, select: 'workflow_key,provider,status,created_at,credits_charged'})),
    supabaseRest('ghost_external_jobs?' + new URLSearchParams({...filter, select: 'model,state,credits,created_at'}))
  ]);
  if (generations.status === 'rejected' && external.status === 'rejected') throw Error('account_history_unavailable');
  // Include historical, hidden workflows so older generations keep a public label.
  const catalog = new Map([...getRunningHubCatalog(), ...getCreatorCatalog()]
    .map(model => [model.id, model.name]));
  const aliases = {
    eros_image_krea2_rh: 'eros_image_krea2',
    eros_image_krea2_1k_rh: 'eros_image_krea2_1k'
  };
  const generation = (key, status, created_at, credits) => {
    const model_key = Object.hasOwn(aliases, key) ? aliases[key] : key;
    const model = catalog.get(model_key) || modelFor(model_key)?.name || (String(model_key).startsWith('elevenlabs_') ? 'EROS Voice' : null);
    return {model_key, model, status, created_at, credits};
  };
  const rows = [
    ...(generations.value || []).map(row => generation(row.workflow_key, row.status, row.created_at, row.credits_charged)),
    ...(external.value || []).map(row => generation(row.model, row.state, row.created_at, row.credits))
  ].sort((a,b) => String(b.created_at).localeCompare(String(a.created_at))).slice(0,30);
  return res.status(200).json({rows, partial: [generations, external].some(result => result.status === 'rejected')});
}

async function activeGhostPhonePlan(user) {
  return require('./ghostphone-plans').highestActivePhonePlan(await billingAccounts(user));
}

module.exports = { myAccount, activeGhostPhonePlan };
