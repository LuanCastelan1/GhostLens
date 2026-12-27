'use strict';

const { execFile } = require('node:child_process');
const { mkdtemp, writeFile, readFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { promisify } = require('node:util');

const run = promisify(execFile);

function boxes(bytes, start, end) {
  const result = [];
  while (start + 8 <= end) {
    let size = bytes.readUInt32BE(start);
    let header = 8;
    if (size === 1 && start + 16 <= end) {
      size = Number(bytes.readBigUInt64BE(start + 8));
      header = 16;
    } else if (size === 0) {
      size = end - start;
    }
    if (!Number.isSafeInteger(size) || size < header || size > end - start) break;
    result.push({ type: bytes.toString('ascii', start + 4, start + 8), start: start + header, end: start + size });
    start += size;
  }
  return result;
}

function hasAudio(bytes) {
  const movie = boxes(bytes, 0, bytes.length).find(box => box.type === 'moov');
  if (!movie) return false;
  return boxes(bytes, movie.start, movie.end).filter(box => box.type === 'trak').some(track => {
    const media = boxes(bytes, track.start, track.end).find(box => box.type === 'mdia');
    if (!media) return false;
    const handler = boxes(bytes, media.start, media.end).find(box => box.type === 'hdlr');
    return handler && handler.end - handler.start >= 12 && bytes.toString('ascii', handler.start + 8, handler.start + 12) === 'soun';
  });
}

async function normalizeTemplateVideo(bytes, preview = false) {
  if (bytes.length > 4 * 1024 * 1024 || bytes.toString('ascii', 4, 8) !== 'ftyp') {
    throw new Error('invalid_template_video');
  }
  const audio = hasAudio(bytes);
  if (!preview && audio) return bytes;
  const dir = await mkdtemp(join(tmpdir(), 'ghost-template-video-'));
  try {
    const input = join(dir, 'input.mp4');
    const output = join(dir, 'output.mp4');
    await writeFile(input, bytes);
    const binary = process.env.VERCEL ? require('ffmpeg-static') : (process.env.GHOST_TEMPLATE_FFMPEG || 'ffmpeg');
    const silence = audio ? [] : ['-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000'];
    const videoCodec = preview
      ? ['-vf', "scale='min(720,iw)':'min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,format=yuv420p",
        '-c:v', 'libx264', '-threads', '2', '-preset', 'ultrafast', '-profile:v', 'baseline', '-crf', '25', '-maxrate', '1800k', '-bufsize', '3600k', '-t', '10']
      : ['-c:v', 'copy'];
    await run(binary, [
      '-nostdin', '-v', 'error', '-protocol_whitelist', 'file,pipe', '-i', input, ...silence,
      '-map', '0:v:0', '-map', audio ? '0:a:0' : '1:a:0', ...videoCodec,
      '-c:a', 'aac', '-b:a', '96k', ...(!audio ? ['-shortest'] : []), '-fs', String(4 * 1024 * 1024 + 1), '-movflags', '+faststart', output
    ], { timeout: 18000, maxBuffer: 65536 });
    const normalized = await readFile(output);
    if (normalized.length > 4 * 1024 * 1024 || !hasAudio(normalized)) throw new Error('invalid_template_video');
    return normalized;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

module.exports = { hasAudio, normalizeTemplateVideo };
