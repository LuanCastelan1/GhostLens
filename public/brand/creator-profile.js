(() => {
  'use strict';
  const ref = /^\/criador\/([a-f0-9]{12})\/?$/.exec(location.pathname)?.[1];
  const status = document.querySelector('[data-creator-status]');
  const hero = document.querySelector('[data-public-creator]');
  const grid = document.querySelector('[data-public-templates]');

  function append(parent, tag, text, className) {
    const child = document.createElement(tag);
    if (text) child.textContent = text;
    if (className) child.className = className;
    parent.append(child);
    return child;
  }

  function link(parent, label, href, external = false) {
    const anchor = append(parent, 'a', label, 'gl-creator-contact');
    anchor.href = href;
    if (external) {
      anchor.target = '_blank';
      anchor.rel = 'noopener noreferrer';
    }
  }

  async function load() {
    if (!ref) { status.textContent = 'Criador não encontrado.'; return; }
    try {
      const response = await fetch('/api/wavespeed_proxy?action=templates_catalog', { cache: 'no-store' });
      if (!response.ok) throw new Error('catalog');
      const data = await response.json();
      const profile = data.profiles?.[ref];
      const templates = (data.templates || []).filter(item => item.creator_ref === ref && !item.age_gate);
      if (!profile && !templates.length) { status.textContent = 'Criador não encontrado.'; return; }
      const name = profile?.name || templates[0].owner_name;
      document.title = name + ' · GhostLens';
      hero.className = 'gl-creator-hero';
      const head = append(hero, 'div', null, 'gl-creator-hero-body');
      if (profile?.avatar) {
        const img = append(head, 'img', null, 'gl-creator-avatar');
        img.src = profile.avatar;
        img.alt = '';
      } else append(head, 'div', name.slice(0, 1), 'gl-creator-avatar gl-creator-avatar-placeholder');
      const identity = append(head, 'div');
      append(identity, 'h1', name);
      if (profile?.bio) append(identity, 'p', profile.bio);
      const links = append(hero, 'nav');
      links.setAttribute('aria-label', 'Redes do criador');
      for (const item of profile?.links || []) link(links, item.label + ' ↗', item.url, true);
      document.querySelector('[data-creator-templates-title]').hidden = false;
      for (const item of templates) {
        const card = append(grid, 'article');
        if (item.thumbnail_url) {
          const cover = append(card, 'img');
          cover.src = item.thumbnail_url;
          cover.alt = '';
          cover.loading = 'lazy';
        }
        const info = append(card, 'div');
        append(info, 'h3', item.title);
        if (item.description) append(info, 'p', item.description);
        if (item.prompt_public && item.prompt) {
          const details = append(info, 'details');
          append(details, 'summary', 'Ver prompt');
          append(details, 'p', item.prompt);
        } else if (item.prompt_contact_url) {
          link(info, (item.prompt_contact_label || 'Peça o prompt ao criador') + ' ↗', item.prompt_contact_url, true);
        }
        link(info, 'Usar no GhostCreator', '/studio?criador=' + ref + '&template=' + encodeURIComponent(item.id) + (item.type === 'video' ? '&tipo=video' : ''));
      }
      status.textContent = templates.length ? '' : 'Este criador ainda não publicou templates.';
    } catch { status.textContent = 'Não foi possível carregar o perfil. Tente novamente.'; }
  }

  load();
})();
