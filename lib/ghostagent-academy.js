'use strict';
const crypto=require('crypto');
const {SUPABASE_URL}=require('./ghostlens-backend');
// Base de conhecimento do GHOST: ingestão e leitura da biblioteca são
// admin-only (gate em api/wavespeed_proxy.js: admin + aal2). Cliente nunca
// vê links, títulos ou a biblioteca; só recebe respostas já orientadas
// pelas lições aprovadas do nicho da persona (ver lib/ghost-chat.js).
const NICHES={geral:'Geral',hot:'Hot · personas adultas',aquecimento:'Aquecimento Instagram e TikTok',moda:'Moda',vendas:'Vendas e afiliados',lojas:'Propaganda para lojas'};
const NETWORKS=['instagram','tiktok','ambos'];
const normalizeNiche=n=>n==='adulto'?'hot':(Object.hasOwn(NICHES,n)?n:null);
const seeds=[
 ['sxizdQ2hRfk','Colin and Samir · How to Win on Instagram in 2027','instagram','Testar uma história curta e outra mais longa sobre o mesmo tema e comparar retenção.'],
 ['4rNanzYTuvA','Modern Millie · Começar do zero','instagram','Revisar a proposta da bio e definir três temas recorrentes antes de aumentar a frequência.'],
 ['eMRSGvfbMg0','Katie Steckly · Estratégia TikTok de 2023','tiktok','Experimentar uma série curta por tema e revisar os resultados antes de repetir.'],
 ['MmSvZ_i6oy0','Hyeser · Como crescer no Instagram e TikTok com conteúdo viral','ambos','Abrir com uma cena que explique o assunto e testar uma pergunta relacionada no final.'],
 ['7lbp6ZWr_00','Meteoro Brasil · Entrevista com criadora do Privacy','ambos','Para uma persona adulta, construir humor e identidade próprios sem expor dados pessoais ou usar conteúdo explícito.','hot'],
 ['8tFw8wTo7Ts','Cortes do MHM · Atenção nas redes sociais','ambos','Testar uma abertura com humor de situação e entregar a resposta no próprio vídeo. Evitar promessas enganosas.','hot'],
 ['KZA8nwXY-F4','Ionny · Privacidade de criadoras','ambos','Revisar reflexos, placas e localização antes de aprovar imagens e escolher o que permanece privado.','hot'],
 ['OnhgiuMcRSE','Re: News · Perguntas a uma criadora adulta','ambos','Definir limites de privacidade e encaminhar pedidos invasivos para revisão humana.','adulto']
].map(([id,title,network,lesson,niche='geral'])=>({id,title,network,lesson,niche,state:'pending'}));
function youtube(link){
  const u=new URL(link);
  if(u.protocol!=='https:'||u.username||u.password||u.port)throw Error();
  const host=u.hostname.replace(/^(www|m)\./,'');
  const id=host==='youtu.be'?u.pathname.slice(1):host==='youtube.com'?(u.pathname==='/watch'?u.searchParams.get('v'):u.pathname.match(/^\/(?:shorts|live|embed)\/([^/]+)$/)?.[1]):null;
  if(!id||!/^[\w-]{11}$/.test(id))throw Error();
  return id;
}
function parseLink(link){
  if(typeof link!=='string'||link.length>600)throw Error();
  let id;try{id=youtube(link);return{id,url:'https://www.youtube.com/watch?v='+id,source:'youtube'}}catch{}
  const u=new URL(link);
  // Link genérico nunca é buscado pelo servidor (sem SSRF): só o admin
  // descreve título e lição. Bloqueia credencial, porta e host local/privado.
  if(u.protocol!=='https:'||u.username||u.password||u.port)throw Error();
  const host=u.hostname.toLowerCase();
  if(!host.includes('.')||host==='localhost'||host.endsWith('.local')||/^\d+\.\d+\.\d+\.\d+$/.test(host)||host.includes(':'))throw Error();
  for(const k of [...u.searchParams.keys()])if(k.startsWith('utm_')||k==='fbclid'||k==='gclid')u.searchParams.delete(k);
  u.hash='';
  const url=u.toString();
  return{id:'lnk_'+crypto.createHash('sha256').update(url).digest('hex').slice(0,20),url,source:'link'};
}
async function metadata(id){
  const r=await fetch('https://www.youtube.com/oembed?format=json&url=https://www.youtube.com/watch?v='+id,{signal:AbortSignal.timeout(6000)});
  if(!r.ok)throw Error();
  const m=await r.json();
  return [m.author_name,m.title].join(' · ').slice(0,220);
}
async function storage(value){
  const key=process.env.SUPABASE_SERVICE_ROLE_KEY;
  const headers={apikey:key,Authorization:'Bearer '+key};
  const r=await fetch(SUPABASE_URL+'/storage/v1/object/ghostagent-memory/academy/v1.json',{
    headers:value?{...headers,'Content-Type':'application/json','x-upsert':String(value.version>1),'Cache-Control':'0'}:headers,
    method:value?'POST':'GET',body:value?JSON.stringify(value):undefined,signal:AbortSignal.timeout(5000),cache:'no-store'});
  const data=await r.json();
  if(!value&&!r.ok&&(Number(data.statusCode)===404||data.error==='not_found'))return {rows:seeds,version:0};
  if(!r.ok)throw Error();
  return value||data;
}
function nicheFromText(text){
 const t=String(text||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'');
 if(/\b(hot|adulto|adulta|privacy|onlyfans|sensual|erotic)/.test(t))return'hot';
 if(/aquec|warm|conta nova|perfil novo/.test(t))return'aquecimento';
 if(/loja|propaganda|comercio|varejo/.test(t))return'lojas';
 if(/venda|afiliad|shop|ugc|produto/.test(t))return'vendas';
 if(/moda|fashion|look|roupa|estilo/.test(t))return'moda';
 return'geral';
}
function lessons(rows,opts={},adult){
 // Compat: lessons(rows,'instagram',true) da versão anterior.
 if(typeof opts==='string')opts={network:opts,niche:adult?'hot':'geral'};
 const network=String(opts.network||'').toLowerCase();
 const niche=normalizeNiche(opts.niche)||nicheFromText(opts.nicheText);
 return rows.filter(x=>x.state==='approved'&&x.lesson
   &&(x.network==='ambos'||x.network===network)
   // Lição de nicho só entra na persona daquele nicho; 'geral' entra em
   // todas. Hot nunca vaza para persona de outro nicho.
   &&(normalizeNiche(x.niche)==='geral'||normalizeNiche(x.niche)===niche))
 .sort((a,b)=>((normalizeNiche(b.niche)===niche)-(normalizeNiche(a.niche)===niche))
   ||String(b.updated||'').localeCompare(String(a.updated||'')))
 .slice(0,8).map(x=>x.lesson);
}
async function admin(body,res,user){
 res.setHeader('Cache-Control','private, no-store');
 const fail=(message,n=400)=>res.status(n).json({message});
 const current=await storage();
 current.rows=current.rows.map(x=>({...x,niche:normalizeNiche(x.niche)||'geral'}));
 if(body.op==='list')return res.json(current);
 if(body.version!==current.version)return fail('Biblioteca alterada. Reabra a aba.',409);
 const rows=current.rows.slice();
 if(body.op==='add'){
   let link;
   try{link=parseLink(body.url)}catch{return fail('Use um link https válido (YouTube ou referência pública).')}
   if(rows.some(x=>x.id===link.id))return fail('Este link já está na biblioteca.');
   const niche=normalizeNiche(body.niche)||'geral';
   const network=NETWORKS.includes(body.network)?body.network:'ambos';
   let title=typeof body.title==='string'?body.title.trim().slice(0,220):'';
   if(!title&&link.source==='youtube'){
     try{title=await metadata(link.id)}catch{return fail('O YouTube não confirmou o vídeo público.')}
   }
   if(title.length<3)return fail('Escreva um título para este link.');
   // Ingestão entra sempre em revisão: nada orienta o GHOST antes de o
   // admin escrever e aprovar a lição.
   rows.unshift({id:link.id,url:link.url,source:link.source,title,network,niche,lesson:'',state:'pending',updated:new Date().toISOString(),editor:user.id});
 }else if(body.op==='delete'){
   const i=rows.findIndex(x=>x.id===body.id);
   if(i<0)return fail('Link não encontrado.');
   rows.splice(i,1);
 }else{
   const i=rows.findIndex(x=>x.id===body.id);
   if(i<0||!['pending','approved','rejected'].includes(body.op)||!NETWORKS.includes(body.network)||!normalizeNiche(body.niche))return fail('Seleção inválida.');
   body={...body,niche:normalizeNiche(body.niche)};
   const lesson=typeof body.lesson==='string'?body.lesson.trim():'';
   if(lesson.length>800||(body.op==='approved'&&lesson.length<12))return fail('Escreva um ensinamento de 12 a 800 caracteres para aprovar.');
   rows[i]={...rows[i],lesson,network:body.network,niche:body.niche,state:body.op,updated:new Date().toISOString(),editor:user.id};
 }
 const next={version:current.version+1,rows};
 if(Buffer.byteLength(JSON.stringify(next))>250000)return fail('Biblioteca cheia.');
 return res.json(await storage(next));
}
module.exports={admin,metadata,youtube,parseLink,seeds,lessons,nicheFromText,NICHES,
 // Fail-open: biblioteca fora do ar nunca quebra o chat do cliente.
 async context(opts){try{return lessons((await storage()).rows,opts)}catch{return[]}}};
