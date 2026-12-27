(() => {
  'use strict';

  const days = ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado', 'Domingo'];
  const stages = { planned: 'Planejado', producing: 'Em produção', ready: 'Pronto para publicar', published: 'Publicado' };

  function currentMonday() {
    const date = new Date();
    date.setDate(date.getDate() - (date.getDay() + 6) % 7);
    return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(value => String(value).padStart(2, '0')).join('-');
  }

  window.renderGhostAgentPilot = async (grid, { userId, admin, supabase, getToken, loadPersonas, openCreator, openPhone, resumeViewer, compressIdentityPhoto }) => {
    grid.style.display = 'block';
    grid.innerHTML = `<section class="pilot">
      <header class="ga-cover"><div class="ga-face"><img hidden alt="" referrerpolicy="no-referrer"><span>✦</span></div>
        <div><small>GHOSTAGENT   /   PILOT</small><h2 data-persona-name>Meu estúdio</h2><p>Planeje a semana e aprove cada dia antes de produzir.</p></div></header>
      <form class="pilot-panel">
        <h3>◈ &nbsp; Perfil e semana</h3>
        <div class="pilot-fields">
          <label>Persona<select name="persona_key" required><option value="">Carregando…</option></select></label>
          <label>Rede<select name="platform"><option value="instagram">Instagram</option><option value="tiktok">TikTok</option></select></label>
          <label>Perfil @<input name="profile_handle" maxlength="31" placeholder="@seuperfil" required pattern="@?[a-zA-Z0-9_.]{1,30}"></label>
          <label>Semana de<input type="date" name="week_of" required></label>
        </div>
        <div class="pilot-actions"><button type="button" data-load>Abrir plano salvo</button></div>
        <details class="ga-fold"><summary>◷ &nbsp; Agenda da persona</summary>
          <div class="pilot-fields"><label>Compromisso<input maxlength="120" data-event></label><label>Horário local<input type="datetime-local" data-time></label></div>
          <button type="button" data-schedule>Salvar na agenda</button><div data-agenda></div></details>
        <section data-chat>
          <h3>✦ &nbsp; Converse com o GhostAgent</h3>
          <small>Conversa por persona e rede salva na nuvem. Últimas 40 mensagens. Cada mensagem usa IA. A mídia tem um teto semanal separado em Produção automática.</small>
          <div role="log"></div>
          <textarea rows="3" maxlength="1500" aria-label="Mensagem ao GhostAgent" placeholder="O que vamos criar esta semana? Peça ideias ou ajuste o rascunho."></textarea>
          <div class="pilot-actions">
            <button type="button" data-send>Conversar</button>
            <button type="button" class="pilot-primary" data-plan>Montar ou revisar semana</button>
            <button type="button" data-clear>Limpar memória</button>
          </div>
          <div data-decision hidden>
            <h3>Calendário da semana</h3>
            <div data-review></div>
            <div class="pilot-actions"><button type="button" data-approve>Revisar orçamento e aprovar</button><button type="button" data-discard>Descartar</button></div>
          </div>
        </section>
        <p role="status" data-status></p>
        <section class="ga-targets"><h3>▦ &nbsp; Tarefas da semana <output data-total></output></h3>
          <input type="hidden" name="count" value="3">
          <div class="ga-grid">${[['reels','▶ Reels',1],['stories','◷ Stories',1],['posts','▣ Posts',1],['carousels','▤ Carrosséis',0],['likes','♡ Curtidas',0],['interest','☆ Tenho interesse',0]].map(([key,label,n],i)=>`<label>${label}<input name="${key}" type="number" min="0" max="${i<4?7:999}" value="${n}"></label>`).join('')}</div>
          <small>Até 7 dias. Stories usam foto e carrosséis estimam só a capa. As duas últimas metas são manuais.</small>
        </section>
        <details class="ga-fold"><summary>◎ &nbsp; Identidade, voz e modelos do Creator</summary>
        <label class="pilot-check"><input type="checkbox" name="adult_editorial"> Persona adulta · usar orientações de privacidade e posicionamento da Academy</label>
        <div class="pilot-fields">
          <label class="pilot-wide">Descrição da musa e proposta do perfil<textarea name="positioning" rows="5" maxlength="1600" required placeholder="Quem é essa musa? Descreva personalidade, nicho, estilo e o que faz sentido publicar neste perfil."></textarea></label>
          <label>Objetivo da semana<input name="goal" maxlength="600" required placeholder="Apresentar três looks de verão"></label>
          <label>Público<input name="audience" maxlength="600"></label>
          <label>Voz da persona<select name="voice_id"><option value="">Escolher mais tarde</option></select></label>
          <label>Direção da fala<input name="voice" maxlength="600" placeholder="Espontânea, carinhosa ou direta"></label>
          <label>Limites editoriais<input name="boundaries" maxlength="600"></label>
          <label class="pilot-wide">Tom dos comentários (opcional)<textarea name="reply_style" rows="3" maxlength="600" placeholder="O nicho, a descrição da persona e o público são a base. Use este campo só para ajustar o tom, os emojis ou os limites."></textarea></label>
          
          <label class="pilot-check"><input type="checkbox" name="warmup"> Planejar rotina inicial da conta</label>
          <label>Dia da rotina no início da semana<input type="number" name="warmup_day" min="1" max="365" value="1"></label>
          <label>Modelo para fotos<select name="image_model"><option value="eros_image_krea2">EROS-IMAGE 2K</option><option value="kie_nano_banana_3">Nano Banana 3</option><option value="kie_seedream_55">Seedream 5.5</option><option value="kie_seedream_50_lite">Seedream 5.0 Lite</option><option value="kie_grok_image_20">Grok Image</option><option value="kie_gpt_image_26">GPT Image</option></select></label>
          <label>Modelo para vídeos<select name="video_model"><option value="ghost_video_premium">EROS FILM PREMIUM</option></select></label>
          <label>Força do LoRA da persona<input type="number" name="lora_weight" min="0.5" max="2" step="0.05" placeholder="Padrão do modelo"></label>
          <label>Fotos de identidade para modelos externos<input type="file" name="identity_refs" accept="image/jpeg,image/png,image/webp" multiple></label>
          <div class="pilot-wide pilot-actions"><button type="button" data-save-identity>Salvar fotos da persona</button><button type="button" data-clear-identity>Remover fotos salvas</button></div>
          <p class="pilot-wide" role="status" data-identity-status></p>
          <p class="pilot-wide">Até duas fotos privadas por persona, disponíveis também após sair e entrar. Com a rotina ativa, a publicação fica para sua aprovação.</p>
        </div></details>
        <div class="pilot-actions"><button class="pilot-primary" type="submit">Prévia do plano semanal</button><button type="button" data-save-settings>Salvar preferências no plano</button><button type="button" data-phone>Abrir GhostPhone</button></div>
        ${admin ? '<div><button type="button" data-usage-button>Ver consumo semanal</button><p class="pilot-usage" role="status" data-usage></p></div>' : ''}
      </form>
      <form class="pilot-panel" data-production>
        <h3>⚙ &nbsp; Produção e orçamento</h3>
        <fieldset disabled>
          <label class="pilot-check"><input type="checkbox" name="enabled"> Preparar os próximos planos na fila</label>
          <div class="pilot-fields">
            <label>Teto semanal da persona (créditos de mídia)<input type="number" name="budget" min="1" max="1000000" placeholder="Ex. 500" required></label>
            <label class="pilot-check"><input type="checkbox" name="fps"> Interpolar para 60 fps</label>
          </div>
          <p>Exportação vertical em 1080p. As tarefas aguardam a conexão com o motor de produção.</p>
          <div class="pilot-actions"><button type="submit">Salvar configuração</button><button type="button" data-queue hidden>Enfileirar este plano</button><button type="button" data-refresh-queue hidden>Atualizar fila</button></div>
        </fieldset>
        <p role="status" data-production-status></p><div data-preview-list class="pilot-actions"></div>
      </form>
      <div data-tasks class="pilot-tasks"></div>
    </section>`;

    const root = grid.firstElementChild;
    const form = root.querySelector('form');
    const inputs = form.elements;
    const status = root.querySelector('[data-status]');
    const taskList = root.querySelector('[data-tasks]');
    const submit = form.querySelector('[type="submit"]');
    const loadPlan = form.querySelector('[data-load]');
    const production = root.querySelector('[data-production]');
    const productionFields = production.querySelector('fieldset');
    const productionStatus = production.querySelector('[data-production-status]');
    const queueButton = production.querySelector('[data-queue]');
    const refreshQueueButton = production.querySelector('[data-refresh-queue]');
    let productionEnabled = false;
    let activePlan = null;
    let busy = false;
    let savedIdentity = [];
    let identityRevision = 0;
    const identityStatus = root.querySelector('[data-identity-status]');

    async function refreshIdentity() {
      const revision = ++identityRevision;
      const key = inputs.persona_key.value;
      savedIdentity = [];
      identityStatus.textContent = '';
      if (!userId || !key || !supabase) return;
      try {
        const { data, error } = await supabase.from('ghostagent_identity_refs')
          .select('photos').match({ user_id: userId, persona_key: key }).maybeSingle();
        if (revision !== identityRevision || !root.isConnected) return;
        if (error) throw error;
        savedIdentity = data?.photos || [];
        identityStatus.textContent = savedIdentity.length
          ? `${savedIdentity.length} foto(s) salva(s) para esta persona.` : 'Nenhuma foto de identidade salva.';
      } catch {
        if (revision === identityRevision) identityStatus.textContent = 'Fotos salvas indisponíveis no momento.';
      }
    }
    inputs.week_of.value = currentMonday();
    submit.disabled = true;
    loadPlan.disabled = true;

    const readKey = () => ({
      user_id: userId,
      persona_key: inputs.persona_key.value,
      platform: inputs.platform.value,
      profile_handle: inputs.profile_handle.value.trim().replace(/^@/, '').toLowerCase(),
      week_of: inputs.week_of.value
    });
    const validKey = key => key.persona_key && /^[a-z0-9_.]{1,30}$/.test(key.profile_handle) && key.week_of;
    const strategy = () => ({
      ...Object.fromEntries(['positioning', 'goal', 'audience', 'voice', 'voice_id', 'boundaries',
        'count', 'reels','stories','posts','carousels','likes','interest','video_model','warmup_day', 'image_model', 'lora_weight', 'reply_style'].map(name => [name, inputs[name].value.trim()])),
      adult_editorial: inputs.adult_editorial.checked,
      warmup: inputs.warmup.checked
    });

    const formats = ['reels','stories','posts','carousels'];
    function targets() {
      const n = inputs.warmup.checked ? 7 : formats.reduce((sum,k)=>sum+Number(inputs[k].value),0);
      for (const k of formats) inputs[k].readOnly = inputs.warmup.checked;
      inputs.count.value = n;
      root.querySelector('[data-total]').textContent = inputs.warmup.checked ? 'Rotina de 7 dias' : n+' / 7';
    }
    for (const k of [...formats,'warmup']) inputs[k].addEventListener('input',targets);
    inputs.positioning.required = inputs.goal.required = false;
    root.querySelector('[data-schedule]').onclick = () => run('Salvando…',async()=>{
      const title=root.querySelector('[data-event]'), time=root.querySelector('[data-time]');
      if (!ready || !title.value.trim() || !time.value) throw Error('Preencha compromisso e data.');
      if ((memory.agenda?.length||0)>=40) throw Error('Agenda cheia. Remova compromissos antigos.');
      memory.agenda=[...(memory.agenda||[]),{title:title.value.trim(),at:time.value}].sort((a,b)=>a.at.localeCompare(b.at));
      await remember();
      title.value=time.value='';
      status.textContent='Salvo na agenda desta rede. Sem envio automático.';
    });
    inputs.identity_refs.addEventListener('change', () => {
      if (inputs.identity_refs.files.length <= 2) return;
      inputs.identity_refs.value = '';
      status.textContent = 'Escolha até duas fotos de identidade.';
    });

    root.querySelector('[data-save-identity]').addEventListener('click', () => run('Salvando fotos…', async () => {
      const key = inputs.persona_key.value;
      const files = Array.from(inputs.identity_refs.files);
      if (!key || files.length < 1 || files.length > 2) throw new Error('Escolha a persona e de uma a duas fotos.');
      const photos = await Promise.all(files.map(compressIdentityPhoto));
      if (photos.some(photo => photo.length > 450000)) throw new Error('Use uma foto com menos detalhes ou menor resolução.');
      const { error } = await supabase.from('ghostagent_identity_refs')
        .upsert({ user_id: userId, persona_key: key, photos }, { onConflict: 'user_id,persona_key' });
      if (error) throw new Error('Não foi possível salvar as fotos da persona.');
      inputs.identity_refs.value = '';
      await refreshIdentity();
      status.textContent = 'Fotos de identidade salvas.';
    }));

    root.querySelector('[data-clear-identity]').addEventListener('click', () => run('Removendo fotos…', async () => {
      const key = inputs.persona_key.value;
      if (!key) throw new Error('Escolha a persona.');
      const { error } = await supabase.from('ghostagent_identity_refs').delete()
        .match({ user_id: userId, persona_key: key });
      if (error) throw new Error('Não foi possível remover as fotos da persona.');
      inputs.identity_refs.value = '';
      await refreshIdentity();
      status.textContent = 'Fotos de identidade removidas.';
    }));

    async function request(action, payload) {
      const token = await getToken();
      const response = await fetch('/api/wavespeed_proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ action, ...payload })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'A solicitação não pôde ser concluída.');
      return data;
    }

    async function run(message, action) {
      if (busy) return;
      busy = true;
      root.querySelectorAll('button, input, select, textarea').forEach(control => { control.disabled = true; });
      status.textContent = message;
      try {
        if (!userId || !supabase || !await getToken()) throw new Error('Entre na sua conta para usar o Pilot.');
        await action();
      } catch (error) {
        status.textContent = error.message;
      } finally {
        busy = false;
        root.querySelectorAll('button, input, select, textarea').forEach(control => { control.disabled = false; });
      }
    }

    async function save(plan) {
      const updatedAt = new Date().toISOString();
      const { user_id, persona_key, platform, profile_handle, week_of } = plan;
      const { data, error } = await supabase.from('ghostagent_plans')
        .update({ tasks: plan.tasks, strategy: plan.strategy, updated_at: updatedAt })
        .match({ user_id, persona_key, platform, profile_handle, week_of, updated_at: plan.updated_at })
        .select('updated_at').maybeSingle();
      if (error || !data) throw new Error('Não foi possível salvar o status. Abra o plano salvo e tente novamente.');
      plan.updated_at = data.updated_at;
    }

    async function refreshProduction() {
      const persona = inputs.persona_key.value;
      productionFields.disabled = true;
      productionEnabled = false;
      queueButton.hidden = true;
      productionStatus.textContent = '';
      if (!persona || !userId || !supabase) return;
      const { data, error } = await supabase.from('ghostagent_production_settings')
        .select('enabled,weekly_media_credits,interpolate_60fps')
        .match({ user_id: userId, persona_key: persona }).maybeSingle();
      if (inputs.persona_key.value !== persona || !root.isConnected) return;
      if (error) {
        productionStatus.textContent = 'Configuração de produção indisponível.';
        return;
      }
      productionEnabled = data?.enabled === true;
      production.elements.enabled.checked = productionEnabled;
      production.elements.budget.value = data?.weekly_media_credits || '';
      production.elements.fps.checked = data?.interpolate_60fps === true;
      productionFields.disabled = false;
    }

    async function showProductionQueue() {
      const previews=production.querySelector('[data-preview-list]');
      previews.replaceChildren();
      const plan = activePlan;
      queueButton.hidden = !plan || !productionEnabled;
      refreshQueueButton.hidden = !plan;
      if (!plan) return;
      const { user_id, persona_key, platform, profile_handle, week_of } = plan;
      const { data, error } = await supabase.from('ghostagent_production_jobs')
        .select('status,task_index,gallery_filename,task')
        .match({ user_id, persona_key, platform, profile_handle, week_of });
      if (activePlan !== plan || !root.isConnected) return;
      if (error) {
        productionStatus.textContent = 'Não foi possível carregar a fila deste plano.';
        return;
      }
      for (const job of data.filter(j=>j.task?.day_approved && j.gallery_filename && ['needs_review','ready_for_manual_post'].includes(j.status))) {
        const btn=document.createElement('button');
        btn.type='button';
        btn.textContent='Ver na galeria do Cloud Phone · '+days[job.task.day];
        btn.onclick=()=>run('Localizando Android…',async()=>{
          const phones=await request('ghostphone_cloud_status',{});
          const matches=phones.personas.filter(p=>p.power==='running' && p.name===inputs.persona_key.selectedOptions[0]?.text);
          if(matches.length!==1)throw Error('Abra a Tela HD da persona correspondente antes de solicitar a prévia.');
          if(!window.confirm('Abrir '+job.gallery_filename+' na galeria de '+matches[0].name+'?')){status.textContent='Prévia cancelada.';return;}
          const phone = matches[0];
          const wait = () => new Promise(resolve=>setTimeout(resolve,1500));
          if (!phone.viewerActive) {
            status.textContent='Reconectando a Tela HD de '+phone.name+'…';
            if (!await resumeViewer(phone.id)) throw Error('Tela HD sem conexão. Confira o aviso do GhostPhone e tente novamente.');
            let connected=false;
            for (let i=0;i<15 && btn.isConnected;i++) {
              await wait();
              const current=(await request('ghostphone_cloud_status',{})).personas.find(p=>p.id===phone.id);
              if (current?.viewerActive) { connected=true; break; }
            }
            if (!connected) throw Error('A Tela HD não confirmou a sessão. Nenhuma foto foi enviada à fila.');
          }
          if (!btn.isConnected) return;
          const {data:ticket,error}=await supabase.rpc('ghostagent_request_preview',{device:phone.id,persona:persona_key,network:platform,handle:profile_handle,monday:week_of,idx:job.task_index});
          if (error || !ticket) throw Error('Prévia indisponível. Confira a aprovação da foto e a conexão da Tela HD.');
          status.textContent='Aguardando a galeria de '+phone.name+'…';
          for (let i=0;i<40 && btn.isConnected;i++) {
            await wait();
            const result=await supabase.from('ghostagent_previews').select('state').eq('id',ticket).maybeSingle();
            if (result.error) break;
            if (result.data?.state==='failed') throw Error('A galeria não conseguiu abrir o arquivo. Confira a DCIM.');
            if (result.data?.state==='opened') {
              status.textContent='Galeria aberta em '+phone.name+' · '+job.gallery_filename;
              return;
            }
          }
          status.textContent='A fila ainda não confirmou a abertura. Confira a Tela HD.';
        });
        previews.append(btn);
      }
      const labels = {
        awaiting_engine: 'aguardando produção',
        paused: 'pausadas',
        processing: 'em produção',
        needs_review: 'precisam de revisão',
        ready_for_manual_post: 'prontas para publicação manual'
      };
      const counts = new Map();
      for (const job of data) counts.set(job.status, (counts.get(job.status) || 0) + 1);
      const summary = Object.entries(labels)
        .filter(([state]) => counts.has(state))
        .map(([state, label]) => `${counts.get(state)} ${label}`);
      const unknown = data.length - Object.keys(labels).reduce((total, state) => total + (counts.get(state) || 0), 0);
      if (unknown) summary.push(`${unknown} com status desconhecido`);
      productionStatus.textContent = summary.length ? summary.join(' · ') : 'Nenhuma tarefa na fila deste plano.';
    }

    refreshQueueButton.addEventListener('click', () => run('Consultando fila…', async () => {
      await showProductionQueue();
      status.textContent = '';
    }));
    production.addEventListener('submit', event => {
      event.preventDefault();
      run('Salvando configuração…', async () => {
        const { enabled, budget, fps } = production.elements;
        if (enabled.checked && !window.confirm('Ativar a fila e retomar tarefas aprovadas até '+budget.value+' créditos por semana?')) { status.textContent = 'Configuração mantida.'; return; }
        const { error } = await supabase.from('ghostagent_production_settings').upsert({
          user_id: userId, persona_key: inputs.persona_key.value, enabled: enabled.checked,
          weekly_media_credits: Number(budget.value), interpolate_60fps: fps.checked
        });
        if (error) throw new Error('Não foi possível salvar a configuração de produção.');
        productionEnabled = enabled.checked;
        productionStatus.textContent = productionEnabled ? 'Os próximos planos serão preparados na fila.' : 'Produção automática pausada.';
        await showProductionQueue();
        status.textContent = '';
      });
    });

    queueButton.addEventListener('click', () => run('Preparando fila…', async () => {
      if (!activePlan || !productionEnabled || !await approveBudget(activePlan,true)) return;
      const { error } = await supabase.rpc('ghostagent_queue_saved_plan', {
        target_persona: activePlan.persona_key, target_platform: activePlan.platform,
        target_profile: activePlan.profile_handle, target_week: activePlan.week_of
      });
      if (error) throw new Error('Não foi possível enfileirar este plano.');
      productionStatus.textContent = 'Fila atualizada.';
      await showProductionQueue();
      status.textContent = '';
    }));

    function savedCalendar(plan) {
      const grid = document.createElement('div');
      grid.className = 'week-calendar';
      grid.style.gridColumn='1 / -1';
      days.forEach((day,i)=>{
        const card=document.createElement('article');
        const date=new Date(plan.week_of+'T12:00:00Z');
        date.setUTCDate(date.getUTCDate()+i);
        const title=document.createElement('strong');
        title.textContent=day+' · '+date.toLocaleDateString('pt-BR',{day:'2-digit',month:'2-digit',timeZone:'UTC'});
        card.append(title);
        const task=plan.tasks.find(t=>t.day===i);
        const line=document.createElement('h4');
        line.textContent=task?.title || 'Sem aprovação';
        card.append(line);
        if (task) {
          card.classList.add('approved-day');
          const info=document.createElement('small');
          info.textContent='✓ Salvo'+(task.estimated_credits!=null?' · '+(task.media_kind==='photo'?'Foto':task.media_kind==='manual'?'Manual':'Vídeo '+task.duration_seconds+' s')+' · ~'+task.estimated_credits+' cr':'');
          card.append(info);
        }
        grid.append(card);
      });
      return grid;
    }
    function renderTasks() {
      taskList.replaceChildren();
      if (activePlan) taskList.append(savedCalendar(activePlan));
      for (const task of activePlan?.tasks || []) {
        const card = document.createElement('article');
        card.className = 'pilot-panel';
        card.innerHTML = `<p data-day></p><h3></h3><p data-hook></p><details><summary>Roteiro, legenda e voz</summary><p data-script></p><p data-caption></p><p data-voice hidden></p><button type="button" data-copy-voice hidden>Copiar prompt de voz</button></details>
          <div class="pilot-actions"><button type="button" data-produce-photo>Preparar foto</button><button type="button" data-produce>Produzir vídeo</button><button type="button" data-copy>Copiar legenda</button></div>
          <div class="pilot-fields">
            <label>Publicação planejada<input type="datetime-local" data-post-at></label>
            <label>Template para preparar<input type="text" maxlength="500" placeholder="Nome ou link do template" data-template></label>
          </div>
          <div class="pilot-actions"><button type="button" data-save-post>Salvar agendamento manual</button></div>
          <label>Status manual<select>${Object.entries(stages).map(([value, label]) => `<option value="${value}">${label}</option>`).join('')}</select></label>`;
        card.querySelector('[data-day]').textContent = days[task.day];
        card.querySelector('h3').textContent = task.title;
        card.querySelector('[data-hook]').textContent = task.hook;
        card.querySelector('[data-script]').textContent = task.script;
        card.querySelector('[data-caption]').textContent = task.caption;
        const voicePrompt = task.voice_prompt?.replace(/<\/?[a-z][^>]*>/gi, '').trim();
        if (voicePrompt) {
          const voiceNote = card.querySelector('[data-voice]');
          voiceNote.hidden = false;
          const selectedVoice = inputs.voice_id.options[inputs.voice_id.selectedIndex];
          const voiceName = activePlan.strategy.voice_id && selectedVoice?.value === activePlan.strategy.voice_id ? selectedVoice.text : '';
          voiceNote.textContent = (voiceName ? voiceName + ' · ' : '') + voicePrompt;
          const copyVoice = card.querySelector('[data-copy-voice]');
          copyVoice.hidden = false;
          copyVoice.addEventListener('click', async () => {
            try {
              await navigator.clipboard.writeText(voicePrompt);
              status.textContent = 'Prompt de voz copiado.';
            } catch { status.textContent = 'Selecione o texto no card para copiar o prompt de voz.'; }
          });
        }
        const stage = card.querySelector('select');
        stage.value = task.stage || 'planned';
        stage.addEventListener('change', () => {
          const before = task.stage || 'planned';
          run('Salvando status…', async () => {
            task.stage = stage.value;
            try { await save(activePlan); }
            catch (error) {
              task.stage = before;
              stage.value = before;
              throw error;
            }
            status.textContent = 'Status salvo.';
          });
        });
        const postAt = card.querySelector('[data-post-at]');
        const template = card.querySelector('[data-template]');
        postAt.value = task.post_at || '';
        template.value = task.template_reference || '';
        card.querySelector('[data-save-post]').addEventListener('click', () => run('Salvando agendamento…', async () => {
          const updated = { ...task, post_at: postAt.value, template_reference: template.value.trim() };
          const plan = { ...activePlan, strategy: strategy(), tasks: activePlan.tasks.map(item => item === task ? updated : item) };
          await save(plan);
          activePlan = plan;
          renderTasks();
          status.textContent = 'Agendamento salvo no calendário do plano. Publicação manual.';
        }));
        card.querySelector('[data-produce-photo]').addEventListener('click', async () => {
          await openCreator(activePlan.persona_key, `Crie uma única fotografia estática desta cena. Preserve a identidade da persona selecionada. ${task.prompt}`, 'image', { model: activePlan.strategy.image_model || "eros_image_krea2", loraWeight: inputs.lora_weight.value, refs: Array.from(inputs.identity_refs.files), savedRefs: savedIdentity.slice() });
        });
        card.querySelector('[data-produce]').addEventListener('click', async () => {
          await openCreator(activePlan.persona_key, task.prompt, 'video', { model: activePlan.strategy.video_model || 'ghost_video_premium', loraWeight: inputs.lora_weight.value });
        });
        card.querySelector('[data-copy]').addEventListener('click', async () => {
          try {
            await navigator.clipboard.writeText(task.caption);
            status.textContent = 'Legenda copiada.';
          } catch { status.textContent = 'Abra Roteiro e legenda para copiar o texto.'; }
        });
        taskList.append(card);
      }
    }

    async function findPlan(key) {
      const { data, error } = await supabase.from('ghostagent_plans').select('*').match(key).maybeSingle();
      if (error) throw new Error('Não foi possível carregar o plano salvo.');
      return data;
    }

    loadPlan.addEventListener('click', () => run('Buscando plano…', async () => {
      const key = readKey();
      if (!validKey(key)) throw new Error('Escolha a persona, o perfil e a semana.');
      activePlan = await findPlan(key);
      if (activePlan) {
        for (const name of Object.keys(strategy())) {
          if (inputs[name].type === 'checkbox') inputs[name].checked = activePlan.strategy[name] === true;
          else inputs[name].value = activePlan.strategy[name] ?? defaults[name];
        }
        targets();
        inputs.identity_refs.value = '';
      }
      renderTasks();
      await showProductionQueue();
      status.textContent = activePlan ? 'Plano carregado.' : 'Esta semana ainda não tem um plano salvo para o perfil.';
    }));

    const chat = root.querySelector('[data-chat]');
    const message = chat.querySelector('textarea');
    const log = chat.querySelector('[role="log"]');
    const review = chat.querySelector('[data-review]');
    const defaults = strategy();
    let rates;
    let memory = {history:[]}, scope, revision, ready = false;
    function paint() {
      const agenda=root.querySelector('[data-agenda]');
      agenda.replaceChildren();
      (memory.agenda||[]).forEach((item,i)=>{
        const row=document.createElement('p'), remove=document.createElement('button');
        row.textContent=new Date(item.at).toLocaleString('pt-BR')+' · '+item.title+' ';
        remove.type='button'; remove.textContent='Remover';
        remove.onclick=()=>run('Salvando…',async()=>{memory.agenda.splice(i,1);await remember();status.textContent='Agenda atualizada.'});
        row.append(remove); agenda.append(row);
      });
      log.replaceChildren();
      for (const turn of memory.history) {
        const line = document.createElement('p');
        line.className = turn.author;
        line.textContent = turn.text;
        log.append(line);
      }
      log.scrollTop = log.scrollHeight;
      review.replaceChildren();
      const draft = memory.draft;
      const visible = draft && Object.entries(readKey()).every(([k,v]) => draft[k] === v || (k === 'profile_handle' && !draft[k]));
      chat.querySelector('[data-decision]').hidden = !visible;
      if (!visible) return;
      const photo = draft.strategy.image_model || 'eros_image_krea2';
      const price = rates?.photos?.[photo];
      const film = rates?.videos?.[draft.strategy.video_model||'ghost_video_premium'];
      const video = film?.credits ?? rates?.video;
      const priced = price?.credits > 0 && video > 0;
      const make = (parent,tag,text) => {
        const el = document.createElement(tag);
        if (text != null) el.textContent = text;
        parent.append(el);
        return el;
      };
      const summary = make(review,'div');
      summary.className = 'week-total';
      const grid = make(review,'div');
      grid.className = 'week-calendar';
      let total=0, selected=0, count=0;
      const update = (task,patch) => run('Salvando dia…',async()=>{
        const original = {...task};
        Object.assign(task,patch);
        try { await remember(); }
        catch (err) { Object.keys(patch).forEach(k=>task[k]=original[k]); paint(); throw err; }
        status.textContent = 'Rascunho atualizado. Nenhuma geração iniciada.';
      });
      days.forEach((day,index)=>{
        const card = make(grid,'article');
        const date = new Date(draft.week_of+'T12:00:00Z');
        date.setUTCDate(date.getUTCDate()+index);
        make(card,'strong',day+' · '+date.toLocaleDateString('pt-BR',{day:'2-digit',month:'2-digit',timeZone:'UTC'}));
        const items = draft.tasks.filter(t=>t.day===index);
        if (!items.length) make(card,'p',draft.saved_days?.includes(index)?'✓ Salvo no plano':'Livre');
        for (const t of items) {
          const manual = draft.strategy.warmup && Number(draft.strategy.warmup_day)===1 && index===0;
          const kind = manual ? 'manual' : t.media_kind || (/foto|imagem|retrato/i.test(t.title)?'photo':'video');
          const seconds = Number(t.duration_seconds)||5;
          const cost = manual ? 0 : kind==='photo' ? price?.credits : seconds*video;
          total += cost;
          if (t.day_approved) {selected+=cost; count++;card.classList.add('approved-day');}
          make(card,'h4',t.title.replace(/^(segunda|terça|quarta|quinta|sexta|sábado|domingo)\s*[:·–-]\s*/i,''));
          if (manual) make(card,'p','Revisão manual · 0 créditos');
          else {
            const select = make(card,'select');
            select.setAttribute('aria-label','Formato de '+day);
            select.add(new Option('Foto · '+(priced?price.credits:'—')+' cr','photo'));
            select.add(new Option('Vídeo · '+(priced?seconds*video:'—')+' cr','video'));
            select.value=kind;
            select.onchange=()=>update(t,{media_kind:select.value,approved_estimate:null,day_approved:false});
            if (kind==='video') {
              const duration=make(card,'select');
              duration.setAttribute('aria-label','Duração de '+day);
              for (const n of [5,10]) duration.add(new Option(n+' segundos',n));
              duration.value=seconds;
              duration.onchange=()=>update(t,{duration_seconds:Number(duration.value),approved_estimate:null,day_approved:false});
            }
          }
          const row=make(card,'details');
          make(row,'summary','Ver roteiro');
          make(row,'p',[t.hook,t.script,'Legenda — '+t.caption,'Cena — '+t.prompt,'Voz — '+t.voice_prompt].join('\n\n'));
          if (t.day_approved && Number.isFinite(t.approved_estimate)) {
            make(card,'small','Estimativa aprovada · '+t.approved_estimate+' cr'+(priced && cost!==t.approved_estimate?' · Preço alterado, aprove novamente.':''));
          }
          const button=make(card,'button',t.day_approved?'✓ Aprovado · desfazer':'Aprovar dia');
          button.type='button';
          button.setAttribute('aria-label',button.textContent+' · '+day);
          button.onclick=()=>update(t,{media_kind:kind,duration_seconds:kind==='video'?seconds:0,approved_estimate:t.day_approved?null:cost,day_approved:!t.day_approved});
        }
      });
      make(summary,'strong',count+' de '+draft.tasks.length+' aprovados'+(priced?' · '+selected+' créditos selecionados · '+total+' na semana':' · Estimativa indisponível'));
      make(summary,'small',priced?price.name+' · '+price.credits+' cr/foto   •   '+(film?.name||'EROS FILM PREMIUM')+' · '+video+' cr/s. Estimativa sem bônus, voz ou extras. Confirme o modelo no Creator.':'Confira os preços no Creator.');
      make(summary,'small','Aprovar um dia só salva sua escolha. Alterar o formato ou a duração exige nova aprovação.');
      chat.querySelector('[data-approve]').textContent = 'Confirmar dias aprovados ('+count+')';
    }
    async function remember() {
      memory.history = memory.history.slice(-40);
      paint();
      const {persona_key,platform} = readKey();
      const result = await request('ghostagent_memory',{persona_key,platform,revision,memory});
      revision = result.revision;
    }
    async function switchChat() {
      ready = false;
      root.querySelector('[data-event]').value = root.querySelector('[data-time]').value = '';
      root.querySelector('[data-agenda]').replaceChildren();
      const {persona_key,platform} = readKey();
      scope = 'ghostagent.v1.' + JSON.stringify([userId,persona_key,platform]);
      memory = {history:[]};
      paint();
      message.value = inputs.profile_handle.value = '';
      const option = inputs.persona_key.selectedOptions[0];
      root.querySelector('[data-persona-name]').textContent = option?.text || 'Meu estúdio';
      const img = root.querySelector('.ga-face img');
      img.hidden = true;
      img.onload = () => { img.hidden=false; };
      img.removeAttribute('src');
      if (/^(https:\/\/|data:image\/)/i.test(option?.dataset.avatar)) img.src=option.dataset.avatar;
      for (const [field,value] of Object.entries(defaults)) {
        if (inputs[field].type === 'checkbox') inputs[field].checked = value;
        else inputs[field].value = value;
      }
      if (!persona_key) return;
      const [result, catalog] = await Promise.all([request('ghostagent_memory',{persona_key,platform}),request('ghostagent_rates').catch(()=>null)]);
      rates = catalog;
      if (catalog?.videos?.ghost_video_premium) inputs.video_model.replaceChildren(...Object.entries(catalog.videos).map(([id,m])=>new Option(m.name,id)));
      revision = result.revision;
      if (result.memory) memory = result.memory;
      else {
        let old;
        try { old = JSON.parse(localStorage.getItem(scope)); } catch {}
        if (Array.isArray(old?.history)) {
          memory = old;
          await remember();
          try { localStorage.removeItem(scope); } catch {}
        }
      }
      ready = true;
      status.textContent = '';
      message.value = '';
      const selected = inputs.persona_key.selectedOptions[0];
      const dna = platform === 'instagram' ? selected.dataset.instagram : '';
      inputs.profile_handle.value = (dna && memory.sourceHandle !== dna ? dna : memory.handle || dna) || '';
      if (memory.draft) inputs.week_of.value = memory.draft.week_of;
      for (const [field,value] of Object.entries(defaults)) {
        const saved = memory.brief?.[field] ?? value;
        if (inputs[field].type === 'checkbox') inputs[field].checked = saved;
        else inputs[field].value = saved;
      }
      inputs.image_model.value ||= "eros_image_krea2";
      targets();
      paint();
    }
    async function ask(mode) {
      if (!ready) throw new Error('Reabra o GhostAgent para sincronizar.');
      targets();
      const key = readKey(), text = message.value.trim(), brief = strategy();
      if (mode === 'plan' && !(+brief.count>=1 && +brief.count<=7)) throw Error('Escolha de 1 a 7 conteúdos na semana.');

      if (!key.persona_key || (!text && mode === 'chat')) throw new Error('Escolha uma persona e escreva uma mensagem.');
      if (mode === 'plan' && !validKey(key)) throw new Error('Confira o @ do perfil e a semana.');
      if (mode === 'plan' && await findPlan(key)) throw new Error('Já existe um plano aprovado. Use Abrir plano salvo.');
      brief.positioning ||= inputs.persona_key.selectedOptions[0].text;
      brief.goal ||= text.slice(0,600) || 'Planejar a semana do perfil';
      const previous = memory.draft || activePlan;
      const data = await request('ghostagent_plan', { mode, message:text, history:memory.history,
        draft:previous?.tasks.map(t=>days[t.day]+' '+t.title+' '+t.caption).join('\n'),
        week_of:key.week_of, platform:key.platform, persona_key:key.persona_key, strategy:{...brief,agenda:JSON.stringify(memory.agenda||[])} });
      memory.sourceHandle = inputs.persona_key.selectedOptions[0]?.dataset.instagram || '';
      memory.handle = key.profile_handle;
      memory.brief = brief;
      memory.history.push({author:'user',text:text || 'Planejar a semana de '+key.week_of});
      if (mode === 'plan') {
        memory.draft = {...key,strategy:brief,tasks:data.tasks.map(t=>({...t,stage:'planned'}))};
      }
      memory.history.push({author:'agent',text:mode === 'chat' ? data.reply :
        'Rascunho de '+key.week_of+' · '+data.tasks.map(t=>t.title).join(' · ')});
      message.value = '';
      await remember();
      status.textContent = 'Nenhuma mídia solicitada. Nada publicado.' + (data.usage_recorded ? '' : ' Registro de consumo não confirmado.');
    }
    async function approveBudget(key, queueOnly=false, batch='', estimate=0) {
      const match = {user_id:userId,persona_key:key.persona_key};
      const settings = await supabase.from('ghostagent_production_settings').select('enabled,weekly_media_credits').match(match).maybeSingle();
      if (settings.error) throw new Error('Não foi possível confirmar o orçamento.');
      const label = '@'+key.profile_handle+' · '+key.platform+' · '+key.week_of+(batch?' · '+batch:'');
      if (!settings.data?.enabled) return !queueOnly && window.confirm(label+'\nAprovar e salvar só o plano? Produção desativada.');
      const jobs = await supabase.from('ghostagent_production_jobs').select('reserved_credits,spent_credits').match({...match,week_of:key.week_of});
      if (jobs.error) throw new Error('Consumo semanal indisponível.');
      const cap = settings.data.weekly_media_credits;
      const left = cap - jobs.data.reduce((sum,j)=>sum+Math.max(j.reserved_credits,j.spent_credits),0);
      if (!(left>0)) throw new Error('Sem orçamento disponível. Revise o teto ou desative a produção.');
      if (estimate>left) throw new Error('A estimativa de '+estimate+' créditos excede os '+left+' disponíveis. Ajuste os dias ou o teto semanal.');
      return window.confirm(label+'\nAprovar o plano e autorizar a fila de mídia? Restam '+left+' de '+cap+' créditos na semana. Sem postagem.');
    }
    chat.querySelector('[data-send]').onclick = () => run('Respondendo…',()=>ask('chat'));
    chat.querySelector('[data-plan]').onclick = () => run('Preparando rascunho…',()=>ask('plan'));
    form.addEventListener('submit', e => { e.preventDefault(); run('Preparando rascunho…',()=>ask('plan')); });
    chat.querySelector('[data-clear]').onclick = () => run('Limpando…',async()=>{
      if (!ready || !window.confirm('Apagar a conversa e o rascunho desta persona nesta rede?')) return;
      memory = {history:[]};
      message.value = '';
      await remember();
    });
    chat.querySelector('[data-discard]').onclick = () => run('Descartando…',async()=>{ delete memory.draft; await remember(); });
    chat.querySelector('[data-approve]').onclick = () => run('Conferindo orçamento…', async()=>{
      const key = readKey(), draft = memory.draft && {...memory.draft,profile_handle: memory.draft.profile_handle || readKey().profile_handle};
      if (!key.profile_handle) throw new Error('Informe o @ do perfil para aprovar.');
      if (!ready || !draft || !validKey(key) || !Object.entries(key).every(([k,v])=>draft[k]===v)) throw new Error('Confira o perfil e a semana.');
      const chosen = draft.tasks.filter(t=>t.day_approved===true).map(t=>({...t,estimated_credits:
        t.media_kind==='manual'?0:t.media_kind==='photo'?rates?.photos?.[draft.strategy.image_model||'eros_image_krea2']?.credits:(rates?.videos?.[draft.strategy.video_model]?.credits ?? rates?.video)*t.duration_seconds}));
      if (chosen.some(t=>!Number.isFinite(t.estimated_credits))) throw new Error('Atualize o calendário para conferir os preços.');
      if (chosen.some(t=>Number.isFinite(t.approved_estimate) && t.approved_estimate!==t.estimated_credits)) throw new Error('O preço mudou. Desfaça e aprove novamente o dia afetado.');
      if (!chosen.length) throw new Error('Aprove pelo menos um dia no calendário.');
      const prior = await findPlan(key);
      const batch = chosen.map(t=>days[t.day]).join(', ')+' · estimativa de '+chosen.reduce((s,t)=>s+t.estimated_credits,0)+' créditos';
      if (prior) {
        if (!draft.partial || prior.tasks.some(t=>chosen.some(c=>c.day===t.day))) throw new Error('Já existe um plano ou dia salvo. Abra o plano salvo para revisar.');
        if (!window.confirm('Adicionar ao plano de @'+key.profile_handle+' apenas '+batch+'? A fila continua manual nesta inclusão.')) {status.textContent='Rascunho mantido.';return;}
        const merged = {...prior,tasks:[...prior.tasks,...chosen]};
        await save(merged);
        activePlan = merged;
      } else {
        if (draft.partial) throw new Error('Abra o plano original antes de continuar.');
        if (!await approveBudget(key,false,batch,chosen.reduce((s,t)=>s+t.estimated_credits,0))) { status.textContent = 'Rascunho mantido.'; return; }
        const {data,error} = await supabase.from('ghostagent_plans').insert({...key,strategy:draft.strategy,tasks:chosen}).select().single();
        if (error) throw new Error('Não foi possível salvar. Confira se já existe um plano aprovado.');
        activePlan = data;
      }
      memory.sourceHandle = inputs.persona_key.selectedOptions[0]?.dataset.instagram || '';
      memory.handle = key.profile_handle;
      const pending = draft.tasks.filter(t=>!t.day_approved);
      if (pending.length) memory.draft = {...draft,partial:true,saved_days:activePlan.tasks.map(t=>t.day),tasks:pending};
      else delete memory.draft;
      await remember();
      renderTasks();
      await showProductionQueue();
      status.textContent = prior ? 'Dias salvos. Use Enfileirar este plano para preparar a mídia.' : 'Plano aprovado. Nenhuma postagem realizada.';
    });

    for (const name of ['persona_key', 'platform', 'profile_handle', 'week_of']) {
      inputs[name].addEventListener('input', () => {
        production.querySelector('[data-preview-list]').replaceChildren();
        activePlan = null;
        if (name === 'persona_key' || name === 'platform') void run('Sincronizando…',switchChat);
        else paint();
        queueButton.hidden = true;
        refreshQueueButton.hidden = true;
        productionStatus.textContent = '';
        if (name === 'persona_key') {
          inputs.identity_refs.value = '';
          void refreshProduction();
          void refreshIdentity();
        }
        const usage = root.querySelector('[data-usage]');
        if (usage) usage.textContent = '';
        renderTasks();
        status.textContent = '';
      });
    }
    form.querySelector('[data-save-settings]').addEventListener('click', () => run('Salvando preferências…', async () => {
      if (!activePlan) throw new Error('Abra ou gere o plano desta semana primeiro.');
      const updated = { ...activePlan, strategy: strategy() };
      await save(updated);
      activePlan = updated;
      status.textContent = 'Preferências salvas no plano.';
    }));
    form.querySelector('[data-phone]').addEventListener('click', openPhone);
    root.querySelector('[data-usage-button]')?.addEventListener('click', () => run('Consultando consumo…', async () => {
      const key = readKey();
      if (!key.persona_key || !key.week_of) throw new Error('Escolha a persona e a semana.');
      const start = new Date(key.week_of + 'T00:00:00Z');
      start.setUTCDate(start.getUTCDate() - (start.getUTCDay() + 6) % 7);
      const { usage } = await request('ghostagent_weekly_usage', { persona_key: key.persona_key, week_of: start.toISOString().slice(0, 10) });
      const rows = usage.map(row => {
        const label = row.component === 'pilot' ? 'Pilot' : 'Autônomo';
        const cost = row.cost_usd == null ? 'custo indisponível' : 'US$ ' + Number(row.cost_usd).toLocaleString('pt-BR', { maximumFractionDigits: 8 });
        const pending = row.requests_without_cost ? ` · ${row.requests_without_cost} sem custo informado` : '';
        return `${label} · ${row.requests} chamadas · ${row.input_tokens ?? '—'}/${row.output_tokens ?? '—'} tokens entrada/saída · ${cost}${pending}`;
      });
      root.querySelector('[data-usage]').textContent = rows.join('\n') || 'Sem chamadas de LLM registradas nessa semana.';
      status.textContent = '';
    }));
    if (admin) {
      request('fish_voice_review').then(({ voices }) => {
        inputs.voice_id.append(...voices.map(voice => new Option(voice.name, voice.id)));
        if (activePlan?.strategy.voice_id) {
          inputs.voice_id.value = activePlan.strategy.voice_id;
          renderTasks();
        }
      }).catch(() => {});
    }

    try {
      const personas = userId ? await loadPersonas() : [];
      const options = personas.filter(item => item.id && item.name).map(item => {
        const option = new Option(item.name, item.id);
        option.dataset.instagram = item.instagram || '';
        option.dataset.avatar = item.avatar_url || '';
        return option;
      });
      inputs.persona_key.replaceChildren(...(options.length ? options : [new Option('Crie uma persona no GhostPhone', '')]));
      submit.disabled = !options.length;
      loadPlan.disabled = !options.length;
      if (options.length) await run('Sincronizando…',switchChat);
      await Promise.all([refreshProduction(), refreshIdentity()]);
    } catch {
      inputs.persona_key.replaceChildren(new Option('Personas indisponíveis', ''));
      submit.disabled = true;
    }
  };
})();
