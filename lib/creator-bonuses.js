'use strict';

const { supabaseRest } = require('./ghostlens-backend');

const ENABLED = process.env.GHOSTPHONE_EROS_BONUS_ENABLED === 'true';
const IMAGE_MODELS = new Set([
  'eros_image_krea2', 'eros_image_krea2_1k', 'eros_image_krea2_film',
  'eros_image_krea2_rh', 'eros_image_krea2_1k_rh'
]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function bonusKind(body, catalog) {
  const key = String(body.engine_key || body.workflow_key || body.model || '');
  if (!ENABLED || !UUID.test(body.request_id || '') || !catalog.some((m) => m.id === key)) return null;
  if (IMAGE_MODELS.has(key) && Number(body.num_photos || 1) === 1 && Number(body.batch_size || 1) === 1) return 'image';
  // The current Remake workflow accepts megapixels rather than fixed 1080p output.
  return null;
}

function reserveBonus(user, request, kind) {
  return supabaseRest('rpc/reserve_ghostphone_eros_bonus', {
    method: 'POST',
    body: JSON.stringify({ p_user: user.id, p_request: request, p_kind: kind })
  });
}

function updateBonus(user, filter, patch) {
  return supabaseRest(`ghostphone_eros_redemptions?user_id=eq.${user.id}&state=eq.reserved&${filter}`, {
    method: 'PATCH', body: JSON.stringify(patch)
  });
}

function bindBonus(user, request, taskId, rejected) {
  const patch = taskId ? { task_id: taskId } : rejected ? { state: 'released' } : null;
  if (patch) return updateBonus(user, `request_id=eq.${request}`, patch);
}

async function findBonusTask(user, taskId) {
  if (!ENABLED || typeof taskId !== 'string' || !taskId) return false;
  const rows = await supabaseRest(`ghostphone_eros_redemptions?user_id=eq.${user.id}&task_id=eq.${encodeURIComponent(taskId)}&select=task_id&limit=1`);
  return rows.length > 0;
}

function finishBonus(user, taskId, status) {
  if (status === 'success' || status === 'failed') {
    return updateBonus(user, `task_id=eq.${encodeURIComponent(taskId)}`, { state: status === 'success' ? 'completed' : 'released' });
  }
}

module.exports = { bonusKind, reserveBonus, bindBonus, findBonusTask, finishBonus };
