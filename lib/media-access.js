'use strict';
const {createHmac,timingSafeEqual}=require('node:crypto');

// Issue only for URLs received from the upstream job, never from client input.
function signMedia(user,kind,url,expires) {
  const key=process.env.GHOSTLENS_SESSION_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY;
  return createHmac('sha256',key).update(JSON.stringify(['media-v1',user.id,kind,url,expires])).digest();
}
function issue(user,kind,url) {
  if (typeof url!=='string'||!url) return undefined;
  const expires=Date.now()+3600000;
  return expires+'.'+signMedia(user,kind,url,expires).toString('base64url');
}
function valid(user,kind,url,ticket) {
  if(typeof ticket!=='string'||!/^\d{13}\.[a-zA-Z0-9_-]{43}$/.test(ticket))return false;
  const [expires,signature]=ticket.split('.');
  return Number(expires)>Date.now() && timingSafeEqual(Buffer.from(signature,'base64url'),signMedia(user,kind,url,Number(expires)));
}
function jobResponse(user,result){
  const data=result?.data||result;
  return {data,poll_ticket:issue(user,'poll',data?.urls?.get||data?.urls?.result||data?.poll_url)};
}
module.exports={issue,valid,jobResponse};
