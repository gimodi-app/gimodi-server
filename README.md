# Gimodi Server

Self-hosted, decentralized voice and text chat server. No accounts, no central authority -- users connect with a nickname to independent servers.

## Quick Start

```bash
npm install        # Requires python3, make, g++ for mediasoup native build
npm start          # Starts the server
```

On first start, an admin token is printed to the console. Use it in the client to get admin rights.

## Requirements

- Node.js >= 18
- Build tools for native modules: `python3`, `make`, `g++` (or equivalent)

## Configuration

Settings are stored in the SQLite database (`data/gimodi.db` in the `server_config` table). If a key is not set in the database, the default value is used. All settings can be overridden by environment variables.

**Priority order** (highest wins):

1. Environment variables
2. Database values (set via the client's admin settings panel)
3. Defaults

### Environment Variables

| Environment Variable                    | Type    | Default           | Description                                                              |
| --------------------------------------- | ------- | ----------------- | ------------------------------------------------------------------------ |
| `GIMODI_NAME`                           | string  | `Gimodi Server`   | Server display name                                                      |
| `GIMODI_PORT`                           | number  | `6833`            | HTTPS/WSS listen port                                                    |
| `GIMODI_PASSWORD`                       | string  | `null`            | Server password (null = no password)                                     |
| `GIMODI_MAX_CLIENTS`                    | number  | `100`             | Maximum concurrent clients                                               |
| `GIMODI_MAX_CONNECTIONS_PER_IP`         | number  | `5`               | Maximum WebSocket connections per IP                                     |
| `GIMODI_MEDIA_LISTEN_IP`                | string  | `0.0.0.0`         | IP for mediasoup WebRTC transports                                       |
| `GIMODI_MEDIA_ANNOUNCED_IP`             | string  | `null`            | Public IP announced to clients (required for NAT/cloud)                  |
| `GIMODI_MEDIA_RTC_PORT`                 | number  | `40000`           | Base port for WebRTC (one port per worker)                               |
| `GIMODI_MEDIA_WORKERS`                  | number  | `0`               | Number of mediasoup workers (0 = auto-detect CPU cores)                  |
| `GIMODI_MEDIA_LOG_LEVEL`                | string  | `warn`            | mediasoup log level (`debug`, `warn`, `error`, `none`)                   |
| `GIMODI_CHAT_PERSIST_MESSAGES`          | boolean | `true`            | Persist chat messages to database                                        |
| `GIMODI_CHAT_TEMP_CHANNEL_DELETE_DELAY` | number  | `180`             | Seconds before empty temporary channels are deleted                      |
| `GIMODI_FILES_MAX_FILE_SIZE`            | number  | `10737418240`     | Max file upload size in bytes (default 10 GB)                            |
| `GIMODI_FILES_STORAGE_PATH`             | string  | `./data/uploads`  | File upload storage directory                                            |
| `GIMODI_FILES_PUBLIC_URL`               | string  | `null`            | Public base URL for file downloads (null = auto-detect from Host header) |
| `GIMODI_DEFAULT_CHANNEL_ID`             | string  | `null`            | Override default channel (null = use DB is_default flag)                 |
| `GIMODI_GENERATE_ADMIN_TOKEN`           | boolean | `false`           | Generate a temporary admin token on every startup (expires in 1 hour)    |
| `GIMODI_SSL_CERT_PATH`                  | string  | `./data/cert.pem` | Path to SSL certificate (auto-generated if missing)                      |
| `GIMODI_SSL_KEY_PATH`                   | string  | `./data/key.pem`  | Path to SSL private key (auto-generated if missing)                      |
| `GIMODI_ICON_HASH`                      | string  | `null`            | Server icon SHA-256 hash (managed automatically)                         |
| `GIMODI_ICON_FILENAME`                  | string  | `null`            | Server icon filename (managed automatically)                             |
| `GIMODI_METRICS_ENABLED`                | boolean | `false`           | Enable Prometheus metrics endpoint at `/metrics`                         |
| `GIMODI_METRICS_ALLOWED_NETWORK`        | string  | `0.0.0.0/0`       | CIDR range allowed to access `/metrics` (e.g. `10.24.0.0/16`)            |
| `GIMODI_WEB_PATH`                       | string  | `null`            | Path to web client dist directory; serves at `/app` when set             |
| `GIMODI_MEET_PATH`                      | string  | `null`            | Path to Gimodi Meet dist directory; serves at `/meet` when set           |
| `GIMODI_MEET_URL`                       | string  | `null`            | External URL of standalone Gimodi Meet (for invite link generation)      |
| `GIMODI_PURGE_DM_DATA`                  | boolean | `false`           | Delete all DMs and friend requests on startup                            |
| `GIMODI_AUTH_STRICT`                    | boolean | `false`           | Require a signed identity proof and upload tokens (see below)            |
| `GIMODI_AUTH_ALLOWED_HOSTS`             | string  | `null`            | Extra host names (comma separated) identity proofs may be bound to       |

Boolean values accept `true`/`1` for true, anything else for false. Set to `null` or empty string to clear a value.

### Docker

```bash
docker run -p 6833:6833 -p 40000:40000/udp \
  -e GIMODI_NAME="My Server" \
  -e GIMODI_MEDIA_ANNOUNCED_IP="YOUR_PUBLIC_IP" \
  -e GIMODI_MEDIA_WORKERS=1
  -v gimodi-data:/app/data \
  gimodi/gimodi
```

## Identity proof and upload tokens

Protocol version 2 (`protocolVersion` and `features` in `server:welcome`) lets clients prove that they own
the OpenPGP key they connect with:

1. Before `server:connect` (or `meet:join`) the client sends `server:auth-challenge` and receives
   `{ context: "gimodi-auth-v1", nonce, expiresAt }` (valid for 60 seconds, single use).
2. It signs the UTF-8 bytes of `gimodi-auth-v1\n<nonce>\n<host>` as a **binary, detached** OpenPGP signature.
   `<host>` is the lowercase `host[:port]` the client connected to, exactly as sent in the HTTP `Host` header
   (port 443 omitted). Binding the host stops a malicious server from relaying the challenge.
3. It sends the armored signature as `signature` together with `publicKey` in `server:connect` / `meet:join`.

Once an identity has proven ownership, the server refuses that identity without a proof
(`IDENTITY_PROOF_REQUIRED`). With `GIMODI_AUTH_STRICT=true` every identity needs a proof. If the server sits
behind a proxy that rewrites the `Host` header, list the public host names in `GIMODI_AUTH_ALLOWED_HOSTS`.

HTTP uploads authenticate with a single-use token instead of the (public) client ID: request
`file:upload-token { purpose: "file", channelId }` or `{ purpose: "icon" }` and send it as the `X-Upload-Token`
header with `POST /files` or `POST`/`DELETE /icon`. The old `X-Client-Id` header still works unless strict mode is on.

`voice:restart-ice { transportId }` returns `voice:ice-restarted { transportId, iceParameters }` so clients can
recover a transport after a network change.

## Data

All persistent data is stored in `data/`:

- `gimodi.db` -- SQLite database (channels, messages, identities, roles, config)
- `uploads/` -- uploaded files
- `cert.pem` / `key.pem` -- SSL certificate (auto-generated if missing)
