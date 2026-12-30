(() => {
  const dialog = document.getElementById('creatorPhotoEditor');
  const form = dialog.querySelector('form');
  const controls = form.elements;
  const preview = dialog.querySelector('canvas');
  const message = dialog.querySelector('[data-photo-status]');
  const filePicker = dialog.querySelector('[data-photo-local]');
  const rotate = dialog.querySelector('[data-photo-action="rotate"]');
  const cutout = dialog.querySelector('[data-photo-action="cutout"]');
  const reset = dialog.querySelector('[data-photo-action="reset"]');
  const submit = form.querySelector('[type="submit"]');
  const maxPixels = 24_000_000;
  const filters = {
    none: [0, 0, 0],
    mono: [0, -100, 0],
    film: [12, -14, 20],
    cool: [4, -8, -22],
    vivid: [14, 30, 0]
  };
  let source;
  let foregroundMask;
  let segmenterPromise;
  let turn = 0;
  let version = 0;
  let frame = 0;

  function render(canvas, width, height) {
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    const sideways = turn % 2 === 1;
    context.translate(width / 2, height / 2);
    context.rotate(turn * Math.PI / 2);
    const drawWidth = sideways ? height : width;
    const drawHeight = sideways ? width : height;
    context.imageSmoothingQuality = 'high';
    context.drawImage(source, -drawWidth / 2, -drawHeight / 2, drawWidth, drawHeight);
    if (foregroundMask) {
      context.globalCompositeOperation = 'destination-in';
      context.drawImage(foregroundMask, -drawWidth / 2, -drawHeight / 2, drawWidth, drawHeight);
      context.globalCompositeOperation = 'source-over';
    }
    const [extraContrast, extraSaturation, extraWarmth] = filters[controls.filter.value];
    const brightness = Number(controls.brightness.value) * 2.55;
    const contrast = 1 + (Number(controls.contrast.value) + extraContrast) / 100;
    const saturation = 1 + (Number(controls.saturation.value) + extraSaturation) / 100;
    const warmth = (Number(controls.warmth.value) + extraWarmth) * 1.2;
    if (!brightness && contrast === 1 && saturation === 1 && !warmth) return;

    const pixels = context.getImageData(0, 0, width, height);
    const data = pixels.data;
    for (let i = 0; i < data.length; i += 4) {
      if (!data[i + 3]) continue;
      const gray = data[i] * .2126 + data[i + 1] * .7152 + data[i + 2] * .0722;
      const center = gray + brightness - 128;
      data[i] = ((data[i] - gray) * saturation + center) * contrast + 128 + warmth;
      data[i + 1] = ((data[i + 1] - gray) * saturation + center) * contrast + 128;
      data[i + 2] = ((data[i + 2] - gray) * saturation + center) * contrast + 128 - warmth;
    }
    context.putImageData(pixels, 0, 0);
  }

  function schedulePreview() {
    cancelAnimationFrame(frame);
    if (!source || !form.checkValidity()) return;
    frame = requestAnimationFrame(() => {
      const width = controls.width.valueAsNumber;
      const height = controls.height.valueAsNumber;
      const scale = Math.min(1, 800 / Math.max(width, height));
      render(preview, Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
    });
  }

  function resetAdjustments() {
    turn = 0;
    foregroundMask = null;
    cutout.textContent = 'Remover fundo';
    form.reset();
    const scale = Math.min(1, 8192 / Math.max(source.naturalWidth, source.naturalHeight),
      Math.sqrt(maxPixels / (source.naturalWidth * source.naturalHeight)));
    controls.width.value = Math.max(1, Math.floor(source.naturalWidth * scale));
    controls.height.value = Math.max(1, Math.floor(source.naturalHeight * scale));
    schedulePreview();
  }

  function enableEditing(enabled) {
    for (const fieldset of form.querySelectorAll('fieldset')) fieldset.disabled = !enabled;
    cutout.disabled = reset.disabled = submit.disabled = !enabled;
  }

  async function loadPhoto(url) {
    const request = ++version;
    source = null;
    cancelAnimationFrame(frame);
    preview.width = preview.height = 1;
    enableEditing(false);
    message.textContent = 'Carregando imagem…';
    try {
      const image = new Image();
      image.crossOrigin = 'anonymous';
      image.src = url;
      await image.decode();
      if (request !== version) return;
      source = image;
      filePicker.hidden = true;
      message.textContent = '';
      enableEditing(true);
      resetAdjustments();
    } catch {
      if (request !== version) return;
      filePicker.hidden = false;
      message.textContent = 'Não foi possível ler a imagem. Selecione uma cópia local para editar.';
    }
  }

  form.addEventListener('input', event => {
    const { name, valueAsNumber } = event.target;
    if (source && controls.lock.checked && valueAsNumber > 0 && ['width', 'height'].includes(name)) {
      const ratio = turn % 2 ? source.naturalHeight / source.naturalWidth : source.naturalWidth / source.naturalHeight;
      if (name === 'width') controls.height.value = Math.max(1, Math.round(valueAsNumber / ratio));
      else controls.width.value = Math.max(1, Math.round(valueAsNumber * ratio));
    }
    schedulePreview();
  });

  rotate.addEventListener('click', () => {
    turn = (turn + 1) % 4;
    const width = controls.width.value;
    controls.width.value = controls.height.value;
    controls.height.value = width;
    schedulePreview();
  });

  function loadImage(sourceUrl) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.crossOrigin = 'anonymous';
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('image_load_failed'));
      image.src = sourceUrl;
    });
  }

  function maskCanvasFromResult(result) {
    const masks = result.confidenceMasks || [];
    const person = masks.length === 1 ? masks[0] : masks[1];
    if (!person) throw new Error('mask_missing');
    const probabilities = person.getAsFloat32Array();
    const mask = document.createElement('canvas');
    mask.width = person.width;
    mask.height = person.height;
    const context = mask.getContext('2d');
    const pixels = context.createImageData(mask.width, mask.height);
    let covered = 0;
    for (let i = 0; i < probabilities.length; i++) {
      const alpha = Math.round(255 * Math.max(0, Math.min(1, (probabilities[i] - .2) / .65)));
      pixels.data[i * 4 + 3] = alpha;
      if (alpha > 127) covered++;
    }
    context.putImageData(pixels, 0, 0);
    return { mask, coverage: probabilities.length ? covered / probabilities.length : 0 };
  }

  async function segmentPerson(image) {
    const segmenter = await getSegmenter();
    return new Promise((resolve, reject) => {
      try {
        segmenter.segment(image, result => {
          try { resolve(maskCanvasFromResult(result)); } catch (error) { reject(error); }
        });
      } catch (error) { reject(error); }
    });
  }

  // Cutout de referência: script no navegador (segmentação da pessoa),
  // não é workflow pago. Devolve PNG com fundo transparente, aparado.
  async function cutoutToPng(sourceUrl, options = {}) {
    if (!sourceUrl) throw new Error('image_required');
    const image = await loadImage(sourceUrl);
    const { mask, coverage } = await segmentPerson(image);
    if (coverage < .005) throw new Error('person_not_found');
    if (coverage > .985) throw new Error('background_not_separated');
    const maxSide = Math.min(Math.max(Number(options.maxSide) || 2048, 256), 4096);
    const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
    const width = Math.max(1, Math.round(image.naturalWidth * scale));
    const height = Math.max(1, Math.round(image.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, 0, 0, width, height);
    context.globalCompositeOperation = 'destination-in';
    context.drawImage(mask, 0, 0, width, height);
    context.globalCompositeOperation = 'source-over';
    let output = canvas;
    if (options.trim !== false) {
      const pixels = context.getImageData(0, 0, width, height).data;
      let minX = width, minY = height, maxX = -1, maxY = -1;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          if (pixels[(y * width + x) * 4 + 3] > 12) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      if (maxX < 0) throw new Error('person_not_found');
      const pad = Math.round(Math.max(width, height) * .012);
      minX = Math.max(0, minX - pad); minY = Math.max(0, minY - pad);
      maxX = Math.min(width - 1, maxX + pad); maxY = Math.min(height - 1, maxY + pad);
      output = document.createElement('canvas');
      output.width = maxX - minX + 1;
      output.height = maxY - minY + 1;
      output.getContext('2d').drawImage(canvas, minX, minY, output.width, output.height, 0, 0, output.width, output.height);
    }
    return {
      dataUrl: output.toDataURL('image/png'),
      width: output.width,
      height: output.height,
      coverage
    };
  }

  function getSegmenter() {
    const sdk = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21';
    segmenterPromise ??= import(sdk + '/vision_bundle.mjs')
      .then(async ({ FilesetResolver, ImageSegmenter }) => {
        const files = await FilesetResolver.forVisionTasks(sdk + '/wasm');
        return ImageSegmenter.createFromOptions(files, {
          baseOptions: {
            modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/1/selfie_segmenter.tflite'
          },
          runningMode: 'IMAGE',
          outputCategoryMask: false,
          outputConfidenceMasks: true
        });
      }).catch(error => {
        segmenterPromise = undefined;
        throw error;
      });
    return segmenterPromise;
  }

  cutout.addEventListener('click', async () => {
    if (foregroundMask) {
      foregroundMask = null;
      cutout.textContent = 'Remover fundo';
      schedulePreview();
      return;
    }
    const request = version;
    cutout.disabled = reset.disabled = submit.disabled = true;
    message.textContent = 'Separando a pessoa do fundo…';
    try {
      const { mask, coverage } = await segmentPerson(source);
      if (request !== version) return;
      if (coverage < .005) throw new Error('person_not_found');
      foregroundMask = mask;
      cutout.textContent = 'Restaurar fundo';
      message.textContent = '';
      schedulePreview();
    } catch {
      if (request === version) message.textContent = 'Não achei a pessoa nessa foto. Use uma foto da musa em destaque.';
    } finally {
      if (request === version) cutout.disabled = reset.disabled = submit.disabled = false;
    }
  });

  reset.addEventListener('click', resetAdjustments);
  dialog.querySelector('[data-photo-action="close"]').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    version++;
    cancelAnimationFrame(frame);
    source = null;
    foregroundMask = null;
    preview.width = preview.height = 1;
  });

  filePicker.querySelector('input').addEventListener('change', async event => {
    const file = event.target.files[0];
    if (!file) return;
    const url = URL.createObjectURL(file);
    try { await loadPhoto(url); } finally { URL.revokeObjectURL(url); }
  });

  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!source || submit.disabled) return;
    const width = controls.width.valueAsNumber;
    const height = controls.height.valueAsNumber;
    if (width * height > maxPixels) {
      message.textContent = 'Reduza a largura ou a altura. A exportação aceita até 24 megapixels.';
      return;
    }
    const output = document.createElement('canvas');
    const request = version;
    submit.disabled = true;
    message.textContent = 'Preparando PNG…';
    const finish = blob => {
      output.width = output.height = 1;
      if (request !== version) return;
      submit.disabled = false;
      message.textContent = blob ? '' : 'Não foi possível exportar a imagem.';
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'ghostlens-editada.png';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 15000);
    };
    try {
      render(output, width, height);
      output.toBlob(finish, 'image/png');
    } catch {
      finish(null);
    }
  });

  window.GhostPhotoEditor = {
    cutout: cutoutToPng,
    open(url) {
      if (!dialog.open) dialog.showModal();
      filePicker.hidden = true;
      filePicker.querySelector('input').value = '';
      loadPhoto(url);
    }
  };
})();
