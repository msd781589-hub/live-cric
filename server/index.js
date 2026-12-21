import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  config,
  capabilities,
  iceServers,
  hlsUrlFor,
  REQUIRED_ENV_REFERENCE,
  SESSION_TTL,
  ACCESS_TTL,
  HOST_TTL,
} from './config.js';
import { Store, newId, newShareKey } from './store.js';
import {
  hashPassword,
  verifyPassword,
  signToken,
  verifyToken,
  parseCookies,
  setSessionCookie,
  clearSessionCookie,
  timingSafeEqualString,
} from './auth.js';
import { LiveHub, ensureAnalytics, sanitizeText } from './hub.js';

const store = new Store();
const hub = new LiveHub(store, config);
const app = express();

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '64kb' }));

/* ------------------------------------------------------------------ */
/* Bootstrap administrator from environment                            */
/* ------------------------------------------------------------------ */

function bootstrapAdmin() {
  if (!config.ADMIN_EMAIL || !config.ADMIN_PASSWORD) {
    console.warn(
      '[livex] ADMIN_EMAIL / ADMIN_PASSWORD are not configured. No administrator account is available until they are set.',
    );
    return;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(config.ADMIN_EMAIL) || config.ADMIN_PASSWORD.length < 8) {
    console.warn('[livex] ADMIN_EMAIL / ADMIN_PASSWORD are invalid (password needs 8+ characters). Skipping bootstrap admin.');
    return;
  }
  const existing = store.findUserByEmail(config.ADMIN_EMAIL);
  if (!existing) {
    store.createUser({
      email: config.ADMIN_EMAIL,
      displayName: 'Administrator',
      passwordHash: hashPassword(config.ADMIN_PASSWORD),
      role: 'admin',
    });
    store.flush();
    console.log('[livex] Bootstrap administrator account created.');
    return;
  }
  let changed = false;
  if (existing.role !== 'admin') {
    existing.role = 'admin';
    changed = true;
  }
  if (!verifyPassword(config.ADMIN_PASSWORD, existing.passwordHash)) {
    existing.passwordHash = hashPassword(config.ADMIN_PASSWORD);
    changed = true;
  }
  if (existing.status !== 'active') {
    existing.status = 'active';
    changed = true;
  }
  if (changed) {
    store.save();
    console.log('[livex] Bootstrap administrator account reconciled with environment.');
  }
}
bootstrapAdmin();

/* ------------------------------------------------------------------ */
/* Security middleware and helpers                                     */
/* ------------------------------------------------------------------ */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const isEmail = (value) => typeof value === 'string' && value.length <= 254 && EMAIL_RE.test(value);
const isHttpsUrl = (value) => {
  if (typeof value !== 'string' || value.length > 500) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
};

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader(
    'Permissions-Policy',
    'camera=(self), microphone=(self), display-capture=(self), fullscreen=(self)',
  );
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "img-src 'self' data: blob:",
      "media-src 'self' blob: https:",
      "connect-src 'self' ws: wss: https:",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "frame-ancestors 'self'",
      "base-uri 'self'",
      "form-action 'self'",
    ].join('; '),
  );
  next();
});

// Same-origin enforcement for state-changing API calls (CSRF defence in depth on top of SameSite cookies).
app.use('/api', (req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  const origin = req.headers.origin;
  if (!origin) return next();
  try {
    const parsed = new URL(origin);
    const expectedHost = req.headers['x-forwarded-host'] || req.headers.host;
    if (parsed.host !== expectedHost) {
      return res.status(403).json({ error: 'Cross-origin request blocked.' });
    }
  } catch {
    return res.status(403).json({ error: 'Invalid request origin.' });
  }
  return next();
});

function createRateLimiter({ windowMs, max, keyFn }) {
  const hits = new Map();
  const prune = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits) if (entry.reset < now) hits.delete(key);
  }, Math.max(windowMs, 30000));
  if (typeof prune.unref === 'function') prune.unref();
  return (req, res, next) => {
    const rawKey = keyFn ? keyFn(req) : req.ip;
    const key = `${req.method} ${req.baseUrl}${req.path} ${rawKey}`;
    const now = Date.now();
    let entry = hits.get(key);
    if (!entry || entry.reset < now) {
      entry = { count: 0, reset: now + windowMs };
      hits.set(key, entry);
    }
    entry.count += 1;
    if (entry.count > max) {
      res.setHeader('Retry-After', Math.ceil((entry.reset - now) / 1000));
      return res.status(429).json({ error: 'Too many requests. Please try again shortly.' });
    }
    return next();
  };
}

const authLimiter = createRateLimiter({ windowMs: 60_000, max: 15 });
const generalLimiter = createRateLimiter({ windowMs: 60_000, max: 600 });
const accessLimiter = createRateLimiter({ windowMs: 60_000, max: 40 });
const reportLimiter = createRateLimiter({ windowMs: 60_000, max: 240 });

app.use('/api', generalLimiter);

app.use((req, _res, next) => {
  req.user = null;
  const token = parseCookies(req).lx_session;
  if (token) {
    const body = verifyToken(token);
    if (body && body.typ === 'session') {
      const user = store.findUserById(body.uid);
      if (user && user.status === 'active') req.user = user;
    }
  }
  next();
});

function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Authentication required.' });
  return next();
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Authentication required.' });
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'You do not have permission to perform this action.' });
    }
    return next();
  };
}

const publicUser = (user) => ({
  id: user.id,
  email: user.email,
  displayName: user.displayName,
  role: user.role,
  status: user.status,
  createdAt: user.createdAt,
  lastLoginAt: user.lastLoginAt,
});

function publicStream(stream) {
  const stats = hub.stats(stream.id);
  ensureAnalytics(stream);
  return {
    id: stream.id,
    slug: stream.slug,
    title: stream.title,
    description: stream.description,
    category: stream.category,
    host: stream.ownerName,
    visibility: stream.visibility,
    status: stream.status,
    isLive: stream.status === 'live',
    chatEnabled: Boolean(stream.chatEnabled),
    mediaMode: stream.mediaMode,
    viewers: stats.viewers,
    hostOnline: stats.hostOnline,
    peakViewers: stream.analytics.peakViewers,
    totalViews: stream.lifetime.uniqueViewers + stream.analytics.uniqueViewerIds.length,
    startedAt: stream.startedAt,
    endedAt: stream.endedAt,
    createdAt: stream.createdAt,
    watchPath: `/watch/${stream.slug}`,
  };
}

function analyticsSummary(stream) {
  ensureAnalytics(stream);
  const a = stream.analytics;
  const stats = hub.stats(stream.id);
  const avgWatchSeconds = a.watchSessions > 0 ? a.watchSeconds / a.watchSessions : 0;
  const lifetimeAvg = stream.lifetime.sessions > 0 ? stream.lifetime.watchSeconds / stream.lifetime.sessions : 0;
  return {
    current: {
      viewers: stats.viewers,
      peakViewers: a.peakViewers,
      uniqueViewers: a.uniqueViewerIds.length,
      totalJoins: a.totalJoins,
      watchSeconds: a.watchSeconds,
      watchSessions: a.watchSessions,
      avgWatchSeconds,
      bufferingEvents: a.bufferingEvents,
      bufferingMs: a.bufferingMs,
      reconnects: a.reconnects,
      playbackErrors: a.playbackErrors,
      egressKbps: stats.egressKbps,
      egressBytes: a.egressBytes,
    },
    lifetime: {
      peakViewers: stream.lifetime.peakViewers,
      uniqueViewers: stream.lifetime.uniqueViewers,
      watchSeconds: stream.lifetime.watchSeconds,
      sessions: stream.lifetime.sessions,
      avgWatchSeconds: lifetimeAvg,
      bufferingEvents: stream.lifetime.bufferingEvents,
      reconnects: stream.lifetime.reconnects,
      playbackErrors: stream.lifetime.playbackErrors,
      egressBytes: stream.lifetime.egressBytes,
      broadcasts: stream.lifetime.broadcasts,
    },
  };
}

function hostStream(stream) {
  return {
    ...publicStream(stream),
    shareKey: stream.shareKey,
    allowlist: stream.allowlist || [],
    hlsPlaybackUrl: stream.hlsPlaybackUrl || '',
    analytics: analyticsSummary(stream),
  };
}

function viewerAccess(stream, req, tokenFromQuery) {
  if (stream.visibility === 'public') return { ok: true, via: 'public' };
  const token = tokenFromQuery || '';
  const access = token ? verifyToken(token) : null;
  if (access && access.typ === 'access' && access.sid === stream.id) return { ok: true, via: 'key' };
  if (req.user && (req.user.role === 'admin' || req.user.id === stream.ownerId)) {
    return { ok: true, via: 'owner' };
  }
  if (req.user && (stream.allowlist || []).includes(req.user.email)) return { ok: true, via: 'invite' };
  return { ok: false, via: 'none' };
}

function resourceSnapshot() {
  const cpus = os.cpus().length || 1;
  const load = os.loadavg();
  const memory = process.memoryUsage();
  return {
    cpuCores: cpus,
    loadAverage: load.map((value) => Number(value.toFixed(2))),
    cpuLoadPercent: Math.min(100, Math.round((load[0] / cpus) * 100)),
    totalMemoryMb: Math.round(os.totalmem() / 1048576),
    freeMemoryMb: Math.round(os.freemem() / 1048576),
    processMemoryMb: Math.round(memory.rss / 1048576),
    heapUsedMb: Math.round(memory.heapUsed / 1048576),
    uptimeSeconds: Math.round(os.uptime()),
    processUptimeSeconds: Math.round(process.uptime()),
    platform: `${os.type()} ${os.release()}`,
    nodeVersion: process.version,
  };
}

function healthReport() {
  const caps = capabilities();
  const clients = hub.wss ? hub.wss.clients.size : 0;
  const rooms = hub.activeRooms();
  const component = (name, needed, detail) => ({
    name,
    status: needed ? 'operational' : 'configuration_required',
    detail,
  });
  const components = [
    {
      name: 'Application server & REST API',
      status: 'operational',
      detail: `Single Node process, ${Math.round(process.uptime())}s uptime`,
    },
    {
      name: 'Real-time signaling (WebSocket)',
      status: 'operational',
      detail: `${clients} live connection${clients === 1 ? '' : 's'}, ${rooms.length} active room${rooms.length === 1 ? '' : 's'}`,
    },
    {
      name: 'WebRTC peer-to-peer delivery',
      status: 'operational',
      detail: `Mesh of up to ${config.MAX_P2P_VIEWERS} viewers per broadcast (STUN: ${config.STUN_URLS.length} server${config.STUN_URLS.length === 1 ? '' : 's'})`,
    },
    component(
      'TURN relay (NAT traversal & scaling)',
      caps.turn,
      caps.turn ? `${config.TURN_URLS.length} relay URL(s) configured` : 'Set TURN_URLS, TURN_USERNAME and TURN_CREDENTIAL.',
    ),
    component(
      'SFU (audiences beyond the P2P mesh limit)',
      caps.sfu,
      caps.sfu ? 'SFU signaling endpoint configured' : 'Set SFU_WS_URL and SFU_API_KEY to route large broadcasts through an SFU.',
    ),
    component(
      'HLS / LL-HLS origin',
      caps.hlsDelivery,
      caps.hlsDelivery
        ? 'Playback base URL configured for adaptive-bitrate distribution'
        : 'Set HLS_PLAYBACK_BASE_URL to serve HLS/LL-HLS renditions.',
    ),
    component(
      'CDN edge delivery',
      caps.cdn,
      caps.cdn ? 'CDN hostname configured for segment delivery' : 'Set CDN_PUBLIC_BASE_URL to distribute segments through a CDN.',
    ),
    component(
      'Ingest endpoints (WHIP / RTMP)',
      caps.whipIngest || caps.rtmpIngest,
      caps.whipIngest || caps.rtmpIngest
        ? 'External ingest endpoint configured'
        : 'Set WHIP_INGEST_URL or RTMP_INGEST_URL for encoder/restream ingest.',
    ),
    component(
      'Monitoring & alerting webhook',
      caps.monitoring,
      caps.monitoring ? 'Alert webhook configured' : 'Set MONITORING_WEBHOOK_URL to receive health alerts.',
    ),
    {
      name: 'Persistence',
      status: 'operational',
      detail: 'Single-node JSON store in DATA_DIR. Add a persistent disk for durability across restarts.',
    },
  ];
  const configured = components.filter((item) => item.status !== 'configuration_required').length;
  return {
    status: configured === components.length ? 'operational' : 'operational_with_configuration_pending',
    components,
    configured,
    total: components.length,
  };
}

function envReferenceStatus() {
  return REQUIRED_ENV_REFERENCE.map((item) => ({
    name: item.name,
    purpose: item.purpose,
    required: item.required,
    configured: Boolean(process.env[item.name]),
  }));
}

/* ------------------------------------------------------------------ */
/* Public configuration & auth                                         */
/* ------------------------------------------------------------------ */

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', service: 'livex', time: Date.now() });
});

app.get('/api/config', (_req, res) => {
  res.json({
    brand: 'LiveX',
    capabilities: capabilities(),
    maxP2PViewers: config.MAX_P2P_VIEWERS,
    limits: { titleMax: 120, descriptionMax: 2000, chatMax: 500, allowlistMax: 200 },
    adminConfigured: Boolean(config.ADMIN_EMAIL && config.ADMIN_PASSWORD),
  });
});

app.post('/api/auth/register', authLimiter, (req, res) => {
  const { email, password, displayName, accountType } = req.body || {};
  if (!isEmail(email)) return res.status(400).json({ error: 'Enter a valid e-mail address.' });
  if (typeof password !== 'string' || password.length < 8 || password.length > 200) {
    return res.status(400).json({ error: 'Password must be between 8 and 200 characters.' });
  }
  const name = sanitizeText(displayName, 40);
  if (name.length < 2) return res.status(400).json({ error: 'Display name must be at least 2 characters.' });
  if (store.findUserByEmail(email)) {
    return res.status(409).json({ error: 'An account with this e-mail already exists.' });
  }
  const role = accountType === 'host' ? 'host' : 'viewer';
  const user = store.createUser({ email, displayName: name, passwordHash: hashPassword(password), role });
  user.lastLoginAt = Date.now();
  store.save();
  const token = signToken({ typ: 'session', uid: user.id }, SESSION_TTL);
  setSessionCookie(req, res, token, SESSION_TTL);
  res.status(201).json({ user: publicUser(user) });
});

app.post('/api/auth/login', authLimiter, (req, res) => {
  const { email, password } = req.body || {};
  if (typeof email !== 'string' || typeof password !== 'string') {
    return res.status(400).json({ error: 'E-mail and password are required.' });
  }
  const user = store.findUserByEmail(email);
  // Always run a hash comparison so response timing does not reveal account existence.
  const storedHash = user?.passwordHash || 'scrypt$16384$00$00';
  const valid = verifyPassword(password, storedHash) && Boolean(user);
  if (!valid) return res.status(401).json({ error: 'Invalid e-mail or password.' });
  if (user.status !== 'active') {
    return res.status(403).json({ error: 'This account has been suspended. Contact a platform administrator.' });
  }
  user.lastLoginAt = Date.now();
  store.save();
  const token = signToken({ typ: 'session', uid: user.id }, SESSION_TTL);
  setSessionCookie(req, res, token, SESSION_TTL);
  res.json({ user: publicUser(user) });
});

app.post('/api/auth/logout', (req, res) => {
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

app.get('/api/auth/me', (req, res) => {
  res.json({
    user: req.user ? publicUser(req.user) : null,
    capabilities: capabilities(),
    adminConfigured: Boolean(config.ADMIN_EMAIL && config.ADMIN_PASSWORD),
  });
});

app.post('/api/auth/become-host', requireAuth, (req, res) => {
  if (req.user.role === 'admin') return res.json({ user: publicUser(req.user) });
  if (req.user.role === 'viewer') {
    req.user.role = 'host';
    store.save();
  }
  res.json({ user: publicUser(req.user) });
});

/* ------------------------------------------------------------------ */
/* Public stream discovery                                             */
/* ------------------------------------------------------------------ */

app.get('/api/streams', (req, res) => {
  const q = sanitizeText(req.query.q, 80).toLowerCase();
  const filter = req.query.filter === 'live' ? 'live' : 'all';
  const limit = Math.min(Math.max(Number(req.query.limit) || 48, 1), 120);
  let streams = store.data.streams.filter((stream) => stream.visibility === 'public');
  if (req.query.category) {
    const category = sanitizeText(req.query.category, 40).toLowerCase();
    streams = streams.filter((stream) => String(stream.category || '').toLowerCase() === category);
  }
  if (filter === 'live') streams = streams.filter((stream) => stream.status === 'live');
  if (q) {
    streams = streams.filter((stream) =>
      [stream.title, stream.description, stream.category, stream.ownerName, stream.slug]
        .filter(Boolean)
        .some((field) => String(field).toLowerCase().includes(q)),
    );
  }
  const list = streams
    .map(publicStream)
    .sort((a, b) => {
      if (a.isLive !== b.isLive) return a.isLive ? -1 : 1;
      if (a.isLive && b.isLive) return b.viewers - a.viewers || b.startedAt - a.startedAt;
      return b.createdAt - a.createdAt;
    });
  res.json({
    streams: list.slice(0, limit),
    total: list.length,
    liveCount: list.filter((stream) => stream.isLive).length,
    query: q,
  });
});

app.get('/api/streams/:slug', (req, res) => {
  const stream = store.findStreamBySlug(req.params.slug);
  if (!stream) return res.status(404).json({ error: 'Stream not found.' });
  if (stream.visibility === 'private') {
    // Private streams only reveal metadata to authorized viewers.
    const access = viewerAccess(stream, req, String(req.query.t || ''));
    if (!access.ok) {
      return res.json({
        slug: stream.slug,
        private: true,
        requiresAccess: true,
        isLive: stream.status === 'live',
        visibility: 'private',
      });
    }
    return res.json({ ...publicStream(stream), requiresAccess: false, accessVia: access.via });
  }
  res.json({ ...publicStream(stream), requiresAccess: false, accessVia: 'public' });
});

app.post('/api/streams/:slug/access', accessLimiter, (req, res) => {
  const stream = store.findStreamBySlug(req.params.slug);
  if (!stream) return res.status(404).json({ error: 'Stream not found.' });
  if (stream.visibility === 'public') {
    const accessToken = signToken({ typ: 'access', sid: stream.id, uid: req.user?.id || null }, ACCESS_TTL);
    return res.json({ accessToken, via: 'public', stream: publicStream(stream) });
  }
  const key = sanitizeText((req.body || {}).key, 200);
  if (key && timingSafeEqualString(key, stream.shareKey)) {
    const accessToken = signToken({ typ: 'access', sid: stream.id, uid: req.user?.id || null }, ACCESS_TTL);
    return res.json({ accessToken, via: 'key', stream: publicStream(stream) });
  }
  if (req.user && (req.user.role === 'admin' || req.user.id === stream.ownerId)) {
    const accessToken = signToken({ typ: 'access', sid: stream.id, uid: req.user.id }, ACCESS_TTL);
    return res.json({ accessToken, via: 'owner', stream: publicStream(stream) });
  }
  if (req.user && (stream.allowlist || []).includes(req.user.email)) {
    const accessToken = signToken({ typ: 'access', sid: stream.id, uid: req.user.id }, ACCESS_TTL);
    return res.json({ accessToken, via: 'invite', stream: publicStream(stream) });
  }
  return res.status(403).json({
    error: 'This is a private stream. Enter a valid access key or sign in with an invited account.',
    private: true,
  });
});

app.get('/api/streams/:slug/playback', (req, res) => {
  const stream = store.findStreamBySlug(req.params.slug);
  if (!stream) return res.status(404).json({ error: 'Stream not found.' });
  const token = String(req.query.t || '');
  const access = viewerAccess(stream, req, token);
  if (!access.ok) {
    return res.status(403).json({
      error: 'Private stream access denied. A valid access key or invitation is required.',
      code: 'access_required',
    });
  }
  const stats = hub.stats(stream.id);
  res.json({
    stream: publicStream(stream),
    media: {
      mode: stream.mediaMode,
      hlsUrl: hlsUrlFor(stream),
      iceServers: iceServers(),
      signalingPath: '/ws',
    },
    accessToken: token || null,
    accessVia: access.via,
    limits: { maxP2PViewers: config.MAX_P2P_VIEWERS },
    capabilities: capabilities(),
  });
});

app.get('/api/streams/:slug/messages', (req, res) => {
  const stream = store.findStreamBySlug(req.params.slug);
  if (!stream) return res.status(404).json({ error: 'Stream not found.' });
  const access = viewerAccess(stream, req, String(req.query.t || ''));
  if (!access.ok) return res.status(403).json({ error: 'Access denied.' });
  res.json({ messages: store.messagesForStream(stream.id, 50) });
});

app.post('/api/streams/:slug/report', reportLimiter, (req, res) => {
  const stream = store.findStreamBySlug(req.params.slug);
  if (!stream) return res.status(404).json({ error: 'Stream not found.' });
  const event = String((req.body || {}).event || '');
  ensureAnalytics(stream);
  if (event === 'buffer_start') {
    stream.analytics.bufferingEvents += 1;
    stream.lifetime.bufferingEvents += 1;
  } else if (event === 'reconnect') {
    stream.analytics.reconnects += 1;
    stream.lifetime.reconnects += 1;
  } else if (event === 'error') {
    stream.analytics.playbackErrors += 1;
    stream.lifetime.playbackErrors += 1;
  } else {
    return res.status(400).json({ error: 'Unknown report event.' });
  }
  store.save();
  res.json({ ok: true });
});

/* ------------------------------------------------------------------ */
/* Host dashboard                                                      */
/* ------------------------------------------------------------------ */

function ownedStream(req, res) {
  const stream = store.findStreamById(req.params.id);
  if (!stream) {
    res.status(404).json({ error: 'Stream not found.' });
    return null;
  }
  if (stream.ownerId !== req.user.id && req.user.role !== 'admin') {
    res.status(403).json({ error: 'You do not own this stream.' });
    return null;
  }
  return stream;
}

function validateStreamInput(body, { partial = false } = {}) {
  const out = {};
  const has = (key) => Object.prototype.hasOwnProperty.call(body || {}, key);
  if (has('title') || !partial) {
    const title = sanitizeText(body?.title, 120);
    if (title.length < 2) return { error: 'Stream title must be at least 2 characters.' };
    out.title = title;
  }
  if (has('description')) {
    out.description = sanitizeText(body.description, 2000);
  } else if (!partial) {
    out.description = '';
  }
  if (has('category')) {
    out.category = sanitizeText(body.category, 40) || 'General';
  } else if (!partial) {
    out.category = 'General';
  }
  if (has('visibility') || !partial) {
    const visibility = body?.visibility === 'private' ? 'private' : 'public';
    out.visibility = visibility;
  }
  if (has('chatEnabled')) out.chatEnabled = Boolean(body.chatEnabled);
  else if (!partial) out.chatEnabled = true;
  if (has('mediaMode') || !partial) {
    const mediaMode = body?.mediaMode === 'hls' ? 'hls' : 'webrtc';
    out.mediaMode = mediaMode;
  }
  if (has('hlsPlaybackUrl')) {
    const url = sanitizeText(body.hlsPlaybackUrl, 500);
    if (url && !isHttpsUrl(url)) return { error: 'HLS playback URL must be a valid http(s) URL.' };
    out.hlsPlaybackUrl = url;
  } else if (!partial) {
    out.hlsPlaybackUrl = '';
  }
  return out;
}

app.get('/api/host/streams', requireRole('host', 'admin'), (req, res) => {
  const streams = store.data.streams
    .filter((stream) => stream.ownerId === req.user.id)
    .sort((a, b) => b.createdAt - a.createdAt)
    .map(hostStream);
  res.json({ streams, capabilities: capabilities(), maxP2PViewers: config.MAX_P2P_VIEWERS });
});

app.get('/api/host/overview', requireRole('host', 'admin'), (req, res) => {
  const mine = store.data.streams.filter((stream) => stream.ownerId === req.user.id);
  let liveStreams = 0;
  let viewers = 0;
  let peak = 0;
  let watchSeconds = 0;
  let sessions = 0;
  let unique = 0;
  let egressBytes = 0;
  let bufferingEvents = 0;
  let reconnects = 0;
  let playbackErrors = 0;
  for (const stream of mine) {
    ensureAnalytics(stream);
    if (stream.status === 'live') {
      liveStreams += 1;
      viewers += hub.stats(stream.id).viewers;
    }
    peak = Math.max(peak, stream.analytics.peakViewers, stream.lifetime.peakViewers);
    watchSeconds += stream.lifetime.watchSeconds;
    sessions += stream.lifetime.sessions;
    unique += Math.max(stream.lifetime.uniqueViewers, stream.analytics.uniqueViewerIds.length);
    egressBytes += stream.lifetime.egressBytes;
    bufferingEvents += stream.lifetime.bufferingEvents;
    reconnects += stream.lifetime.reconnects;
    playbackErrors += stream.lifetime.playbackErrors;
  }
  res.json({
    totals: {
      streams: mine.length,
      liveStreams,
      viewers,
      peakViewers: peak,
      watchSeconds,
      sessions,
      avgWatchSeconds: sessions > 0 ? watchSeconds / sessions : 0,
      uniqueViewers: unique,
      egressBytes,
      bufferingEvents,
      reconnects,
      playbackErrors,
    },
    capabilities: capabilities(),
  });
});

app.post('/api/host/streams', requireRole('host', 'admin'), (req, res) => {
  const validated = validateStreamInput(req.body || {});
  if (validated.error) return res.status(400).json({ error: validated.error });
  if (validated.mediaMode === 'hls' && !validated.hlsPlaybackUrl && !config.HLS_PLAYBACK_BASE_URL) {
    return res.status(400).json({
      error:
        'HLS delivery is not configured. Provide a playback URL or set HLS_PLAYBACK_BASE_URL (plus CDN_PUBLIC_BASE_URL for CDN delivery).',
      code: 'hls_not_configured',
    });
  }
  const stream = {
    id: newId('st'),
    slug: store.uniqueSlug(validated.title),
    title: validated.title,
    description: validated.description,
    category: validated.category,
    ownerId: req.user.id,
    ownerName: req.user.displayName,
    visibility: validated.visibility,
    shareKey: validated.visibility === 'private' ? newShareKey() : newShareKey(),
    allowlist: [],
    chatEnabled: validated.chatEnabled,
    mediaMode: validated.mediaMode,
    hlsPlaybackUrl: validated.hlsPlaybackUrl,
    status: 'offline',
    createdAt: Date.now(),
    startedAt: null,
    endedAt: null,
    analytics: null,
    lifetime: null,
  };
  ensureAnalytics(stream);
  store.data.streams.push(stream);
  store.save();
  res.status(201).json({ stream: hostStream(stream) });
});

app.patch('/api/host/streams/:id', requireRole('host', 'admin'), (req, res) => {
  const stream = ownedStream(req, res);
  if (!stream) return undefined;
  const validated = validateStreamInput(req.body || {}, { partial: true });
  if (validated.error) return res.status(400).json({ error: validated.error });
  if (validated.mediaMode === 'hls') {
    const url = validated.hlsPlaybackUrl ?? stream.hlsPlaybackUrl;
    if (!url && !config.HLS_PLAYBACK_BASE_URL) {
      return res.status(400).json({
        error:
          'HLS delivery is not configured. Provide a playback URL or set HLS_PLAYBACK_BASE_URL (plus CDN_PUBLIC_BASE_URL for CDN delivery).',
        code: 'hls_not_configured',
      });
    }
  }
  if (validated.mediaMode && validated.mediaMode !== stream.mediaMode && stream.status === 'live') {
    return res.status(409).json({ error: 'Stop the broadcast before changing the delivery mode.' });
  }
  Object.assign(stream, validated);
  if (stream.visibility === 'private' && !stream.shareKey) stream.shareKey = newShareKey();
  if (typeof validated.chatEnabled === 'boolean') {
    const room = hub.rooms.get(stream.id);
    if (room) {
      room.chatEnabled = stream.chatEnabled;
      hub.broadcast(room, { type: 'chat-settings', enabled: stream.chatEnabled });
    }
  }
  store.save();
  res.json({ stream: hostStream(stream) });
});

app.delete('/api/host/streams/:id', requireRole('host', 'admin'), (req, res) => {
  const stream = ownedStream(req, res);
  if (!stream) return undefined;
  if (stream.status === 'live') {
    stream.status = 'offline';
    stream.endedAt = Date.now();
    hub.endStream(stream, 'stream_deleted');
  }
  store.data.streams = store.data.streams.filter((item) => item.id !== stream.id);
  store.data.messages = store.data.messages.filter((message) => message.streamId !== stream.id);
  store.data.blocks = store.data.blocks.filter((block) => block.streamId !== stream.id);
  store.save();
  res.json({ ok: true });
});

app.post('/api/host/streams/:id/start', requireRole('host', 'admin'), (req, res) => {
  const stream = ownedStream(req, res);
  if (!stream) return undefined;
  if (stream.mediaMode === 'hls' && !hlsUrlFor(stream)) {
    return res.status(400).json({
      error: 'HLS delivery is not configured. Set HLS_PLAYBACK_BASE_URL or provide a playback URL for this stream.',
      code: 'hls_not_configured',
    });
  }
  const alreadyLive = stream.status === 'live';
  if (!alreadyLive) {
    stream.status = 'live';
    stream.startedAt = Date.now();
    stream.endedAt = null;
    hub.resetBroadcastAnalytics(stream);
    store.data.metrics.totalSessions = (store.data.metrics.totalSessions || 0) + 1;
    store.save();
    hub.announceLive(stream);
  }
  const hostToken = signToken({ typ: 'host', sid: stream.id, uid: req.user.id }, HOST_TTL);
  res.json({
    hostToken,
    alreadyLive,
    stream: hostStream(stream),
    media: {
      mode: stream.mediaMode,
      hlsUrl: hlsUrlFor(stream),
      iceServers: iceServers(),
      signalingPath: '/ws',
    },
    limits: { maxP2PViewers: config.MAX_P2P_VIEWERS },
    capabilities: capabilities(),
  });
});

app.post('/api/host/streams/:id/stop', requireRole('host', 'admin'), (req, res) => {
  const stream = ownedStream(req, res);
  if (!stream) return undefined;
  stream.status = 'offline';
  stream.endedAt = Date.now();
  ensureAnalytics(stream);
  stream.lifetime.uniqueViewers += stream.analytics.uniqueViewerIds.length;
  store.save();
  hub.endStream(stream, 'host_stopped');
  res.json({ stream: hostStream(stream) });
});

app.post('/api/host/streams/:id/rotate-key', requireRole('host', 'admin'), (req, res) => {
  const stream = ownedStream(req, res);
  if (!stream) return undefined;
  stream.shareKey = newShareKey();
  store.save();
  res.json({ stream: hostStream(stream) });
});

app.put('/api/host/streams/:id/allowlist', requireRole('host', 'admin'), (req, res) => {
  const stream = ownedStream(req, res);
  if (!stream) return undefined;
  const entries = Array.isArray((req.body || {}).emails) ? req.body.emails : [];
  if (entries.length > 200) return res.status(400).json({ error: 'Allowlist is limited to 200 e-mail addresses.' });
  const cleaned = [];
  for (const entry of entries) {
    const email = String(entry || '').trim().toLowerCase();
    if (!email) continue;
    if (!isEmail(email)) return res.status(400).json({ error: `Invalid e-mail in allowlist: ${email}` });
    if (!cleaned.includes(email)) cleaned.push(email);
  }
  stream.allowlist = cleaned;
  store.save();
  res.json({ stream: hostStream(stream) });
});

app.get('/api/host/streams/:id/analytics', requireRole('host', 'admin'), (req, res) => {
  const stream = ownedStream(req, res);
  if (!stream) return undefined;
  res.json({ analytics: analyticsSummary(stream), stream: publicStream(stream) });
});

/* ------------------------------------------------------------------ */
/* Admin console                                                       */
/* ------------------------------------------------------------------ */

app.get('/api/admin/overview', requireRole('admin'), (_req, res) => {
  const users = store.data.users;
  const streams = store.data.streams;
  const rooms = hub.activeRooms();
  const concurrentViewers = rooms.reduce((sum, room) => sum + room.viewers, 0);
  const liveKbps = rooms.reduce((sum, room) => sum + room.egressKbps, 0);
  store.data.metrics.peakConcurrentViewers = Math.max(
    store.data.metrics.peakConcurrentViewers || 0,
    concurrentViewers,
  );
  const dayAgo = Date.now() - 24 * 3600 * 1000;
  let watchSeconds = 0;
  let sessions = 0;
  let bufferingEvents = 0;
  let reconnects = 0;
  let playbackErrors = 0;
  const topStreams = [];
  for (const stream of streams) {
    ensureAnalytics(stream);
    watchSeconds += stream.lifetime.watchSeconds;
    sessions += stream.lifetime.sessions;
    bufferingEvents += stream.lifetime.bufferingEvents;
    reconnects += stream.lifetime.reconnects;
    playbackErrors += stream.lifetime.playbackErrors;
    if (stream.status === 'live' || stream.lifetime.peakViewers > 0) {
      topStreams.push({
        ...publicStream(stream),
        ownerEmail: store.findUserById(stream.ownerId)?.email || 'removed',
        peakViewers: Math.max(stream.analytics.peakViewers, stream.lifetime.peakViewers),
      });
    }
  }
  topStreams.sort((a, b) => b.viewers - a.viewers || b.peakViewers - a.peakViewers);
  res.json({
    users: {
      total: users.length,
      hosts: users.filter((user) => user.role === 'host').length,
      viewers: users.filter((user) => user.role === 'viewer').length,
      admins: users.filter((user) => user.role === 'admin').length,
      suspended: users.filter((user) => user.status === 'suspended').length,
      activeLast24h: users.filter((user) => (user.lastLoginAt || 0) > dayAgo).length,
    },
    streams: {
      total: streams.length,
      live: streams.filter((stream) => stream.status === 'live').length,
      publicLive: streams.filter((stream) => stream.status === 'live' && stream.visibility === 'public').length,
      privateLive: streams.filter((stream) => stream.status === 'live' && stream.visibility === 'private').length,
    },
    live: {
      activeRooms: rooms.length,
      concurrentViewers,
      peakConcurrentViewers: store.data.metrics.peakConcurrentViewers || 0,
      egressKbps: liveKbps,
      rooms,
    },
    bandwidth: {
      totalBytes: store.data.metrics.totalBandwidthBytes || 0,
      liveKbps,
      sampledAt: Date.now(),
    },
    analytics: {
      watchSeconds,
      sessions,
      avgWatchSeconds: sessions > 0 ? watchSeconds / sessions : 0,
      bufferingEvents,
      reconnects,
      playbackErrors,
      broadcasts: store.data.metrics.totalSessions || 0,
    },
    topStreams: topStreams.slice(0, 10),
    system: resourceSnapshot(),
    health: healthReport(),
    capabilities: capabilities(),
    env: envReferenceStatus(),
  });
});

app.get('/api/admin/users', requireRole('admin'), (req, res) => {
  const q = sanitizeText(req.query.q, 80).toLowerCase();
  const list = store.data.users
    .filter((user) => !q || user.email.includes(q) || user.displayName.toLowerCase().includes(q))
    .map((user) => ({
      ...publicUser(user),
      streamCount: store.data.streams.filter((stream) => stream.ownerId === user.id).length,
      liveStreamCount: store.data.streams.filter(
        (stream) => stream.ownerId === user.id && stream.status === 'live',
      ).length,
    }))
    .sort((a, b) => b.createdAt - a.createdAt);
  res.json({ users: list });
});

app.patch('/api/admin/users/:id', requireRole('admin'), (req, res) => {
  const user = store.findUserById(req.params.id);
  if (!user) return res.status(404).json({ error: 'User not found.' });
  const { status, role } = req.body || {};
  if (user.id === req.user.id && (status === 'suspended' || (role && role !== 'admin'))) {
    return res.status(400).json({ error: 'You cannot suspend or demote your own administrator account.' });
  }
  if (status && !['active', 'suspended'].includes(status)) {
    return res.status(400).json({ error: 'Invalid status. Use active or suspended.' });
  }
  if (role && !['viewer', 'host', 'admin'].includes(role)) {
    return res.status(400).json({ error: 'Invalid role.' });
  }
  if (role && user.role === 'admin' && role !== 'admin') {
    const admins = store.data.users.filter((item) => item.role === 'admin' && item.status === 'active');
    if (admins.length <= 1) return res.status(400).json({ error: 'At least one active administrator is required.' });
  }
  if (status) user.status = status;
  if (role) user.role = role;
  store.save();
  if (user.status === 'suspended') {
    hub.disconnectUser(user.id);
    for (const stream of store.data.streams) {
      if (stream.ownerId === user.id && stream.status === 'live') {
        stream.status = 'offline';
        stream.endedAt = Date.now();
        hub.endStream(stream, 'host_suspended');
      }
    }
    store.save();
  }
  res.json({ user: publicUser(user) });
});

app.delete('/api/admin/users/:id', requireRole('admin'), (req, res) => {
  const user = store.findUserById(req.params.id);
  if (!user) return res.status(404).json({ error: 'User not found.' });
  if (user.id === req.user.id) return res.status(400).json({ error: 'You cannot remove your own account.' });
  if (user.role === 'admin') {
    const admins = store.data.users.filter((item) => item.role === 'admin' && item.id !== user.id);
    if (admins.length === 0) return res.status(400).json({ error: 'At least one administrator must remain.' });
  }
  hub.disconnectUser(user.id, 'Your account has been removed.');
  const owned = store.data.streams.filter((stream) => stream.ownerId === user.id);
  for (const stream of owned) {
    if (stream.status === 'live') {
      stream.status = 'offline';
      stream.endedAt = Date.now();
      hub.endStream(stream, 'host_removed');
    }
  }
  const ownedIds = new Set(owned.map((stream) => stream.id));
  store.data.streams = store.data.streams.filter((stream) => !ownedIds.has(stream.id));
  store.data.messages = store.data.messages.filter((message) => !ownedIds.has(message.streamId));
  store.data.blocks = store.data.blocks.filter((block) => !ownedIds.has(block.streamId));
  store.data.blocks = store.data.blocks.filter((block) => !(block.targetType === 'user' && block.targetId === user.id));
  store.data.users = store.data.users.filter((item) => item.id !== user.id);
  store.save();
  res.json({ ok: true });
});

app.get('/api/admin/streams', requireRole('admin'), (req, res) => {
  const q = sanitizeText(req.query.q, 80).toLowerCase();
  const list = store.data.streams
    .map((stream) => {
      const owner = store.findUserById(stream.ownerId);
      const stats = hub.stats(stream.id);
      const summary = analyticsSummary(stream);
      return {
        ...publicStream(stream),
        ownerEmail: owner?.email || 'removed',
        ownerId: stream.ownerId,
        ownerStatus: owner?.status || 'removed',
        viewers: stats.viewers,
        egressKbps: stats.egressKbps,
        uniqueViewers: summary.current.uniqueViewers,
        avgWatchSeconds: summary.current.avgWatchSeconds,
        bufferingEvents: summary.current.bufferingEvents,
        reconnects: summary.current.reconnects,
        playbackErrors: summary.current.playbackErrors,
        egressBytes: stream.lifetime.egressBytes,
      };
    })
    .filter((stream) => !q || [stream.title, stream.slug, stream.ownerEmail, stream.owner].some((v) => String(v || '').toLowerCase().includes(q)))
    .sort((a, b) => Number(b.isLive) - Number(a.isLive) || b.createdAt - a.createdAt);
  res.json({ streams: list });
});

app.post('/api/admin/streams/:id/stop', requireRole('admin'), (req, res) => {
  const stream = store.findStreamById(req.params.id);
  if (!stream) return res.status(404).json({ error: 'Stream not found.' });
  stream.status = 'offline';
  stream.endedAt = Date.now();
  stream.stoppedBy = `admin:${req.user.email}`;
  store.save();
  hub.endStream(stream, 'admin_stopped');
  res.json({ ok: true });
});

app.delete('/api/admin/streams/:id', requireRole('admin'), (req, res) => {
  const stream = store.findStreamById(req.params.id);
  if (!stream) return res.status(404).json({ error: 'Stream not found.' });
  if (stream.status === 'live') {
    stream.status = 'offline';
    stream.endedAt = Date.now();
    hub.endStream(stream, 'admin_removed');
  }
  store.data.streams = store.data.streams.filter((item) => item.id !== stream.id);
  store.data.messages = store.data.messages.filter((message) => message.streamId !== stream.id);
  store.data.blocks = store.data.blocks.filter((block) => block.streamId !== stream.id);
  store.save();
  res.json({ ok: true });
});

app.get('/api/admin/analytics', requireRole('admin'), (_req, res) => {
  const streams = store.data.streams;
  let watchSeconds = 0;
  let sessions = 0;
  let bufferingEvents = 0;
  let bufferingMs = 0;
  let reconnects = 0;
  let playbackErrors = 0;
  let egressBytes = 0;
  for (const stream of streams) {
    ensureAnalytics(stream);
    watchSeconds += stream.lifetime.watchSeconds;
    sessions += stream.lifetime.sessions;
    bufferingEvents += stream.lifetime.bufferingEvents;
    bufferingMs += stream.analytics.bufferingMs;
    reconnects += stream.lifetime.reconnects;
    playbackErrors += stream.lifetime.playbackErrors;
    egressBytes += stream.lifetime.egressBytes;
  }
  res.json({
    totals: {
      registeredUsers: store.data.users.length,
      hosts: store.data.users.filter((user) => user.role === 'host').length,
      activeStreams: streams.filter((stream) => stream.status === 'live').length,
      concurrentViewers: hub.activeRooms().reduce((sum, room) => sum + room.viewers, 0),
      peakConcurrentViewers: store.data.metrics.peakConcurrentViewers || 0,
      bandwidthBytes: store.data.metrics.totalBandwidthBytes || 0,
      watchSeconds,
      sessions,
      avgWatchSeconds: sessions > 0 ? watchSeconds / sessions : 0,
      bufferingEvents,
      bufferingMs,
      reconnects,
      playbackErrors,
      egressBytes,
    },
    system: resourceSnapshot(),
  });
});

app.get('/api/admin/health', requireRole('admin'), (_req, res) => {
  res.json({ health: healthReport(), system: resourceSnapshot(), capabilities: capabilities(), env: envReferenceStatus() });
});

app.post('/api/admin/messages/:id/delete', requireRole('admin'), (req, res) => {
  const message = store.findMessageById(req.params.id);
  if (!message) return res.status(404).json({ error: 'Message not found.' });
  message.deleted = true;
  message.deletedBy = `admin:${req.user.email}`;
  message.deletedAt = Date.now();
  store.save();
  const room = hub.rooms.get(message.streamId);
  if (room) hub.broadcast(room, { type: 'chat-deleted', id: message.id, by: message.deletedBy });
  res.json({ ok: true });
});

/* ------------------------------------------------------------------ */
/* Static client + SPA fallback                                        */
/* ------------------------------------------------------------------ */

const indexFile = path.join(config.STATIC_DIR, 'index.html');
if (fs.existsSync(indexFile)) {
  app.use(
    express.static(config.STATIC_DIR, {
      index: false,
      setHeaders: (res, filePath) => {
        if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
      },
    }),
  );
}

app.use((req, res) => {
  if (req.method === 'GET' && !req.path.startsWith('/api') && !req.path.startsWith('/ws')) {
    if (fs.existsSync(indexFile)) {
      res.setHeader('Cache-Control', 'no-cache');
      return res.sendFile(indexFile);
    }
    return res
      .status(503)
      .type('text/plain')
      .send('LiveX client build not found. Run "npm run build" before starting the server.');
  }
  return res.status(404).json({ error: 'Not found.' });
});

// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  if (res.headersSent) return;
  const status = Number(err.status) || 500;
  if (status >= 500) console.error('[livex] request error:', err.message);
  res.status(status).json({ error: status >= 500 ? 'Internal server error.' : err.message || 'Bad request.' });
});

/* ------------------------------------------------------------------ */
/* Server lifecycle                                                    */
/* ------------------------------------------------------------------ */

const server = http.createServer(app);
hub.attach(server);

// Track peak concurrent viewers across rooms.
const sampler = setInterval(() => {
  const concurrent = hub.activeRooms().reduce((sum, room) => sum + room.viewers, 0);
  if (concurrent > (store.data.metrics.peakConcurrentViewers || 0)) {
    store.data.metrics.peakConcurrentViewers = concurrent;
    store.save();
  }
}, 5000);
if (typeof sampler.unref === 'function') sampler.unref();

server.listen(config.PORT, config.HOST, () => {
  console.log(
    `[livex] listening on http://${config.HOST}:${config.PORT} (${capabilities().turn ? 'TURN configured' : 'STUN only'}, max ${config.MAX_P2P_VIEWERS} P2P viewers/broadcast)`,
  );
  if (config.EPHEMERAL_SECRET) {
    console.warn('[livex] SESSION_SECRET is not set; using an ephemeral key (sessions reset on restart).');
  }
});

function shutdown(signal) {
  console.log(`[livex] ${signal} received, shutting down.`);
  clearInterval(sampler);
  hub.close();
  store.flush();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
