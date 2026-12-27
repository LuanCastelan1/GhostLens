// One-shot GhostAgent smoke test. Only a verified, managed QA Android is eligible.
'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');
const { supabaseRest } = require('../lib/ghostlens-backend');

const [owner, persona, host] = process.argv.slice(2);
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const jobs = 'ghostagent_production_jobs';
const views = 'ghostphone_cloud_personas';
const write = (path, data, method = 'POST') => supabaseRest(path, {
  method, body: JSON.stringify(data)
});

function filter(table, fields) {
  return table + '?' + new URLSearchParams(Object.entries(fields).map(([key, value]) => [key, 'eq.' + value]));
}

function weekInBrazil() {
  const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(new Date());
  const date = new Date(day + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return date.toISOString().slice(0, 10);
}

async function main() {
  assert.ok(uuid.test(owner) && uuid.test(persona), 'Invalid QA account or persona ID');
  assert.match(host, /^[a-z][a-z0-9_-]*@[a-z0-9.-]+$/);
  const phone = filter(views, { id: persona, user_id: owner });
  const readPhone = async () => {
    const [row] = await supabaseRest(phone + '&select=id,name,node_id,power');
    assert.match(row?.name || '', /^Starter QA \d+$/);
    return row;
  };
  const container = 'ghostphone-cloud-' + persona.replaceAll('-', '');
  const ssh = (script, ...args) => execFileSync('ssh',
    ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', host, 'bash -s -- ' + args.join(' ')],
    { input: script, encoding: 'utf8', timeout: 90000 }).trim();

  for (let i = 0; i < 24 && (await readPhone()).power !== 'running'; i++) await sleep(2500);
  assert.equal((await readPhone()).power, 'running');
  const account = await fetch(process.env.SUPABASE_URL + '/auth/v1/admin/users/' + owner, {
    headers: { Authorization: 'Bearer ' + process.env.SUPABASE_SERVICE_ROLE_KEY, apikey: process.env.SUPABASE_SERVICE_ROLE_KEY },
    signal: AbortSignal.timeout(10000)
  });
  assert.ok(account.ok);
  assert.match((await account.json()).email, /qa|test|lab/i);

  const week = weekInBrazil();
  const settings = { user_id: owner, persona_key: persona };
  assert.deepEqual(await supabaseRest(filter('ghostagent_production_settings', settings)), []);
  assert.deepEqual(await supabaseRest(filter(jobs, settings) + '&limit=1'), []);
  const profile = 'qa_' + randomUUID().replaceAll('-', '').slice(0, 16);
  const plan = { ...settings, platform: 'instagram', profile_handle: profile, week_of: week };
  const job = filter(jobs, { ...plan, task_index: 0 });
  const filename = 'GHOST_QA_' + profile.slice(3).toUpperCase() + '.mp4';

  await write('ghostagent_production_settings', { ...settings, enabled: true, weekly_media_credits: 1 });
  let claimed = false;
  try {
    await write('ghostagent_plans', { ...plan, strategy: { voice_id: 'qa_fixture' }, tasks: [{
      day: 0, title: 'Teste de produção GhostAgent', caption: 'Prévia de laboratório do GhostAgent.', stage: 'planned'
    }] });
    const [task] = await write('rpc/ghostagent_claim_production', {
      target_user: owner, target_persona: persona, target_week: week, required_credits: 1
    });
    assert.equal(task?.profile_handle, profile);
    assert.equal(task.status, 'processing');
    assert.equal(task.reserved_credits, 1);
    claimed = true;
    console.log('Tarefa QA adquirida pela fila, com reserva temporária de 1 crédito.');

    const transfer = ssh(`set -euo pipefail
n=$1
p=$2
file=$3
test "$(docker inspect --format '{{index .Config.Labels "ghostlens.cloud.persona"}}' "$n")" = "$p"
test "$(docker exec "$n" /system/bin/getprop sys.boot_completed)" = 1
tmp=$(mktemp --suffix=.mp4)
trap 'rm -f "$tmp"' EXIT
ffmpeg -nostdin -v error -y -f lavfi -i 'testsrc2=size=1080x1920:rate=30' -f lavfi -i 'anullsrc=r=48000:cl=stereo' -t 2 -c:v libx264 -threads 2 -preset ultrafast -pix_fmt yuv420p -c:a aac -movflags +faststart "$tmp"
dst=/sdcard/DCIM/Camera/$file
docker exec "$n" mkdir -p /sdcard/DCIM/Camera
docker exec -i "$n" sh -c 'cat > "$1"' sh "$dst" < "$tmp"
test "$(sha256sum "$tmp" | cut -d' ' -f1)" = "$(docker exec "$n" sha256sum "$dst" | cut -d' ' -f1)"
endpoint=$(docker port "$n" 5555/tcp)
[[ "$endpoint" =~ ^127[.]0[.]0[.]1:[0-9]+$ && "$endpoint" != 127.0.0.1:5555 ]]
adb connect "$endpoint" >/dev/null
adb -s "$endpoint" shell am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d "file://$dst" >/dev/null
indexed=0
for attempt in {1..10}; do
  if adb -s "$endpoint" shell content query --uri content://media/external/video/media --projection _display_name | grep -F "$file" >/dev/null; then
    indexed=1
    break
  fi
  sleep 1
done
test "$indexed" = 1
ffprobe -v error -select_streams v:0 -show_entries stream=width,height -of csv=p=0 "$tmp"
if docker exec "$n" pm path com.instagram.android | grep -q '^package:'; then echo instagram_installed; else echo instagram_missing; fi
`, container, persona, filename);
    assert.match(transfer, /^1080,1920\ninstagram_(installed|missing)$/);
    const [saved] = await write(job + '&status=eq.processing', {
      status: 'needs_review', gallery_filename: filename,
      reserved_credits: 0, spent_credits: 0, provider_cost_usd: 0
    }, 'PATCH');
    assert.equal(saved?.gallery_filename, filename);
    claimed = false;
    console.log(JSON.stringify({ status: saved.status, filename, week, spentCredits: saved.spent_credits,
      providerCostUsd: Number(saved.provider_cost_usd), instagramInstalled: transfer.endsWith('instagram_installed') }));
  } finally {
    if (claimed) await write(job + '&status=eq.processing', {
      status: 'needs_review', reserved_credits: 0, spent_credits: 0, provider_cost_usd: 0
    }, 'PATCH');
    await write(filter('ghostagent_production_settings', settings), { enabled: false }, 'PATCH');
  }
}

main().catch(error => {
  console.error(error.message, error.data?.code || '');
  process.exitCode = 1;
});
