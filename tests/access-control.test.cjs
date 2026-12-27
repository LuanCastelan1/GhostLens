'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const customer='11111111-1111-4111-8111-111111111111';
const owner='22222222-2222-4222-8222-222222222222';
const device='33333333-3333-4333-8333-333333333333';
Object.assign(process.env,{
  GHOSTLENS_OWNER_USER_ID:owner, SUPABASE_URL:'https://auth.invalid',
  SUPABASE_SERVICE_ROLE_KEY:'mock-only', GHOSTPHONE_VIEWER_ORIGIN:'https://gateway.invalid', GHOSTPHONE_VIEWER_SECRET:'test'.repeat(10),
  GHOST_ORCHESTRATOR_TOKEN:'mock'.repeat(10), GHOSTLENS_SESSION_SECRET:'mock-only',
  GHOSTLENS_BLOCKED_OWNER_SESSION_ID:'expired-test'
});
const creator=require('../lib/creator');
let queries=0;
creator.queryCreatorTask=async()=>{ queries++;return {status:200,payload:{status:'processing'}}; };
const proxy=require('../api/orchestrator_proxy');
const handler=require('../api/wavespeed_proxy');
const access=require('../lib/media-access');
let current,forwarded,paid;
test.beforeEach(t=>{
  current={id:customer,email:'customer@example.invalid',email_confirmed_at:'2026-01-01',app_metadata:{},user_metadata:{role:'admin'}};
  forwarded=[];queries=0;paid=true;
  const json=x=>Response.json(x);
  t.mock.method(global,'fetch',async(input,options)=>{
    const url=new URL(input);
    assert.ok(url.hostname.endsWith('.invalid'));
    if(url.hostname==='gateway.invalid'){
      assert.equal(options.redirect,'error');
      assert.equal(url.pathname,'/gallery');
      const mac=require('node:crypto').createHmac('sha256',process.env.GHOSTPHONE_VIEWER_SECRET).update('gallery-v1.').update(options.body).digest('hex');
      assert.equal(options.headers['X-Gallery-Signature'],mac);
      assert.equal(JSON.parse(options.body).sub,current.id);
      forwarded.push([url.pathname,url.search,options.body]);return json({code:0});
    }
    switch(url.pathname){
      case '/auth/v1/user': return json(current);
      case '/rest/v1/ghostphone_cloud_personas':
        assert.equal(url.searchParams.get('user_id'),'eq.'+current.id);
        return json([{id:device,name:'Lab',node_id:'test'}]);
      case '/rest/v1/ghost_generations':
        assert.equal(url.searchParams.get('user_id'),'eq.'+current.id);
        return json(url.searchParams.get('task_id')==='eq.own'?[{task_id:'own'}]:[]);
      case '/rest/v1/ghost_licenses':return json(paid?[{}]:[]);
      case '/rest/v1/ghost_wallets':
      case '/rest/v1/ghostphone_eros_redemptions':return json([]);
      case '/rest/v1/rpc/check_rate_limit':return json({allowed:true});
      default:throw new Error('Unexpected mock path '+url.pathname);
    }
  });
});
async function invoke(fn,body,level='aal1',method='POST',query={}){
  const headers=level?{authorization:'Bearer local.'+Buffer.from(JSON.stringify({aal:level,session_id:'local'})).toString('base64url')+'.fixture'}:{};
  const result={};
  await fn({method,headers,query,body},{setHeader(){},status(code){result.code=code;return this},json(data){result.data=data},end(){}});
  return result;
}
test('Anonymous and paying customers cannot open administration',async()=>{
  for(const action of ['admin_workspace_access','admin_customer_list','admin_personas_list','admin_finance_report','admin_crm_list','admin_academy','admin_ghostphone_capacity','template_admin_list','creator_usage','persona_set_lora','persona_lora_upload_url','admin_provider_operations','voice_delete','ghostagent_weekly_usage']){
    assert.equal((await invoke(handler,{action},null)).code,401,action);
    assert.equal((await invoke(handler,{action},'aal2')).code,403,action);
  }
});
test('Owner navigation remains available, privileged operations require MFA',async()=>{
  current.id=owner;
  assert.equal((await invoke(handler,{action:'admin_workspace_access'})).code,200);
  for(const action of ['admin_personas_list','persona_set_lora','admin_customer_list','admin_finance_report','creator_usage']){
    assert.equal((await invoke(handler,{action})).data.error,'mfa_required',action);
  }
});
test('Generation ownership regardless of credits and administrative role',async()=>{
  for(const id of [customer,owner]){
    current.id=id;
    for(paid of [true,false]){
      assert.equal((await invoke(handler,{action:'creator_status',task_id:'other'})).code,404);
      assert.equal((await invoke(handler,{action:'creator_status',task_id:'own'})).code,200);
    }
  }
  assert.equal(queries,4);
});
test('A media ticket is bound to account, purpose and resource',()=>{
  const url='https://media.invalid/file';
  const ticket=access.jobResponse(current,{data:{urls:{get:url}}}).poll_ticket;
  assert.ok(access.valid(current,'poll',url,ticket));
  assert.ok(!access.valid({id:owner},'poll',url,ticket));
  assert.ok(!access.valid(current,'audio',url,ticket));
  assert.ok(!access.valid(current,'poll',url+'2',ticket));
  assert.ok(!access.valid(current,'poll',url,undefined));
});
test('Phone requests use only authenticated assigned devices and fixed operations',async()=>{
  const body={endpoint:'/api/phone/upload_media',persona_id:device,filename:'photo.jpg',file_base64:'test'};
  assert.equal((await invoke(proxy,body,null)).code,401);
  assert.equal((await invoke(proxy,{...body,persona_id:owner})).code,403);
  assert.equal((await invoke(proxy,{...body,endpoint:'/not-configured'})).code,403);
  assert.equal((await invoke(proxy,{...body,endpoint:'/api/persona/set_role'})).code,403);
  assert.equal(forwarded.length,0);
  assert.equal((await invoke(proxy,body)).code,200);
  assert.equal(forwarded.length,1);
  const list=await invoke(proxy,{},'aal1','GET',{path:'/api/persona/list'});
  assert.deepEqual(list.data.personas,[{id:device,name:'Lab'}]);
  const saved=process.env.GHOSTPHONE_VIEWER_ORIGIN;
  try{
    process.env.GHOSTPHONE_VIEWER_ORIGIN='http://gateway.invalid';
    assert.equal((await invoke(proxy,body)).code,502);
    assert.equal(forwarded.length,1);
  }finally{process.env.GHOSTPHONE_VIEWER_ORIGIN=saved}
});
test('No local administrator login or direct cloud HTTP fallback',()=>{
  const html=fs.readFileSync(require.resolve('../public/studio.html'),'utf8');
  assert.equal(/admin_check|loginLocalAdminWithToken|admin_local|http:\/\/204\.168\.235\.202/.test(html),false);
});
