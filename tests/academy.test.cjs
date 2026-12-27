const assert=require('node:assert/strict');
const {admin,lessons,seeds,youtube}=require('../lib/ghostagent-academy');
const test=require('node:test');
test('aprovação, filtros e retirada sem acesso externo',async()=>{
 let saved=null;
 const fetchBefore=global.fetch;
 global.fetch=async(url,o)=>{
   if(url.startsWith('https://www.youtube.com/oembed'))return Response.json({author_name:'Canal',title:'Exemplo'});
   if(o.body)saved=JSON.parse(o.body);
   return saved?Response.json(saved):Response.json({statusCode:404},{status:404});
 };
 try{
 const res={setHeader(){},status(n){this.n=n;return this},json(x){return x}};
 const run=(op,data)=>admin({op,version:saved?.version||0,...data},res,{id:'qa'});
 const initial=await run('list');assert.equal(initial.rows.length,8);
 for (const {id} of seeds)assert.equal(youtube('https://youtu.be/'+id+'?t=2'),id);
 assert.throws(()=>youtube('https://youtube.com.example.com/watch?v=7lbp6ZWr_00'));
 const added=await run('add',{url:'https://youtube.com/shorts/abcdefghijk'});
 assert.equal(added.rows.length,9);
 const entry={...added.rows[0],network:'instagram',niche:'adulto',lesson:'Proteger a privacidade da persona.'};
 const a=await run('approved',entry);
 assert.deepEqual(lessons(a.rows,'instagram',true),[entry.lesson]);
 assert.deepEqual(lessons(a.rows,'instagram',false),[]);
 assert.deepEqual(lessons(a.rows,'tiktok',true),[]);
 const b=await run('rejected',entry);
 assert.deepEqual(lessons(b.rows,'instagram',true),[]);
 }finally{global.fetch=fetchBefore}
});
