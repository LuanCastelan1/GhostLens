'use strict';
const {supabaseRest}=require('./ghostlens-backend');
const {boards,route}=require('../public/brand/crm-boards');
const table='ghostlens_support_tickets';
module.exports=async function crm(body,res,user){
  res.setHeader('Cache-Control','private, no-store');
  if(body.action==='admin_crm_list'){
    const offset=body.offset??0;
    if(!Number.isSafeInteger(offset)||offset<0)return res.status(400).json({error:'invalid_offset'});
    const rows=await supabaseRest(table+'?select=id,contact,phone,summary,board,stage,notes,revision,updated_at&order=created_at.desc,id.desc&limit=200&offset='+offset);
    return res.json({rows});
  }
  const {id,revision,stage,phone='',contact,summary,notes=''}=body;
  const invalid=()=>res.status(400).json({error:'invalid_ticket'});
  if(![phone,contact,summary,notes,id].every(x=>typeof x==='string') ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(id) ||
    !Number.isSafeInteger(revision)||revision<0||!contact.trim()||contact.length>120||
    !summary.trim()||summary.length>500||notes.length>3000||(phone&&!/^[1-9]\d{7,14}$/.test(phone)))return invalid();
  const board=body.board==='auto'?route(summary):body.board;
  if(typeof board!=='string'||!Object.hasOwn(boards,board)||!Number.isInteger(stage)||stage<0||stage>=boards[board].length-1)return invalid();
  const entry={contact:contact.trim(),phone,board,stage,notes,summary:summary.trim(),revision:revision+1,editor:user.id,updated_at:new Date().toISOString()};
  const rows=await supabaseRest(revision?table+'?id=eq.'+id+'&revision=eq.'+revision:table+'?on_conflict=id',{
    method:revision?'PATCH':'POST',headers:{Prefer:revision?'return=representation':'resolution=ignore-duplicates,return=representation'},
    body:JSON.stringify(revision?entry:{...entry,id})
  });
  if(!rows.length)return res.status(409).json({error:'conflict'});
  return res.json({row:rows[0]});
};
