(()=>{
  const root=document.querySelector('#adminTabCRM');
  if(!root)return;
  const {boards,route}=window.ghostCRM;
  const q=s=>root.querySelector(s);
  const dlg=q('dialog'),form=q('form'),f=form.elements,status=q('[role=status]'),search=q('input[type=search]');
  let rows=[],active='questions',editing,busy=false;
  function el(tag,text){
    const node=document.createElement(tag);
    node.textContent=text;
    return node;
  }
  async function call(kind,data){
    const token=await getSupabaseAccessToken();
    if(!token)throw Error('Entre novamente.');
    const r=await fetch('/api/wavespeed_proxy',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({...data,action:'admin_crm_'+kind})});
    const out=await r.json();
    if(!r.ok)throw Error(({mfa_required:'Valide o autenticador em Operações de API.',conflict:'O cartão mudou. Atualize antes de editar.',invalid_ticket:'Confira os campos e o telefone com DDI.'})[out.error]||'Não foi possível concluir. Atualize o quadro.');
    return out;
  }
  function render(){
    const nav=q('[data-queues]'),area=q('[data-board]');
    nav.replaceChildren();area.replaceChildren();
    const term=search.value.trim().toLowerCase();
    const hits=rows.filter(t=>[t.contact,t.summary,t.phone].join(' ').toLowerCase().includes(term));
    for(const [key,[name]] of Object.entries(boards)){
      const btn=el('button',name+' · '+hits.filter(t=>t.board===key).length);
      btn.setAttribute('aria-pressed',String(active===key));
      btn.onclick=()=>{active=key;render()};
      nav.append(btn);
    }
    boards[active].slice(1).forEach((title,i)=>{
      const col=el('div',''),items=hits.filter(t=>t.board===active&&t.stage===i).sort((a,b)=>b.updated_at.localeCompare(a.updated_at));
      col.append(el('strong',title+' · '+items.length));
      col.ondragover=e=>e.preventDefault();
      col.ondrop=e=>{
        e.preventDefault();
        const t=rows.find(t=>t.id===e.dataTransfer.getData('application/x-ghost-ticket'));
        if(t&&t.board===active&&i!==t.stage)save({...t,stage:i});
      };
      for(const t of items){
        const card=el('article',''),btn=el('button',t.contact);
        card.draggable=true;
        card.ondragstart=e=>e.dataTransfer.setData('application/x-ghost-ticket',t.id);
        btn.onclick=()=>edit(t);
        btn.title='Editar atendimento';
        btn.append(el('span',t.summary),el('small',new Date(t.updated_at).toLocaleString('pt-BR')));
        card.append(btn);
        if(t.phone){
          const link=el('a','Abrir WhatsApp ↗');
          link.href='https://wa.me/'+t.phone;
          link.target='_blank';link.rel='noopener noreferrer';card.append(link);
        }
        col.append(card);
      }
      if(!items.length)col.append(el('p','Sem atendimentos'));
      area.append(col);
    });
  }
  function stages(){
    const key=f.board.value==='auto'?route(f.summary.value):f.board.value;
    f.board.options[0].text='Automático · '+boards[key][0];
    if(f.stage.dataset.key===key)return;
    f.stage.dataset.key=key;
    f.stage.replaceChildren(...boards[key].slice(1).map((name,i)=>new Option(name,i)));
  }
  f.board.add(new Option('Automático','auto'));
  for(const [key,[name]] of Object.entries(boards))f.board.add(new Option(name,key));
  f.board.onchange=f.summary.oninput=stages;
  function edit(t){
    editing=t||{id:crypto.randomUUID(),revision:0};
    form.reset();
    for(const k of ['contact','phone','notes','summary','board'])f[k].value=t?.[k]??(k==='board'?'auto':'');
    stages();f.stage.value=t?.stage??0;
    q('[role=alert]').textContent='';
    dlg.showModal();
  }
  async function save(t){
    if(busy)return;
    busy=true;
    try{
      const {row}=await call('save',t);
      rows=[row,...rows.filter(x=>x.id!==row.id)];
      if(dlg.open)dlg.close();
      active=row.board;search.value='';
      render();status.textContent='Salvo em '+boards[active][0]+' · '+boards[active][1+row.stage];
    }catch(e){(dlg.open?q('[role=alert]'):status).textContent=e.message}
    finally{busy=false}
  }
  form.onsubmit=e=>{
    e.preventDefault();
    const values=Object.fromEntries(new FormData(form));
    if(values.phone&&!/^\+?[\d ()-]+$/.test(values.phone)){q('[role=alert]').textContent='Confira o telefone.';return}
    save({...editing,...values,phone:values.phone.replace(/\D/g,''),stage:Number(values.stage)});
  };
  search.oninput=render;
  q('[data-close]').onclick=()=>dlg.close();
  q('[data-new]').onclick=()=>{if(!busy)edit()};
  window.loadAdminCRM=q('[data-refresh]').onclick=async()=>{
    if(busy)return;
    busy=true;status.textContent='Carregando…';
    rows=[];render();
    try{
      for(;;){
        const data=await call('list',{offset:rows.length});
        rows.push(...data.rows);
        if(data.rows.length<200)break;
      }
      status.textContent='Arraste um cartão para mudar a etapa ou clique para editar.';
      render();
    }catch(e){rows=[];status.textContent=e.message}
    finally{busy=false}
  };
})();
