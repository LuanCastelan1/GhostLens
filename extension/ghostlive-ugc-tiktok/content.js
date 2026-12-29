'use strict';

let activeConfig = null;
let autoPinTimer = null;
let sessionTimer = null;
let resumeTimer = null;
let chatObserver = null;
let violationObserver = null;
let livePausedByGuard = false;
let chatReplyCount = 0;
let sessionEndsAt = 0;
let sessionCountToday = 0;
let overlayVisible = true;
const repliedMessages = new Set();

const VIOLATION_PATTERNS = [
  /viola[cç][aã]o/i,
  /n[ií]vel\s*[123]/i,
  /level\s*[123]/i,
  /pr[eé]-?gravad/i,
  /pre-?recorded/i,
  /conte[uú]do repetitivo/i,
  /repetitive content/i,
  /visibility restricted/i,
  /alcance reduzido/i,
  /aviso de diretriz/i,
  /community guidelines/i,
  /live.*suspend/i,
  /interrompid/i
];

function injectVirtualCamScript() {
  if (document.getElementById('ghostlive-virtual-cam-script')) return;
  const s = document.createElement('script');
  s.id = 'ghostlive-virtual-cam-script';
  s.src = chrome.runtime.getURL('page-virtual-cam.js');
  (document.head || document.documentElement).appendChild(s);
}

function shuffleArray(list) {
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function ensureHud() {
  let hud = document.getElementById('ghostlive-hud');
  if (hud) return hud;
  hud = document.createElement('div');
  hud.id = 'ghostlive-hud';
  hud.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:2147483647;background:#0c0d12;border:1px solid rgba(190,242,100,0.45);border-radius:12px;padding:10px 12px;color:#f8fafc;font-family:-apple-system,sans-serif;font-size:11.5px;width:260px;box-shadow:0 12px 30px rgba(0,0,0,0.6);';
  hud.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
      <strong style="color:#bef264;letter-spacing:.03em;">🔴 GHOSTLIVE UGC</strong>
      <span id="glHudState" style="font-size:10px;padding:2px 6px;border-radius:999px;background:rgba(190,242,100,0.14);color:#bef264;">ATIVO</span>
    </div>
    <div id="glHudClip" style="color:#cbd5e1;margin-bottom:3px;">Cena: aguardando...</div>
    <div id="glHudTimer" style="color:#94a3b8;margin-bottom:3px;">Timer: livre</div>
    <div id="glHudChat" style="color:#94a3b8;margin-bottom:8px;">Chat IA: 0 respostas</div>
    <div style="display:flex;gap:6px;">
      <button id="glHudOverlayBtn" type="button" style="flex:1;background:#1c1e28;border:1px solid rgba(190,242,100,0.35);color:#bef264;border-radius:7px;padding:6px;font-weight:700;cursor:pointer;font-size:10.5px;">🖼️ Banner</button>
      <button id="glHudStopBtn" type="button" style="flex:1.2;background:#1c1e28;border:1px solid rgba(248,113,113,0.45);color:#fca5a5;border-radius:7px;padding:6px;font-weight:700;cursor:pointer;font-size:10.5px;">⏹ Encerrar</button>
    </div>
  `;
  document.body.appendChild(hud);
  document.getElementById('glHudStopBtn').onclick = () => triggerEmergencyStop('Pausa manual pelo operador', false);
  document.getElementById('glHudOverlayBtn').onclick = () => {
    overlayVisible = !overlayVisible;
    window.postMessage({ type: 'GHOSTLIVE_TOGGLE_OVERLAY', visible: overlayVisible }, '*');
    document.getElementById('glHudOverlayBtn').textContent = overlayVisible ? '🖼️ Banner ON' : '🖼️ Banner OFF';
  };
  return hud;
}

function updateHud(fields = {}) {
  const hud = ensureHud();
  if (!hud) return;
  if (fields.stateText) {
    const el = document.getElementById('glHudState');
    if (el) {
      el.textContent = fields.stateText;
      el.style.color = fields.alert ? '#fca5a5' : '#bef264';
      el.style.background = fields.alert ? 'rgba(248,113,113,0.18)' : 'rgba(190,242,100,0.14)';
    }
  }
  if (fields.clipText) {
    const el = document.getElementById('glHudClip');
    if (el) el.textContent = fields.clipText;
  }
  if (fields.timerText) {
    const el = document.getElementById('glHudTimer');
    if (el) el.textContent = fields.timerText;
  }
  if (fields.chatText) {
    const el = document.getElementById('glHudChat');
    if (el) el.textContent = fields.chatText;
  }
}

function scheduleAutoResume() {
  if (!activeConfig || !activeConfig.autoResumeEnabled) return;
  const maxSessions = Math.max(1, Number(activeConfig.maxSessionsPerDay) || 4);
  if (sessionCountToday >= maxSessions) {
    updateHud({ timerText: `Limite diário (${maxSessions} sessões) atingido` });
    return;
  }
  const cooldownMin = Math.max(5, Number(activeConfig.resumeCooldownMin) || 20);
  const resumeAt = Date.now() + cooldownMin * 60 * 1000;
  updateHud({ stateText: 'DESCANSO', alert: false, timerText: `Retomando em ${cooldownMin} min...` });

  if (resumeTimer) clearInterval(resumeTimer);
  resumeTimer = setInterval(() => {
    const remMs = resumeAt - Date.now();
    if (remMs > 0) {
      updateHud({ timerText: `Retomando em ${Math.ceil(remMs / 60000)} min...` });
      return;
    }
    clearInterval(resumeTimer);
    resumeTimer = null;

    const nextCfg = {
      ...activeConfig,
      playlist: activeConfig.shuffleOnResume !== false
        ? shuffleArray(activeConfig.playlist || [])
        : activeConfig.playlist
    };
    setupAutomation(nextCfg);

    setTimeout(() => {
      const goLiveBtn = Array.from(document.querySelectorAll('button')).find((b) =>
        /go live|iniciar live|transmitir ao vivo|start live/i.test(b.textContent)
      );
      if (goLiveBtn) {
        goLiveBtn.click();
      } else {
        updateHud({ clipText: '⚠️ Clique em Iniciar LIVE no painel' });
      }
    }, 1200);
  }, 5000);
}

function triggerEmergencyStop(reason, allowAutoResume = false) {
  if (livePausedByGuard) return;
  livePausedByGuard = true;
  if (autoPinTimer) clearInterval(autoPinTimer);
  if (sessionTimer) clearInterval(sessionTimer);
  if (chatObserver) chatObserver.disconnect();
  window.postMessage({ type: 'GHOSTLIVE_CAM_CONFIG', config: { virtualCamEnabled: false, playlist: [] } }, '*');

  const endBtn = Array.from(document.querySelectorAll('button')).find((b) =>
    /end live|encerrar|parar transmiss[aã]o|stop live/i.test(b.textContent)
  );
  if (endBtn) endBtn.click();

  setTimeout(() => {
    const confirmBtn = Array.from(document.querySelectorAll('[role="dialog"] button, [class*="modal"] button')).find((b) =>
      /confirm|encerrar|sim|yes|end/i.test(b.textContent)
    );
    if (confirmBtn) confirmBtn.click();
  }, 600);

  updateHud({
    stateText: allowAutoResume ? 'PAUSA' : 'BLOQUEADO',
    alert: !allowAutoResume,
    clipText: `🛡️ ${reason}`
  });

  // Nunca retoma se foi parado por violação/alerta!
  if (allowAutoResume) {
    scheduleAutoResume();
  }
}

function detectProfileAndProducts() {
  const profileEl = document.querySelector('[data-testid*="streamer-name"], [class*="streamer"] [class*="name"], [class*="shop-name"], header [class*="nickname"]');
  const profileName = profileEl ? profileEl.textContent.trim() : '';

  const productNodes = Array.from(document.querySelectorAll('[class*="product-item"], [class*="goods-item"], [data-e2e*="product"]'));
  const products = [];
  const seen = new Set();
  for (const node of productNodes) {
    const titleEl = node.querySelector('[class*="title"], [class*="name"], span, p');
    const title = titleEl ? titleEl.textContent.trim().slice(0, 90) : '';
    if (!title || seen.has(title)) continue;
    seen.add(title);
    const text = node.textContent.toLowerCase();
    products.push({
      title,
      pinned: text.includes('pinned') || text.includes('fixado')
    });
    if (products.length >= 30) break;
  }
  return { profileName, products };
}

function tryAutoPin(targetTitle) {
  if (!targetTitle || livePausedByGuard) return;
  const needle = targetTitle.toLowerCase();
  const cards = Array.from(document.querySelectorAll('[class*="product-item"], [class*="goods-item"], [data-e2e*="product"]'));
  for (const card of cards) {
    if (!card.textContent.toLowerCase().includes(needle)) continue;
    const btn = Array.from(card.querySelectorAll('button')).find((b) => /pin|fixar/i.test(b.textContent));
    if (btn && !/unpin|desfixar/i.test(btn.textContent)) {
      btn.click();
      return;
    }
  }
}

function buildSmartReply(question, cfg) {
  const q = question.toLowerCase();
  if (/http|www\.|golpe|fake|lixo|bosta|merda/.test(q)) return null;
  const name = cfg.selectedProduct || cfg.productTitle || 'esse produto';
  const price = cfg.productPrice ? `está por ${cfg.productPrice} na oferta da live` : 'está com preço promocional na sacolinha da live';
  const benefits = cfg.productBenefits ? ` ${cfg.productBenefits}` : '';
  const pick = (arr) => arr[chatReplyCount % arr.length];

  if (/pre[cç]o|valor|quanto|custa/.test(q)) {
    return pick([
      `Oi! O ${name} ${price}. Toca na sacolinha fixada para garantir o seu!`,
      `O ${name} ${price} agora! Só clicar na sacolinha laranja aqui embaixo.`
    ]);
  }
  if (/frete|entrega|envio|chega|prazo/.test(q)) {
    return pick([
      `Envio rápido direto pelo TikTok Shop!${benefits ? ' ' + benefits : ' Confere o prazo pelo seu CEP na sacolinha.'}`,
      `Despacho imediato pela plataforma!${benefits ? ' ' + benefits : ' Coloca seu CEP na sacolinha para ver o dia certinho.'}`
    ]);
  }
  if (/link|onde|comprar|sacolinha/.test(q)) {
    return pick([
      `O link oficial do ${name} está fixado na sacolinha laranja da live!`,
      `É só clicar no carrinho/sacolinha aqui na tela que já abre o ${name}.`
    ]);
  }
  if (/funciona|bom|serve|tamanho|cor|garantia/.test(q)) {
    return pick([
      `Sim! O ${name} é excelente.${benefits || ' Todos os detalhes e opções estão na sacolinha.'}`,
      `Vale muito a pena!${benefits || ` Dá uma olhada nas variações do ${name} na sacolinha.`}`
    ]);
  }
  return null;
}

function sendChatReply(text) {
  if (livePausedByGuard) return;
  const input = document.querySelector('textarea[placeholder*="message" i], textarea[placeholder*="mensagem" i], input[placeholder*="comentar" i], div[contenteditable="true"]');
  if (!input) return;
  if (input.isContentEditable) {
    input.textContent = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  } else {
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
  const sendBtn = Array.from(document.querySelectorAll('button')).find((b) => /send|enviar/i.test(b.textContent));
  if (sendBtn) {
    sendBtn.click();
    chatReplyCount += 1;
    updateHud({ chatText: `Chat IA: ${chatReplyCount} resposta(s)` });
  }
}

window.addEventListener('message', (ev) => {
  if (ev.source !== window || !ev.data || ev.data.type !== 'GHOSTLIVE_CAM_CLIP_CHANGED') return;
  updateHud({ clipText: `Cena #${ev.data.index + 1}/${ev.data.total}: ${ev.data.title}` });
});

function setupAutomation(cfg) {
  activeConfig = cfg;
  livePausedByGuard = false;
  sessionCountToday += 1;
  if (resumeTimer) { clearInterval(resumeTimer); resumeTimer = null; }
  injectVirtualCamScript();
  ensureHud();
  updateHud({ stateText: `ATIVO (${sessionCountToday}/${cfg.maxSessionsPerDay || 4})`, alert: false });

  setTimeout(() => {
    window.postMessage({ type: 'GHOSTLIVE_CAM_CONFIG', config: cfg }, '*');
  }, 400);

  if (autoPinTimer) clearInterval(autoPinTimer);
  if (cfg.autoPin && (cfg.selectedProduct || cfg.productTitle)) {
    const intervalMs = Math.max(30, Number(cfg.autoPinSeconds) || 180) * 1000;
    tryAutoPin(cfg.selectedProduct || cfg.productTitle);
    autoPinTimer = setInterval(() => {
      tryAutoPin(cfg.selectedProduct || cfg.productTitle);
    }, intervalMs);
  }

  if (sessionTimer) clearInterval(sessionTimer);
  const maxMin = Number(cfg.maxDurationMin) || 0;
  if (maxMin > 0) {
    sessionEndsAt = Date.now() + maxMin * 60 * 1000;
    sessionTimer = setInterval(() => {
      if (livePausedByGuard) return;
      const remMs = sessionEndsAt - Date.now();
      if (remMs <= 0) {
        triggerEmergencyStop(`Sessão de ${maxMin} min concluída`, Boolean(cfg.autoResumeEnabled));
        return;
      }
      const mins = Math.ceil(remMs / 60000);
      updateHud({ timerText: `Timer: ${mins} min restantes` });
    }, 5000);
    updateHud({ timerText: `Timer: ${maxMin} min restantes` });
  } else {
    updateHud({ timerText: 'Timer: livre' });
  }

  if (violationObserver) violationObserver.disconnect();
  if (cfg.autoStopOnViolation !== false) {
    violationObserver = new MutationObserver((mutations) => {
      if (livePausedByGuard) return;
      for (const m of mutations) {
        for (const node of m.addedNodes) {
          if (!node || node.id === 'ghostlive-hud' || node.closest?.('#ghostlive-hud')) continue;
          const txt = String(node.textContent || '').trim();
          if (!txt || txt.length > 400) continue;
          if (VIOLATION_PATTERNS.some((re) => re.test(txt))) {
            triggerEmergencyStop('Alerta/Violação detectada no TikTok!', false);
            return;
          }
        }
      }
    });
    violationObserver.observe(document.body, { childList: true, subtree: true });
  }

  if (chatObserver) chatObserver.disconnect();
  if (cfg.autoChat) {
    const chatBox = document.querySelector('[class*="chat-list"], [class*="comment-list"], [data-e2e*="chat"]');
    if (chatBox) {
      chatObserver = new MutationObserver((mutations) => {
        if (livePausedByGuard) return;
        for (const m of mutations) {
          for (const node of m.addedNodes) {
            const msg = node?.textContent?.trim();
            if (!msg || msg.length > 220 || repliedMessages.has(msg)) continue;
            const reply = buildSmartReply(msg, cfg);
            if (!reply) continue;
            repliedMessages.add(msg);
            const delayMs = (Math.max(2, Number(cfg.humanDelaySec) || 6) + Math.floor(Math.random() * 5)) * 1000;
            setTimeout(() => sendChatReply(reply), delayMs);
          }
        }
      });
      chatObserver.observe(chatBox, { childList: true, subtree: true });
    }
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'GHOSTLIVE_DETECT') {
    sendResponse(detectProfileAndProducts());
    return true;
  }
  if (msg?.type === 'GHOSTLIVE_APPLY') {
    setupAutomation(msg.config);
    sendResponse({ ok: true });
    return true;
  }
  return false;
});
