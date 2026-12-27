'use strict';

function sanitizeVideoBufferToAppleQuickTime(buffer, modelVal) {
  const bytes = new Uint8Array(buffer);
  function readBoxes(data, start, end) {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const boxes = [];
    while (start < end) {
      if (start + 8 > end) throw new Error('Estrutura de vídeo inválida.');
      const rawSize = view.getUint32(start);
      const type = String.fromCharCode(...data.subarray(start + 4, start + 8));
      const header = rawSize === 1 ? 16 : 8;
      if (start + header > end) throw new Error('Cabeçalho de vídeo incompleto.');
      const size = rawSize === 1 ? Number(view.getBigUint64(start + 8)) : rawSize || end - start;
      if (!Number.isSafeInteger(size) || size < header || start + size > end) throw new Error('Estrutura de vídeo inválida.');
      boxes.push({ type, start, end: start + size, content: start + header });
      start += size;
    }
    return boxes;
  }
  const boxes = readBoxes(bytes, 0, bytes.length);
  if (!boxes.some(box => box.type === 'moov') || !boxes.some(box => box.type === 'mdat') || boxes.some(box => box.type === 'moof')) {
    throw new Error('Use um MP4 ou MOV convencional.');
  }

  modelVal = modelVal || 'iphone16pro';
  let modelName = 'iPhone 16 Pro';
  let osVer = '18.1';
  if (modelVal === 'iphone16promax') { modelName = 'iPhone 16 Pro Max'; osVer = '18.2'; }
  else if (modelVal === 'iphone16pro') { modelName = 'iPhone 16 Pro'; osVer = '18.1'; }
  else if (modelVal === 'iphone15promax') { modelName = 'iPhone 15 Pro Max'; osVer = '17.6.1'; }
  else if (modelVal === 'iphone15pro') { modelName = 'iPhone 15 Pro'; osVer = '17.5.1'; }
  else if (modelVal === 'iphone14pro') { modelName = 'iPhone 14 Pro'; osVer = '17.2'; }
  else if (modelVal === 'iphone17pro') { modelName = 'iPhone 17 Pro'; osVer = '19.0'; }

  function makeUdta(modelStr, makeStr, swStr) {
    function makeItem(fourcc, text) {
      const enc = new TextEncoder().encode(text);
      const dataBoxLen = 8 + 8 + enc.length;
      const itemLen = 8 + dataBoxLen;
      const buf = new Uint8Array(itemLen);
      const dv = new DataView(buf.buffer);
      dv.setUint32(0, itemLen);
      buf.set(fourcc, 4);
      dv.setUint32(8, dataBoxLen);
      buf.set([100, 97, 116, 97], 12);
      dv.setUint32(16, 1);
      dv.setUint32(20, 0);
      buf.set(enc, 24);
      return buf;
    }

    const i1 = makeItem([0xa9, 109, 97, 107], makeStr);
    const i2 = makeItem([0xa9, 109, 111, 100], modelStr);
    const i3 = makeItem([0xa9, 115, 119, 114], swStr);

    const totalItemsLen = i1.length + i2.length + i3.length;
    const ilstLen = 8 + totalItemsLen;

    const hdlrLen = 34;
    const hdlrBuf = new Uint8Array(hdlrLen);
    const hdv = new DataView(hdlrBuf.buffer);
    hdv.setUint32(0, hdlrLen);
    hdlrBuf.set([104, 100, 108, 114], 4);
    hdv.setUint32(8, 0);
    hdv.setUint32(12, 0);
    hdlrBuf.set([109, 100, 105, 114], 16);
    hdlrBuf.set([97, 112, 112, 108], 20);

    const metaHeaderLen = 12;
    const metaLen = metaHeaderLen + hdlrLen + ilstLen;
    const udtaHeaderLen = 8;
    const udtaLen = udtaHeaderLen + metaLen;

    const out = new Uint8Array(udtaLen);
    const odv = new DataView(out.buffer);

    odv.setUint32(0, udtaLen);
    out.set([117, 100, 116, 97], 4);

    odv.setUint32(8, metaLen);
    out.set([109, 101, 116, 97], 12);
    odv.setUint32(16, 0);

    out.set(hdlrBuf, 20);

    const ilstOffset = 20 + hdlrLen;
    odv.setUint32(ilstOffset, ilstLen);
    out.set([105, 108, 115, 116], ilstOffset + 4);

    let itemOffset = ilstOffset + 8;
    out.set(i1, itemOffset); itemOffset += i1.length;
    out.set(i2, itemOffset); itemOffset += i2.length;
    out.set(i3, itemOffset); itemOffset += i3.length;

    return out;
  }

  const udta = makeUdta(modelName, 'Apple', osVer);
  const mediaOffsets = [];
  let position = 0;
  const parts = boxes.filter(box => !['meta', 'udta', 'uuid'].includes(box.type)).map(box => {
    let output = bytes.subarray(box.start, box.end);
    if (box.type === 'moov') {
      const children = readBoxes(bytes, box.content, box.end).filter(child => !['meta','udta'].includes(child.type));
      output = new Uint8Array(8 + udta.length + children.reduce((size, child) => size + child.end - child.start, 0));
      new DataView(output.buffer).setUint32(0, output.length);
      output.set([109, 111, 111, 118], 4);
      let cursor = 8;
      for (const child of children) {
        output.set(bytes.subarray(child.start, child.end), cursor);
        cursor += child.end - child.start;
      }
      output.set(udta, cursor);
    }
    if (box.type === 'mdat') mediaOffsets.push({ start: box.start, end: box.end, shift: position - box.start });
    position += output.length;
    return { type: box.type, output };
  });
  const containers = new Set(['trak','mdia','minf','stbl']);
  for (const { type, output } of parts) {
    if (type !== 'moov') continue;
    const view = new DataView(output.buffer);
    function patchOffsets(start, end) {
      for (const box of readBoxes(output, start, end)) {
        if (containers.has(box.type)) patchOffsets(box.content, box.end);
        if (box.type !== 'stco' && box.type !== 'co64') continue;
        const wide = box.type === 'co64';
        const stride = wide ? 8 : 4;
        if (box.content + 8 > box.end) throw Error('Tabela de vídeo inválida.');
        const count = view.getUint32(box.content + 4);
        if (count > (box.end - box.content - 8) / stride) throw Error('Tabela de vídeo inválida.');
        for (let index = 0; index < count; index++) {
          const entry = box.content + 8 + index * stride;
          const offset = wide ? Number(view.getBigUint64(entry)) : view.getUint32(entry);
          const media = mediaOffsets.find(item => offset >= item.start && offset < item.end);
          if (!media) throw Error('O vídeo usa referências externas.');
          if (wide) view.setBigUint64(entry, BigInt(offset + media.shift));
          else view.setUint32(entry, offset + media.shift);
        }
      }
    }
    patchOffsets(8, output.length);
  }
  return { blob: new Blob(parts.map(part => part.output), { type: 'video/quicktime' }), modelName };
}

