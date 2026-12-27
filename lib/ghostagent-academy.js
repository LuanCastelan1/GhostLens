'use strict';
const {SUPABASE_URL}=require('./ghostlens-backend');
const seeds=[
 ['sxizdQ2hRfk','Colin and Samir · How to Win on Instagram in 2027','instagram','Testar uma história curta e outra mais longa sobre o mesmo tema e comparar retenção.'],
 ['4rNanzYTuvA','Modern Millie · Começar do zero','instagram','Revisar a proposta da bio e definir três temas recorrentes antes de aumentar a frequência.'],
 ['eMRSGvfbMg0','Katie Steckly · Estratégia TikTok de 2023','tiktok','Experimentar uma série curta por tema e revisar os resultados antes de repetir.'],
 ['MmSvZ_i6oy0','Hyeser · Como crescer no Instagram e TikTok com conteúdo viral','ambos','Abrir com uma cena que explique o assunto e testar uma pergunta relacionada no final.'],
 ['7lbp6ZWr_00','Meteoro Brasil · Entrevista com criadora do Privacy','ambos','Para uma persona adulta, construir humor e identidade próprios sem expor dados pessoais ou usar conteúdo explícito.','adulto'],
 ['8tFw8wTo7Ts','Cortes do MHM · Atenção nas redes sociais','ambos','Testar uma abertura com humor de situação e entregar a resposta no próprio vídeo. Evitar promessas enganosas.','adulto'],
 ['KZA8nwXY-F4','Ionny · Privacidade de criadoras','ambos','Revisar reflexos, placas e localização antes de aprovar imagens e escolher o que permanece privado.','adulto'],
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
function lessons(rows,network,adult){
 return rows.filter(x=>x.state==='approved'&&(x.network==='ambos'||x.network===network)&&(x.niche==='geral'||adult))
 .sort((a,b)=>b.updated.localeCompare(a.updated)).slice(0,8).map(x=>x.lesson);
}
async function admin(body,res,user){
 res.setHeader('Cache-Control','private, no-store');
 const fail=(message,n=400)=>res.status(n).json({message});
 const current=await storage();
 if(body.op==='list')return res.json(current);
 if(body.version!==current.version)return fail('Biblioteca alterada. Reabra a aba.',409);
 const rows=current.rows.slice();
 if(body.op==='add'){
   let id;
   try{id=youtube(body.url)}catch{return fail('Use um link válido do YouTube.')}
   if(rows.some(x=>x.id===id))return fail('Este vídeo já está na biblioteca.');
   let title;
   try{title=await metadata(id)}catch{return fail('O YouTube não confirmou o vídeo público.')}
   rows.unshift({id,title,network:'ambos',niche:'geral',lesson:'',state:'pending'});
 }else{
   const i=rows.findIndex(x=>x.id===body.id);
   if(i<0||!['pending','approved','rejected'].includes(body.op)||!['instagram','tiktok','ambos'].includes(body.network)||!['geral','adulto'].includes(body.niche))return fail('Seleção inválida.');
   const lesson=typeof body.lesson==='string'?body.lesson.trim():'';
   if(lesson.length>800||(body.op==='approved'&&lesson.length<12))return fail('Escreva um ensinamento de 12 a 800 caracteres para aprovar.');
   rows[i]={...rows[i],lesson,network:body.network,niche:body.niche,state:body.op,updated:new Date().toISOString(),editor:user.id};
 }
 const next={version:current.version+1,rows};
 if(Buffer.byteLength(JSON.stringify(next))>250000)return fail('Biblioteca cheia.');
 return res.json(await storage(next));
}
module.exports={admin,metadata,youtube,seeds,lessons,async context(network,adult){return lessons((await storage()).rows,network,adult)}};
