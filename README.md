# LiveX — Live Streaming Platform

LiveX is a complete, responsive live streaming web app: broadcast your **screen, browser tab or application window**, your **camera** and your **microphone** from a host studio, and let viewers watch from desktop, tablet or mobile with real-time chat, analytics and moderation.

It ships as one Node.js server (Express API + WebSocket signaling + signaling hub) that also serves the built React client — so there is a single port and a single process to deploy.

## Features

### Public website
- LiveX-branded home page with search across live streams and a live-stream grid.
- Registration and login (host or viewer account), secure cookie sessions.
- Every stream gets a unique shareable URL: `/watch/<slug>`.

### Host dashboard (`/dashboard`) and Live Studio (`/studio/:id`)
- Create, edit, delete, start and stop streams; public or private visibility.
- Copy / share stream links, rotate private access keys, manage an e-mail allowlist for private streams.
- Capture **screen**, **browser tab** or **application window**; camera and microphone independently toggleable.
- Screen and camera can be published **simultaneously** (screen + picture-in-picture camera track).
- Live previews, viewer count, egress bitrate, and per-stream analytics (current viewers, peak, unique viewers, average watch time, buffering, reconnections, playback errors).
- In-studio chat on/off, message deletion, and blocking/unblocking viewers.

### Viewer experience (`/watch/:slug`)
- Professional player: play/pause, mute, volume, full screen, picture-in-picture, video quality levels (HLS) or source selection (WebRTC), live/offline status, viewer count, share button.
- Automatic reconnection after socket drop or network interruption.
- Late joiners automatically receive the ongoing broadcast (hub sends the host a `viewer-joined` request and the viewer requests an offer).
- Real-time chat; private streams require a valid access key, an invitation (allowlist e-mail) or owner/admin session.

### Admin console (`/admin`)
- **Hidden from public navigation**, protected by server-side `requireRole('admin')` on every endpoint.
- Platform overview: registered users, hosts, active streams, concurrent viewers, peak viewers, bandwidth, live rooms.
- User management: search, promote/demote between viewer and host, suspend/reactivate, delete accounts (self-protection and last-admin protection enforced).
- Stream management: search all streams, inspect owner and live state, stop broadcasts, delete streams.
- Infrastructure monitor: component health, configuration status for every external service, server CPU/memory/load/system details.

### Security
- Passwords hashed with scrypt; sessions are HMAC-signed, `HttpOnly`, `SameSite=Lax` cookies (secure in production).
- Role-based access control (`viewer` → `host` → `admin`); admin bootstrap only via environment variables.
- Private streams gated server-side for listing, metadata, playback, chat history and WebSocket access.
- Input validation and length limits on every endpoint and WebSocket message; rate limiting on auth, access and report routes and on chat.
- Security headers, no secrets in client code; `/api/config` exposes only brand + capability flags.

## Required environment variables

You configure these yourself in **Settings → Environment variables** (they are never stored in the repository). Unconfigured optional services are shown as "Configuration required" in the UI rather than failing silently.

| Variable | Required | Purpose |
|---|---|---|
| `SESSION_SECRET` | **Yes** (32+ chars recommended) | HMAC signing key for session and access tokens. If unset, a random key is generated per process (sessions reset on restart). |
| `ADMIN_EMAIL` | **Yes** | E-mail of the bootstrap administrator account created at first boot. |
| `ADMIN_PASSWORD` | **Yes** (8+ chars) | Password for the bootstrap administrator. |
| `DATA_DIR` | Recommended | Directory for the persistent JSON data file (`livex-data.json`). Defaults to `./data`. Use a mounted disk or volume in production. |
| `PORT` | No | HTTP port (default `3000`; the platform provides this when hosted). |
| `STUN_URLS` | Recommended | Comma-separated STUN URLs. Defaults to Cloudflare + Google STUN. |
| `TURN_URLS` | Optional | Comma-separated TURN URLs for viewers behind restrictive NATs. |
| `TURN_USERNAME` / `TURN_CREDENTIAL` | With TURN | TURN credentials. |
| `MAX_P2P_VIEWERS` | Optional | Peer-to-peer WebRTC viewer cap per room (default `8`). Raise only after configuring an SFU/HLS path. |
| `HLS_PLAYBACK_BASE_URL` | Optional | Base URL of an HLS packager/CDN (e.g. `https://cdn.example.com/hls`). Enables `hls` mode streams. |
| `HLS_PLAYBACK_TOKEN` | Optional | Bearer token for private HLS playback URLs. |
| `SFU_WS_URL` / `SFU_API_KEY` | Optional | SFU signaling endpoint + key for larger WebRTC audiences. |
| `RTMP_INGEST_URL` / `WHIP_INGEST_URL` | Optional | Ingest URLs shown to hosts for external encoders. |
| `CDN_PUBLIC_BASE_URL` / `CDN_API_TOKEN` | Optional | CDN base URL and management token. |
| `MONITORING_WEBHOOK_URL` | Optional | Webhook for health/alert notifications. |

## Local development

```bash
npm install
export SESSION_SECRET="replace-with-a-long-random-string"
export ADMIN_EMAIL="admin@example.com"
export ADMIN_PASSWORD="change-me-now"
npm run dev          # API + WebSocket server on http://localhost:3000
npm run dev:client   # Vite dev server on http://localhost:5173 (proxies /api and /ws)
```

For a production-style single-process run:

```bash
npm run build        # builds client into dist/
npm start            # serves dist/ + API + WebSocket on $PORT
```

## Verification

```bash
npm run typecheck    # TypeScript, strict mode
npm run build        # production client bundle
npm run test:api     # end-to-end API + WebSocket smoke test (boots server on a temp data dir)
```

`npm run test:api` boots the server itself on a temporary port and temporary data directory, then verifies: registration/login/roles, stream CRUD, unique slugs, start/stop, public listing and metadata, WebSocket welcome/signaling/chat/chat-toggle/moderation/blocking, analytics counters, private-stream key/invite/owner access and key rotation, admin access control, user suspension/reactivation/deletion, admin stream stop/delete, health and configuration reporting, and SPA route serving.

## Architecture notes and scaling

- **Default delivery is WebRTC mesh (P2P)** between the host browser and each viewer — zero media server needed, very low latency, best for small/medium audiences up to `MAX_P2P_VIEWERS`.
- **Scale-out path is built in as adapters**: for large audiences, configure an SFU (`SFU_WS_URL`) and/or an HLS packager behind a CDN (`HLS_PLAYBACK_BASE_URL`); streams in `hls` mode use `hls.js` with adaptive quality levels, while the app backend stays separate and stateless beyond the JSON store, so the API/signaling tier can be horizontally scaled behind a load balancer.
- **This project does not claim 10M concurrent viewers today.** That requires operating the SFU/HLS/CDN tier and load-testing it; the application is structured so those services can be plugged in through environment variables without code changes.
- **Persistence** is a single JSON file for simplicity. For a multi-instance deployment, replace `server/store.js` with a shared database (e.g. Postgres/Redis) and use sticky sessions or a shared pub/sub adapter for WebSocket fan-out.

## Project layout

```
server/
  index.js      Express app, REST API, static/S PA serving, lifecycle
  hub.js        WebSocket rooms, WebRTC signaling relay, chat, moderation, analytics
  auth.js       scrypt password hashing, HMAC tokens, cookies
  config.js     Environment parsing, capability flags, ICE servers, HLS URL builder
  store.js      JSON persistence, users/streams/messages/blocks/allowlists, env reference
src/
  pages/        Home, Login, Register, Watch, Dashboard, Studio, Admin, NotFound
  components/   Layout, StreamCard, Player, Chat, Icons, Toaster
  lib/          api, socket, broadcaster, viewerRtc, webrtc, types, format, share, toast
  hooks/        useLiveSocket (reconnecting WebSocket)
  context/      AuthContext
scripts/
  api-check.mjs End-to-end API + WebSocket smoke test
```
