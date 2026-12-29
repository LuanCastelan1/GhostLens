'use strict';

const txtConfig = document.getElementById('txtConfig');
const lblClips = document.getElementById('lblClips');
const profileInfo = document.getElementById('profileInfo');
const selProduct = document.getElementById('selProduct');
const statusEl = document.getElementById('status');
const chkCam = document.getElementById('chkCam');
const chkPin = document.getElementById('chkPin');
const chkChat = document.getElementById('chkChat');
const chkGuard = document.getElementById('chkGuard');
const numMaxMin = document.getElementById('numMaxMin');
const chkAutoResume = document.getElementById('chkAutoResume');
const numCooldownMin = document.getElementById('numCooldownMin');
const numMaxSessions = document.getElementById('numMaxSessions');

let currentConfig = null;

function setStatus(msg, err = false) {
  statusEl.textContent = msg;
  statusEl.style.color = err ? '#f87171' : '#bef264';
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function loadSaved() {
  const data = await chrome.storage.local.get(['ghostliveConfig', 'ghostliveSelectedProduct']);
  if (data.ghostliveConfig) {
    currentConfig = data.ghostliveConfig;
    txtConfig.value = JSON.stringify(currentConfig, null, 2);
    lblClips.textContent = `${(currentConfig.playlist || []).length} cena(s)`;
    chkCam.checked = currentConfig.virtualCamEnabled !== false;
    chkPin.checked = currentConfig.autoPin !== false;
    chkChat.checked = currentConfig.autoChat !== false;
    chkGuard.checked = currentConfig.autoStopOnViolation !== false;
    numMaxMin.value = currentConfig.maxDurationMin ?? 60;
    chkAutoResume.checked = Boolean(currentConfig.autoResumeEnabled);
    numCooldownMin.value = currentConfig.resumeCooldownMin ?? 20;
    numMaxSessions.value = currentConfig.maxSessionsPerDay ?? 4;
  }
  if (data.ghostliveSelectedProduct) {
    const opt = document.createElement('option');
    opt.value = data.ghostliveSelectedProduct;
    opt.textContent = data.ghostliveSelectedProduct;
    opt.selected = true;
    selProduct.appendChild(opt);
  }
}

document.getElementById('btnImportJson').addEventListener('click', async () => {
  try {
    const parsed = JSON.parse(txtConfig.value.trim());
    if (!parsed || !Array.isArray(parsed.playlist)) {
      throw new Error('JSON inválido: falta a lista playlist.');
    }
    currentConfig = parsed;
    await chrome.storage.local.set({ ghostliveConfig: currentConfig });
    lblClips.textContent = `${currentConfig.playlist.length} cena(s)`;
    setStatus('✅ Playlist e cérebro do produto salvos!');
  } catch (err) {
    setStatus(err.message || 'Erro ao ler JSON.', true);
  }
});

document.getElementById('btnDetect').addEventListener('click', async () => {
  try {
    const tab = await getActiveTab();
    if (!tab?.id) throw new Error('Nenhuma aba ativa.');
    const res = await chrome.tabs.sendMessage(tab.id, { type: 'GHOSTLIVE_DETECT' });
    if (!res) throw new Error('Abra o painel de live do TikTok Shop primeiro.');
    profileInfo.textContent = res.profileName ? `Perfil ativo: ${res.profileName}` : 'Perfil detectado na aba.';
    selProduct.innerHTML = '';
    const products = Array.isArray(res.products) ? res.products : [];
    if (!products.length) {
      selProduct.innerHTML = '<option value="">Nenhum produto visível na tela ainda</option>';
    } else {
      products.forEach((p) => {
        const opt = document.createElement('option');
        opt.value = p.title;
        opt.textContent = p.pinned ? `📌 ${p.title}` : p.title;
        selProduct.appendChild(opt);
      });
    }
    setStatus(`🔍 ${products.length} produto(s) encontrado(s).`);
  } catch (err) {
    setStatus(err.message || 'Falha ao detectar na aba.', true);
  }
});

document.getElementById('btnApply').addEventListener('click', async () => {
  try {
    if (!currentConfig || !currentConfig.playlist?.length) {
      throw new Error('Carregue o JSON do Studio UGC com pelo menos 1 cena.');
    }
    const selectedProduct = selProduct.value || currentConfig.productTitle || '';
    const payload = {
      ...currentConfig,
      selectedProduct,
      virtualCamEnabled: chkCam.checked,
      autoPin: chkPin.checked,
      autoChat: chkChat.checked,
      autoStopOnViolation: chkGuard.checked,
      maxDurationMin: Math.max(0, Number(numMaxMin.value) || 0),
      autoResumeEnabled: chkAutoResume.checked,
      resumeCooldownMin: Math.max(5, Number(numCooldownMin.value) || 20),
      maxSessionsPerDay: Math.max(1, Number(numMaxSessions.value) || 4)
    };
    await chrome.storage.local.set({
      ghostliveConfig: payload,
      ghostliveSelectedProduct: selectedProduct
    });
    const tab = await getActiveTab();
    if (!tab?.id) throw new Error('Nenhuma aba ativa.');
    await chrome.tabs.sendMessage(tab.id, { type: 'GHOSTLIVE_APPLY', config: payload });
    setStatus('🔴 GHOSTLIVE UGC TIKTOK ativo na aba!');
  } catch (err) {
    setStatus(err.message || 'Erro ao aplicar na aba.', true);
  }
});

loadSaved();
