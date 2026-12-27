(() => {
  'use strict';

  const termsVersion = '2026-12-15';
  const groups = [
    ['Tipo de corpo', ['Esbelto', 'Atlético / fit', 'Curvilíneo', 'Plus size / BBW', 'Médio']],
    ['Detalhes do corpo', ['Busto pequeno', 'Busto médio', 'Busto grande', 'Coxas grossas', 'Quadril largo', 'Cintura marcada', 'Definição muscular']],
    ['Tom de pele', ['Muito claro', 'Claro', 'Médio / pardo', 'Bronzeado', 'Escuro', 'Muito escuro']],
    ['Cor do cabelo', ['Preto', 'Castanho', 'Loiro', 'Ruivo', 'Grisalho', 'Rosa']],
    ['Textura e corte', ['Liso', 'Ondulado', 'Cacheado', 'Crespo', 'Curto', 'Médio', 'Longo', 'Franja']],
    ['Cor dos olhos', ['Castanhos', 'Mel', 'Verdes', 'Azuis', 'Cinza', 'Heterocromia']],
    ['Traços de identidade', ['Sardas', 'Vitiligo', 'Pintas', 'Covinhas', 'Tatuagens', 'Cicatrizes', 'Piercings']],
    ['Estética inicial', ['Natural', 'Editorial', 'Esportiva', 'Streetwear', 'Gótica', 'Elegante', 'Casual']]
  ];
  const terms = [
    ['O serviço', 'A encomenda consiste em preparar um LoRA personalizado e associá-lo à musa na conta GhostLens. O prazo estimado é de 3 a 5 dias após aprovação da ficha e confirmação do pagamento com saldo da conta GhostLens. O valor é confirmado com o suporte. Baixar a ficha não inicia o treinamento nem movimenta saldo.'],
    ['Licença de uso', 'Após a entrega, a conta contratante recebe uma licença pessoal e intransferível para gerar imagens com esse LoRA no GhostLens, conforme as condições acertadas no pedido. O arquivo do LoRA fica na infraestrutura usada pelo GhostLens, vinculado à conta. A contratação não inclui download, revenda, compartilhamento de acesso ou uso do arquivo em outras ferramentas.'],
    ['Idade e direitos de imagem', 'O contratante declara ter pelo menos 18 anos e afirma que as referências representam uma personagem fictícia adulta, e inédita ou que solicitou ao GhostLens a criação dessa personagem. O serviço não aceita referências de pessoas reais. O suporte pode solicitar comprovação ou recusar material inadequado.'],
    ['Imagens para público adulto', 'Algumas gerações podem ser classificadas como 18+. Qualquer uso adulto deve seguir as regras da plataforma. São proibidas representações sexuais de menores ou pessoas de idade ambígua, conteúdo íntimo sem consentimento e uso enganoso da identidade de terceiros. Quando enviar referências, a personagem deve estar vestida nas duas fotos.'],
    ['Referências e armazenamento', 'As fotos são lidas no navegador para montar a ficha. Elas são enviadas apenas quando você decide compartilhar o arquivo com o suporte. O GhostLens usa a ficha e as referências para avaliar o pedido, preparar o LoRA, prestar assistência e manter o LoRA disponível nos termos contratados. Você pode solicitar informações sobre o tratamento, correção ou exclusão pelo suporte, observadas as obrigações aplicáveis.']
  ];
  const checks = [
    'Tenho 18 anos ou mais e confirmo que a musa é uma personagem fictícia adulta.',
    'Tenho direito de usar as eventuais fotos enviadas e elas retratam uma musa fictícia inédita. Li as regras sobre conteúdo adulto e consentimento.',
    'Li os termos do LoRA. Concordo com o uso dentro do GhostLens e com o tratamento da ficha para atender meu pedido.'
  ];
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char =>
    ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[char]);
  const renderTerms = () => terms.map(([title,text]) => `<h3>${escape(title)}</h3><p>${escape(text)}</p>`).join('');
  const maxTattooCount = 3;
  const tattooFields = Array.from({ length: maxTattooCount }, (_, i) => i + 1);
  const renderFields = () => groups.map(([title, choices], index) => `
    <fieldset class="lora-intake-group">
      <legend>${escape(title)}</legend>
      <div class="lora-intake-chips">${choices.map(choice => `
        <label><input type="checkbox" name="dna-${index}" value="${escape(choice)}" ${choice === 'Tatuagens' ? 'data-lora-tattoos' : ''}>
          <span>${escape(choice)}${choice === 'Tatuagens' ? ' · não recomendado' : ''}</span></label>`).join('')}
        <label><input type="checkbox" data-lora-other="other-${index}" aria-controls="lora-intake-other-${index}"><span>Outros</span></label>
      </div>
      <label class="lora-intake-extra" id="lora-intake-other-${index}" hidden>Outros detalhes de ${escape(title.toLocaleLowerCase('pt-BR'))}
        <input name="other-${index}" maxlength="180" disabled>
      </label>
      ${choices.includes('Tatuagens') ? `
        <div class="lora-intake-extra lora-intake-tattoos" data-lora-tattoo-fields hidden>
          <p>Tatuagens não são recomendadas, pois podem variar entre as gerações. Informe até ${maxTattooCount} e descreva o local e o desenho de cada uma.</p>
          <label>Quantidade de tatuagens
            <select name="tattoo_count" disabled>${tattooFields.map(i => `<option value="${i}">${i}</option>`).join('')}</select>
          </label>
          ${tattooFields.map(i => `<label data-lora-tattoo-index="${i}" hidden>Tatuagem ${i}
            <input name="tattoo_${i}" maxlength="180" placeholder="Ex.: flor pequena no ombro esquerdo" disabled>
          </label>`).join('')}
        </div>` : ''}
    </fieldset>`).join('');

  function readChoices(data) {
    const choices = groups.flatMap(([title], index) => {
      const selected = data.getAll(`dna-${index}`).filter(choice => choice !== 'Tatuagens');
      const other = data.get(`other-${index}`);
      if (other !== null && !other.trim()) throw new Error(`Descreva a opção Outros em ${title.toLocaleLowerCase('pt-BR')}.`);
      if (other) selected.push(other.trim());
      return selected.length ? [[title, selected.join(', ')]] : [];
    });

    const tattooCount = data.get('tattoo_count');
    if (tattooCount !== null) {
      const count = Number(tattooCount);
      if (!Number.isInteger(count) || count < 1 || count > maxTattooCount) {
        throw new Error(`Informe entre uma e ${maxTattooCount} tatuagens.`);
      }
      const tattoos = tattooFields.slice(0, count).map(i => String(data.get(`tattoo_${i}`) || '').trim());
      if (tattoos.some(text => !text)) throw new Error('Descreva o local e o desenho de cada tatuagem selecionada.');
      choices.push(['Tatuagens', tattoos.map((text, i) => `${i + 1}. ${text}`).join('\n')]);
    }
    return choices;
  }

  let page;
  let details;
  let prepared;

  async function imageReference(file) {
    if (!file || !/^image\/(jpeg|png|webp)$/.test(file.type) || file.size > 15 * 1024 * 1024) {
      throw new Error('Escolha duas fotos JPG, PNG ou WebP de até 15 MB cada.');
    }
    let bitmap;
    try {
      bitmap = await createImageBitmap(file);
      const scale = Math.min(1, 2560 / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext('2d', { alpha: false });
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg', 0.93);
    } catch {
      throw new Error('Não consegui abrir uma das fotos. Exporte em JPG e envie novamente.');
    } finally {
      bitmap?.close();
    }
  }

  function buildPage() {
    const root = document.createElement('section');
    root.className = 'lora-intake';
    root.innerHTML = `
      <header class="lora-intake-intro">
        <h3>Prepare a ficha da sua musa</h3>
        <p>Baixe a ficha e anexe o arquivo na conversa com o suporte pelo WhatsApp. Entrega estimada em 3 a 5 dias após aprovação da ficha e confirmação do pagamento.</p>
      </header>
      <form class="lora-intake-form">
        <fieldset class="lora-intake-card">
          <legend>Identificação e fotos</legend>
          <label>Nome da musa <input name="muse" maxlength="100" required></label>
          <p><strong>Não criamos LoRAs de pessoas reais.</strong> Envie fotos de uma musa fictícia, adulta e inédita ou peça à equipe GhostLens para criar a sua.</p>
          <div class="lora-intake-photos">
            <label>Foto do rosto <input name="face" type="file" accept="image/jpeg,image/png,image/webp" required>
              <small>De frente, com boa luz, cabelo e rosto visíveis.</small></label>
            <label>Foto de corpo inteiro <input name="body" type="file" accept="image/jpeg,image/png,image/webp" required>
              <small>Com roupa, em pose neutra e com a cabeça e os pés visíveis.</small></label>
          </div>
          <p data-photo-guide>Use a mesma musa nas duas fotos, de preferência sem filtros, com apenas uma personagem por imagem.</p>
          <div class="lora-intake-checks">
            <label><input name="create_muse" type="checkbox"><span>Não tenho musa pronta. Quero que o GhostLens crie uma musa inédita <strong>+ R$ 25,00 · 2.500 créditos</strong></span></label>
          </div>
          <p data-create-guide hidden>Preencha o DNA visual abaixo. O adicional de criação é acertado com o suporte junto com o pedido de LoRA.</p>
        </fieldset>
        <fieldset class="lora-intake-card">
          <legend>DNA visual</legend>
          <p>Marque os traços que você quer preservar. Você pode escolher mais de um.</p>
          ${renderFields()}
          <label>Outros detalhes da musa
            <textarea name="details" rows="3" maxlength="1200" placeholder="Ex.: pele com textura natural, sardas concentradas no nariz e mecha clara do lado esquerdo"></textarea>
          </label>
          <label>O que evitar ou manter fora das gerações
            <textarea name="avoid" rows="2" maxlength="600" placeholder="Ex.: não mudar a cor dos olhos e não incluir tatuagens"></textarea>
          </label>
        </fieldset>
        <fieldset class="lora-intake-card">
          <legend>Termos do pedido</legend>
          <details class="lora-intake-terms"><summary>Ler termos de criação e uso do LoRA</summary>${renderTerms()}</details>
          <div class="lora-intake-checks">${checks.map(text => `<label><input type="checkbox" required><span>${escape(text)}</span></label>`).join('')}</div>
        </fieldset>
        <div class="lora-intake-actions">
          <button type="submit" class="lora-intake-primary">Revisar ficha</button>
          
        </div>
        <p role="status" aria-live="polite"></p>
      </form>
      <dialog class="lora-intake-dialog" aria-labelledby="lora-intake-review">
        <h3 id="lora-intake-review">Confirme os dados da sua musa</h3>
        <div data-lora-review></div>
        <label class="lora-intake-confirm"><input type="checkbox" data-lora-confirm> <span data-confirm-text></span></label>
        <div class="lora-intake-actions">
          <button type="button" data-lora-close>Voltar e editar</button>
          <button type="button" class="lora-intake-primary" data-lora-download disabled>Baixar ficha técnica</button>
        </div>
      </dialog>`;

    const form = root.querySelector('form');
    const dialog = root.querySelector('dialog');
    const status = form.querySelector('[role="status"]');
    const confirm = dialog.querySelector('[data-lora-confirm]');
    const download = dialog.querySelector('[data-lora-download]');
    const submit = form.querySelector('[type="submit"]');
    const tattooToggle = form.querySelector('[data-lora-tattoos]');
    const tattooSection = form.querySelector('[data-lora-tattoo-fields]');
    const count = form.elements.tattoo_count;
    const createMuse = form.elements.create_muse;
    const photos = form.querySelector('.lora-intake-photos');

    function updateReferences() {
      photos.hidden = createMuse.checked;
      form.querySelector('[data-photo-guide]').hidden = createMuse.checked;
      form.querySelector('[data-create-guide]').hidden = !createMuse.checked;
      for (const input of photos.querySelectorAll('input')) {
        input.disabled = createMuse.checked;
        input.required = !createMuse.checked;
      }
    }
    updateReferences();

    function updateTattoos() {
      tattooSection.hidden = !tattooToggle.checked;
      count.disabled = tattooSection.hidden;
      for (const row of tattooSection.querySelectorAll('[data-lora-tattoo-index]')) {
        const input = row.querySelector('input');
        row.hidden = tattooSection.hidden || Number(row.dataset.loraTattooIndex) > Number(count.value);
        input.disabled = row.hidden;
        input.required = !row.hidden;
      }
    }

    form.addEventListener('change', event => {
      if (event.target === createMuse) updateReferences();
      const other = event.target.dataset.loraOther;
      if (other) {
        const input = form.elements[other];
        input.closest('label').hidden = !event.target.checked;
        input.disabled = !event.target.checked;
        input.required = event.target.checked;
        if (event.target.checked) input.focus();
      }
      if (event.target === tattooToggle || event.target === count) updateTattoos();
    });


    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (submit.disabled) return;
      submit.disabled = true;
      status.textContent = 'Preparando a ficha…';
      try {
        const data = new FormData(form);
        const muse = String(data.get('muse') || '').trim();
        if (!muse) throw new Error('Preencha o nome da musa.');
        const choices = readChoices(data);
        const wantsCreation = data.has('create_muse');
        let images = [];
        if (!wantsCreation) {
          const face = data.get('face');
          const body = data.get('body');
          if (face.name === body.name && face.size === body.size && face.lastModified === body.lastModified) {
            throw new Error('Envie uma foto de rosto e outra de corpo inteiro.');
          }
          images = await Promise.all([imageReference(face), imageReference(body)]);
        }
        if (!root.isConnected) return;
        prepared = {
          muse, account: details.email || '', origin: wantsCreation ? 'Musa criada pelo GhostLens · adicional de R$ 25,00 (2.500 créditos)' : 'Musa fictícia fornecida pelo cliente',
          wantsCreation,
          choices,
          details: String(data.get('details')).trim(), avoid: String(data.get('avoid')).trim(), images,
          acceptedAt: new Date().toISOString()
        };
        dialog.querySelector('[data-confirm-text]').textContent = wantsCreation
          ? 'Conferi o DNA e o adicional de criação da musa.'
          : 'Conferi o DNA e as duas fotos da musa.';
        confirm.checked = false;
        download.disabled = true;
        dialog.querySelector('[data-lora-review]').innerHTML = reviewHtml(prepared);
        status.textContent = '';
        dialog.showModal();
      } catch (error) {
        status.textContent = error.message || 'Não foi possível preparar a ficha.';
      } finally {
        submit.disabled = false;
      }
    });

    confirm.addEventListener('change', () => { download.disabled = !confirm.checked; });
    dialog.querySelector('[data-lora-close]').addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => {
      prepared = null;
      dialog.querySelector('[data-lora-review]').replaceChildren();
    });
    download.addEventListener('click', () => {
      if (!prepared || !confirm.checked) return;
      exportFicha(prepared);
      dialog.close();
      const contact = document.createElement('a');
      contact.href = supportUrl(prepared);
      contact.target = '_blank';
      contact.rel = 'noopener noreferrer';
      contact.style.color = '#bef264';
      contact.textContent = 'Abrir WhatsApp do GhostLens';
      status.replaceChildren('Ficha baixada. Anexe o arquivo manualmente na conversa. ', contact);
      contact.focus();
    });
    return root;
  }

  function reviewHtml(ficha) {
    return `
      <dl class="lora-intake-data">
        <dt>Musa</dt><dd>${escape(ficha.muse)}</dd>
        ${ficha.account ? `<dt>Conta GhostLens</dt><dd>${escape(ficha.account)}</dd>` : ''}
        <dt>Origem da identidade</dt><dd>${escape(ficha.origin)}</dd>
        ${ficha.choices.map(([key, value]) => `<dt>${escape(key)}</dt><dd>${escape(value)}</dd>`).join('')}
        ${ficha.details ? `<dt>Outros detalhes</dt><dd>${escape(ficha.details)}</dd>` : ''}
        ${ficha.avoid ? `<dt>Evitar nas gerações</dt><dd>${escape(ficha.avoid)}</dd>` : ''}
      </dl>
      <div class="lora-intake-photos">${ficha.images.map((image, i) => `
        <figure><img src="${image}" alt="${i ? 'Referência de corpo' : 'Referência de rosto'}">
        <figcaption>${i ? 'Corpo inteiro' : 'Rosto'}</figcaption></figure>`).join('')}</div>`;
  }

  function supportUrl(ficha) {
    const pedido = ficha.wantsCreation
      ? 'Quero encomendar o LoRA e a criação de uma musa inédita com o adicional de 2.500 créditos (R$ 25,00).'
      : 'Quero encomendar apenas o LoRA da minha musa. Já tenho as duas fotos de referência.';
    return 'https://wa.me/5517988470843?text=' + encodeURIComponent('Olá, GhostLens! ' + pedido + ' Vou anexar a ficha técnica.');
  }

  function exportFicha(ficha) {
    const content = `<!doctype html><html lang="pt-BR"><meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
      <title>Ficha LoRA GhostLens · ${escape(ficha.muse)}</title>
      <style>
        body{font:16px/1.5 system-ui,sans-serif;color:#222;max-width:850px;margin:auto;padding:24px}
        dl{display:grid;grid-template-columns:minmax(100px,1fr) 2fr;gap:6px 12px}
        dt{font-weight:700}dd{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
        .lora-intake-photos{display:grid;grid-template-columns:1fr 1fr;gap:16px}
        figure{margin:0;break-inside:avoid}img{width:100%;height:280px;object-fit:contain;background:#f2f3f3}
        h3{break-after:avoid}li{margin:6px 0}
      </style>
      <h1>Ficha técnica de LoRA · GhostLens</h1>
      ${reviewHtml(ficha)}
      <h2>Confirmações do solicitante</h2>
      <p>Ficha revisada em ${escape(ficha.acceptedAt)} · Termos v${termsVersion}</p>
      <ul>${checks.map(text => `<li>${escape(text)}</li>`).join('')}</ul>
      <h2>Termos aceitos</h2>${renderTerms()}
      </html>`;
    const slug = ficha.muse.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'musa';
    const url = URL.createObjectURL(new Blob([content], { type: 'text/html;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `ghostlens-lora-${slug}.html`;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  window.renderLoraIntake = (grid, account) => {
    if (!page || details?.email !== account.email) page = buildPage();
    details = account;
    const name = page.querySelector('[name="muse"]');
    if (!name.value && account.name) name.value = account.name;
    grid.style.display = 'block';
    grid.style.gridTemplateColumns = '';
    grid.style.flexDirection = '';
    grid.style.gap = '';
    grid.replaceChildren(page);
  };
})();
