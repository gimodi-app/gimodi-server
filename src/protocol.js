/**
 * Protocol revision spoken by this server. Independent of the app versions of server and clients.
 * 1 = original protocol, 2 = adds the features listed below.
 */
export const PROTOCOL_VERSION = 2;

/**
 * Optional protocol features clients can detect in server:welcome.
 * @type {string[]}
 */
export const PROTOCOL_FEATURES = ['auth-challenge', 'upload-token', 'restart-ice'];
