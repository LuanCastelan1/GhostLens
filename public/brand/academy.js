(()=>{
  const panel=document.getElementById('adminTabAcademy');
  panel.innerHTML=`<div class="pilot"><header><h2>GhostAgent Academy</h2><p>Confira a fonte e escreva uma orientação por vídeo. Apenas orientações aprovadas serão usadas em novos planos e conversas.</p></header>
  <form class="pilot-panel"><label>Link público do YouTube<input type="url" required placeholder="https://www.youtube.com/watch?v=…"></label><div class="pilot-actions"><button class="pilot-primary">Adicionar à revisão</button><button type="button" data-refresh>Atualizar</button></div>
  <small>O link importa o título e o canal. As sugestões iniciais são hipóteses editoriais, sem transcrição automática. Revise antes de aprovar.</small></form>
  <p role="status"></p><div class="pilot-fields"></div></div>`;
  const grid=panel.querySelector('.pilot-fields'),form=panel.querySelector('form'),status=panel.querySelector('[role=status]');
  let version=0,busy=false;
  const add=(p,tag,label,cls='')=>{const n=document.createElement(tag);n.className=cls;n.textContent=label;p.append(n);return n};
  function select(parent,values,value){
    const n=add(parent,'select','');
    for(const [k,v] of Object.entries(values)) n.add(new Option(v,k));
    n.value=value;return n;
  }
  function draw(rows){
    grid.replaceChildren();
    for(const row of rows){
      const card=add(grid,'article','','pilot-panel');
      const state=add(card,'small',({pending:'Em revisão',approved:'Aprovado',rejected:'Rejeitado'})[row.state]);
      state.style.color=row.state==='approved'?'#bef264':'#b4bdcb';
      const a=add(card,'a',row.title);
      a.style.color='#eff4ea';a.href='https://www.youtube.com/watch?v='+encodeURIComponent(row.id);a.target='_blank';a.rel='noopener noreferrer';
      const network=select(add(card,'label','Rede'),{ambos:'Ambas',instagram:'Instagram',tiktok:'TikTok'},row.network);
      const niche=select(add(card,'label','Público'),{geral:'Geral',adulto:'Hot · personas adultas'},row.niche);
      const note=add(add(card,'label','Ensinamento'),'textarea','');note.rows=5;note.maxLength=800;note.value=row.lesson;
      const actions=add(card,'div','','pilot-actions');
      for(const [op,title] of Object.entries({pending:'Salvar em revisão',approved:'Aprovar',rejected:'Rejeitar'})){
        add(actions,'button',title,op==='approved'?'pilot-primary':'').onclick=()=>call(op,{id:row.id,network:network.value,niche:niche.value,lesson:note.value});
      }
    }
  }
  async function call(op,data={}){
    if(busy)return;
    busy=true;status.textContent='Sincronizando…';grid.inert=form.inert=true;
    try{
      const token=await getSupabaseAccessToken();
      if(!token)throw Error('Entre novamente.');
      const r=await fetch('/api/wavespeed_proxy',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({action:'admin_academy',op,version,...data})});
      const out=await r.json();
      if(!r.ok)throw Error(out.message||'Falha ao acessar a biblioteca.');
      version=out.version;draw(out.rows);
      if(op==='add')form.reset();
      status.textContent=out.rows.length+' vídeos · '+out.rows.filter(x=>x.state==='approved').length+' aprovados';
    }catch(e){status.textContent=e.message;}
    finally{busy=false;grid.inert=form.inert=false;}
  }
  window.loadAcademy=()=>call('list');
  form.onsubmit=e=>{e.preventDefault();call('add',{url:form.querySelector('input').value})};
  panel.querySelector('[data-refresh]').onclick=window.loadAcademy;
})();
