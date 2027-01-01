// Offline. Pass a staged directory to check the exact candidate using this trusted runner.
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const root=path.resolve(process.argv[2]||path.join(__dirname,'..'));
const problems=[];
function check(file,required=[],forbidden=[]){
  const full=path.join(root,file);
  if(!fs.existsSync(full)){problems.push('Ausente '+file);return}
  const data=fs.readFileSync(full,'utf8');
  if(required.some(s=>!data.includes(s)))problems.push('Proteção ou recurso ausente em '+file);
  if(forbidden.some(s=>s.test(data)))problems.push('Padrão proibido em '+file);
}
check('public/studio.html',['admin_workspace_access','galleryTransfer.upload','/brand/ghostagent.js'],[/admin_check|admin_local|loginLocalAdminWithToken|http:\/\/204\.168\.235\.202/]);
check('public/editor/editor.js',['galleryTransfer.upload','audio_ticket','poll_ticket'],[/http:\/\/204\.168\.235\.202/]);
check('public/brand/gallery-transfer.js',['file_base64','transfer']);
check('api/orchestrator_proxy.js',['/auth/v1/user','ghostphone_cloud_personas?user_id=eq.','X-Gallery-Signature','persona_denied']);
check('api/wavespeed_proxy.js',['admin_workspace_access','mediaAccess.valid','mfa_required','task_not_found']);
check('lib/media-access.js',['timingSafeEqual']);
check('lib/ghostagent-memory.js',['persona.id','user.id']);
check('cloud/ghostphone-hd-gateway.py',['gallery_request','assemble_gallery_part']);
const publicDir=path.join(root,'public');
if(fs.existsSync(publicDir))for(const rel of fs.readdirSync(publicDir,{recursive:true})){
 const f=path.join(publicDir,rel),meta=fs.lstatSync(f);
 if(meta.isSymbolicLink()||/(^|\/)(\.env(\.|$)|RUNNINGHUB_WORKFLOWS.*\.json$)|\.(pem|key|sql)$/i.test(rel)){
   problems.push('Arquivo impróprio na pasta pública '+rel);continue;
 }
 if(meta.isFile()&&/\.(html?|js|mjs|css|json|txt|map)$/i.test(rel))
   check('public/'+rel,[],[/sb_secret_[\w-]{18,}|(?:sk|rk)_(?:live|test)_[\w]{18,}|sk-(?:proj-|or-v1-|numes-v1-)?[\w-]{25,}|-----BEGIN (?:RSA |OPENSSH |EC )?PRIVATE KEY-----|whsec_[\w]{20,}/]);
}
if(problems.length){console.error(problems.join('\n'));process.exit(1)}
const run=(exe,args)=>{
 const result=spawnSync(exe,args,{cwd:root,stdio:'inherit',env:{PATH:process.env.PATH,LANG:'C.UTF-8',TZ:'UTC'}});
 if(result.status!==0)process.exit(1);
};
for(const f of ['api/wavespeed_proxy.js','api/orchestrator_proxy.js','public/editor/editor.js','public/brand/gallery-transfer.js','public/brand/ghostagent.js'])run(process.execPath,['--check',f]);
run(process.execPath,['--test','tests/access-control.test.cjs','tests/academy.test.cjs','tests/ghosttunnel_flow.test.cjs']);
for(const f of ['managed_gallery_test.py','ghostagent_preview_test.py','ghosttunnel_security_test.py']){
 if(!fs.existsSync(path.join(root,'tests',f)))throw Error('Teste ausente '+f);
 run('python3',['-B','-m','unittest','discover','-s','tests','-p',f]);
}
