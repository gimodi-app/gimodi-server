import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as openpgp from 'openpgp';
import { buildProofPayload, collectProofHosts, createChallenge, normalizeHost, verifyProof } from '../src/auth/identity-proof.js';

const makeKey = () => openpgp.generateKey({ type: 'ecc', curve: 'curve25519Legacy', userIDs: [{ name: 'Test' }], format: 'armored' });

const sign = async (privateKeyArmored, nonce, host) => {
  const privateKey = await openpgp.readPrivateKey({ armoredKey: privateKeyArmored });
  const message = await openpgp.createMessage({ binary: buildProofPayload(nonce, host) });
  return openpgp.sign({ message, signingKeys: privateKey, detached: true });
};

const alice = await makeKey();
const mallory = await makeKey();

test('normalizeHost lowercases and strips the default port', () => {
  assert.equal(normalizeHost(' Chat.Example.COM:443 '), 'chat.example.com');
  assert.equal(normalizeHost('chat.example.com:6833'), 'chat.example.com:6833');
  assert.equal(normalizeHost('[2001:db8::1]:6833'), '[2001:db8::1]:6833');
  assert.equal(normalizeHost(''), null);
  assert.equal(normalizeHost(undefined), null);
});

test('payload format is stable', () => {
  assert.equal(new TextDecoder().decode(buildProofPayload('abc', 'Example.com:443')), 'gimodi-auth-v1\nabc\nexample.com');
});

test('collectProofHosts merges Host, X-Forwarded-Host and configured hosts', () => {
  const hosts = collectProofHosts({ host: '192.0.2.10:6833', 'x-forwarded-host': 'chat.example.com, proxy.local' }, 'alt.example.com, 192.0.2.10:6833');
  assert.deepEqual(hosts, ['192.0.2.10:6833', 'chat.example.com', 'alt.example.com']);
});

test('challenges are unique and expire', () => {
  const a = createChallenge(1000);
  const b = createChallenge(1000);
  assert.notEqual(a.nonce, b.nonce);
  assert.equal(a.expiresAt, 61_000);
});

test('valid proof verifies', async () => {
  const { nonce } = createChallenge();
  const signature = await sign(alice.privateKey, nonce, 'chat.example.com:6833');
  assert.equal(await verifyProof({ armoredKey: alice.publicKey, signature, nonce, hosts: ['chat.example.com:6833'] }), true);
});

test('proof is accepted for any of the allowed hosts', async () => {
  const { nonce } = createChallenge();
  const signature = await sign(alice.privateKey, nonce, 'chat.example.com');
  assert.equal(await verifyProof({ armoredKey: alice.publicKey, signature, nonce, hosts: ['192.0.2.10:6833', 'chat.example.com'] }), true);
});

test('proof signed by another key is rejected', async () => {
  const { nonce } = createChallenge();
  const signature = await sign(mallory.privateKey, nonce, 'chat.example.com');
  assert.equal(await verifyProof({ armoredKey: alice.publicKey, signature, nonce, hosts: ['chat.example.com'] }), false);
});

test('proof for a different nonce is rejected', async () => {
  const signature = await sign(alice.privateKey, 'old-nonce', 'chat.example.com');
  assert.equal(await verifyProof({ armoredKey: alice.publicKey, signature, nonce: 'new-nonce', hosts: ['chat.example.com'] }), false);
});

test('proof relayed from another server (different host) is rejected', async () => {
  const { nonce } = createChallenge();
  const signature = await sign(alice.privateKey, nonce, 'evil.example.net');
  assert.equal(await verifyProof({ armoredKey: alice.publicKey, signature, nonce, hosts: ['chat.example.com'] }), false);
});

test('garbage input is rejected without throwing', async () => {
  assert.equal(await verifyProof({ armoredKey: alice.publicKey, signature: 'nope', nonce: 'x', hosts: ['a'] }), false);
  assert.equal(await verifyProof({ armoredKey: 'nope', signature: 'nope', nonce: 'x', hosts: ['a'] }), false);
  assert.equal(await verifyProof({ armoredKey: alice.publicKey, signature: undefined, nonce: 'x', hosts: ['a'] }), false);
  assert.equal(await verifyProof({ armoredKey: alice.publicKey, signature: 'x', nonce: 'x', hosts: [] }), false);
});
