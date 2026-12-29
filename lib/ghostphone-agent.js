'use strict';

/**
 * Ponte Pilot -> GhostPhone (aquecimento, engajamento, status, certificado,
 * comentarios pos-selo).
 *
 * Contrato:
 *  POST /api/wavespeed_proxy {action:'ghostphone_agent_task', persona_id,
 *    kind, handle, params, idempotency_key, confirm}
 *    - confirm !== true: tarefa entra na fila como awaiting_confirmation e
 *      NADA e despachado para o Android.
 *    - confirm === true: despacha para o gateway do no (POST /agent_task,
 *      ticket HMAC de 60s, mesmo padrao de install_app) e devolve task_id.
 *  POST {action:'ghostphone_agent_confirm', task_id, confirm:true}
 *    - aprova uma tarefa aguardando confirmacao e despacha.
 *  POST {action:'ghostphone_agent_task_status', task_id}
 *    - consulta a fila; se running, pergunta ao gateway e atualiza a linha.
 *
 * Fila/idempotencia: tabela ghostphone_agent_tasks (supabase/
 * ghostphone_agent_tasks.sql), unique(user_id, idempotency_key). Repetir a
 * mesma chave devolve a tarefa existente, sem executar de novo.
 *
 * Trava de seguranca: execucao real so com GHOSTPHONE_AGENT_EXECUTION=1 no
 * ambiente do servidor. Sem isso, confirm devolve 503 honesto e a tarefa
 * fica aguardando (nunca finge execucao).
 *
 * Despacho: padrao 'gateway' (push /agent_task, comportamento atual).
 * GHOSTPHONE_AGENT_DISPATCH=worker muda para pull: confirm marca a tarefa
 * 'queued' (aprovada) e o worker do no GhostPhone faz claim atomico com
 * lease/heartbeat (supabase/ghostphone_agent_tasks_worker.sql). TikTok e
 * Instagram+TikTok so executam no modo worker (gateway/python e Instagram).
 */

const { createHmac, randomUUID } = require('node:crypto');
const { supabaseRest } = require('./ghostlens-backend');
const { expansionViewer } = require('./ghostphone-node-bootstrap');

const KINDS = new Set([
  'warmup_day', 'engagement_likes', 'engagement_interest',
  'account_status', 'certificate', 'comments_reply'
]);
const TABLE = 'ghostphone_agent_tasks';

function clampInt(value, low, high, fallback) {
  const n = Number(value);
  if (!Number.isInteger(n)) return fallback;
  return Math.max(low, Math.min(high, n));
}

function sanitizeNetworks(raw) {
  const list = Array.isArray(raw) ? raw : [raw || 'instagram'];
  const nets = [...new Set(list.map(n => String(n).toLowerCase().trim())
    .flatMap(n => n.split('+').map(x => x.trim()))
    .filter(n => n === 'instagram' || n === 'tiktok'))];
  return nets.length ? nets : ['instagram'];
}

function sanitizeHandle(value) {
  const h = String(value || '').trim().replace(/^@/, '').toLowerCase();
  return /^[a-z0-9._]{1,30}$/.test(h) ? h : '';
}

function sanitizeParams(kind, raw) {
  const p = raw && typeof raw === 'object' ? raw : {};
  const common = {
    networks: sanitizeNetworks(p.networks || p.network),
    handle_instagram: sanitizeHandle(p.handle_instagram),
    handle_tiktok: sanitizeHandle(p.handle_tiktok),
    tiktok_watch_seconds: clampInt(p.tiktok_watch_seconds, 0, 7200, 0),
    tiktok_watch_sessions: clampInt(p.tiktok_watch_sessions, 0, 8, 0),
    tiktok_camera_day3: p.tiktok_camera_day3 === true,
    tiktok_camera_requires_client: p.tiktok_camera_requires_client === true,
    tiktok_camera_story_and_post: p.tiktok_camera_story_and_post === true,
    tiktok_camera_rear_only: p.tiktok_camera_rear_only === true,
    tiktok_do_not_delete_camera_posts: p.tiktok_do_not_delete_camera_posts === true,
    tiktok_likes: clampInt(p.tiktok_likes, 0, 30, 6),
    // TikTok: curtir/comentar desde os dias iniciais, mas seletivo (poucos
    // videos do nicho, maioria so assistir) para nao parecer robo.
    tiktok_comments: clampInt(p.tiktok_comments, 0, 5, 2),
    tiktok_early_selective_like_comment: p.tiktok_early_selective_like_comment !== false,
    tiktok_saves: clampInt(p.tiktok_saves, 0, 20, 4),
    tiktok_shares: clampInt(p.tiktok_shares, 0, 10, 2),
    tiktok_reposts: clampInt(p.tiktok_reposts, 0, 10, 2),
    tiktok_copy_link: clampInt(p.tiktok_copy_link, 0, 10, 2),
    // Aprendizados do aquecimento TikTok: 2FA e do cliente (agente nunca
    // pede senha/codigo), termometro anti-trapaca e leitura de risco (sem
    // contornar), combo de engajamento variado e nada de postar/seguir em
    // rajada. As 2h/dia dos 3 primeiros dias seguem em tiktok_watch_seconds.
    tiktok_2fa_password_authenticator_client: p.tiktok_2fa_password_authenticator_client === true,
    tiktok_anti_cheat_thermometer_check: p.tiktok_anti_cheat_thermometer_check === true,
    tiktok_vary_engagement_combo: p.tiktok_vary_engagement_combo !== false,
    tiktok_no_burst_post_follow: p.tiktok_no_burst_post_follow !== false,
    tiktok_follow_daily_cap: clampInt(p.tiktok_follow_daily_cap, 0, 5, 3)
  };
  if (kind === 'warmup_day') {
    return {
      ...common,
      warm_day: clampInt(p.warm_day, 0, 13, 0),
      duration_days: clampInt(p.duration_days, 1, 14, 7),
      session_seconds: clampInt(p.session_seconds, 60, 900, 300),
      follow_handles: (Array.isArray(p.follow_handles) ? p.follow_handles : [])
        .map(h => String(h || '').trim().replace(/^@/, '').toLowerCase())
        .filter(h => /^[a-z0-9._]{1,30}$/.test(h)).slice(0, 5)
    };
  }
  if (kind === 'engagement_likes') {
    return { ...common, qty: clampInt(p.qty, 1, 30, 10), session_seconds: clampInt(p.session_seconds, 60, 900, 600) };
  }
  if (kind === 'engagement_interest') {
    return { ...common, qty: clampInt(p.qty, 1, 10, 3), session_seconds: clampInt(p.session_seconds, 60, 900, 600) };
  }
  if (kind === 'comments_reply') {
    if (p.warm_sealed !== true) return null; // comentarios so pos-selo
    const replies = (Array.isArray(p.replies) ? p.replies : [])
      .map(r => String(r || '').trim().slice(0, 280)).filter(Boolean).slice(0, 12);
    if (!replies.length) return null;
    return {
      ...common,
      qty: Math.min(clampInt(p.qty, 1, 12, 1), replies.length),
      replies,
      warm_sealed: true,
      interval_min: clampInt(p.interval_min, 15, 300, 45),
      interval_max: clampInt(p.interval_max, 15, 300, 180),
      session_seconds: clampInt(p.session_seconds, 120, 1800, 1500)
    };
  }
  return { ...common };
}

function publicTask(row) {
  if (!row) return null;
  const result = row.result && typeof row.result === 'object' ? { ...row.result } : null;
  if (row.screenshot_b64 && result) {
    result.printData = `data:image/png;base64,${row.screenshot_b64}`;
  }
  return {
    task_id: row.id,
    persona_id: row.persona_id,
    kind: row.kind,
    status: row.status, // awaiting_confirmation|queued|running|done|partial|blocked|failed
    result,
    created_at: row.created_at,
    updated_at: row.updated_at
  };
}

async function findByKey(userId, key) {
  const rows = await supabaseRest(
    `${TABLE}?user_id=eq.${encodeURIComponent(userId)}&idempotency_key=eq.${encodeURIComponent(key)}&select=*&limit=1`);
  return Array.isArray(rows) && rows.length ? rows[0] : null;
}

async function findById(userId, id) {
  const rows = await supabaseRest(
    `${TABLE}?id=eq.${encodeURIComponent(id)}&user_id=eq.${encodeURIComponent(userId)}&select=*&limit=1`);
  return Array.isArray(rows) && rows.length ? rows[0] : null;
}

async function patchTask(id, fields) {
  const rows = await supabaseRest(`${TABLE}?id=eq.${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ ...fields, updated_at: new Date().toISOString() })
  });
  return Array.isArray(rows) && rows.length ? rows[0] : null;
}

function signTicket(origin, secret, node, userId, personaId) {
  const payload = Buffer.from(JSON.stringify({
    aud: origin, node, sub: userId, persona: personaId,
    jti: randomUUID(), exp: Math.floor(Date.now() / 1000) + 60
  })).toString('base64url');
  const signature = createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

async function gatewayFor(user, personaId) {
  const [persona] = await supabaseRest(
    `ghostphone_cloud_personas?id=eq.${encodeURIComponent(personaId)}&user_id=eq.${encodeURIComponent(user.id)}&select=id,name,node_id,power`);
  if (!persona || !persona.node_id) return { error: 'persona_not_found' };
  if (persona.power !== 'running') return { error: 'android_off', persona };
  const origin = (process.env.GHOSTPHONE_VIEWER_ORIGIN || '').replace(/\/+$/, '');
  const master = process.env.GHOSTPHONE_VIEWER_SECRET || '';
  const viewer = persona.node_id.startsWith('cax41-')
    ? await expansionViewer(persona.node_id, master, supabaseRest)
    : { origin, secret: master };
  if (!viewer || !/^https:\/\/[a-z0-9.-]+(?::[0-9]+)?$/i.test(viewer.origin || '') ||
      Buffer.byteLength(viewer.secret || '') < 32) {
    return { error: 'gateway_unavailable', persona };
  }
  return { persona, origin: viewer.origin, secret: viewer.secret };
}

async function callGateway(gw, user, personaId, path, extra) {
  const ticket = signTicket(gw.origin, gw.secret, gw.persona.node_id, user.id, personaId);
  const resp = await fetch(`${gw.origin}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ticket, ...extra }),
    signal: AbortSignal.timeout(30000)
  });
  const data = await resp.json().catch(() => ({}));
  return { ok: resp.ok, status: resp.status, data };
}

async function dispatch(req, res, user, row) {
  if (process.env.GHOSTPHONE_AGENT_EXECUTION !== '1') {
    return res.status(503).json({
      error: 'agent_execution_disabled',
      message: 'A execução do agente no GhostPhone ainda não foi liberada neste servidor. A tarefa ficou na fila, nada foi executado na conta.',
      task: publicTask(row)
    });
  }
  if (process.env.GHOSTPHONE_AGENT_DISPATCH === 'worker') {
    const [persona] = await supabaseRest(
      `ghostphone_cloud_personas?id=eq.${encodeURIComponent(row.persona_id)}&user_id=eq.${encodeURIComponent(user.id)}&select=id,name,node_id,power`);
    if (!persona || !persona.node_id) {
      return res.status(404).json({ message: 'Persona não encontrada.', task: publicTask(row) });
    }
    if (persona.power !== 'running') {
      return res.status(409).json({
        error: 'android_off',
        message: 'O Android desta persona está desligado. Ligue o GhostPhone dela e tente de novo; nada foi executado.',
        task: publicTask(row)
      });
    }
    let updated;
    try {
      updated = await patchTask(row.id, {
        status: 'queued',
        approved_at: new Date().toISOString(),
        result: { dispatch: 'worker', approved_at: new Date().toISOString() }
      });
    } catch {
      return res.status(503).json({
        error: 'agent_worker_not_installed',
        message: 'O worker do agente ainda não foi instalado no servidor. Nada foi executado na conta.',
        task: publicTask(row)
      });
    }
    return res.status(202).json({ task: publicTask(updated || { ...row, status: 'queued' }) });
  }
  const gw = await gatewayFor(user, row.persona_id);
  if (gw.error === 'persona_not_found') {
    return res.status(404).json({ message: 'Persona não encontrada.', task: publicTask(row) });
  }
  if (gw.error === 'android_off') {
    return res.status(409).json({
      error: 'android_off',
      message: 'O Android desta persona está desligado. Ligue o GhostPhone dela e tente de novo; nada foi executado.',
      task: publicTask(row)
    });
  }
  if (gw.error) {
    return res.status(503).json({ message: 'Gateway do GhostPhone indisponível. Nada foi executado.', task: publicTask(row) });
  }
  let r;
  try {
    r = await callGateway(gw, user, row.persona_id, '/agent_task', {
      task: {
        task_id: row.id, kind: row.kind, confirm: true,
        handle: row.handle || '', params: row.params || {}
      }
    });
  } catch {
    return res.status(502).json({ message: 'Não consegui falar com o Android da persona. Nada foi executado.', task: publicTask(row) });
  }
  if (!r.ok) {
    return res.status(502).json({
      message: (r.data && r.data.message) || 'O Android recusou a tarefa. Nada foi executado.',
      task: publicTask(row)
    });
  }
  const updated = await patchTask(row.id, { status: r.data.status === 'running' ? 'running' : 'queued' });
  return res.status(202).json({ task: publicTask(updated || row) });
}

async function handleGhostPhoneAgent(req, res, user, activeGhostPhonePlan) {
  res.setHeader('Cache-Control', 'private, no-store');
  const action = req.body.action;
  try {
    if (action === 'ghostphone_agent_task_status') {
      const id = req.body.task_id;
      if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id)) {
        return res.status(400).json({ message: 'Tarefa inválida.' });
      }
      let row = await findById(user.id, id);
      if (!row) return res.status(404).json({ message: 'Tarefa não encontrada.' });
      const workerTask = !!row.worker_id || (row.result && row.result.dispatch === 'worker') ||
        process.env.GHOSTPHONE_AGENT_DISPATCH === 'worker';
      if (workerTask) {
        const task = publicTask(row);
        if (row.screenshot_b64) {
          // Print entregue uma vez; nao fica pesando na fila.
          patchTask(row.id, { screenshot_b64: null }).catch(() => {});
        }
        return res.status(200).json({ task });
      }
      if (row.status === 'running' || row.status === 'queued') {
        const gw = await gatewayFor(user, row.persona_id);
        if (!gw.error) {
          try {
            const r = await callGateway(gw, user, row.persona_id, '/agent_task_status', { task_id: row.id });
            if (r.ok && r.data && r.data.status && r.data.status !== row.status) {
              const fields = { status: r.data.status };
              if (r.data.result) {
                const result = { ...r.data.result };
                // Print vai para a tela na resposta, nao fica pesando na fila.
                const screenshot = result.screenshot_b64 || null;
                delete result.screenshot_b64;
                fields.result = result;
                row = await patchTask(row.id, fields) || row;
                const task = publicTask(row);
                if (screenshot) task.result = { ...(task.result || {}), printData: `data:image/png;base64,${screenshot}` };
                return res.status(200).json({ task });
              }
              row = await patchTask(row.id, fields) || row;
            } else if (r.status === 404) {
              row = await patchTask(row.id, {
                status: 'failed',
                result: { outcome: 'failed', completed: false, note: 'O nó do GhostPhone reiniciou durante a tarefa. Confira a conta antes de repetir.' }
              }) || row;
            }
          } catch { /* mantem running; proximo poll tenta de novo */ }
        }
      }
      return res.status(200).json({ task: publicTask(row) });
    }

    if (action === 'ghostphone_agent_confirm') {
      if (req.body.confirm !== true) {
        return res.status(400).json({ message: 'Confirmação obrigatória: confirme para executar na conta real.' });
      }
      const id = req.body.task_id;
      if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id)) {
        return res.status(400).json({ message: 'Tarefa inválida.' });
      }
      const row = await findById(user.id, id);
      if (!row) return res.status(404).json({ message: 'Tarefa não encontrada.' });
      if (row.status !== 'awaiting_confirmation') {
        return res.status(200).json({ task: publicTask(row) }); // idempotente
      }
      return dispatch(req, res, user, row);
    }

    // ghostphone_agent_task (enqueue)
    const kind = req.body.kind;
    const personaId = req.body.persona_id;
    const key = req.body.idempotency_key;
    if (!KINDS.has(kind)) return res.status(400).json({ message: 'Tipo de tarefa não permitido.' });
    if (typeof personaId !== 'string' || !/^[a-f0-9-]{36}$/i.test(personaId)) {
      return res.status(400).json({ message: 'Persona inválida. Vincule a musa a um GhostPhone primeiro.' });
    }
    if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{8,120}$/.test(key)) {
      return res.status(400).json({ message: 'Chave de idempotência inválida.' });
    }
    const networks = sanitizeNetworks(req.body.networks || req.body.network ||
      (req.body.params && (req.body.params.networks || req.body.params.network)));
    if (networks.includes('tiktok') && process.env.GHOSTPHONE_AGENT_DISPATCH !== 'worker') {
      return res.status(501).json({ message: 'O agente do TikTok roda no worker do GhostPhone, ainda não liberado neste servidor. Nada foi executado.' });
    }
    const params = sanitizeParams(kind, { ...(req.body.params || {}), networks });
    if (!params) {
      return res.status(400).json({ message: 'Comentários só depois do selo de aquecimento, com respostas prontas.' });
    }
    const handle = String(req.body.handle || '').trim().replace(/^@/, '').toLowerCase();
    if (handle && !/^[a-z0-9._]{1,30}$/.test(handle)) {
      return res.status(400).json({ message: 'Perfil inválido.' });
    }
    const owner = user.ghostlensOwnerSession === true && !!user.id &&
      user.id === process.env.GHOSTLENS_OWNER_USER_ID;
    const plan = (await activeGhostPhonePlan(user)) || (owner ? 'Starter' : null);
    if (!plan) return res.status(403).json({ message: 'O agente no GhostPhone requer assinatura GhostPhone ativa.' });

    const existing = await findByKey(user.id, key);
    if (existing) {
      if (existing.status === 'awaiting_confirmation' && req.body.confirm === true) {
        return dispatch(req, res, user, existing);
      }
      return res.status(200).json({ task: publicTask(existing), idempotent: true });
    }
    let row;
    try {
      const rows = await supabaseRest(TABLE, {
        method: 'POST',
        body: JSON.stringify({
          user_id: user.id, persona_id: personaId, kind, handle,
          params, idempotency_key: key, status: 'awaiting_confirmation'
        })
      });
      row = Array.isArray(rows) ? rows[0] : rows;
    } catch (err) {
      if (err && (err.status === 404 || err.status === 400)) {
        return res.status(503).json({
          error: 'agent_queue_not_installed',
          message: 'A fila do agente ainda não foi instalada no servidor. Nada foi executado na conta.'
        });
      }
      throw err;
    }
    if (req.body.confirm !== true) {
      return res.status(202).json({
        task: publicTask(row),
        message: 'Tarefa na fila aguardando confirmação. Nada foi executado na conta.'
      });
    }
    return dispatch(req, res, user, row);
  } catch (err) {
    console.warn('[ghostphone-agent]', err && err.name);
    return res.status(502).json({ message: 'Fila do agente indisponível agora. Nada foi executado na conta.' });
  }
}

module.exports = { handleGhostPhoneAgent, sanitizeParams, sanitizeNetworks, KINDS };
