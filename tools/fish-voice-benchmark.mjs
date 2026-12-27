import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const script = 'Oi, que bom que você chegou. Hoje eu queria te contar uma coisa simples. De manhã, eu abri a janela, fiz um café e fiquei ouvindo a chuva bater no quintal. Depois, lembrei daquela conversa que a gente teve na terça. Se sobrar um tempinho mais tarde, me chama. Quero saber como foi o seu dia e contar o resto com calma.';
const variants = [
  ['natural', ''],
  ['carinhoso', '[warm and affectionate] '],
  ['sussurrado', '[whispering] ']
];
const usdPerByte = 15 / 1_000_000;
const preview = process.argv.includes('--preview');
const voice = process.env.FISH_VOICE_REFERENCE_ID;
const key = process.env.FISH_API_KEY || process.env['FISH AUDIO'];

if (process.argv.includes('--list-voices')) {
  if (!key) throw Error('Configure FISH_API_KEY.');
  const pageSize = 20;
  const voices = [];
  for (let page = 1; ; page += 1) {
    const query = new URLSearchParams({ self: 'true', page_size: String(pageSize), page_number: String(page) });
    const response = await fetch('https://api.fish.audio/model?' + query, {
      headers: { Authorization: 'Bearer ' + key },
      signal: AbortSignal.timeout(20_000)
    });
    if (!response.ok) throw Error(`Fish Audio retornou HTTP ${response.status} ao listar vozes.`);
    const { items, total } = await response.json();
    if (!Array.isArray(items)) throw Error('Resposta inesperada do catálogo Fish Audio.');
    voices.push(...items.map(item => ({ name: item.title, id: item._id, visibility: item.visibility })));
    if (items.length < pageSize || (Number.isInteger(total) && voices.length >= total)) break;
  }
  console.log(JSON.stringify(voices, null, 2));
} else if (preview) {
  for (const [style, direction] of variants) {
    const bytes = Buffer.byteLength(direction + script);
    console.log({ style, bytes, estimatedUsd: bytes * usdPerByte });
  }
} else {
  if (!key || !voice) throw Error('Configure FISH_API_KEY e FISH_VOICE_REFERENCE_ID.');
  const outputDir = process.argv[2];
  if (!outputDir) throw Error('Informe a pasta de saída do teste.');
  await mkdir(outputDir, { recursive: true });
  for (const [style, direction] of variants) {
    const text = direction + script;
    const response = await fetch('https://api.fish.audio/v1/tts', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', model: 's3-pro' },
      body: JSON.stringify({ text, reference_id: voice, language: 'pt-BR', format: 'mp3' }),
      signal: AbortSignal.timeout(90_000)
    });
    if (!response.ok) throw Error(`Fish Audio retornou HTTP ${response.status} em ${style}.`);
    const file = join(outputDir, style + '.mp3');
    await writeFile(file, Buffer.from(await response.arrayBuffer()), { flag: 'wx' });
    const seconds = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1', file], { encoding: 'utf8' }).trim());
    const estimatedUsd = Buffer.byteLength(text) * usdPerByte;
    console.log({ style, seconds, estimatedUsd, estimatedUsdPer30s: estimatedUsd * 30 / seconds, file });
  }
}
