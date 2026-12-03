import { randomBytes } from 'node:crypto';
import * as openpgp from 'openpgp';

/** Domain separation prefix of the signed proof payload. */
export const AUTH_CONTEXT = 'gimodi-auth-v1';

/** Lifetime of an authentication challenge in milliseconds. */
export const CHALLENGE_TTL_MS = 60_000;

/**
 * Creates a fresh single-use authentication challenge.
 * @param {number} [now]
 * @returns {{nonce: string, expiresAt: number}}
 */
export function createChallenge(now = Date.now()) {
  return { nonce: randomBytes(32).toString('base64url'), expiresAt: now + CHALLENGE_TTL_MS };
}

/**
 * Normalizes a host (as sent in the HTTP Host header) for comparison.
 * Lowercases it and strips the default HTTPS port.
 * @param {string|null|undefined} host
 * @returns {string|null}
 */
export function normalizeHost(host) {
  if (!host || typeof host !== 'string') {
    return null;
  }
  const trimmed = host.trim().toLowerCase();
  if (!trimmed) {
    return null;
  }
  return trimmed.endsWith(':443') ? trimmed.slice(0, -4) : trimmed;
}

/**
 * Builds the exact byte string a client signs to prove key ownership.
 * Binding the host the client dialed prevents a malicious server from relaying a challenge.
 * @param {string} nonce
 * @param {string} host
 * @returns {Uint8Array}
 */
export function buildProofPayload(nonce, host) {
  return new TextEncoder().encode(`${AUTH_CONTEXT}\n${nonce}\n${normalizeHost(host) ?? ''}`);
}

/**
 * Collects the host names a proof may be bound to.
 * @param {import('node:http').IncomingHttpHeaders} headers
 * @param {string|null} [allowedHosts] - Comma separated list of extra accepted hosts
 * @returns {string[]}
 */
export function collectProofHosts(headers, allowedHosts) {
  const hosts = [headers?.host, headers?.['x-forwarded-host']?.split(',')[0]];
  if (allowedHosts) {
    hosts.push(...String(allowedHosts).split(','));
  }
  return [...new Set(hosts.map(normalizeHost).filter(Boolean))];
}

/**
 * Verifies a detached OpenPGP signature over the proof payload.
 * @param {object} params
 * @param {string} params.armoredKey - Public key the signature must be made with
 * @param {string} params.signature - Armored detached signature
 * @param {string} params.nonce - Challenge nonce issued to this connection
 * @param {string[]} params.hosts - Accepted hosts the proof may be bound to
 * @returns {Promise<boolean>}
 */
export async function verifyProof({ armoredKey, signature, nonce, hosts }) {
  if (typeof signature !== 'string' || typeof nonce !== 'string' || !Array.isArray(hosts) || hosts.length === 0) {
    return false;
  }
  let key;
  let sig;
  try {
    key = await openpgp.readKey({ armoredKey });
    sig = await openpgp.readSignature({ armoredSignature: signature });
  } catch {
    return false;
  }
  for (const host of hosts) {
    try {
      const message = await openpgp.createMessage({ binary: buildProofPayload(nonce, host) });
      const { signatures } = await openpgp.verify({ message, signature: sig, verificationKeys: key });
      if (signatures.length > 0) {
        await signatures[0].verified;
        return true;
      }
    } catch {
      /* try next host */
    }
  }
  return false;
}
