'use strict';
/**
 * GhostPhone camera rollout — NEW personas only.
 * Flag: GHOSTPHONE_CAMERA_NEW_PERSONAS=1 enables camera image at creation
 * and the QR endpoint. Default OFF: creation behaves exactly as before.
 * Existing personas (incl. Leninha) are never migrated/recreated here.
 * Deploy target: lib/ghostphone-camera.js (requires ./ghostlens-backend,
 * ./ghostphone-node-bootstrap — same deps as lib/ghostphone-cloud.js).
 */
const { createHmac, randomUUID } = require('node:crypto');

const CAMERA_IMAGE = () => process.env.GHOSTPHONE_CAMERA_IMAGE || 'ghostphone-camera:v1';
const LEGACY_IMAGE = () => process.env.GHOSTPHONE_LEGACY_IMAGE || 'redroid:12';
const PROTECTED = new Set(['leninha lima', 'leninha']);
const norm = s => String(s || '').trim().toLowerCase();
const cameraFlagOn = () => process.env.GHOSTPHONE_CAMERA_NEW_PERSONAS === '1';

/** Image decision. isNew=true only at creation; existing keep current image. */
function resolvePersonaImage({ name, isNew, currentImage, cameraEnabled, migrationApproved } = {}) {
  if (PROTECTED.has(norm(name)))
    return { image: currentImage || LEGACY_IMAGE(), camera: false, reason: 'protected-existing' };
  if (isNew) {
    if (!cameraFlagOn()) return { image: LEGACY_IMAGE(), camera: false, reason: 'flag-off' };
    return cameraEnabled === false
      ? { image: LEGACY_IMAGE(), camera: false, reason: 'new-camera-disabled' }
      : { image: CAMERA_IMAGE(), camera: true, reason: 'new-persona-camera' };
  }
  if (migrationApproved === true && cameraEnabled !== false)
    return { image: CAMERA_IMAGE(), camera: true, reason: 'existing-migration-approved', requiresSnapshot: true };
  return { image: currentImage || LEGACY_IMAGE(), camera: false, reason: 'existing-untouched' };
}

/** Signed QR ticket bound to persona+node+facing, 60s, single purpose. */
function signCameraTicket(origin, secret, node, userId, personaId, facing) {
  const payload = Buffer.from(JSON.stringify({
    aud: origin, node, sub: userId, persona: personaId, purpose: 'camera',
    facing, jti: randomUUID(), exp: Math.floor(Date.now() / 1000) + 60
  })).toString('base64url');
  return payload + '.' + createHmac('sha256', secret).update('camera-v1:' + payload).digest('base64url');
}

/**
 * Actions: ghostphone_camera_qr | ghostphone_camera_status
 * deps injectable for tests: { supabaseRest, expansionViewer, activeGhostPhonePlan }
 */
async function handleGhostPhoneCamera(req, res, user, deps = {}) {
  res.setHeader('Cache-Control', 'private, no-store');
  const supabaseRest = deps.supabaseRest || require('./ghostlens-backend').supabaseRest;
  const expansionViewer = deps.expansionViewer || require('./ghostphone-node-bootstrap').expansionViewer;
  if (!cameraFlagOn())
    return res.status(503).json({ error: 'camera_rollout_disabled', message: 'Câmera das novas personas ainda não liberada.' });

  const id = req.body && req.body.persona_id;
  if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id))
    return res.status(400).json({ message: 'Persona inválida.' });
  const facing = req.body.facing === 'front' ? 'front' : 'back';

  const [persona] = await supabaseRest(
    `ghostphone_cloud_personas?id=eq.${id}&user_id=eq.${encodeURIComponent(user.id)}&select=id,name,node_id,status,power,camera,camera_image`);
  if (!persona) return res.status(404).json({ message: 'Persona não encontrada.' });
  if (PROTECTED.has(norm(persona.name)))
    return res.status(403).json({ error: 'protected_persona', message: 'Esta persona não entra no rollout de câmera.' });
  if (persona.camera !== true || persona.camera_image !== 'ghostphone-camera:v1')
    return res.status(409).json({error:'camera_unavailable', message:'Esta persona não foi criada com câmera.'});
  if (!persona.node_id || persona.power !== 'running')
    return res.status(409).json({ error: 'persona_not_running', message: 'Ligue o Android da persona antes de abrir a câmera.' });

  if (req.body.action === 'ghostphone_camera_status')
    return res.status(200).json({ persona_id: id, camera: true, facing, power: persona.power });

  const master = process.env.GHOSTPHONE_VIEWER_SECRET || '';
  const viewer = persona.node_id.startsWith('cax41-')
    ? await expansionViewer(persona.node_id, master, supabaseRest)
    : { origin: (process.env.GHOSTPHONE_VIEWER_ORIGIN || '').replace(/\/+$/, ''), secret: master };
  if (!viewer || !/^https:\/\/[a-z0-9.-]+(?::[0-9]+)?$/i.test(viewer.origin || '') || Buffer.byteLength(viewer.secret || '') < 32)
    return res.status(503).json({ message: 'Gateway GhostPhone indisponível.' });

  const ticket = signCameraTicket(viewer.origin, viewer.secret, persona.node_id, user.id, id, facing);
  // QR page on gateway redeems ticket; never log ticket/URL.
  return res.status(200).json({
    persona_id: id, facing, expires_in: 60,
    url: viewer.origin + '/camera/#ticket=' + ticket
  });
}

module.exports = { resolvePersonaImage, handleGhostPhoneCamera, signCameraTicket, cameraFlagOn };
