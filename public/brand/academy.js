(()=>{
  const panel=document.getElementById('adminTabAcademy');
  panel.innerHTML=`<div class="pilot"><header><h2>GhostAgent Academy</h2><p>Base de conhecimento do GHOST, só para administradores. Adicione links por nicho, confira a fonte e escreva uma orientação por link. Apenas orientações aprovadas orientam o GHOST, no nicho e na rede da persona. O cliente nunca vê esta biblioteca.</p></header>
  <form class="pilot-panel"><label>Link do vídeo ou referência<input type="url" required placeholder="https://www.youtube.com/watch?v=… ou outro link público"></label><label>Título (opcional no YouTube)<input name="title" maxlength="220" placeholder="O que o GHOST aprende aqui"></label><label>Nicho<select name="niche"><option value="geral">Geral</option><option value="hot">Hot · personas adultas</option><option value="aquecimento">Aquecimento Instagram e TikTok</option><option value="moda">Moda</option><option value="vendas">Vendas e afiliados</option><option value="lojas">Propaganda para lojas</option></select></label><label>Rede<select name="network"><option value="ambos">Ambas</option><option value="instagram">Instagram</option><option value="tiktok">TikTok</option></select></label><div class="pilot-actions"><button class="pilot-primary">Adicionar à revisão</button><button type="button" data-refresh>Atualizar</button></div>
  <small>Link do YouTube importa título e canal; outro link público entra com o título que você escrever e nunca é buscado pelo servidor. Sem transcrição automática: a lição é o que você aprovar. Tudo entra em revisão.</small></form>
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
      a.style.color='#eff4ea';a.href=row.url||('https://www.youtube.com/watch?v='+encodeURIComponent(row.id));a.target='_blank';a.rel='noopener noreferrer';
      const network=select(add(card,'label','Rede'),{ambos:'Ambas',instagram:'Instagram',tiktok:'TikTok'},row.network);
      const niche=select(add(card,'label','Nicho'),{geral:'Geral',hot:'Hot · personas adultas',aquecimento:'Aquecimento Instagram e TikTok',moda:'Moda',vendas:'Vendas e afiliados',lojas:'Propaganda para lojas'},row.niche==='adulto'?'hot':row.niche);
      const note=add(add(card,'label','Ensinamento'),'textarea','');note.rows=5;note.maxLength=800;note.value=row.lesson;
      const actions=add(card,'div','','pilot-actions');
      for(const [op,title] of Object.entries({pending:'Salvar em revisão',approved:'Aprovar',rejected:'Rejeitar'})){
        add(actions,'button',title,op==='approved'?'pilot-primary':'').onclick=()=>call(op,{id:row.id,network:network.value,niche:niche.value,lesson:note.value});
      }
      add(actions,'button','Excluir link').onclick=()=>{if(confirm('Excluir este link da base?'))call('delete',{id:row.id});};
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
      status.textContent=out.rows.length+' links · '+out.rows.filter(x=>x.state==='approved').length+' aprovados · '+out.rows.filter(x=>x.state==='pending').length+' em revisão';
    }catch(e){status.textContent=e.message;}
    finally{busy=false;grid.inert=form.inert=false;}
  }
  window.loadAcademy=()=>call('list');
  form.onsubmit=e=>{e.preventDefault();const f=new FormData(form);call('add',{url:form.querySelector('input[type=url]').value,title:f.get('title'),niche:f.get('niche'),network:f.get('network')})};
  panel.querySelector('[data-refresh]').onclick=window.loadAcademy;
})();
