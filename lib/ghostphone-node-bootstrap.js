'use strict';

const { createHmac, randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { gzipSync } = require('node:zlib');
const { isIPv4 } = require('node:net');

const domain = 'ghostlens.cloud';
const idPattern = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
const nodePattern = new RegExp('^cax41-(' + idPattern + ')$');
const files = [
  'ghostphone-cloud-worker.py', 'ghostphone-hd-gateway.py',
  'ghostphone-managed-hd.html', 'ghostphone-cax41-bootstrap.sh'
];

function viewerForNode(node, master, ip) {
  if (!nodePattern.test(node || '') || Buffer.byteLength(master || '') < 32) return null;
  return {
    origin: 'https://' + (ip || node + '.' + domain),
    secret: createHmac('sha256', master).update('ghostphone-node:' + node).digest('base64url')
  };
}

function bootstrapConfig(env = process.env) {
  const url = env.SUPABASE_URL;
  const anon = env.SUPABASE_ANON_KEY || env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const service = env.SUPABASE_SERVICE_ROLE_KEY;
  const dns = env.GHOSTPHONE_VERCEL_DNS_TOKEN;
  const team = env.GHOSTPHONE_VERCEL_DNS_TEAM_ID;
  const master = env.GHOSTPHONE_VIEWER_SECRET;
  if (!/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(url || '') ||
      !/^[A-Za-z0-9_.-]+$/.test(anon || '') || !service ||
      Buffer.byteLength(master || '') < 32) return null;
  return { url, anon, service, dns: /^team_[A-Za-z0-9]+$/.test(team || '') ? dns : null, team, master };
}

function bundle(node, config, email, password, transport = 'dns') {
  const viewer = viewerForNode(node, config.master);
  if (!viewer) throw Error('Invalid GhostPhone node');
  const vars = {
    SUPABASE_URL: config.url,
    SUPABASE_ANON_KEY: config.anon,
    GHOSTPHONE_WORKER_EMAIL: email,
    GHOSTPHONE_WORKER_PASSWORD: password,
    GHOSTPHONE_NODE_ID: node,
    GHOSTPHONE_VIEWER_TRANSPORT: transport,
    GHOSTPHONE_ACTIVE_SLOTS: '3',
    GHOSTPHONE_VIEWER_ORIGIN: viewer.origin,
    GHOSTPHONE_VIEWER_SECRET: viewer.secret
  };
  const writeFile = (path, bytes, permissions) => ({
    path, permissions, encoding: 'gz+b64', content: gzipSync(bytes).toString('base64')
  });
  const folder = '/opt/ghostphone-node/';
  const configText = Object.entries(vars).map(([key, value]) => {
    if (!/^[A-Za-z0-9_.:@\/-]+$/.test(value)) throw Error('Invalid GhostPhone boot setting');
    return key + '=' + value;
  }).join('\n') + '\n';
  const write_files = [
    writeFile('/etc/ghostphone-node.env', configText, '0600'),
    ...files.map(file => writeFile(folder + file, readFileSync(resolve(__dirname, '../cloud', file)), '0700'))
  ];
  const cloudInit = '#cloud-config\n' + JSON.stringify({
    write_files, runcmd: [['bash', folder + 'ghostphone-cax41-bootstrap.sh']]
  }) + '\n';
  if (Buffer.byteLength(cloudInit) > 32768) throw Error('GhostPhone boot script too large');
  return cloudInit;
}

async function prepareNode(id, config, transport) {
  const node = 'cax41-' + id;
  const email = node + '@workers.' + domain;
  const password = randomBytes(32).toString('base64url');
  const userData = bundle(node, config, email, password, transport);
  const response = await fetch(config.url + '/auth/v1/admin/users', {
    method: 'POST', signal: AbortSignal.timeout(6000),
    headers: { apikey: config.service, Authorization: 'Bearer ' + config.service, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, email_confirm: true, app_metadata: { ghostphone_node: node } })
  });
  if (!response.ok) throw Error('node_account_unavailable');
  return { node, userData };
}

async function checkDns(config) {
  if (!config.dns) return { ok: false, status: 403 };
  const prefix = 'https://api.vercel.com';
  const query = '?teamId=' + config.team;
  const headers = { Authorization: 'Bearer ' + config.dns, 'Content-Type': 'application/json' };
  const name = '_ghostphone-check-' + randomBytes(8).toString('hex');
  const response = await fetch(prefix + '/v2/domains/' + domain + '/records' + query, {
    method: 'POST', headers, signal: AbortSignal.timeout(5000),
    body: JSON.stringify({ name, type: 'TXT', value: 'ghostphone-dns-check', ttl: 60 })
  });
  if (!response.ok) return { ok: false, status: response.status };
  let { uid } = await response.json();
  if (!uid) {
    const listed = await fetch(prefix + '/v4/domains/' + domain + '/records' + query + '&limit=100', {
      headers, signal: AbortSignal.timeout(5000)
    });
    if (listed.ok) uid = (await listed.json()).records?.find(record => record.name === name)?.id;
  }
  if (!uid) return { ok: false, status: 'cleanup_pending', name };
  const deleted = await fetch(prefix + '/v2/domains/' + domain + '/records/' + encodeURIComponent(uid) + query, {
    method: 'DELETE', headers, signal: AbortSignal.timeout(5000)
  });
  return deleted.ok ? { ok: true } : { ok: false, status: 'cleanup_pending', name };
}

async function attachDns(config, node, ip) {
  if (!nodePattern.test(node) || !isIPv4(ip)) throw Error('node_dns_invalid');
  const response = await fetch('https://api.vercel.com/v2/domains/' + domain + '/records?teamId=' + config.team, {
    method: 'POST', signal: AbortSignal.timeout(7000),
    headers: { Authorization: 'Bearer ' + config.dns, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: node, type: 'A', value: ip, ttl: 60 })
  });
  if (!response.ok) throw Error('node_dns_pending');
}

async function expansionViewer(node, master, lookup) {
  const match = nodePattern.exec(node);
  if (!match) return null;
  const [request] = await lookup('ghostphone_capacity_requests?id=eq.' + match[1] + '&select=hetzner_server_id');
  const id = request?.hetzner_server_id;
  const token = process.env.HETZNER_CLOUD_READ_TOKEN;
  if (!Number.isSafeInteger(id) || !token) return null;
  try {
    const response = await fetch('https://api.hetzner.cloud/v1/servers/' + id, {
      headers: { Authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(4000)
    });
    if (!response.ok) return null;
    const { server } = await response.json();
    if (server?.labels?.['ghostlens-approval'] !== match[1]) return null;
    if (server.labels['ghostlens-hd'] === 'dns') return viewerForNode(node, master);
    const ip = server.public_net?.ipv4?.ip;
    if (server.labels['ghostlens-hd'] !== 'ip' || !isIPv4(ip)) return null;
    return viewerForNode(node, master, ip);
  } catch {
    return null;
  }
}

module.exports = { bootstrapConfig, viewerForNode, expansionViewer, prepareNode, attachDns, checkDns, bundle };
