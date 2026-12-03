// End-to-end check of identity proofs and upload tokens against a running server.
// Usage: GIMODI_URL=wss://127.0.0.1:6833 node scripts/e2e-auth.mjs
import WebSocket from 'ws';
import * as openpgp from 'openpgp';
import assert from 'node:assert/strict';

const URL_ = process.env.GIMODI_URL || 'wss://127.0.0.1:6833';
const HOST = new URL(URL_).host;
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

function open() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(URL_, { rejectUnauthorized: false });
    let seq = 0;
    const pending = new Map();
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw);
      if (msg.id && pending.has(msg.id)) {
        const { res } = pending.get(msg.id);
        pending.delete(msg.id);
        res(msg);
      }
    });
    ws.request = (type, data = {}) =>
      new Promise((res) => {
        const id = String(++seq);
        pending.set(id, { res });
        ws.send(JSON.stringify({ type, id, data }));
      });
    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
  });
}

async function sign(privateKeyArmored, nonce, host) {
  const privateKey = await openpgp.readPrivateKey({ armoredKey: privateKeyArmored });
  const message = await openpgp.createMessage({ binary: new TextEncoder().encode(`gimodi-auth-v1\n${nonce}\n${host}`) });
  return openpgp.sign({ message, signingKeys: privateKey, detached: true });
}

const key = await openpgp.generateKey({ type: 'ecc', curve: 'curve25519Legacy', userIDs: [{ name: 'e2e' }], format: 'armored' });
const nick = (s) => `${s}${Math.random().toString(36).slice(2, 7)}`;
const results = [];
const check = async (name, fn) => {
  try {
    await fn();
    results.push(`ok   ${name}`);
  } catch (err) {
    results.push(`FAIL ${name}: ${err.message}`);
  }
};

await check('legacy connect without proof (fresh identity) is accepted', async () => {
  const ws = await open();
  const r = await ws.request('server:connect', { nickname: nick('legacy'), publicKey: key.publicKey });
  assert.equal(r.type, 'server:welcome', JSON.stringify(r.data));
  assert.equal(r.data.identityVerified, false);
  assert.equal(r.data.protocolVersion, 2);
  assert.ok(r.data.features.includes('auth-challenge'));
  ws.close();
});

await check('connect with a valid proof is verified', async () => {
  const ws = await open();
  const ch = await ws.request('server:auth-challenge');
  assert.equal(ch.type, 'server:auth-challenge');
  const signature = await sign(key.privateKey, ch.data.nonce, HOST);
  const r = await ws.request('server:connect', { nickname: nick('proof'), publicKey: key.publicKey, signature });
  assert.equal(r.type, 'server:welcome', JSON.stringify(r.data));
  assert.equal(r.data.identityVerified, true);

  const joinTarget = r.data.channels.find((c) => !c.hasPassword && !c.password) || r.data.channels[0];
  const join = await ws.request('channel:join', { channelId: joinTarget.id });
  assert.notEqual(join.type, 'server:error', JSON.stringify(join.data));

  const tok = await ws.request('file:upload-token', { purpose: 'file', channelId: joinTarget.id });
  assert.equal(tok.type, 'file:upload-token', JSON.stringify(tok.data));
  const httpBase = URL_.replace(/^wss:/, 'https:');
  const up = await fetch(`${httpBase}/files`, {
    method: 'POST',
    headers: { 'X-Channel-Id': joinTarget.id, 'X-Upload-Token': tok.data.token, 'X-Filename': 'hello.txt' },
    body: 'hello',
  });
  assert.equal(up.status, 200, await up.text());
  const reuse = await fetch(`${httpBase}/files`, {
    method: 'POST',
    headers: { 'X-Channel-Id': joinTarget.id, 'X-Upload-Token': tok.data.token, 'X-Filename': 'again.txt' },
    body: 'again',
  });
  assert.equal(reuse.status, 403, 'token must be single use');
  const wrongChannel = await ws.request('file:upload-token', { purpose: 'file', channelId: 'not-my-channel' });
  assert.equal(wrongChannel.data.code, 'NOT_IN_CHANNEL');
  const icon = await ws.request('file:upload-token', { purpose: 'icon' });
  assert.equal(icon.data.code, 'FORBIDDEN');
  ws.close();
});

await check('after a proof, the identity cannot connect without one (sticky)', async () => {
  const ws = await open();
  const r = await ws.request('server:connect', { nickname: nick('imposter'), publicKey: key.publicKey });
  assert.equal(r.data.code, 'IDENTITY_PROOF_REQUIRED', JSON.stringify(r.data));
  ws.close();
});

await check('proof bound to another host is rejected', async () => {
  const ws = await open();
  const ch = await ws.request('server:auth-challenge');
  const signature = await sign(key.privateKey, ch.data.nonce, 'evil.example.net');
  const r = await ws.request('server:connect', { nickname: nick('relay'), publicKey: key.publicKey, signature });
  assert.equal(r.data.code, 'AUTH_FAILED', JSON.stringify(r.data));
  ws.close();
});

await check('challenge is single use', async () => {
  const ws = await open();
  const ch = await ws.request('server:auth-challenge');
  const signature = await sign(key.privateKey, ch.data.nonce, HOST);
  const first = await ws.request('server:connect', { nickname: '', publicKey: key.publicKey, signature });
  assert.equal(first.data.code, 'INVALID_NICKNAME');
  const ws2 = await open();
  const r = await ws2.request('server:connect', { nickname: nick('replay'), publicKey: key.publicKey, signature });
  assert.equal(r.data.code, 'AUTH_CHALLENGE_EXPIRED', JSON.stringify(r.data));
  ws.close();
  ws2.close();
});

await check('anonymous connect without a key still works', async () => {
  const ws = await open();
  const r = await ws.request('server:connect', { nickname: nick('anon') });
  assert.equal(r.type, 'server:welcome');
  ws.close();
});

console.log(results.join('\n'));
process.exit(results.some((l) => l.startsWith('FAIL')) ? 1 : 0);
