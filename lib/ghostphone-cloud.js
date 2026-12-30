'use strict';

const { createHmac, randomUUID } = require('node:crypto');
const { supabaseRest } = require('./ghostlens-backend');
const { expansionViewer } = require('./ghostphone-node-bootstrap');


async function cloudPersona(req, res, user, activeGhostPhonePlan) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (process.env.GHOSTPHONE_CLOUD_PROVISIONING !== '1') {
    return res.status(503).json({ error: 'cloud_provisioning_disabled', message: 'A criação automática de celulares ainda está indisponível.' });
  }

  if (req.body.action === 'ghostphone_cloud_status') {
    const owner = encodeURIComponent(user.id);
    const personas = await supabaseRest('ghostphone_cloud_personas?user_id=eq.' + owner +
      '&select=id,name,status,power,viewer_until&order=requested_at.asc');
    return res.status(200).json({ personas: personas.map(({viewer_until,...phone})=>({
      ...phone, viewerActive: phone.power === 'running' && Date.parse(viewer_until) > Date.now()+3000
    })) });
  }
  const opening = req.body.action === 'ghostphone_cloud_open';
  // Only the server-verified owner can use the Starter allowance without billing.
  const owner = user.ghostlensOwnerSession === true && !!user.id &&
    user.id === process.env.GHOSTLENS_OWNER_USER_ID;
  const plan = (await activeGhostPhonePlan(user)) || (owner ? 'Starter' : null);
  if (!plan) {
    const action = opening ? 'A abertura' : 'A criação';
    return res.status(403).json({ message: `${action} do Android requer uma assinatura GhostPhone ativa.` });
  }

  if (opening) return openPersona(req, res, user, plan);
  const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
  const requestId = req.body.request_id;
  if (!name || name.length > 80 || typeof requestId !== 'string' ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(requestId)) {
    return res.status(400).json({ message: 'Informe um nome de até 80 caracteres e tente novamente.' });
  }
  // Only the backend selects the image. Repeated request IDs retain their original decision.
  const decision = require('./ghostphone-camera').resolvePersonaImage({ name, isNew: true });
  const rpc = decision.camera && decision.image === 'ghostphone-camera:v1'
    ? 'rpc/reserve_ghostphone_camera_v1' : 'rpc/reserve_ghostphone_persona';
  const result = await supabaseRest(rpc, {
    method: 'POST',
    body: JSON.stringify({ owner_id: user.id, profile_name: name, plan_label: plan, request_id: requestId })
  });
  if (result.error === 'limit') {
    return res.status(409).json({ message: `O plano ${plan} permite até ${result.limit} personas.` });
  }
  return res.status(202).json({ persona: result });
}

async function openPersona(req, res, user, plan) {
  const id = req.body.persona_id;
  if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id)) return res.status(400).json({ message: 'Persona inválida.' });
  const state = await supabaseRest('rpc/request_ghostphone_wake', {
    method: 'POST',
    body: JSON.stringify({ owner_id: user.id, persona_id: id, plan_label: plan })
  });
  if (state.error === 'not_found') return res.status(404).json({ message: 'Persona indisponível.' });
  if (state.error === 'active_limit') return res.status(409).json({
    message: `O plano ${plan} permite ${state.limit} Android(s) ligado(s) ao mesmo tempo.`
  });
  if (state.power !== 'running') return res.status(202).json(state);
  const [persona] = await supabaseRest(`ghostphone_cloud_personas?id=eq.${id}&user_id=eq.${encodeURIComponent(user.id)}&select=node_id`);
  if (!persona?.node_id) return res.status(503).json({ message: 'Servidor da persona indisponível.' });
  const master = process.env.GHOSTPHONE_VIEWER_SECRET || '';
  const viewer = persona.node_id.startsWith('cax41-')
    ? await expansionViewer(persona.node_id, master, supabaseRest)
    : { origin: process.env.GHOSTPHONE_VIEWER_ORIGIN, secret: master };
  if (!viewer || !/^https:\/\/[a-z0-9.-]+(?::[0-9]+)?$/i.test(viewer.origin || '') || Buffer.byteLength(viewer.secret) < 32) {
    return res.status(503).json({ message: 'A Tela HD segura está indisponível.' });
  }
  const { origin, secret } = viewer;
  const payload = Buffer.from(JSON.stringify({
    aud: origin, node: persona.node_id, sub: user.id, persona: id,
    jti: randomUUID(), exp: Math.floor(Date.now() / 1000) + 60
  })).toString('base64url');
  const signature = createHmac('sha256', secret).update(payload).digest('base64url');
  return res.status(200).json({ power: 'running', url: origin + '/#ticket=' + payload + '.' + signature });
}

function signGatewayTicket(origin, secret, node, userId, personaId) {
  const payload = Buffer.from(JSON.stringify({
    aud: origin, node, sub: userId, persona: personaId,
    jti: randomUUID(), exp: Math.floor(Date.now() / 1000) + 60
  })).toString('base64url');
  const signature = createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

async function callGateway(origin, secret, node, userId, personaId, path, extra = {}) {
  const ticket = signGatewayTicket(origin, secret, node, userId, personaId);
  const resp = await fetch(`${origin}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ticket, ...extra }),
    signal: AbortSignal.timeout(45000)
  });
  const data = await resp.json().catch(() => ({}));
  return { ok: resp.ok, status: resp.status, data };
}

async function handleCloudApps(req, res, user, activeGhostPhonePlan) {
  res.setHeader('Cache-Control', 'private, no-store');
  const action = req.body.action;
  const origin = (process.env.GHOSTPHONE_VIEWER_ORIGIN || '').replace(/\/+$/, '');
  const master = process.env.GHOSTPHONE_VIEWER_SECRET || '';
  const defaultNode = process.env.GHOSTPHONE_NODE_ID || 'hetzner-hel1-1';
  if (!/^https:\/\/[a-z0-9.-]+(?::[0-9]+)?$/i.test(origin) || Buffer.byteLength(master) < 32) {
    return res.status(503).json({ message: 'Gateway GhostPhone indisponível.' });
  }

  if (action === 'ghostphone_apps_catalog') {
    const r = await callGateway(origin, master, defaultNode, user.id, '00000000-0000-4000-8000-000000000000', '/apps_catalog');
    return res.status(r.ok ? 200 : 502).json(r.data);
  }

  if (action === 'ghostphone_tunnel_ticket') {
    const owner = user.ghostlensOwnerSession === true && !!user.id && user.id === process.env.GHOSTLENS_OWNER_USER_ID;
    const plan = (await activeGhostPhonePlan(user)) || (owner ? 'Starter' : null);
    if (!plan) return res.status(403).json({ message: 'GhostTunnel 4G requer assinatura GhostPhone ativa.' });
    const id = req.body.persona_id;
    if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id)) return res.status(400).json({ message: 'Persona inválida.' });
    const [persona] = await supabaseRest(`ghostphone_cloud_personas?id=eq.${id}&user_id=eq.${encodeURIComponent(user.id)}&select=id,name,node_id`);
    if (!persona?.node_id) return res.status(404).json({ message: 'Persona não encontrada ou desligada.' });
    const viewer = persona.node_id.startsWith('cax41-')
      ? await expansionViewer(persona.node_id, master, supabaseRest)
      : { origin, secret: master };
    const ticket = signGatewayTicket(viewer.origin, viewer.secret, persona.node_id, user.id, id);
    return res.status(200).json({ gateway_origin: viewer.origin, ticket, persona_id: id, persona_name: persona.name });
  }

  const owner = user.ghostlensOwnerSession === true && !!user.id && user.id === process.env.GHOSTLENS_OWNER_USER_ID;
  if (action === 'ghostphone_sync_apks') {
    if (!owner) return res.status(403).json({ message: 'Apenas o administrador pode sincronizar o repositório.' });
    const r = await callGateway(origin, master, defaultNode, user.id, 'b56c181c-b25f-4396-b2e2-1358186e06b1', '/sync_apks');
    return res.status(r.ok ? 200 : 502).json(r.data);
  }

  const plan = (await activeGhostPhonePlan(user)) || (owner ? 'Starter' : null);
  if (!plan) return res.status(403).json({ message: 'Instalação de apps requer assinatura GhostPhone ativa.' });

  const id = req.body.persona_id;
  const app = req.body.app;
  if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id)) return res.status(400).json({ message: 'Persona inválida.' });
  if (!['instagram', 'tiktok'].includes(app)) return res.status(400).json({ message: 'App inválido.' });

  const [persona] = await supabaseRest(`ghostphone_cloud_personas?id=eq.${id}&user_id=eq.${encodeURIComponent(user.id)}&select=node_id`);
  if (!persona?.node_id) return res.status(404).json({ message: 'Persona não encontrada ou desligada.' });
  const viewer = persona.node_id.startsWith('cax41-')
    ? await expansionViewer(persona.node_id, master, supabaseRest)
    : { origin, secret: master };
  const r = await callGateway(viewer.origin, viewer.secret, persona.node_id, user.id, id, '/install_app', { app });
  return res.status(r.ok ? 200 : r.status || 502).json(r.data);
}

module.exports = { cloudPersona, handleCloudApps };
