'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const path = require('node:path');

const backendPath = require.resolve('../lib/ghostlens-backend');
const bootstrapPath = require.resolve('../lib/ghostphone-node-bootstrap');
const cloudPath = require.resolve('../lib/ghostphone-cloud');

function makeRes() {
  return {
    statusCode: 0,
    headers: {},
    body: null,
    setHeader(k, v) { this.headers[k] = v; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; }
  };
}

function loadCloudWithMock({ supabaseHandler, fetchHandler }) {
  delete require.cache[cloudPath];
  require.cache[backendPath] = {
    id: backendPath,
    filename: backendPath,
    loaded: true,
    exports: { supabaseRest: supabaseHandler }
  };
  require.cache[bootstrapPath] = {
    id: bootstrapPath,
    filename: bootstrapPath,
    loaded: true,
    exports: { expansionViewer: async () => ({ origin: 'https://exp.ghostlens.cloud', secret: 'y'.repeat(32) }) }
  };
  const origFetch = global.fetch;
  if (fetchHandler) global.fetch = fetchHandler;
  const mod = require('../lib/ghostphone-cloud');
  return {
    handleCloudApps: mod.handleCloudApps,
    restore() {
      global.fetch = origFetch;
      delete require.cache[cloudPath];
      delete require.cache[backendPath];
      delete require.cache[bootstrapPath];
    }
  };
}

test('ghostphone_tunnel_ticket resolves wake deadlock when Android is off (returns 202 waiting/starting)', async () => {
  process.env.GHOSTPHONE_VIEWER_ORIGIN = 'https://android-hd.ghostlens.cloud';
  process.env.GHOSTPHONE_VIEWER_SECRET = 's'.repeat(32);
  process.env.GHOSTPHONE_NODE_ID = 'hetzner-hel1-1';

  const pid = '11111111-1111-4111-8111-111111111111';
  const ctx = loadCloudWithMock({
    supabaseHandler: async (url, opts) => {
      if (url === 'rpc/request_ghostphone_wake') {
        const body = JSON.parse(opts.body);
        assert.equal(body.persona_id, pid);
        assert.equal(body.plan_label, 'Starter');
        return { power: 'waiting' };
      }
      throw new Error('unexpected supabaseRest: ' + url);
    }
  });
  try {
    const res = makeRes();
    await ctx.handleCloudApps(
      { body: { action: 'ghostphone_tunnel_ticket', persona_id: pid, wake: true } },
      res,
      { id: 'user-1', ghostlensOwnerSession: false },
      async () => 'Starter'
    );
    assert.equal(res.statusCode, 202);
    assert.equal(res.body.ready, false);
    assert.equal(res.body.power, 'waiting');
  } finally {
    ctx.restore();
  }
});

test('ghostphone_tunnel_ticket enforces active plan limit (409 active_limit)', async () => {
  process.env.GHOSTPHONE_VIEWER_ORIGIN = 'https://android-hd.ghostlens.cloud';
  process.env.GHOSTPHONE_VIEWER_SECRET = 's'.repeat(32);
  const pid = '22222222-2222-4222-8222-222222222222';
  const ctx = loadCloudWithMock({
    supabaseHandler: async (url) => {
      if (url === 'rpc/request_ghostphone_wake') return { error: 'active_limit', limit: 1 };
      throw new Error('unexpected: ' + url);
    }
  });
  try {
    const res = makeRes();
    await ctx.handleCloudApps(
      { body: { action: 'ghostphone_tunnel_ticket', persona_id: pid, wake: true } },
      res,
      { id: 'user-1' },
      async () => 'Starter'
    );
    assert.equal(res.statusCode, 409);
    assert.equal(res.body.error, 'active_limit');
  } finally {
    ctx.restore();
  }
});

test('ghostphone_tunnel_ticket emits signed ticket with purpose=tunnel when running', async () => {
  const secret = 's'.repeat(32);
  process.env.GHOSTPHONE_VIEWER_ORIGIN = 'https://android-hd.ghostlens.cloud';
  process.env.GHOSTPHONE_VIEWER_SECRET = secret;
  const pid = '33333333-3333-4333-8333-333333333333';
  const ctx = loadCloudWithMock({
    supabaseHandler: async (url) => {
      if (url === 'rpc/request_ghostphone_wake') return { power: 'running' };
      if (url.startsWith('ghostphone_cloud_personas?user_id=eq.user-1&power=neq.off')) {
        return [{ id: pid, user_id: 'user-1', name: 'Persona A', node_id: 'hetzner-hel1-1', power: 'running' }];
      }
      throw new Error('unexpected: ' + url);
    }
  });
  try {
    const res = makeRes();
    await ctx.handleCloudApps(
      { body: { action: 'ghostphone_tunnel_ticket', persona_id: pid, wake: true } },
      res,
      { id: 'user-1' },
      async () => 'Pro Criador'
    );
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.ready, true);
    const [payloadB64, sig] = res.body.ticket.split('.');
    const expectedSig = createHmac('sha256', secret).update(payloadB64).digest('base64url');
    assert.equal(sig, expectedSig);
    const claims = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    assert.equal(claims.purpose, 'tunnel');
    assert.equal(claims.sub, 'user-1');
    assert.equal(claims.persona, pid);
    assert.ok(claims.jti);
  } finally {
    ctx.restore();
  }
});

test('ghostphone_tunnel_status queries gateway /tunnel_status with purpose=tunnel_status', async () => {
  const secret = 's'.repeat(32);
  process.env.GHOSTPHONE_VIEWER_ORIGIN = 'https://android-hd.ghostlens.cloud';
  process.env.GHOSTPHONE_VIEWER_SECRET = secret;
  const pid = '44444444-4444-4444-8444-444444444444';
  const ctx = loadCloudWithMock({
    supabaseHandler: async () => [{ id: pid, name: 'Persona B', node_id: 'hetzner-hel1-1', power: 'running' }],
    fetchHandler: async (url, opts) => {
      assert.equal(url, 'https://android-hd.ghostlens.cloud/tunnel_status');
      const { ticket } = JSON.parse(opts.body);
      const claims = JSON.parse(Buffer.from(ticket.split('.')[0], 'base64url').toString('utf8'));
      assert.equal(claims.purpose, 'tunnel_status');
      return { ok: true, json: async () => ({ tunnel_connected: true, last_seen_age_s: 2.1 }) };
    }
  });
  try {
    const res = makeRes();
    await ctx.handleCloudApps(
      { body: { action: 'ghostphone_tunnel_status', persona_id: pid } },
      res,
      { id: 'user-1' },
      async () => 'Pro Criador'
    );
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.tunnel_connected, true);
    assert.equal(res.body.last_seen_age_s, 2.1);
  } finally {
    ctx.restore();
  }
});
