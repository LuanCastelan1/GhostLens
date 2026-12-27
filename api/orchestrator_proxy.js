'use strict';
const { SUPABASE_URL, supabaseRest } = require('../lib/ghostlens-backend');
const {createHmac,randomUUID}=require('node:crypto');
const {expansionViewer}=require('../lib/ghostphone-node-bootstrap');
async function gallery(user,phone,op,parameters) {
  const master=process.env.GHOSTPHONE_VIEWER_SECRET||'';
  const node=phone.node_id;
  const gateway=node.startsWith('cax41-') ? await expansionViewer(node,master,supabaseRest)
    : {origin:process.env.GHOSTPHONE_VIEWER_ORIGIN,secret:master};
  if (!/^https:\/\/[a-z0-9.-]+(?::[0-9]+)?$/i.test(gateway?.origin||'') || !gateway.secret || Buffer.byteLength(gateway.secret)<32)
    throw Error('gateway configuration');
  const raw=JSON.stringify({aud:gateway.origin,node,sub:user.id,persona:phone.id,op,parameters,
    jti:randomUUID(),exp:Math.floor(Date.now()/1000)+45});
  const signature=createHmac('sha256',gateway.secret).update('gallery-v1.').update(raw).digest('hex');
  return fetch(gateway.origin+'/gallery',{method:'POST',redirect:'error',signal:AbortSignal.timeout(25000),
    headers:{'Content-Type':'application/json',Origin:gateway.origin,'X-Gallery-Signature':signature},body:raw});
}
const operations = new Map([
  ['/api/persona/list','GET'], ['/api/phone/dcim','GET'], ['/api/phone/dcim_file','GET'],
  ['/api/phone/upload_media','POST'], ['/api/phone/dcim_delete','POST'],
  ['/api/agent/status','GET'], ['/api/agent/warmup','POST'], ['/api/agent/quarantine','POST'],
  ['/api/persona/set_role','POST'], ['/api/persona/burn','POST']
]);
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const media = /^[\p{L}\p{N}_ -][\p{L}\p{N}_. -]{0,180}\.(?:jpe?g|png|webp|heic|mp4|mov|m4v|webm)$/iu;
module.exports = async (req,res)=>{
  res.setHeader('Cache-Control','private, no-store');
  const fail=(status,error)=>res.status(status).json({code:1,error});
  const authorization=req.headers.authorization || '';
  if (!/^Bearer [^\s]+$/i.test(authorization)) return fail(401,'unauthorized');
  try {
    const auth=await fetch(SUPABASE_URL+'/auth/v1/user',{headers:{authorization,apikey:process.env.SUPABASE_SERVICE_ROLE_KEY},redirect:'error',signal:AbortSignal.timeout(6000)});
    if (!auth.ok) return fail(401,'unauthorized');
    const user=await auth.json();
    if (!uuid.test(user.id)||!user.email_confirmed_at||Date.parse(user.banned_until)>Date.now()) return fail(403,'forbidden');
    // The session claims below come exclusively from the access token verified by Auth.
    const session=JSON.parse(Buffer.from(authorization.split('.')[1],'base64url'));
    if (!session.session_id || session.session_id===process.env.GHOSTLENS_BLOCKED_OWNER_SESSION_ID) return fail(401,'unauthorized');
    const owner=user.id===process.env.GHOSTLENS_OWNER_USER_ID;
    const body=req.body||{};
    const path=req.method==='GET'?req.query?.path:body.endpoint;
    if(typeof path!=='string')return fail(400,'invalid_operation');
    const [op,query]=path.split('?');
    if(operations.get(op)!==req.method)return fail(403,'operation_denied');
    const params=new URLSearchParams(query);
    const isPhone=op.startsWith('/api/phone/');
    const list=op==='/api/persona/list';
    if(!isPhone&&!list&&(!owner||session.aal!=='aal2'))return fail(403,'admin_required');
    const id=req.method==='GET'?params.get('persona_id'):body.persona_id;
    const assigned=await supabaseRest('ghostphone_cloud_personas?user_id=eq.'+user.id+'&select=id,name,node_id');
    if(list)return res.status(200).json({code:0,personas:assigned.map(({id,name})=>({id,name}))});
    const payload={};
    const search=new URLSearchParams();
    if(op!=='/api/agent/status'){
      const legacy=owner && ['lab','persona_01','persona2','persona_03'].includes(id);
      if(typeof id!=='string'||(!legacy && !(uuid.test(id)&&assigned.some(p=>p.id===id))))return fail(403,'persona_denied');
      if(req.method==='GET')search.set('persona_id',id);else payload.persona_id=id;
    }
    if(op.endsWith('/dcim_file')||op.endsWith('/dcim_delete')){
      const name=req.method==='GET'?params.get('name'):body.name;
      if(typeof name!=='string'||!media.test(name))return fail(400,'invalid_media');
      if(params.has('part')){
        const part=params.get('part');
        if(!uuid.test(id)||!/^([0-9]|[12][0-9]|3[01])$/.test(part))return fail(400,'invalid_part');
        search.set('part',part);
      }
      if(req.method==='GET')search.set('name',name);else payload.name=name;
    }
    if(op.endsWith('/upload_media')){
      if(typeof body.filename!=='string'||!media.test(body.filename)||typeof body.file_base64!=='string'||!body.file_base64)return fail(400,'invalid_media');
      if(body.transfer!==undefined){
        if(!uuid.test(id)||typeof body.transfer!=='string'||!uuid.test(body.transfer)||
           !Number.isInteger(body.total)||body.total<1||body.total>67108864||
           !Number.isInteger(body.index)||body.index<0||body.index*2097152>=body.total)
          return fail(400,'invalid_part');
        Object.assign(payload,{transfer:body.transfer,index:body.index,total:body.total});
      }
      payload.filename=body.filename;payload.file_base64=body.file_base64;
    }
    if(op.endsWith('/set_role')){
      if(!['active','estepe'].includes(body.role))return fail(400,'invalid_role');
      payload.role=body.role;
    }
    if(op.endsWith('/warmup')){
      for(const k of ['cycles','protocol_day'])if(Number.isSafeInteger(body[k])&&body[k]>0&&body[k]<=100)payload[k]=body[k];
    }
    if(isPhone && uuid.test(id)){
      const phone=assigned.find(p=>p.id===id);
      if(!phone?.node_id)return fail(409,'persona_not_ready');
      const response=await gallery(user,phone,op,{...Object.fromEntries(search),...payload});
      if(!response.ok)return fail(502,'gallery_unavailable');
      return res.status(200).json(await response.json());
    }
    const base=process.env.GHOST_HETZNER_URL, secret=process.env.GHOST_ORCHESTRATOR_TOKEN;
    if(!base||!secret||secret.length<32)return fail(503,'secure_gateway_unavailable');
    const url=new URL(base);
    if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash)return fail(503,'secure_gateway_unavailable');
    url.pathname=url.pathname.replace(/\/$/,'')+op;
    url.search=search.toString();
    const response=await fetch(url,{method:req.method,redirect:'error',signal:AbortSignal.timeout(20000),
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+secret},
      body:req.method==='POST'?JSON.stringify(payload):undefined});
    if(!response.ok)return fail(502,'gateway_rejected');
    return res.status(200).json(await response.json());
  } catch {return fail(502,'gateway_unavailable');}
};
