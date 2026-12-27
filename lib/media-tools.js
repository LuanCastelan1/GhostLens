'use strict';

const { execFile } = require('node:child_process');
const { mkdtemp, readFile, writeFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { promisify } = require('node:util');
const { supabaseRest } = require('./ghostlens-backend');
const { storeMedia } = require('./storage');

const run = promisify(execFile);
const MEDIA_LIMIT = 3 * 1024 * 1024;
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const tools = new Set(['metadata_photo','metadata_video','blur_photo','blur_video','fps']);

function rpc(name, body) {
  return supabaseRest('rpc/' + name, { method: 'POST', body: JSON.stringify(body) });
}

async function processVideo(bytes, kind) {
  const dir = await mkdtemp(join(tmpdir(), 'ghost-media-tool-'));
  try {
    const input = join(dir, 'input');
    const output = join(dir, 'output.mp4');
    await writeFile(input, bytes);
    const ffmpeg = process.env.VERCEL ? require('ffmpeg-static') : 'ffmpeg';
    const fixed = ['-nostdin', '-protocol_whitelist', 'file,pipe', '-threads', '2', '-i', input];
    let info;
    try { await run(ffmpeg, fixed, { timeout: 4000, maxBuffer: 32768 }); }
    catch (error) { info = String(error.stderr || ''); }
    const duration = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(info);
    const seconds = duration && (Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3]));
    if (!seconds || seconds > 10.1 || !/Stream.*Video:/.test(info)) throw Error('invalid_media_duration');

    const scale = "scale='min(720,iw)':'min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2";
    const filters = kind === 'fps'
      ? 'tpad=stop_mode=clone:stop_duration=0.25,' + scale + ',minterpolate=fps=60:mi_mode=mci:mc_mode=aobmc:me_mode=bidir'
      : scale + ',gblur=sigma=22';
    await run(ffmpeg, [
      '-v','error','-filter_threads','2',...fixed,'-map','0:v:0',
      ...(kind === 'fps' ? ['-map','0:a:0?','-c:a','aac','-af','apad'] : ['-an']),
      '-map_metadata','-1','-map_chapters','-1','-vf',filters,
      '-t', String(seconds),'-c:v','libx264','-threads','2','-preset','ultrafast','-pix_fmt','yuv420p',
      '-crf','24','-movflags','+faststart',output
    ], { timeout: 38000, maxBuffer: 65536 });
    return await readFile(output);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function handleMediaTools(req, res, user) {
  const body = req.body || {};
  res.setHeader('Cache-Control', 'no-store');
  if (body.action === 'media_tools_quote') {
    return res.status(200).json(await rpc('ghost_media_tool_quote', { p_user: user.id }));
  }
  if (!tools.has(body.tool) || !uuid.test(body.request_id || '')) {
    return res.status(400).json({ error: 'invalid_media_tool' });
  }

  const video = body.tool === 'fps' || body.tool === 'blur_video';
  const args = { p_user: user.id, p_request: body.request_id };
  let bytes;
  if (video) {
    const media = /^data:video\/(?:mp4|quicktime|webm);base64,([A-Za-z0-9+/]+={0,2})$/.exec(body.media || '');
    if (!media || media[1].length > 4 * 1024 * 1024) return res.status(400).json({ error: 'invalid_media' });
    bytes = Buffer.from(media[1], 'base64');
    if (!bytes.length || bytes.length > MEDIA_LIMIT) return res.status(400).json({ error: 'invalid_media' });
  }
  const charge = await rpc('reserve_ghost_media_tool', { ...args, p_tool: body.tool });
  if (charge.error) return res.status(charge.error === 'insufficient_credits' ? 402 : 409).json(charge);

  let result;
  try {
    result = video ? await storeMedia(await processVideo(bytes, body.tool), 'video/mp4') : null;
  } catch (error) {
    await rpc('finish_ghost_media_tool', { ...args, p_ok: false });
    if (error.message === 'invalid_media_duration') {
      return res.status(400).json({ error: 'invalid_media_duration', message: 'Use um vídeo de até 10 segundos. O débito foi estornado.' });
    }
    console.warn('[media tools]', error.code || error.name);
    return res.status(502).json({ error: 'media_tool_failed', message: 'Falha ao processar. A cobrança foi estornada.' });
  }
  await rpc('finish_ghost_media_tool', { ...args, p_ok: true });
  return res.status(200).json({ ...charge, ...(result || {}) });
}

module.exports = { handleMediaTools, processVideo };
