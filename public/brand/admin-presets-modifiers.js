(() => {
  'use strict';

  const panel = document.getElementById('adminTabModifiers');
  if (!panel) return;
  const form = panel.querySelector('[data-modifier-form]');
  const grid = panel.querySelector('[data-modifier-grid]');
  const status = panel.querySelector('[data-modifier-status]');
  const archive = panel.querySelector('[data-modifier-archive]');
  let items = [];
  let current = null;
  let busy = false;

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

  function escapeHtml(value) {
    return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
  }

  function select(item) {
    current = item || null;
    form.hidden = false;
    form.elements.id.value = item?.id || '';
    form.elements.title.value = item?.title || '';
    form.elements.prompt.value = item?.prompt || '';
    archive.disabled = !item || item.status === 'archived';
    status.textContent = item ? 'Editando preset.' : 'Novo preset.';
  }

  function renderGrid() {
    if (!items.length) {
      grid.innerHTML = '<div style="grid-column:1/-1;padding:16px;border:1px dashed rgba(255,255,255,0.12);border-radius:10px;color:#94a3b8;font-size:0.7rem;">Nenhum preset de prompt ainda.</div>';
      return;
    }
    grid.innerHTML = items.map((item) => `
      <article style="background:#12141c;border:1px solid rgba(255,255,255,0.08);border-radius:10px;padding:10px;display:flex;flex-direction:column;gap:5px;">
        <strong style="font-size:0.72rem;color:#fff;">${escapeHtml(item.title)}</strong>
        <span style="font-size:0.54rem;color:${item.status === 'active' ? '#bef264' : '#f87171'};">${item.status === 'active' ? 'Publicado' : 'Arquivado'}</span>
        <p style="font-size:0.56rem;color:#94a3b8;line-height:1.3;max-height:54px;overflow:hidden;">${escapeHtml((item.prompt || '').slice(0, 180))}</p>
        <div style="display:flex;gap:5px;margin-top:auto;padding-top:5px;">
          <button type="button" data-modifier-edit="${item.id}" style="background:#1e2230;border:1px solid rgba(255,255,255,0.12);color:#fff;font-size:0.56rem;font-weight:800;padding:4px 7px;border-radius:5px;cursor:pointer;">Editar</button>
          <button type="button" data-modifier-remove="${item.id}" ${item.status === 'archived' ? 'disabled' : ''} style="background:transparent;border:1px solid rgba(244,63,94,0.3);color:#fb7185;font-size:0.56rem;font-weight:700;padding:4px 7px;border-radius:5px;cursor:pointer;">Remover</button>
        </div>
      </article>
    `).join('');
  }

  async function refresh(selectedId) {
    const data = await request('template_admin_list');
    items = (data.templates || []).filter((item) => item.type === 'image' && item.metadata?.preset_group === 'modifier');
    renderGrid();
    if (selectedId && items.some((item) => item.id === selectedId)) {
      select(items.find((item) => item.id === selectedId));
    }
  }

  async function run(task) {
    if (busy) return;
    busy = true;
    panel.querySelectorAll('button').forEach((button) => { button.disabled = true; });
    try {
      await task();
    } catch (error) {
      status.textContent = ({ unauthorized: 'Entre novamente na sua conta.', forbidden: 'Sem acesso admin.', mfa_required: 'Confirme o Google Authenticator.' })[error.message] || 'Não foi possível salvar o preset.';
    } finally {
      busy = false;
      panel.querySelectorAll('button').forEach((button) => { button.disabled = false; });
      archive.disabled = !current || current.status === 'archived';
    }
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    run(async () => {
      const result = await request('template_admin_save', {
        id: current?.id,
        type: 'image',
        status: 'active',
        preset_group: 'modifier',
        title: form.elements.title.value,
        prompt: form.elements.prompt.value
      });
      await refresh(result.template?.id);
      status.textContent = 'Preset publicado.';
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

  panel.querySelector('[data-modifier-new]').addEventListener('click', () => select(null));
  panel.querySelector('[data-modifier-cancel]').addEventListener('click', () => {
    current = null;
    form.hidden = true;
    status.textContent = '';
  });
  panel.querySelector('[data-modifier-refresh]').addEventListener('click', () => run(refresh));
  grid.addEventListener('click', (event) => {
    const edit = event.target.closest('[data-modifier-edit]');
    if (edit) {
      const item = items.find((entry) => entry.id === edit.dataset.modifierEdit);
      if (item) select(item);
      return;
    }
    const remove = event.target.closest('[data-modifier-remove]');
    if (remove) {
      const item = items.find((entry) => entry.id === remove.dataset.modifierRemove);
      if (!item) return;
      select(item);
      archive.click();
    }
  });

  window.loadAdminModifiers = () => run(refresh);
})();
