'use strict';

function renderMyAccount(grid) {
  const section = document.createElement('section');
  section.className = 'my-account';
  section.innerHTML = `
    <nav aria-label="Minha conta" class="account-nav">
      <button type="button" data-account="profile">Dados pessoais</button>
      <button type="button" data-account="billing">Faturas e assinatura</button>
      <button type="button" data-account="templates">Licenças de templates</button>
      <button type="button" data-account="credits">Extrato de créditos</button>
      <button type="button" data-account="history">Minhas gerações</button>
    </nav>
    <div class="account-panel" data-account-panel></div>`;
  const panel = section.querySelector('[data-account-panel]');
  grid.replaceChildren(section);
  let selected;

  async function request(action, extra = {}) {
    const token = await getSupabaseAccessToken();
    if (!token) throw Error('Entre novamente para acessar sua conta.');
    const response = await fetch('/api/my_license', {
      method: 'POST', headers: {'Content-Type':'application/json', Authorization: 'Bearer ' + token},
      body: JSON.stringify({action, ...extra})
    });
    if (!response.ok) throw Error('Serviço indisponível agora. Tente novamente.');
    return response.json();
  }

  let revision = 0;
  async function show(key, page = 0) {
    const turn = ++revision;
    selected = key;
    section.querySelectorAll('[data-account]').forEach(button => {
      button.setAttribute('aria-pressed', String(button.dataset.account === key));
    });

    if (key === 'profile') {
      panel.innerHTML = `
        <h2>Dados pessoais</h2>
        <div class="account-settings-grid">
          <section class="account-card">
            <h3>Seu perfil</h3>
            <form data-account-profile>
              <label>Nome <input name="name" type="text" minlength="2" maxlength="100" required autocomplete="name"></label>
              <label>E-mail da conta <input type="email" readonly></label>
              <button type="submit">Salvar nome</button>
              <p role="status"></p>
            </form>
            <button type="button" data-profile-license>Ver licença do aplicativo</button>
          </section>
          <section class="account-card">
            <h3>Trocar senha</h3>
            <form data-account-password>
              <label>Senha atual <input name="current" type="password" required autocomplete="current-password"></label>
              <label>Nova senha <input name="password" type="password" minlength="8" required autocomplete="new-password"></label>
              <label>Repita a nova senha <input name="confirm" type="password" minlength="8" required autocomplete="new-password"></label>
              <button type="submit">Atualizar senha</button>
              <p role="status"></p>
            </form>
          </section>
        </div>`;
      const profile = panel.querySelector('[data-account-profile]');
      const input = profile.elements.namedItem('name');
      const status = profile.querySelector('[role="status"]');
      input.value = currentUser?.user_metadata?.full_name || '';
      profile.querySelector('[type="email"]').value = currentUser?.email || '';
      panel.querySelector('[data-profile-license]').onclick = openMyLicenseModal;
      profile.onsubmit = async event => {
        event.preventDefault();
        const name = input.value.trim();
        if (name.length < 2) { status.textContent = 'Informe pelo menos dois caracteres.'; return; }
        const button = profile.querySelector('button');
        button.disabled = true;
        status.textContent = 'Salvando…';
        try {
          const {error} = await supabaseClient.auth.updateUser({data: {full_name:name}});
          if (error) throw error;
          const {data, error: readError} = await supabaseClient.auth.getUser();
          if (readError || data?.user?.user_metadata?.full_name !== name) throw Error('profile_not_verified');
          currentUser = data.user;
          localStorage.setItem('ghostlens_session_user', JSON.stringify(currentUser));
          updateAuthUI();
          status.textContent = 'Nome salvo na sua conta.';
        } catch { status.textContent = 'Não foi possível confirmar o salvamento. Tente novamente.'; }
        finally { button.disabled = false; }
      };

      const passwordForm = panel.querySelector('[data-account-password]');
      passwordForm.onsubmit = async event => {
        event.preventDefault();
        const fields = new FormData(passwordForm);
        const status = passwordForm.querySelector('[role="status"]');
        const password = fields.get('password');
        if (password !== fields.get('confirm')) {
          status.textContent = 'As novas senhas precisam ser iguais.';
          return;
        }
        if (password === fields.get('current')) {
          status.textContent = 'Escolha uma senha diferente da atual.';
          return;
        }
        const button = passwordForm.querySelector('button');
        button.disabled = true;
        status.textContent = 'Atualizando…';
        try {
          const userId = currentUser?.id;
          const currentPassword = fields.get('current');
          const verification = await fetch(SUPABASE_URL + '/auth/v1/token?grant_type=password', {
            method: 'POST',
            headers: {apikey: SUPABASE_ANON_KEY, 'Content-Type': 'application/json'},
            body: JSON.stringify({email: currentUser?.email, password: currentPassword})
          });
          const verified = await verification.json();
          if (!verification.ok || !userId || verified.user?.id !== userId || currentUser?.id !== userId) {
            throw Object.assign(Error('password_verification_failed'), {code: verified.code || verified.error_code});
          }
          const {error} = await supabaseClient.auth.updateUser({password, current_password:currentPassword});
          if (error) throw error;
          passwordForm.reset();
          status.textContent = 'Senha atualizada.';
        } catch (error) {
          status.textContent = error.code === 'invalid_credentials' || error.code === 'invalid_current_password'
            ? 'A senha atual está incorreta.'
            : 'Não foi possível alterar a senha. Confira a senha atual e os requisitos da nova senha.';
        } finally { button.disabled = false; }
      };
      return;
    }

    if (key === 'templates') {
      panel.innerHTML = `
        <h2>Minhas licenças de templates</h2>
        <p>Este espaço vai reunir seus templates de vídeo e as licenças de uso emitidas pelo GhostLens para cada material, com os termos aplicáveis. A emissão dessas licenças está em preparação.</p>
        <h3>Reels e face swap em 2027</h3>
        <p>O reaproveitamento de vídeos reais de terceiros com troca de rosto pode ficar mais restrito em 2027. A projeção se baseia em três medidas que já foram anunciadas ou estão em teste.</p>
        <ul>
          <li><strong>Originalidade nas recomendações.</strong> O Instagram prioriza publicações originais no Feed e na aba Reels. Contas que republicam material de terceiros repetidamente, com alterações superficiais, podem perder distribuição nas recomendações. <a href="https://www.facebook.com/business/news/instagram/instagram-feed-recommendations-changes-announcement" target="_blank" rel="noopener noreferrer">Diretrizes do Instagram</a></li>
          <li><strong>Detecção de cópias de Reels.</strong> Com o Content Protection, criadores elegíveis podem receber alertas quando a plataforma encontra trechos ou vídeos semelhantes aos seus Reels protegidos. Conforme a opção disponível, o titular pode ocultar a cópia, atribuir o crédito ao original ou acompanhar a publicação. <a href="https://about.fb.com/br/news/2025/11/protecao-de-conteudo-seu-novo-guardiao-da-criatividade-no-facebook/" target="_blank" rel="noopener noreferrer">Detalhes da proteção de conteúdo</a></li>
          <li><strong>Áudio em vídeos alterados por IA.</strong> O vídeo relata testes para detectar reaproveitamento de áudio ou fala original mesmo quando o visual muda. Trocar o rosto pode preservar elementos reconhecíveis, como cenas, movimentos, cortes e a fala. A detecção por áudio está em teste limitado. <a href="https://techcrunch.com/2026/11/17/instagrams-new-tool-for-creators-targets-unauthorized-reposts-and-ai-modified-videos/" target="_blank" rel="noopener noreferrer">Detalhes dos testes</a></li>
          <li><strong>Rótulo de IA.</strong> A Meta anunciou em dezembro de 2026 que conteúdo realista gerado por IA sem identificação pode perder elegibilidade para recomendações no Instagram e no Facebook. <a href="https://about.fb.com/br/news/2024/04/nossa-abordagem-para-rotular-conteudos-criados-com-ia-e-midias-manipuladas/" target="_blank" rel="noopener noreferrer">Comunicado da Meta</a></li>
        </ul>
        <p>O possível aumento das restrições em 2027 é uma projeção. As fontes consultadas não confirmam uma proibição geral de face swap. Para publicar, confira se você tem autorização para usar o material de origem e aplique o rótulo de IA quando cabível. Uma licença de uso documenta a autorização concedida, enquanto a elegibilidade para recomendações segue as regras da plataforma.</p>
        <p><a href="https://www.youtube.com/watch?v=oSeDFxFD7Cg" target="_blank" rel="noopener noreferrer">Fonte em vídeo</a></p>`;
      return;
    }

    panel.innerHTML = '<p role="status">Carregando…</p>';
    try {
      if (key === 'credits') {
        const result = await request('account_credits', {page});
        if (selected !== key || turn !== revision) return;
        panel.innerHTML = `<div class="cr-head"><h2>Extrato de créditos</h2><strong></strong></div>
          <p>Movimentações concluídas · horários locais</p><ul class="cr-list"></ul>
          <div class="cr-pages"><button type="button">Anterior</button><span></span><button type="button">Próxima</button></div>`;
        const cr = n => n.toLocaleString('pt-BR') + ' CR';
        panel.querySelector('.cr-head strong').textContent = 'Saldo · ' + cr(result.balance);
        const list = panel.querySelector('.cr-list');
        const labels = {debit:'Gasto',refund:'Estorno',credit:'Entrada'};
        for (const row of result.rows) {
          const li = document.createElement('li');
          li.className = 'cr-' + row.type;
          li.innerHTML = '<div><strong></strong><br><span></span></div><b></b>';
          li.querySelector('strong').textContent = row.model_key ? getCreatorDisplayName(row.model_key, row.label) : row.label;
          li.querySelector('span').textContent = labels[row.type] + ' · ' + new Date(row.created_at).toLocaleString('pt-BR');
          li.querySelector('b').textContent = (row.type === 'debit' ? '−' : '+') + cr(row.credits);
          list.append(li);
        }
        if (!result.rows.length) list.textContent = 'Nenhuma movimentação nesta página.';
        const nav = panel.querySelector('.cr-pages');
        nav.hidden = !page && !result.more;
        nav.querySelector('span').textContent = 'Página ' + (page + 1);
        const [prev,next] = nav.querySelectorAll('button');
        prev.disabled = page === 0;
        next.disabled = !result.more;
        prev.onclick = () => show(key, page - 1);
        next.onclick = () => show(key, page + 1);
        if (page) panel.scrollIntoView({block:'start'});
        return;
      }
      if (key === 'history') {
        const {rows,partial} = await request('account_generations');
        if (selected !== key) return;
        panel.innerHTML = '<h2>Minhas gerações</h2><p>Histórico em texto das últimas 30 gerações registradas. Baixe os arquivos que quiser guardar enquanto estiverem disponíveis no resultado da geração.</p>';
        if (partial || !rows.length) {
          const status = document.createElement('p');
          status.textContent = partial ? 'Parte do histórico está temporariamente indisponível.' : 'Nenhuma geração registrada.';
          panel.append(status);
        }
        if (!rows.length) return;
        const list = document.createElement('ul');
        list.className = 'account-history';
        const states = {success:'Concluída',failed:'Falhou',processing:'Em andamento',rejected:'Rejeitada',reserved:'Em andamento',submitted:'Em andamento'};
        for (const row of rows) {
          const item = document.createElement('li');
          const name = document.createElement('strong');
          const detail = document.createElement('span');
          name.textContent = getCreatorDisplayName(row.model_key, row.model) || 'Modelo indisponível';
          const date = new Date(row.created_at);
          detail.textContent = [Number.isNaN(date.getTime()) ? '' : date.toLocaleString('pt-BR'), states[row.status] || row.status, Number(row.credits) > 0 ? `${row.credits} créditos` : ''].filter(Boolean).join(' · ');
          item.append(name,detail);
          list.append(item);
        }
        panel.append(list);
        return;
      }

      const {accounts} = await request('account_billing');
      if (selected !== key) return;
      panel.innerHTML = '<h2>Faturas e assinatura</h2><p>Abra o portal seguro da Stripe para visualizar faturas e gerenciar ou cancelar sua assinatura.</p>';
      if (!accounts.length) {
        const message = document.createElement('p');
        message.textContent = 'Nenhuma assinatura GhostPhone vinculada a esta conta foi localizada.';
        const plansButton = document.createElement('button');
        plansButton.type = 'button';
        plansButton.textContent = 'Planos e assinatura';
        plansButton.onclick = openGhostPlansModal;
        panel.append(message,plansButton);
        return;
      }
      const status = document.createElement('p');
      status.setAttribute('role','status');
      function portalButton(label, account, subscription) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = label;
        button.onclick = async () => {
          button.disabled = true;
          status.textContent = 'Abrindo a Stripe…';
          try {
            const {url} = await request('account_billing_portal', {
              account_id:account.id, subscription_id:subscription?.id
            });
            if (new URL(url).origin !== 'https://billing.stripe.com') throw Error();
            location.assign(url);
          } catch { status.textContent = 'O portal de cobrança está indisponível agora. Tente novamente.'; }
          finally { button.disabled = false; }
        };
        return button;
      }
      const labels = {active:'Ativa',trialing:'Em avaliação',past_due:'Pagamento pendente',unpaid:'Pagamento em aberto',canceled:'Cancelada'};
      for (const account of accounts) {
        const card = document.createElement('section');
        card.className = 'account-card';
        const title = document.createElement('h3');
        title.textContent = 'GhostPhone · ' + account.label;
        card.append(title,portalButton('Ver faturas e pagamentos',account));
        for (const subscription of account.subscriptions || []) {
          const summary = document.createElement('p');
          const state = subscription.cancel_scheduled ? 'Cancelamento agendado' : labels[subscription.status];
          summary.textContent = state ? subscription.label + ' · ' + state : subscription.label;
          card.append(summary);
          if (['active','trialing','past_due','unpaid'].includes(subscription.status) && !subscription.cancel_scheduled) {
            card.append(portalButton('Cancelar assinatura',account,subscription));
          }
        }
        panel.append(card);
      }
      panel.append(status);
    } catch (error) {
      if (turn === revision && selected === key) panel.querySelector('[role="status"]').textContent = error.message;
    }
  }

  section.addEventListener('click', event => {
    const button = event.target.closest('[data-account]');
    if (button) show(button.dataset.account);
  });
  show(location.hash === '#minha-conta' ? 'billing' : 'profile');
}
