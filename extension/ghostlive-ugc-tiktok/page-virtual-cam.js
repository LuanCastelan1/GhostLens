(() => {
  if (window.__ghostLiveVirtualCamInstalled) return;
  window.__ghostLiveVirtualCamInstalled = true;

  const state = {
    enabled: false,
    antiLoopVariation: true,
    mirrorAlternate: true,
    audioPitchShift: true,
    playlist: [],
    idx: 0,
    stream: null,
    audioCtx: null,
    audioDest: null,
    mediaSource: null,
    driftPhase: 0,
    overlayPosition: 'top-right',
    overlayVisible: true,
    overlayImg: null,
    overlaySrc: ''
  };

  const canvas = document.createElement('canvas');
  canvas.width = 720;
  canvas.height = 1280;
  const ctx = canvas.getContext('2d');

  const video = document.createElement('video');
  video.crossOrigin = 'anonymous';
  video.muted = false;
  video.volume = 1.0;
  video.playsInline = true;

  function ensureAudioGraph() {
    if (state.audioCtx) return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    state.audioCtx = new AudioCtx();
    state.audioDest = state.audioCtx.createMediaStreamDestination();
    state.mediaSource = state.audioCtx.createMediaElementSource(video);
    state.mediaSource.connect(state.audioDest);
  }

  function updateOverlay(src, pos) {
    state.overlayPosition = pos || 'top-right';
    if (!src) {
      state.overlaySrc = '';
      state.overlayImg = null;
      return;
    }
    if (src === state.overlaySrc && state.overlayImg) return;
    state.overlaySrc = src;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => { state.overlayImg = img; };
    img.onerror = () => { state.overlayImg = null; };
    img.src = src;
  }

  function drawOverlay() {
    if (!state.overlayVisible || !state.overlayImg) return;
    const img = state.overlayImg;
    const aspect = (img.naturalWidth || 1) / (img.naturalHeight || 1);
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.55)';
    ctx.shadowBlur = 18;
    if (state.overlayPosition === 'top-banner') {
      const w = 660;
      const h = Math.min(220, Math.round(w / aspect));
      ctx.drawImage(img, 30, 36, w, h);
    } else if (state.overlayPosition === 'bottom-card') {
      const w = 230;
      const h = Math.min(260, Math.round(w / aspect));
      ctx.drawImage(img, 28, canvas.height - h - 220, w, h);
    } else {
      const w = 220;
      const h = Math.min(260, Math.round(w / aspect));
      ctx.drawImage(img, canvas.width - w - 26, 44, w, h);
    }
    ctx.restore();
  }

  function loadClip(index) {
    if (!state.playlist.length) return;
    state.idx = index % state.playlist.length;
    const clip = state.playlist[state.idx];
    if (!clip?.url) return;
    video.src = clip.url;
    if (state.audioPitchShift) {
      const rates = [0.99, 1.0, 1.01];
      video.playbackRate = rates[state.idx % rates.length];
    } else {
      video.playbackRate = 1.0;
    }
    if (state.audioCtx && state.audioCtx.state === 'suspended') {
      state.audioCtx.resume().catch(() => {});
    }
    video.play().catch(() => {});
    window.postMessage({
      type: 'GHOSTLIVE_CAM_CLIP_CHANGED',
      index: state.idx,
      total: state.playlist.length,
      title: clip.title || `Cena ${state.idx + 1}`
    }, '*');
  }

  video.addEventListener('ended', () => {
    if (!state.enabled || !state.playlist.length) return;
    loadClip(state.idx + 1);
  });

  function drawLoop() {
    if (state.enabled && video.readyState >= 2) {
      ctx.save();
      const shouldMirror = state.mirrorAlternate && (state.idx % 2 === 1);
      if (shouldMirror) {
        ctx.translate(canvas.width, 0);
        ctx.scale(-1, 1);
      }
      if (state.antiLoopVariation) {
        state.driftPhase += 0.02;
        const scale = 1.02 + Math.sin(state.driftPhase * 0.4) * 0.006;
        const w = canvas.width * scale;
        const h = canvas.height * scale;
        const dx = (canvas.width - w) / 2 + Math.cos(state.driftPhase * 0.5) * 3;
        const dy = (canvas.height - h) / 2 + Math.sin(state.driftPhase * 0.3) * 3;
        ctx.drawImage(video, dx, dy, w, h);
      } else {
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      }
      ctx.restore();
      drawOverlay();
    } else if (state.enabled) {
      ctx.fillStyle = '#0c0d12';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      drawOverlay();
    }
    requestAnimationFrame(drawLoop);
  }
  requestAnimationFrame(drawLoop);

  window.addEventListener('message', (ev) => {
    if (ev.source !== window || !ev.data) return;
    if (ev.data.type === 'GHOSTLIVE_TOGGLE_OVERLAY') {
      state.overlayVisible = Boolean(ev.data.visible);
      return;
    }
    if (ev.data.type !== 'GHOSTLIVE_CAM_CONFIG') return;
    const cfg = ev.data.config || {};
    state.enabled = Boolean(cfg.virtualCamEnabled && Array.isArray(cfg.playlist) && cfg.playlist.length);
    state.antiLoopVariation = cfg.antiLoopVariation !== false;
    state.mirrorAlternate = cfg.mirrorAlternate !== false;
    state.audioPitchShift = cfg.audioPitchShift !== false;
    state.playlist = Array.isArray(cfg.playlist) ? cfg.playlist : [];
    updateOverlay(cfg.overlayImage || '', cfg.overlayPosition || 'top-right');
    if (state.enabled) {
      ensureAudioGraph();
      loadClip(0);
    } else {
      video.pause();
    }
  });

  if (navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function') {
    const origGetUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async function (constraints) {
      if (state.enabled && constraints && (constraints.video || constraints.audio)) {
        ensureAudioGraph();
        const videoStream = canvas.captureStream(25);
        const tracks = [];
        if (constraints.video) {
          tracks.push(...videoStream.getVideoTracks());
        }
        if (constraints.audio) {
          if (state.audioDest) {
            tracks.push(...state.audioDest.stream.getAudioTracks());
          } else {
            try {
              const mic = await origGetUserMedia({ audio: constraints.audio, video: false });
              tracks.push(...mic.getAudioTracks());
            } catch {}
          }
        }
        state.stream = new MediaStream(tracks);
        return state.stream;
      }
      return origGetUserMedia(constraints);
    };
  }
})();
