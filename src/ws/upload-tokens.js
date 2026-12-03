import { randomBytes } from 'node:crypto';
import state from '../state.js';
import { PERMISSIONS } from '../permissions.js';
import { send } from './handler.js';

/** Lifetime of an upload token in milliseconds. */
export const UPLOAD_TOKEN_TTL_MS = 5 * 60_000;

/** @type {Map<string, {clientId: string, purpose: 'file'|'icon', channelId: string|null, expiresAt: number}>} */
const tokens = new Map();

/**
 * Removes expired tokens.
 * @param {number} now
 */
function purgeExpired(now) {
  for (const [token, entry] of tokens) {
    if (entry.expiresAt < now) {
      tokens.delete(token);
    }
  }
}

/**
 * Issues a short-lived, single-use token that authorizes one HTTP upload.
 * data: { purpose: 'file'|'icon', channelId? } → file:upload-token { token, expiresAt }
 * @param {object} client
 * @param {object} data
 * @param {string} [id]
 */
export function handleUploadToken(client, data, id) {
  const purpose = data.purpose === 'icon' ? 'icon' : 'file';
  let channelId = null;

  if (purpose === 'file') {
    channelId = data.channelId;
    if (!channelId || typeof channelId !== 'string' || client.channelId !== channelId) {
      return send(client.ws, 'server:error', { code: 'NOT_IN_CHANNEL', message: 'You can only upload to your current channel.' }, id);
    }
  } else if (!client.permissions.has(PERMISSIONS.SERVER_MANAGE_SETTINGS)) {
    return send(client.ws, 'server:error', { code: 'FORBIDDEN', message: 'Permission denied.' }, id);
  }

  const now = Date.now();
  purgeExpired(now);
  const token = randomBytes(24).toString('base64url');
  const expiresAt = now + UPLOAD_TOKEN_TTL_MS;
  tokens.set(token, { clientId: client.id, purpose, channelId, expiresAt });
  send(client.ws, 'file:upload-token', { token, expiresAt }, id);
}

/**
 * Consumes an upload token and returns the connected client it was issued to.
 * @param {string|undefined} token
 * @param {'file'|'icon'} purpose
 * @returns {{client: object, channelId: string|null}|null}
 */
export function consumeUploadToken(token, purpose) {
  if (!token || typeof token !== 'string') {
    return null;
  }
  const entry = tokens.get(token);
  tokens.delete(token);
  if (!entry || entry.purpose !== purpose || entry.expiresAt < Date.now()) {
    return null;
  }
  const client = state.clients.get(entry.clientId);
  if (!client) {
    return null;
  }
  return { client, channelId: entry.channelId };
}

/**
 * Drops all tokens of a disconnected client.
 * @param {string} clientId
 */
export function revokeUploadTokens(clientId) {
  for (const [token, entry] of tokens) {
    if (entry.clientId === clientId) {
      tokens.delete(token);
    }
  }
}
