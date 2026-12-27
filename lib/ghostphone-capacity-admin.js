'use strict';

const { supabaseRest } = require('./ghostlens-backend');
const { bootstrapConfig, prepareNode, attachDns, checkDns } = require('./ghostphone-node-bootstrap');

async function expansionQuote() {
  const token = process.env.HETZNER_CLOUD_READ_TOKEN;
  if (!token) return null;
  try {
    const response = await fetch('https://api.hetzner.cloud/v1/pricing', {
      headers: { Authorization: 'Bearer ' + token },
      signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) return null;
    const { pricing } = await response.json();
    const price = entry => Number(entry?.prices?.find(item => item.location === 'hel1')?.price_monthly?.gross);
    const server = price(pricing.server_types?.find(item => item.name === 'cax41'));
    const ipv4 = price(pricing.primary_ips?.find(item => item.type === 'ipv4'));
    if (!['USD', 'EUR'].includes(pricing.currency) || !Number.isFinite(server) || server <= 0 ||
        !Number.isFinite(ipv4) || ipv4 < 0) return null;
    return { currency: pricing.currency, monthly_cost_cents: Math.round(100 * server) + Math.round(100 * ipv4) };
  } catch {
    return null;
  }
}

async function adminCapacity(req, res, owner) {
  const action = req.body.action;
  if (action === 'admin_ghostphone_dns_check') {
    const config = bootstrapConfig();
    if (!config) return res.status(503).json({ error: 'execution_unavailable' });
    try {
      const result = await checkDns(config);
      return res.status(200).json(result);
    } catch {
      return res.status(502).json({ error: 'node_dns_unavailable' });
    }
  }
  const table = 'ghostphone_capacity_requests';
  const requestFilter = table + '?owner_id=eq.' + encodeURIComponent(owner);
  if (action === 'admin_ghostphone_expansion_cancel') {
    const id = req.body.id;
    if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id)) return res.status(400).json({ error: 'invalid_request' });
    const changed = await supabaseRest(requestFilter + '&id=eq.' + id + '&status=in.(pending,approved)&execution_started_at=is.null', {
      method: 'PATCH', body: JSON.stringify({ status: 'cancelled' })
    });
    return changed.length ? res.status(200).json({ request: changed[0] }) : res.status(409).json({ error: 'request_unavailable' });
  }

  const [capacity, quote, requests] = await Promise.all([
    supabaseRest('rpc/ghostphone_admin_capacity', { method: 'POST', body: '{}' }),
    expansionQuote(),
    supabaseRest(requestFilter + '&order=created_at.desc&limit=1')
  ]);
  const request = requests[0] || null;
  const demand = capacity.waiting + (capacity.sales_waiting || 0);
  const writeToken = process.env.GHOSTPHONE_HETZNER_WRITE_TOKEN;
  const image = Number(process.env.GHOSTPHONE_HETZNER_ARM_IMAGE_ID);
  const sshKey = Number(process.env.GHOSTPHONE_HETZNER_SSH_KEY_ID);
  const firewall = Number(process.env.GHOSTPHONE_HETZNER_FIREWALL_ID);
  const boot = bootstrapConfig();
  const executionReady = Boolean(writeToken && boot) && [image, sshKey, firewall].every(id => Number.isSafeInteger(id) && id > 0);
  if (action === 'admin_ghostphone_capacity') return res.status(200).json({ capacity, quote, request, executionReady, bootstrapReady: Boolean(boot) });
  if (action === 'admin_ghostphone_expansion_execute') {
    if (request?.status !== 'approved' || !request.approved_at || req.body.id !== request.id ||
        req.body.confirm !== true || request.execution_started_at) {
      return res.status(409).json({ error: 'request_unavailable' });
    }
    if (!executionReady || !quote) return res.status(503).json({ error: 'execution_unavailable' });
    if (demand < 1) return res.status(409).json({ error: 'queue_empty' });
    if (quote.monthly_cost_cents > request.budget_cents) return res.status(409).json({ error: 'budget_invalid' });
    if (quote.currency !== request.currency || quote.monthly_cost_cents !== request.monthly_cost_cents) {
      return res.status(409).json({ error: 'quote_changed' });
    }
    let transport;
    try {
      const dns = await checkDns(boot);
      if (!dns.ok && dns.status !== 403) return res.status(503).json({ error: 'node_dns_unavailable' });
      transport = dns.ok ? 'dns' : 'ip';
    } catch {
      return res.status(503).json({ error: 'node_dns_unavailable' });
    }
    const filter = requestFilter + '&id=eq.' + request.id + '&status=eq.approved';
    const claimed = await supabaseRest(filter + '&execution_started_at=is.null', {
      method: 'PATCH', body: JSON.stringify({ execution_started_at: new Date().toISOString() })
    });
    if (!claimed.length) return res.status(409).json({ error: 'request_unavailable' });
    try {
      const headers = { Authorization: 'Bearer ' + writeToken, 'Content-Type': 'application/json' };
      const currentFirewall = await fetch('https://api.hetzner.cloud/v1/firewalls/' + firewall, {
        headers, signal: AbortSignal.timeout(5000)
      });
      if (!currentFirewall.ok) throw Error('node_firewall_unavailable');
      const { firewall: target } = await currentFirewall.json();
      if (target?.name !== 'ghostlens-cax41' || target.applied_to.length !== 0) {
        throw Error('node_firewall_unavailable');
      }
      const firewallResponse = await fetch('https://api.hetzner.cloud/v1/firewalls/' + firewall + '/actions/set_rules', {
        method: 'POST', headers, signal: AbortSignal.timeout(5000),
        body: JSON.stringify({ rules: ['80','443'].map(port => ({
          direction: 'in', protocol: 'tcp', port, source_ips: ['0.0.0.0/0']
        })) })
      });
      if (!firewallResponse.ok) throw Error('node_firewall_unavailable');
      const { node, userData } = await prepareNode(request.id, boot, transport);
      const response = await fetch('https://api.hetzner.cloud/v1/servers', {
        method: 'POST', signal: AbortSignal.timeout(10000),
        headers,
        body: JSON.stringify({
          name: 'ghostphone-' + node, server_type: 'cax41', location: 'hel1', image, user_data: userData,
          ssh_keys: [sshKey], firewalls: [{ firewall }],
          public_net: { enable_ipv4: true, enable_ipv6: true },
          labels: { 'ghostlens-approval': request.id, 'ghostlens-hd': transport }
        })
      });
      if (!response.ok) throw new Error('provider_order_pending_review');
      const { server } = await response.json();
      if (!Number.isSafeInteger(server?.id)) throw new Error('provider_order_pending_review');
      await supabaseRest(filter, {
        method: 'PATCH', body: JSON.stringify({ hetzner_server_id: server.id })
      });
      if (transport === 'dns') {
        try {
          await attachDns(boot, node, server.public_net?.ipv4?.ip);
        } catch {
          return res.status(502).json({ error: 'node_dns_pending' });
        }
      }
      return res.status(201).json({ server_id: server.id, transport });
    } catch {
      return res.status(502).json({ error: 'provider_order_pending_review' });
    }
  }
  if (!quote) return res.status(503).json({ error: 'quote_unavailable' });

  if (action === 'admin_ghostphone_expansion_request') {
    const budget = req.body.budget_cents;
    if (!Number.isSafeInteger(budget) || budget < quote.monthly_cost_cents || budget > 100000) {
      return res.status(400).json({ error: 'budget_invalid' });
    }
    if (req.body.currency !== quote.currency) return res.status(409).json({ error: 'quote_changed' });
    if (demand < 1) return res.status(409).json({ error: 'queue_empty' });
    if (request?.status === 'pending' || (request?.status === 'approved' && !request.hetzner_server_id)) {
      return res.status(409).json({ error: 'request_open' });
    }
    try {
      const rows = await supabaseRest(table, { method: 'POST', body: JSON.stringify({
        owner_id: owner, budget_cents: budget, waiting_at_request: demand, ...quote
      }) });
      return res.status(201).json({ request: rows[0] });
    } catch (error) {
      if (error.status === 409) return res.status(409).json({ error: 'request_open' });
      throw error;
    }
  }

  if (request?.status !== 'pending' || req.body.id !== request.id) {
    return res.status(409).json({ error: 'request_unavailable' });
  }
  if (demand < 1) return res.status(409).json({ error: 'queue_empty' });
  if (request.currency !== quote.currency || request.monthly_cost_cents !== quote.monthly_cost_cents) {
    return res.status(409).json({ error: 'quote_changed' });
  }
  if (quote.monthly_cost_cents > request.budget_cents) return res.status(409).json({ error: 'budget_invalid' });

  const approved = await supabaseRest(requestFilter + '&id=eq.' + request.id + '&status=eq.pending', {
    method: 'PATCH', body: JSON.stringify({ status: 'approved', approved_at: new Date().toISOString() })
  });
  return approved.length ? res.status(200).json({ request: approved[0] }) :
    res.status(409).json({ error: 'request_unavailable' });
}

module.exports = { adminCapacity };
