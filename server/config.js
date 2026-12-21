import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;

const list = (value) =>
  String(value || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

const DEFAULT_STUN = ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'];

const sessionSecret = env.SESSION_SECRET && env.SESSION_SECRET.length >= 16 ? env.SESSION_SECRET : null;

export const config = {
  ROOT,
  PORT: Number(env.PORT) || 3000,
  HOST: '0.0.0.0',
  DATA_DIR: env.DATA_DIR || path.join(ROOT, 'data'),
  SESSION_SECRET: sessionSecret || crypto.randomBytes(32).toString('hex'),
  EPHEMERAL_SECRET: !sessionSecret,
  ADMIN_EMAIL: (env.ADMIN_EMAIL || '').trim().toLowerCase(),
  ADMIN_PASSWORD: env.ADMIN_PASSWORD || '',
  MAX_P2P_VIEWERS: Math.max(1, Number(env.MAX_P2P_VIEWERS) || 8),
  STUN_URLS: list(env.STUN_URLS).length ? list(env.STUN_URLS) : DEFAULT_STUN,
  TURN_URLS: list(env.TURN_URLS),
  TURN_USERNAME: env.TURN_USERNAME || '',
  TURN_CREDENTIAL: env.TURN_CREDENTIAL || '',
  // Optional external media/CDN infrastructure. Presence is reported as "configured"
  // in the UI; nothing here is faked when a value is missing.
  SFU_WS_URL: env.SFU_WS_URL || '',
  SFU_API_KEY: env.SFU_API_KEY || '',
  RTMP_INGEST_URL: env.RTMP_INGEST_URL || '',
  WHIP_INGEST_URL: env.WHIP_INGEST_URL || '',
  HLS_PLAYBACK_BASE_URL: (env.HLS_PLAYBACK_BASE_URL || '').replace(/\/$/, ''),
  HLS_PLAYBACK_TOKEN: env.HLS_PLAYBACK_TOKEN || '',
  CDN_PUBLIC_BASE_URL: (env.CDN_PUBLIC_BASE_URL || '').replace(/\/$/, ''),
  CDN_API_TOKEN: env.CDN_API_TOKEN || '',
  MONITORING_WEBHOOK_URL: env.MONITORING_WEBHOOK_URL || '',
  STATIC_DIR: path.join(ROOT, 'dist'),
};

export const SESSION_TTL = 60 * 60 * 24 * 7; // 7 days
export const ACCESS_TTL = 60 * 60 * 6; // 6 hours
export const HOST_TTL = 60 * 60 * 12; // 12 hours

export function capabilities() {
  const turn = Boolean(config.TURN_URLS.length && config.TURN_USERNAME && config.TURN_CREDENTIAL);
  return {
    webrtcMesh: true,
    turn,
    sfu: Boolean(config.SFU_WS_URL && config.SFU_API_KEY),
    rtmpIngest: Boolean(config.RTMP_INGEST_URL),
    whipIngest: Boolean(config.WHIP_INGEST_URL),
    hlsDelivery: Boolean(config.HLS_PLAYBACK_BASE_URL),
    cdn: Boolean(config.CDN_PUBLIC_BASE_URL),
    monitoring: Boolean(config.MONITORING_WEBHOOK_URL),
  };
}

/** ICE servers handed only to authenticated stream participants (never to anonymous pages). */
export function iceServers() {
  const servers = config.STUN_URLS.map((urls) => ({ urls }));
  if (config.TURN_URLS.length && config.TURN_USERNAME && config.TURN_CREDENTIAL) {
    servers.push({
      urls: config.TURN_URLS,
      username: config.TURN_USERNAME,
      credential: config.TURN_CREDENTIAL,
    });
  }
  return servers;
}

export function hlsUrlFor(stream) {
  if (stream.mediaMode !== 'hls') return '';
  if (stream.hlsPlaybackUrl) return stream.hlsPlaybackUrl;
  if (!config.HLS_PLAYBACK_BASE_URL) return '';
  const origin = config.CDN_PUBLIC_BASE_URL || config.HLS_PLAYBACK_BASE_URL;
  const suffix = config.HLS_PLAYBACK_TOKEN ? `?token=${encodeURIComponent(config.HLS_PLAYBACK_TOKEN)}` : '';
  return `${origin}/${encodeURIComponent(stream.slug)}/master.m3u8${suffix}`;
}

export const REQUIRED_ENV_REFERENCE = [
  { name: 'SESSION_SECRET', purpose: 'HMAC key for session and access tokens (recommended in production).', required: false },
  { name: 'ADMIN_EMAIL', purpose: 'Bootstrap administrator account e-mail.', required: false },
  { name: 'ADMIN_PASSWORD', purpose: 'Bootstrap administrator password.', required: false },
  { name: 'TURN_URLS', purpose: 'Comma-separated TURN relay URLs for NAT-restricted / large-audience WebRTC.', required: false },
  { name: 'TURN_USERNAME', purpose: 'TURN credential username.', required: false },
  { name: 'TURN_CREDENTIAL', purpose: 'TURN credential password.', required: false },
  { name: 'SFU_WS_URL', purpose: 'External SFU signaling URL (e.g. self-hosted LiveKit / mediasoup) for audiences beyond the P2P mesh limit.', required: false },
  { name: 'SFU_API_KEY', purpose: 'Server-side API key for the SFU.', required: false },
  { name: 'WHIP_INGEST_URL', purpose: 'WebRTC-HTTP ingest endpoint for external media servers.', required: false },
  { name: 'RTMP_INGEST_URL', purpose: 'RTMP ingest endpoint (for restreaming with a dedicated encoder).', required: false },
  { name: 'HLS_PLAYBACK_BASE_URL', purpose: 'Origin serving HLS / LL-HLS playlists built from ingest.', required: false },
  { name: 'HLS_PLAYBACK_TOKEN', purpose: 'Playback token appended to HLS URLs when using signed CDN access.', required: false },
  { name: 'CDN_PUBLIC_BASE_URL', purpose: 'CDN hostname that distributes HLS segments to large audiences.', required: false },
  { name: 'CDN_API_TOKEN', purpose: 'CDN management API token (purge / config), server-side only.', required: false },
  { name: 'MONITORING_WEBHOOK_URL', purpose: 'Webhook receiving infrastructure health alerts.', required: false },
  { name: 'MAX_P2P_VIEWERS', purpose: 'Maximum simultaneous P2P viewers per WebRTC mesh room.', required: false },
];
