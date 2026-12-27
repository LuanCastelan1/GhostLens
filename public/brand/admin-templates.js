(() => {
  'use strict';

  const panel = document.getElementById('adminTabTemplates');
  if (!panel) return;
  const form = panel.querySelector('form');
  const list = panel.querySelector('select[data-template-list]');
  const status = panel.querySelector('[role="status"]');
  const type = form.elements.type;
  const videoFields = panel.querySelector('[data-video-fields]');
  const imageFields = panel.querySelector('[data-photo-fields]');
  const perspectiveField = panel.querySelector('[data-perspective-field]');
  const currentCover = panel.querySelector('[data-current-cover]');
  const archive = panel.querySelector('[data-archive-template]');
  const grid = panel.querySelector('[data-template-grid]');
  const filterBar = panel.querySelector('[data-template-filters]');
  let templateFilter = 'all';
  const checkMedia = form.elements.authorized;
  let templates = [];
  let current = null;
  let busy = false;
  const errors = {
    mfa_required: 'Confirme o Google Authenticator na aba Operações de API e volte para Templates.',
    forbidden: 'A conta atual não tem acesso ao catálogo administrativo.',
    unauthorized: 'Entre novamente na sua conta.',
    invalid_media: 'Use uma imagem válida ou um MP4 de até 3 MB.',
    cover_review_required: 'Confirme que a capa foi revisada antes de publicar.',
    publish_fields_required: 'Preencha os campos obrigatórios e adicione a mídia antes de publicar.',
    preview_required: 'Gere a prévia com marca d’água para este original.'
  };

  const reviewList = panel.querySelector('[data-cover-review-list]');
  const queueButton = panel.querySelector('[data-cover-queue]');

  async function loadCoverQueue() {
    queueButton.disabled = true;
    try {
      const { templates } = await request('template_admin_cover_queue');
      reviewList.replaceChildren();
      if (!templates.length) reviewList.textContent = 'Nenhuma capa pendente.';
      for (const item of templates) {
        const card = document.createElement('article');
        const title = document.createElement('strong');
        title.textContent = item.avatar ? 'Avatar · ' + item.title : item.highlight ? 'Destaque · ' + item.title : item.title;
        const image = document.createElement('img');
        if (item.url) image.src = item.url;
        image.alt = 'Capa a revisar';
        image.style.cssText = 'display:block;max-width:min(100%,500px);max-height:420px;object-fit:contain;';
        card.append(title, image);
        if (item.blurred) {
          const preview = document.createElement('img');
          preview.src = item.blurred;
          preview.alt = 'Prévia com desfoque a revisar';
          preview.style.cssText = image.style.cssText;
          card.append(preview);
        }
        if (item.video) card.append(previewPlayer(item.id));
        if (item.description) {
          const description = document.createElement('p');
          description.textContent = item.description;
          card.append(description);
        }
        for (const decision of ['approved', 'rejected']) {
          const button = document.createElement('button');
          button.type = 'button';
          button.textContent = decision === 'approved' ? 'Aprovar capa' : 'Rejeitar capa';
          if (decision === 'approved') {
            button.disabled = true;
            const enableApproval = () => { button.disabled = false; };
            if (item.video || item.blurred) {
              const reviewed = document.createElement('label');
              const confirmed = document.createElement('input');
              confirmed.type = 'checkbox';
              confirmed.onchange = () => { button.disabled = !confirmed.checked || !image.naturalWidth; };
              image.onload = confirmed.onchange;
              reviewed.append(confirmed, ' Revisei a imagem original e toda a mídia que será publicada.');
              card.append(reviewed);
            } else {
              image.onload = enableApproval;
              if (image.complete && image.naturalWidth) enableApproval();
            }
          }
          button.onclick = async () => {
            button.disabled = true;
            try {
              await request('template_admin_cover_review', { id: item.id, version: item.version, highlight: item.highlight, avatar: item.avatar, decision });
              await loadCoverQueue();
            } catch (error) {
              status.textContent = errors[error.message] || 'A capa mudou ou a revisão falhou. Recarregue a fila.';
              button.disabled = false;
            }
          };
          card.append(button);
        }
        reviewList.append(card);
      }
    } catch (error) {
      reviewList.textContent = errors[error.message] || 'Não foi possível carregar a fila.';
    } finally {
      queueButton.disabled = false;
    }
  }

  queueButton?.addEventListener('click', loadCoverQueue);

  function previewPlayer(id) {
    const wrapper = document.createElement('div');
    const button = document.createElement('button');
    const video = document.createElement('video');
    const message = document.createElement('p');
    let objectUrl;
    button.type = 'button';
    button.textContent = 'Carregar prévia';
    video.controls = true;
    video.playsInline = true;
    video.preload = 'metadata';
    video.hidden = true;
    video.style.cssText = 'max-width:min(100%,620px);max-height:360px;';
    message.setAttribute('role', 'status');
    button.onclick = async () => {
      button.disabled = true;
      message.textContent = 'Preparando o player…';
      try {
        const token = await getSupabaseAccessToken();
        const response = await fetch('/api/wavespeed_proxy', {
          method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'template_admin_preview_play', id })
        });
        if (!response.ok || !response.headers.get('content-type')?.includes('video/mp4')) throw new Error('preview_unavailable');
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        objectUrl = URL.createObjectURL(await response.blob());
        video.src = objectUrl;
        video.hidden = false;
        message.textContent = '';
        button.textContent = 'Recarregar prévia';
        await video.play().catch(() => {});
      } catch {
        message.textContent = 'Não foi possível carregar a prévia. Confira o arquivo e tente novamente.';
      } finally {
        button.disabled = false;
      }
    };
    video.onerror = () => { message.textContent = 'O player não conseguiu decodificar esse vídeo.'; };
    video.onloadeddata = () => { message.textContent = ''; };
    wrapper.append(button, video, message);
    return wrapper;
  }

  async function request(action, fields = {}) {
    const token = await getSupabaseAccessToken();
    if (!token) throw new Error('unauthorized');
    const response = await fetch('/api/wavespeed_proxy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ action, ...fields })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'templates_unavailable');
    return data;
  }

  function errorMessage(error) {
    return errors[error.message] || (error.message.startsWith('texto:') ? error.message.slice(6) : 'O GhostLens não conseguiu salvar os Templates. Tente novamente.');
  }

  function selectTemplate(item) {
    current = item || null;
    form.reset();
    for (const name of ['title', 'description', 'category', 'prompt', 'aspect_ratio', 'license_terms']) {
      form.elements[name].value = item?.[name] ?? '';
    }
    form.elements.tags.value = item?.tags?.join(', ') || '';
    form.elements.prompt_public.checked = item?.metadata?.prompt_public === true;
    form.elements.prompt_contact_label.value = item?.metadata?.prompt_contact_label || '';
    form.elements.prompt_contact_url.value = item?.metadata?.prompt_contact_url || '';
    const videoPreview = panel.querySelector('[data-admin-selected-preview]');
    videoPreview.replaceChildren(...(item?.preview_url ? [previewPlayer(item.id)] : []));
    type.value = item?.type || 'image';
    form.elements.preset_group.value = item?.metadata?.preset_group || 'image';
    form.elements.perspective_kind.value = item?.metadata?.perspective_kind || 'framing';
    if (currentCover) {
      currentCover.src = item?.thumbnail_url || '';
      currentCover.style.display = item?.thumbnail_url ? 'inline-block' : 'none';
    }
    type.disabled = Boolean(item);
    archive.disabled = !item || item.status === 'archived';
    updateFields();
    status.textContent = item ? `Status atual: ${item.status === 'active' ? 'Publicado' : item.status === 'archived' ? 'Arquivado' : 'Rascunho'}.` : 'Novo template.';
  }

  function updateFields() {
    videoFields.hidden = type.value !== 'video';
    imageFields.hidden = type.value !== 'image';
    if (perspectiveField) perspectiveField.hidden = type.value !== 'image' || form.elements.preset_group.value !== 'perspective';
  }

  form.elements.preset_group.addEventListener('change', updateFields);

  function escapeHtml(value) {
    return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
  }

  function templateGroup(item) {
    if (item.metadata?.community) return 'Comunidade';
    if (item.type === 'video') return 'Vídeo';
    if (item.metadata?.preset_group === 'hot') return 'Hot +18';
    if (item.metadata?.preset_group === 'perspective') return 'Perspectiva';
    return 'Preset normal';
  }

  function templateGroupKey(item) {
    if (item.metadata?.community) return 'community';
    if (item.type === 'video') return 'video';
    if (item.metadata?.preset_group === 'hot') return 'hot';
    if (item.metadata?.preset_group === 'perspective') return 'perspective';
    return 'image';
  }

  function matchesFilter(item, filter) {
    return filter === 'all' || templateGroupKey(item) === filter;
  }

  function renderFilters() {
    if (!filterBar) return;
    const counts = {
      all: templates.length,
      video: templates.filter(item => templateGroupKey(item) === 'video').length,
      image: templates.filter(item => templateGroupKey(item) === 'image').length,
      hot: templates.filter(item => templateGroupKey(item) === 'hot').length,
      perspective: templates.filter(item => templateGroupKey(item) === 'perspective').length,
      community: templates.filter(item => templateGroupKey(item) === 'community').length
    };
    const labels = { all: 'Todos', video: 'Vídeos', image: 'Presets normais', hot: 'Hot +18', perspective: 'Perspectivas', community: 'Comunidade' };
    filterBar.querySelectorAll('[data-template-filter]').forEach((button) => {
      const key = button.dataset.templateFilter;
      const active = key === templateFilter;
      button.textContent = `${labels[key]} (${counts[key] || 0})`;
      button.style.cssText = `background:${active ? 'rgba(190,242,100,0.15)' : 'rgba(255,255,255,0.04)'};border:1px solid ${active ? 'rgba(190,242,100,0.4)' : 'var(--border-subtle)'};color:${active ? '#bef264' : '#94a3b8'};font-size:0.66rem;font-weight:800;padding:4px 8px;border-radius:6px;cursor:pointer;`;
    });
  }

  function templateCard(item) {
    const isVideo = item.type === 'video';
    const group = templateGroup(item);
    const status = item.status === 'active' ? 'Publicado' : item.status === 'archived' ? 'Arquivado' : 'Rascunho';
    const cover = group === 'Perspectiva' ? '' : (item.thumbnail_url
      ? `<img src="${escapeHtml(item.thumbnail_url)}" alt="" loading="lazy" style="width:100%;aspect-ratio:${isVideo ? '16/9' : '3/4'};object-fit:cover;display:block;background:#0a0c12;">`
      : `<div style="width:100%;aspect-ratio:${isVideo ? '16/9' : '3/4'};background:#0a0c12;display:flex;align-items:center;justify-content:center;color:#475569;font-size:0.58rem;">SEM FOTO</div>`);
    return `<article style="background:#12141c;border:1px solid rgba(255,255,255,0.08);border-radius:10px;overflow:hidden;display:flex;flex-direction:column;">
      ${cover}
      <div style="padding:9px;display:flex;flex-direction:column;gap:4px;flex:1;">
        <strong style="font-size:0.7rem;color:#fff;">${escapeHtml(item.title)}</strong>
        <span style="font-size:0.54rem;color:${item.status === 'active' ? '#bef264' : item.status === 'archived' ? '#f87171' : '#fbbf24'};">${group} · ${status}</span>
        <p style="font-size:0.56rem;color:#94a3b8;line-height:1.3;max-height:44px;overflow:hidden;">${escapeHtml((item.prompt || item.description || '').slice(0, 150))}</p>
        <div style="display:flex;gap:5px;margin-top:auto;padding-top:5px;">
          <button type="button" data-template-edit="${item.id}" style="background:#1e2230;border:1px solid rgba(255,255,255,0.12);color:#fff;font-size:0.56rem;font-weight:800;padding:4px 7px;border-radius:5px;cursor:pointer;">Editar</button>
          <button type="button" data-template-remove="${item.id}" ${item.status === 'archived' ? 'disabled' : ''} style="background:transparent;border:1px solid rgba(244,63,94,0.3);color:#fb7185;font-size:0.56rem;font-weight:700;padding:4px 7px;border-radius:5px;cursor:pointer;">Remover</button>
        </div>
      </div>
    </article>`;
  }

  function renderGrid() {
    if (!grid) return;
    renderFilters();
    if (!templates.length) {
      grid.innerHTML = '<div style="grid-column:1/-1;padding:16px;border:1px dashed rgba(255,255,255,0.12);border-radius:10px;color:#94a3b8;font-size:0.7rem;">Nenhum template no catálogo ainda.</div>';
      return;
    }
    if (templateFilter !== 'all') {
      const list = templates.filter(item => matchesFilter(item, templateFilter));
      grid.innerHTML = list.length ? list.map(templateCard).join('') : '<div style="grid-column:1/-1;color:#94a3b8;font-size:0.7rem;padding:12px;">Nenhum template neste grupo.</div>';
      return;
    }
    const groups = [
      ['video', 'Vídeos'],
      ['image', 'Presets normais'],
      ['hot', 'Hot +18'],
      ['perspective', 'Perspectivas'],
      ['community', 'Comunidade']
    ];
    grid.innerHTML = groups.map(([group, label]) => {
      const list = templates.filter(item => templateGroupKey(item) === group);
      if (!list.length) return '';
      return `<div style="grid-column:1/-1;display:flex;align-items:center;gap:8px;margin:8px 0 2px;color:#cbd5e1;font-size:0.64rem;font-weight:900;text-transform:uppercase;letter-spacing:0.06em;"><span>${label}</span><span style="color:#64748b;">${list.length}</span><span style="flex:1;height:1px;background:rgba(255,255,255,0.07);"></span></div>` + list.map(templateCard).join('');
    }).join('');
  }

  async function refresh(selectedId) {
    const result = await request('template_admin_list');
    templates = result.templates.filter((item) => item.metadata?.preset_group !== 'modifier');
    list.replaceChildren(new Option('Novo template', ''), ...templates.map(item => {
      const group = templateGroup(item);
      const status = item.status === 'active' ? 'Publicado' : item.status === 'archived' ? 'Arquivado' : 'Rascunho';
      return new Option(`${item.title} · ${group} · ${status}`, item.id);
    }));
    renderGrid();
    list.value = templates.some(item => item.id === selectedId) ? selectedId : '';
    selectTemplate(templates.find(item => item.id === list.value));
  }

  function readBlob(blob) {
    if (!blob || blob.size > 3 * 1024 * 1024) throw new Error('invalid_media');
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1]);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }

  async function upload(kind, blob) {
    return (await request('template_admin_upload', { kind, data: await readBlob(blob) })).path;
  }

  function canvasJpeg(canvas) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('invalid_media')), 'image/jpeg', 0.86);
    });
  }

  async function normalizePhoto(file) {
    const image = await createImageBitmap(file);
    try {
      const scale = Math.min(1, 1440 / Math.max(image.width, image.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#141719';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      return await canvasJpeg(canvas);
    } finally {
      image.close();
    }
  }

  function orb(ctx, width, height) {
    const radius = Math.max(width, height) * 0.43;
    const circle = (scale, color) => {
      ctx.beginPath();
      ctx.arc(width / 2, height / 2, radius * scale, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
    };
    circle(1, 'rgba(190,242,100,.26)');
    circle(.80, 'rgba(35,49,27,.24)');
    circle(.31, 'rgba(190,242,100,.26)');
  }

  async function makePreview(file, audioContext) {
    const mime = ['video/mp4;codecs=avc1.42001f,mp4a.40.2', 'video/mp4']
      .find(value => window.MediaRecorder?.isTypeSupported(value));
    if (!mime) throw new Error('texto:Abra o painel em um navegador com gravação MP4 para gerar a prévia.');
    const video = document.createElement('video');
    video.preload = 'auto';
    video.playsInline = true;
    video.muted = !audioContext;
    const url = URL.createObjectURL(file);
    let animation;
    let stream;
    let audioSource;
    let recorder;
    try {
      await new Promise((resolve, reject) => {
        video.onloadeddata = resolve;
        video.onerror = () => reject(new Error('invalid_media'));
        video.src = url;
      });
      if (!Number.isFinite(video.duration) || !video.videoWidth || !video.videoHeight) throw new Error('invalid_media');
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 720 / Math.max(video.videoWidth, video.videoHeight));
      const width = canvas.width = Math.max(2, Math.round(video.videoWidth * scale / 2) * 2);
      const height = canvas.height = Math.max(2, Math.round(video.videoHeight * scale / 2) * 2);
      const ctx = canvas.getContext('2d', { alpha: false });
      const draw = () => {
        ctx.drawImage(video, 0, 0, width, height);
        orb(ctx, width, height);
      };
      draw();
      const cover = await canvasJpeg(canvas);
      stream = canvas.captureStream(24);
      if (audioContext) {
        const dest = audioContext.createMediaStreamDestination();
        audioSource = audioContext.createMediaElementSource(video);
        audioSource.connect(dest);
        for (const track of dest.stream.getAudioTracks()) stream.addTrack(track);
      }
      const seconds = Math.min(10, video.duration);
      recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 1_300_000, audioBitsPerSecond: 96_000 });
      const data = [];
      const recorded = new Promise((resolve, reject) => {
        recorder.ondataavailable = event => { if (event.data.size) data.push(event.data); };
        recorder.onerror = () => reject(new Error('invalid_media'));
        recorder.onstop = () => resolve(new Blob(data, { type: 'video/mp4' }));
      });
      const stop = () => { if (recorder.state === 'recording') recorder.stop(); };
      video.onended = stop;
      await video.play();
      recorder.start();
      const tick = () => {
        draw();
        if (video.currentTime >= seconds) stop();
        else if (!video.ended && recorder.state === 'recording') animation = requestAnimationFrame(tick);
      };
      animation = requestAnimationFrame(tick);
      return { preview: await recorded, cover, duration: video.duration, resolution: `${video.videoWidth} × ${video.videoHeight}` };
    } finally {
      cancelAnimationFrame(animation);
      if (recorder?.state === 'recording') recorder.stop();
      stream?.getTracks().forEach(track => track.stop());
      audioSource?.disconnect();
      video.pause();
      URL.revokeObjectURL(url);
    }
  }

  window.makeGhostTemplatePreview = makePreview;

  async function run(task) {
    if (busy) return;
    busy = true;
    form.querySelectorAll('button').forEach(button => { button.disabled = true; });
    list.disabled = true;
    try {
      await task();
    } catch (error) {
      status.textContent = errorMessage(error);
    } finally {
      list.disabled = false;
      form.querySelectorAll('button').forEach(button => { button.disabled = false; });
      archive.disabled = !current || current.status === 'archived';
      busy = false;
    }
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    const target = event.submitter?.value === 'active' ? 'active' : 'draft';
    const originalFile = form.elements.video_file.files[0];
    const audio = !busy && type.value === 'video' && originalFile && window.AudioContext ? new AudioContext() : null;
    const audioReady = audio?.resume().catch(() => null);
    run(async () => {
      try {
        const data = { id: current?.id, type: type.value, status: target, cover_reviewed: form.elements.cover_reviewed.checked,
          prompt_public: form.elements.prompt_public.checked, prompt_contact_label: form.elements.prompt_contact_label.value,
          prompt_contact_url: form.elements.prompt_contact_url.value };
        for (const name of ['title', 'description', 'category', 'tags', 'prompt', 'aspect_ratio', 'license_terms']) {
          data[name] = form.elements[name].value;
        }
        if (type.value === 'image') {
          data.preset_group = form.elements.preset_group.value;
          data.perspective_kind = form.elements.perspective_kind.value;
        }
        if (type.value === 'image' && form.elements.photo_file.files[0]) {
          if (!checkMedia.checked) throw new Error('texto:Confirme que você tem autorização para publicar a mídia.');
          status.textContent = 'Enviando a foto…';
          data.cover = await upload('covers', await normalizePhoto(form.elements.photo_file.files[0]));
        }
        if (type.value === 'video' && originalFile) {
          if (!checkMedia.checked) throw new Error('texto:Confirme que você tem autorização para publicar a mídia.');
          if (originalFile.size > 3 * 1024 * 1024) throw new Error('invalid_media');
          status.textContent = 'Gravando a prévia com marca d’água. Deixe esta aba aberta.';
          await audioReady;
          const media = await makePreview(originalFile, audio?.state === 'running' ? audio : null);
          status.textContent = 'Enviando o original privado, a prévia e a capa…';
          data.original = await upload('originals', originalFile);
          data.preview = await upload('previews', media.preview);
          data.cover = await upload('covers', media.cover);
          data.duration_seconds = media.duration;
          data.resolution = media.resolution;
        } else {
          data.duration_seconds = current?.duration_seconds;
          data.resolution = current?.resolution;
        }
        status.textContent = target === 'active' ? 'Publicando…' : 'Salvando rascunho…';
        const { template } = await request('template_admin_save', data);
        await refresh(template.id);
      } finally {
        if (audio) await audio.close().catch(() => {});
      }
    });
  });

  if (filterBar) {
    filterBar.addEventListener('click', (event) => {
      const button = event.target.closest('[data-template-filter]');
      if (!button) return;
      templateFilter = button.dataset.templateFilter || 'all';
      renderGrid();
    });
  }

  if (grid) {
    grid.addEventListener('click', (event) => {
      const edit = event.target.closest('[data-template-edit]');
      if (edit) {
        const item = templates.find((entry) => entry.id === edit.dataset.templateEdit);
        if (item) {
          selectTemplate(item);
          list.value = item.id;
          form.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
        return;
      }
      const remove = event.target.closest('[data-template-remove]');
      if (remove) {
        const item = templates.find((entry) => entry.id === remove.dataset.templateRemove);
        if (!item || !window.confirm(`Remover “${item.title}” do público?`)) return;
        selectTemplate(item);
        archive.click();
      }
    });
  }

  type.addEventListener('change', updateFields);
  list.addEventListener('change', () => selectTemplate(templates.find(item => item.id === list.value)));
  archive.addEventListener('click', () => run(async () => {
    if (!current) return;
    await request('template_admin_archive', { id: current.id });
    await refresh(current.id);
  }));
  panel.querySelector('[data-refresh-templates]').addEventListener('click', () => window.loadAdminTemplates());
  window.loadAdminTemplates = () => run(async () => {
    status.textContent = 'Carregando Templates…';
    await refresh(current?.id);
  });
})();
