import * as openpgp from 'openpgp';
import { randomUUID } from 'node:crypto';
import logger from '../logger.js';
import config from '../config.js';
import { findIdentityByFingerprint, insertIdentity, markIdentityVerified } from '../db/database.js';
import { AUTH_CONTEXT, createChallenge, verifyProof } from '../auth/identity-proof.js';

/**
 * Sends a JSON message over a WebSocket connection.
 * @param {import('ws').WebSocket} ws
 * @param {string} type
 * @param {object} data
 * @param {string} [id]
 */
function send(ws, type, data, id) {
  if (ws.readyState === 1) {
    ws.send(JSON.stringify({ type, data, ...(id !== undefined && { id }) }));
  }
}

/**
 * Issues a single-use challenge the client signs to prove ownership of its identity key.
 * Allowed before server:connect / meet:join.
 * @param {import('ws').WebSocket} ws
 * @param {string} [msgId]
 */
export function handleAuthChallenge(ws, msgId) {
  const challenge = createChallenge();
  ws._authChallenge = challenge;
  send(ws, 'server:auth-challenge', { context: AUTH_CONTEXT, nonce: challenge.nonce, expiresAt: challenge.expiresAt }, msgId);
}

/**
 * @typedef {object} IdentityResult
 * @property {boolean} ok
 * @property {{code: string, message: string}} [error]
 * @property {string|null} [userId]
 * @property {string|null} [fingerprint]
 * @property {boolean} [verified] - True when key ownership was proven with a signed challenge
 * @property {boolean} [isNew] - True when the identity was created by this call
 */

/**
 * Resolves (and creates if needed) the identity for a connecting client.
 *
 * With a signature the client must have requested server:auth-challenge on this socket and
 * signed it with the key. Without a signature the key is only accepted when strict auth is
 * off and the identity has never proven ownership before (legacy clients).
 *
 * @param {import('ws').WebSocket} ws
 * @param {object} params
 * @param {string|undefined} params.publicKey - Armored public key
 * @param {string|undefined} params.signature - Armored detached signature over the challenge
 * @param {string} params.nickname - Name stored for newly created identities
 * @param {boolean} [params.keyRequired=false] - Fail when no usable key is supplied
 * @returns {Promise<IdentityResult>}
 */
export async function resolveIdentity(ws, { publicKey, signature, nickname, keyRequired = false }) {
  const challenge = ws._authChallenge;
  ws._authChallenge = null;

  if (!publicKey || typeof publicKey !== 'string') {
    if (keyRequired) {
      return { ok: false, error: { code: 'INVALID_KEY', message: 'Public key is required.' } };
    }
    return { ok: true, userId: null, fingerprint: null, verified: false, isNew: false };
  }

  let fingerprint;
  try {
    const key = await openpgp.readKey({ armoredKey: publicKey });
    fingerprint = key.getFingerprint();
  } catch (err) {
    if (keyRequired || signature) {
      return { ok: false, error: { code: 'INVALID_KEY', message: 'Invalid public key.' } };
    }
    logger.warn(`Invalid public key from ${nickname}: ${err.message}`);
    return { ok: true, userId: null, fingerprint: null, verified: false, isNew: false };
  }

  const existing = findIdentityByFingerprint(fingerprint);
  let verified = false;

  if (signature) {
    if (!challenge || challenge.expiresAt < Date.now()) {
      return { ok: false, error: { code: 'AUTH_CHALLENGE_EXPIRED', message: 'Authentication challenge missing or expired. Request a new one.' } };
    }
    verified = await verifyProof({
      armoredKey: existing?.public_key || publicKey,
      signature,
      nonce: challenge.nonce,
      hosts: ws._authHosts || [],
    });
    if (!verified) {
      logger.warn(`Identity proof failed for ${nickname} (${fingerprint})`);
      return { ok: false, error: { code: 'AUTH_FAILED', message: 'Identity proof could not be verified.' } };
    }
  } else if (config.auth.strict || existing?.verified_at) {
    return {
      ok: false,
      error: { code: 'IDENTITY_PROOF_REQUIRED', message: 'This server requires a signed identity proof. Please update your client.' },
    };
  }

  let userId = existing?.user_id;
  const isNew = !existing;
  if (isNew) {
    userId = randomUUID();
    insertIdentity({ userId, publicKey, fingerprint, name: nickname, createdAt: Date.now() });
  }
  if (verified) {
    markIdentityVerified(userId, Date.now());
  }

  return { ok: true, userId, fingerprint, verified, isNew };
}
