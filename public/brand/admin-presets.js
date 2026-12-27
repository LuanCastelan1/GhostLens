(() => {
  'use strict';

  const panel = document.getElementById('adminTabPresets');
  if (!panel) return;
  const form = panel.querySelector('[data-preset-form]');
  const grid = panel.querySelector('[data-preset-grid]');
  const status = panel.querySelector('[data-preset-status]');
  const cover = panel.querySelector('[data-preset-cover]');
  const perspectiveField = panel.querySelector('[data-preset-perspective]');
  const photoField = panel.querySelector('[data-preset-photo-field]');
  const coverField = panel.querySelector('[data-preset-cover-field]');
  const aspectField = panel.querySelector('[data-preset-aspect-field]');
  const authField = panel.querySelector('[data-preset-auth-field]');
  const metaFields = panel.querySelectorAll('[data-preset-meta-field]');
  const filterBar = panel.querySelector('[data-preset-filters]');
  let presetFilter = 'all';
  const archive = panel.querySelector('[data-preset-archive]');
  const checkMedia = form.elements.authorized;
  let items = [];
  let current = null;
  let busy = false;

  const messages = {
    mfa_required: 'Confirme o Google Authenticator na aba Operações de API e volte para Presets.',
    forbidden: 'A conta atual não tem acesso ao catálogo administrativo.',
    unauthorized: 'Entre novamente na sua conta.',
    invalid_media: 'Use uma imagem JPEG, PNG ou WebP válida.',
    publish_fields_required: 'Adicione uma foto de capa e o prompt antes de publicar.',
    invalid_fields: 'Confira o grupo, o título e o status do preset.',
    templates_unavailable: 'O catálogo não respondeu. Tente novamente.'
  };

  async function request(action, fields = {}) {
    const token = await getSupabaseAccessToken();
    if (!token) throw new Error('unauthorized');
    const response = await fetch('/api/wavespeed_proxy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ action, ...fields })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'templates_unavailable');
    return data;
  }

  function showError(error) {
    status.textContent = error.message.startsWith('texto:')
      ? error.message.slice(6)
      : (messages[error.message] || 'Não foi possível salvar o preset. Tente novamente.');
  }

  function groupLabel(item) {
    if (item?.metadata?.preset_group === 'hot') return 'Hot +18';
    if (item?.metadata?.preset_group === 'perspective') return 'Perspectiva';
    return 'Preset normal';
  }

  function updateFields() {
    const group = form.elements.preset_group.value;
    const perspective = group === 'perspective';
    if (perspectiveField) perspectiveField.hidden = !perspective;
    for (const field of [photoField, coverField, aspectField, authField]) {
      if (field) field.hidden = perspective;
    }
    metaFields.forEach((field) => { field.hidden = perspective; });
    if (!perspective && !form.elements.aspect_ratio.value) form.elements.aspect_ratio.value = '3:4';
  }

  function setCover(url) {
    if (!cover) return;
    cover.src = url || '';
    cover.style.display = url ? 'inline-block' : 'none';
  }

  function selectItem(item) {
    current = item || null;
    form.reset();
    form.hidden = false;
    form.elements.id.value = item?.id || '';
    for (const name of ['title', 'category', 'tags', 'description', 'prompt', 'aspect_ratio']) {
      if (!form.elements[name]) continue;
      form.elements[name].value = name === 'tags'
        ? (item?.tags?.join(', ') || '')
        : (item?.[name] || '');
    }
    form.elements.preset_group.value = item?.metadata?.preset_group || 'image';
    form.elements.perspective_kind.value = item?.metadata?.perspective_kind || 'framing';
    setCover(item?.thumbnail_url || '');
    if (form.elements.preset_group.value !== 'perspective' && !form.elements.aspect_ratio.value) form.elements.aspect_ratio.value = '3:4';
    archive.disabled = !item || item.status === 'archived';
    updateFields();
    status.textContent = item
      ? `Editando: ${item.title} · ${groupLabel(item)} · ${item.status === 'active' ? 'publicado' : item.status === 'archived' ? 'arquivado' : 'rascunho'}.`
      : 'Novo preset.';
    if (item) form.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function itemGroup(item) {
    return item?.metadata?.preset_group || 'image';
  }

  function renderFilters() {
    if (!filterBar) return;
    const counts = {
      all: items.length,
      image: items.filter((item) => itemGroup(item) === 'image').length,
      hot: items.filter((item) => itemGroup(item) === 'hot').length,
      perspective: items.filter((item) => itemGroup(item) === 'perspective').length
    };
    const labels = { all: 'Todos', image: 'Presets normais', hot: 'Hot +18', perspective: 'Perspectivas' };
    filterBar.querySelectorAll('[data-preset-filter]').forEach((button) => {
      const key = button.dataset.presetFilter;
      const active = key === presetFilter;
      button.textContent = `${labels[key]} (${counts[key] || 0})`;
      button.style.cssText = `background:${active ? 'rgba(190,242,100,0.15)' : 'rgba(255,255,255,0.04)'};border:1px solid ${active ? 'rgba(190,242,100,0.4)' : 'var(--border-subtle)'};color:${active ? '#bef264' : '#94a3b8'};font-size:0.66rem;font-weight:800;padding:4px 8px;border-radius:6px;cursor:pointer;`;
    });
  }

  function presetCard(item) {
    return `
      <article style="background:#12141c;border:1px solid rgba(255,255,255,0.08);border-radius:10px;overflow:hidden;display:flex;flex-direction:column;">
        ${groupLabel(item) === 'Perspectiva' ? '' : (item.thumbnail_url ? `<img src="${ghostEscape(item.thumbnail_url)}" alt="" loading="lazy" style="width:100%;aspect-ratio:3/4;object-fit:cover;display:block;background:#0a0c12;">` : '<div style="width:100%;aspect-ratio:3/4;background:#0a0c12;display:flex;align-items:center;justify-content:center;color:#475569;font-size:0.6rem;">SEM FOTO</div>')}
        <div style="padding:9px;display:flex;flex-direction:column;gap:4px;flex:1;">
          <strong style="font-size:0.7rem;color:#fff;">${ghostEscape(item.title)}</strong>
          <span style="font-size:0.54rem;color:${item.status === 'active' ? '#bef264' : item.status === 'archived' ? '#f87171' : '#fbbf24'};">${groupLabel(item)} · ${item.status === 'active' ? 'Publicado' : item.status === 'archived' ? 'Arquivado' : 'Rascunho'}</span>
          <p style="font-size:0.56rem;color:#94a3b8;line-height:1.3;max-height:46px;overflow:hidden;">${ghostEscape((item.prompt || '').slice(0, 160))}</p>
          <div style="display:flex;gap:5px;margin-top:auto;padding-top:5px;">
            <button type="button" data-preset-edit="${item.id}" style="background:#1e2230;border:1px solid rgba(255,255,255,0.12);color:#fff;font-size:0.56rem;font-weight:800;padding:4px 7px;border-radius:5px;cursor:pointer;">Editar</button>
            <button type="button" data-preset-archive-row="${item.id}" ${item.status === 'archived' ? 'disabled' : ''} style="background:transparent;border:1px solid rgba(244,63,94,0.3);color:#fb7185;font-size:0.56rem;font-weight:700;padding:4px 7px;border-radius:5px;cursor:pointer;">Remover</button>
          </div>
        </div>
      </article>`;
  }

  function renderGrid() {
    if (!grid) return;
    renderFilters();
    if (!items.length) {
      grid.innerHTML = '<div style="grid-column:1/-1;padding:18px;border:1px dashed rgba(255,255,255,0.12);border-radius:10px;color:#94a3b8;font-size:0.72rem;">Nenhum preset no catálogo ainda. Clique em “Importar presets padrão” para trazer os presets embutidos ou crie um novo.</div>';
      return;
    }
    if (presetFilter !== 'all') {
      const list = items.filter((item) => itemGroup(item) === presetFilter);
      grid.innerHTML = list.length ? list.map(presetCard).join('') : '<div style="grid-column:1/-1;color:#94a3b8;font-size:0.7rem;padding:12px;">Nenhum preset neste grupo.</div>';
      return;
    }
    const groups = [['image', 'Presets normais'], ['hot', 'Hot +18'], ['perspective', 'Perspectivas']];
    grid.innerHTML = groups.map(([group, label]) => {
      const list = items.filter((item) => itemGroup(item) === group);
      if (!list.length) return '';
      return `<div style="grid-column:1/-1;display:flex;align-items:center;gap:8px;margin:8px 0 2px;color:#cbd5e1;font-size:0.64rem;font-weight:900;text-transform:uppercase;letter-spacing:0.06em;"><span>${label}</span><span style="color:#64748b;">${list.length}</span><span style="flex:1;height:1px;background:rgba(255,255,255,0.07);"></span></div>` + list.map(presetCard).join('');
    }).join('');
  }

  function ghostEscape(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
  }

  async function refresh() {
    const data = await request('template_admin_list');
    items = (data.templates || []).filter((item) => item.type === 'image' && item.metadata?.preset_group !== 'modifier');
    renderGrid();
    if (current) {
      const updated = items.find((item) => item.id === current.id);
      if (updated) selectItem(updated);
      else {
        current = null;
        form.hidden = true;
      }
    }
  }

  async function imageBase64(file) {
    if (!file || file.size > 12 * 1024 * 1024) throw new Error('invalid_media');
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
      const blob = await new Promise((resolve, reject) => {
        canvas.toBlob((value) => value ? resolve(value) : reject(new Error('invalid_media')), 'image/jpeg', 0.86);
      });
      return await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1]);
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      });
    } finally {
      image.close();
    }
  }

  function seedItems() {
    const images = Array.isArray(window.GHOST_DEFAULT_IMAGE_PRESETS) ? window.GHOST_DEFAULT_IMAGE_PRESETS : [];
    const hot = Array.isArray(window.GHOST_DEFAULT_HOT_PRESETS) ? window.GHOST_DEFAULT_HOT_PRESETS : [];
    const perspectives = Array.isArray(window.GHOST_DEFAULT_PERSPECTIVES) ? window.GHOST_DEFAULT_PERSPECTIVES : [];
    return [
      ...images.filter((item) => !item.isCarousel).map((item) => ({
        seed_id: `image:${item.id}`,
        preset_group: 'image',
        title: item.title,
        description: item.subtitle || '',
        category: item.category || '',
        prompt: item.prompt,
        aspect_ratio: item.aspectRatio || '',
        tags: []
      })),
      ...hot.map((item) => ({
        seed_id: `hot:${item.id}`,
        preset_group: 'hot',
        title: item.label,
        description: item.desc || '',
        category: 'Hot +18',
        prompt: item.prompt,
        tags: ['hot', '18+']
      })),
      ...perspectives.map((item) => ({
        seed_id: `perspective:${item.id}`,
        preset_group: 'perspective',
        perspective_kind: item.kind === 'angle' ? 'angle' : 'framing',
        title: item.label,
        description: item.tech || '',
        category: 'Perspectiva',
        prompt: item.prompt,
        tags: ['perspectiva']
      }))
    ].filter((item) => item.title && item.prompt);
  }

  async function run(task) {
    if (busy) return;
    busy = true;
    panel.querySelectorAll('button').forEach((button) => { button.disabled = true; });
    try {
      await task();
    } catch (error) {
      showError(error);
    } finally {
      busy = false;
      panel.querySelectorAll('button').forEach((button) => { button.disabled = false; });
      archive.disabled = !current || current.status === 'archived';
    }
  }

  form.elements.preset_group.addEventListener('change', updateFields);

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const target = event.submitter?.value === 'active' ? 'active' : 'draft';
    run(async () => {
      const data = {
        id: current?.id,
        type: 'image',
        status: target,
        preset_group: form.elements.preset_group.value,
        perspective_kind: form.elements.perspective_kind.value,
        title: form.elements.title.value,
        category: form.elements.category.value,
        tags: form.elements.tags.value,
        description: form.elements.description.value,
        prompt: form.elements.prompt.value,
        aspect_ratio: form.elements.aspect_ratio.value
      };
      const group = data.preset_group;
      const file = form.elements.photo_file.files[0];
      if (target === 'active' && group !== 'perspective' && !file && !current?.thumbnail_url) {
        throw new Error('texto:Adicione uma foto de capa antes de publicar.');
      }
      if (group === 'perspective') data.aspect_ratio = '';
      if (file) {
        if (!checkMedia.checked) throw new Error('texto:Confirme que você tem autorização para publicar a foto.');
        status.textContent = 'Enviando a foto…';
        const uploaded = await request('template_admin_upload', { kind: 'covers', data: await imageBase64(file) });
        data.cover = uploaded.path;
      }
      status.textContent = target === 'active' ? 'Publicando preset…' : 'Salvando rascunho…';
      const result = await request('template_admin_save', data);
      await refresh();
      if (result.template) selectItem(items.find((item) => item.id === result.template.id) || result.template);
      status.textContent = target === 'active' ? 'Preset publicado.' : 'Rascunho salvo.';
    });
  });

  archive.addEventListener('click', () => {
    if (!current) return;
    if (!window.confirm(`Remover “${current.title}” do público?`)) return;
    run(async () => {
      await request('template_admin_archive', { id: current.id });
      await refresh();
      status.textContent = 'Preset removido do público.';
    });
  });

  panel.querySelector('[data-preset-new]').addEventListener('click', () => selectItem(null));
  panel.querySelector('[data-preset-cancel]').addEventListener('click', () => {
    current = null;
    form.hidden = true;
    status.textContent = '';
  });
  panel.querySelector('[data-preset-refresh]').addEventListener('click', () => run(refresh));
  panel.querySelector('[data-preset-seed]').addEventListener('click', () => {
    if (!window.confirm('Importar os presets padrão para o catálogo do Admin? Depois você poderá editar, trocar fotos e remover.')) return;
    run(async () => {
      const payload = seedItems();
      if (!payload.length) throw new Error('texto:Nenhum preset padrão disponível.');
      status.textContent = 'Importando presets padrão…';
      const result = await request('template_admin_seed_presets', { items: payload });
      await refresh();
      status.textContent = `${result.inserted || 0} presets importados${result.skipped ? ` · ${result.skipped} já existiam` : ''}.`;
    });
  });

  if (filterBar) {
    filterBar.addEventListener('click', (event) => {
      const button = event.target.closest('[data-preset-filter]');
      if (!button) return;
      presetFilter = button.dataset.presetFilter || 'all';
      renderGrid();
    });
  }

  grid.addEventListener('click', (event) => {
    const edit = event.target.closest('[data-preset-edit]');
    if (edit) {
      const item = items.find((entry) => entry.id === edit.dataset.presetEdit);
      if (item) selectItem(item);
      return;
    }
    const remove = event.target.closest('[data-preset-archive-row]');
    if (remove) {
      const item = items.find((entry) => entry.id === remove.dataset.presetArchiveRow);
      if (!item) return;
      selectItem(item);
      archive.click();
    }
  });

  window.loadAdminPresets = () => {
    run(refresh);
  };
})();
