'use strict';
const {SUPABASE_URL} = require('./ghostlens-backend');
const {randomUUID} = require('node:crypto');

module.exports = async function memory(body,res,user,resolve) {
  res.setHeader('Cache-Control','private, no-store');
  const {persona_key:key,platform,memory:value} = body;
  const fail = (code,message)=>res.status(code).json({message});
  if (!['instagram','tiktok'].includes(platform) || typeof key!=='string' || !key || key.length>120)
    return fail(400,'Escolha a persona e a rede.');
  const persona = await resolve(key);
  if (!persona?.id || persona.client_key!==key) return fail(404,'Persona indisponível.');
  const url = SUPABASE_URL+'/storage/v1/object/ghostagent-memory/'+user.id+'/'+persona.id+'/'+platform+'.json';
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const headers = {apikey:secret,Authorization:'Bearer '+secret};
  try {
    const read = await fetch(url,{headers,cache:'no-store',signal:AbortSignal.timeout(8000)});
    const current = await read.json();
    if (!read.ok && ![404,'404'].includes(current.statusCode) && current.error!=='not_found') throw Error();
    const revision = read.ok ? current.revision : null;
    if (value===undefined) return res.status(200).json({revision,memory:read.ok ? current.memory : null});
    if (body.revision!==revision) return fail(409,'A conversa mudou em outra janela. Reabra o GhostAgent.');
    if (!Array.isArray(value?.history) || value.history.length>40 ||
        value.history.some(t=>!['agent','user'].includes(t?.author)||typeof t.text!=='string') ||
        (value.draft && (value.draft.user_id!==user.id || value.draft.platform!==platform ||
          value.draft.persona_key!==key || !Array.isArray(value.draft.tasks)))) return fail(400,'Rascunho inválido.');
    const next = {revision:randomUUID(),memory:value};
    const data = JSON.stringify(next);
    if (Buffer.byteLength(data)>262144) return fail(413,'Conversa muito longa.');
    const write = await fetch(url,{method:'POST',headers:{...headers,'Content-Type':'application/json','x-upsert':String(read.ok),'Cache-Control':'0'},body:data,signal:AbortSignal.timeout(10000)});
    if(!write.ok) throw Error();
    return res.status(200).json({revision:next.revision});
  } catch { return fail(503,'Não foi possível sincronizar a memória. Reabra o GhostAgent.'); }
};
