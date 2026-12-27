// Isolated QA Chrome, no customer profile, screenshots or Android input.
const {spawn}=require('node:child_process'),fs=require('node:fs');
const url=fs.readFileSync(process.argv[2],'utf8').trim();
if(!/^http:\/\/127\.0\.0\.1:48186\/[\w-]+$/.test(url))throw Error('QA only');
const chrome=spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',[
 '--headless=new','--no-first-run','--no-default-browser-check','--disable-background-timer-throttling',
 '--user-data-dir='+fs.mkdtempSync('/private/tmp/ghost-rtc-'),'--remote-debugging-pipe','about:blank'
],{stdio:['ignore','ignore','ignore','pipe','pipe']});
let seq=0,buffer='',sessionId;
const pending=new Map();
chrome.stdio[4].setEncoding('utf8').on('data',data=>{
 buffer+=data;
 let i;
 while((i=buffer.indexOf('\0'))>=0){
  const msg=JSON.parse(buffer.slice(0,i));buffer=buffer.slice(i+1);
  if(pending.has(msg.id)){pending.get(msg.id)(msg);pending.delete(msg.id)}
 }
});
function call(method,params={}){
 return new Promise((resolve,reject)=>{
  const id=++seq,timer=setTimeout(()=>reject(Error(method)),20000);
  pending.set(id,msg=>{clearTimeout(timer);msg.error?reject(Error(method)):resolve(msg.result)});
  chrome.stdio[3].write(JSON.stringify({method,params,id,sessionId})+'\0');
 });
}
async function js(expression){
 const r=await call('Runtime.evaluate',{expression,returnByValue:true});
 if(r.exceptionDetails)throw Error('JS error');
 return r.result.value;
}
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const log=(...args)=>console.log(new Date().toISOString(),...args);
(async()=>{
 const {targetId}=await call('Target.createTarget',{url:'about:blank'});
 sessionId=(await call('Target.attachToTarget',{targetId,flatten:true})).sessionId;
 await call('Network.enable');
 await call('Page.navigate',{url});
 await delay(4000);
 const began=Date.now();
 let events=[20,90,1800,3600,5400,7080],origin;
 while(Date.now()-began<7200000){
  const t=(Date.now()-began)/1000;
  const stat=await js(`typeof current==='undefined'?null:[performance.timeOrigin,current?.ready||false,infoBox.textContent,statusBox.textContent,Math.round(performance.now()-(current?.ack||0)),current?.rtt??null]`);
  if(stat){
   origin??=stat[0];if(origin!==stat[0])throw Error('Page reloaded');
   log('sample',JSON.stringify(stat));
  }else log('No viewer');
  if(t>events[0]&&stat?.[1]){
   const n=events.shift();
   if(n===90||n===3600||n===7080){log('drop capture');await js('dropBtn.click()')}
   else{
    log('offline');
    for(const offline of [true,false]){
     await call('Network.emulateNetworkConditions',{offline,latency:0,downloadThroughput:-1,uploadThroughput:-1});
     if(offline)await delay(15000);else log('online');
    }
   }
  }
  await delay(t<160||!stat?.[1]?2000:10000);
 }
 log('end',events);
})().catch(e=>{log('failure',e.message);process.exitCode=1}).finally(()=>chrome.kill());
