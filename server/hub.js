import { WebSocketServer } from 'ws';
import { parseCookies, verifyToken } from './auth.js';
import { capabilities, iceServers } from './config.js';
import { newId } from './store.js';

const CHAT_MAX_LEN = 500;
const NAME_MAX_LEN = 32;
const CHAT_RATE_COUNT = 5;
const CHAT_RATE_WINDOW_MS = 5000;
const UNIQUE_VIEWER_CAP = 20000;

export function cleanStreamId(value) {
  const raw = String(value || '').replace(/[^\w-]/g, '').slice(0, 24);
  return raw || 'main';
}

export function sanitizeText(value, maxLength = CHAT_MAX_LEN) {
  return String(value ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

export function ensureAnalytics(stream) {
  const a = stream.analytics || {};
  stream.analytics = {
    peakViewers: Number(a.peakViewers) || 0,
    uniqueViewerIds: Array.isArray(a.uniqueViewerIds) ? a.uniqueViewerIds : [],
    watchSeconds: Number(a.watchSeconds) || 0,
    watchSessions: Number(a.watchSessions) || 0,
    bufferingEvents: Number(a.bufferingEvents) || 0,
    bufferingMs: Number(a.bufferingMs) || 0,
    reconnects: Number(a.reconnects) || 0,
    playbackErrors: Number(a.playbackErrors) || 0,
    totalJoins: Number(a.totalJoins) || 0,
    egressBytes: Number(a.egressBytes) || 0,
  };
  const l = stream.lifetime || {};
  stream.lifetime = {
    peakViewers: Number(l.peakViewers) || 0,
    uniqueViewers: Number(l.uniqueViewers) || 0,
    watchSeconds: Number(l.watchSeconds) || 0,
    sessions: Number(l.sessions) || 0,
    bufferingEvents: Number(l.bufferingEvents) || 0,
    reconnects: Number(l.reconnects) || 0,
    playbackErrors: Number(l.playbackErrors) || 0,
    egressBytes: Number(l.egressBytes) || 0,
    broadcasts: Number(l.broadcasts) || 0,
  };
  return stream.analytics;
}

function send(ws, payload) {
  if (!ws || ws.readyState !== 1) return;
  try {
    ws.send(JSON.stringify(payload));
  } catch {
    /* ignore broken socket */
  }
}

/**
 * Real-time hub: WebRTC signaling relay, presence/viewer counts, live chat,
 * moderation and analytics event ingestion. One process hosts all rooms; the
 * room map is the seam where a Redis/NATS backplane slots in for horizontal scale.
 */
export class LiveHub {
  constructor(store, config) {
    this.store = store;
    this.config = config;
    this.rooms = new Map();
    this.wss = null;
    this.heartbeat = null;
  }

  attach(httpServer) {
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
    httpServer.on('upgrade', (req, socket, head) => {
      let url;
      try {
        url = new URL(req.url, 'http://localhost');
      } catch {
        socket.destroy();
        return;
      }
      if (url.pathname !== '/ws') {
        socket.destroy();
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => this.handleConnection(ws, req, url));
    });
    this.heartbeat = setInterval(() => {
      for (const ws of this.wss.clients) {
        if (ws.isAlive === false) {
          ws.terminate();
          continue;
        }
        ws.isAlive = false;
        try {
          ws.ping();
        } catch {
          /* ignore */
        }
      }
    }, 30000);
    if (typeof this.heartbeat.unref === 'function') this.heartbeat.unref();
  }

  getRoom(stream) {
    let room = this.rooms.get(stream.id);
    if (!room) {
      room = {
        streamId: stream.id,
        slug: stream.slug,
        mediaMode: stream.mediaMode,
        host: null,
        viewers: new Map(),
        tracks: [],
        chatEnabled: Boolean(stream.chatEnabled),
        egressKbps: 0,
        createdAt: Date.now(),
      };
      this.rooms.set(stream.id, room);
    }
    room.slug = stream.slug;
    room.mediaMode = stream.mediaMode;
    return room;
  }

  handleConnection(ws, req, url) {
    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });

    const store = this.store;
    const slug = (url.searchParams.get('stream') || '').toLowerCase();
    const role = url.searchParams.get('role') === 'host' ? 'host' : 'viewer';
    const token = url.searchParams.get('t') || '';
    const stream = store.findStreamBySlug(slug);
    const deny = (code, message, closeCode = 4000) => {
      send(ws, { type: 'error', code, message });
      try {
        ws.close(closeCode, code);
      } catch {
        /* ignore */
      }
    };
    if (!stream) return deny('not_found', 'Stream not found', 4404);

    const cookies = parseCookies(req);
    const sessionBody = cookies.lx_session ? verifyToken(cookies.lx_session) : null;
    const sessionUser = sessionBody?.typ === 'session' ? store.findUserById(sessionBody.uid) : null;
    const user = sessionUser && sessionUser.status === 'active' ? sessionUser : null;

    const room = this.getRoom(stream);
    ensureAnalytics(stream);
    const viewerCount = () => room.viewers.size;

    if (role === 'host') {
      const hostBody = token ? verifyToken(token) : null;
      if (!hostBody || hostBody.typ !== 'host' || hostBody.sid !== stream.id) {
        return deny('host_auth', 'Invalid host session token', 4401);
      }
      const owner = store.findUserById(hostBody.uid);
      if (!owner || owner.status !== 'active' || owner.id !== stream.ownerId) {
        return deny('host_auth', 'Host account is not authorized', 4401);
      }
      if (stream.status !== 'live') {
        return deny('not_live', 'Stream is not live', 4409);
      }
      if (room.host) {
        send(room.host.ws, { type: 'error', code: 'replaced', message: 'Another host session took over this stream.' });
        try {
          room.host.ws.close(4003, 'replaced');
        } catch {
          /* ignore */
        }
      }
      const hostConn = {
        ws,
        connId: newId('h'),
        role: 'host',
        userId: owner.id,
        name: owner.displayName,
        clientId: 'host',
        blocked: false,
        connectedAt: Date.now(),
      };
      room.host = hostConn;

      send(ws, {
        type: 'welcome',
        connId: hostConn.connId,
        role: 'host',
        stream: { slug: stream.slug, status: stream.status, mediaMode: stream.mediaMode, chatEnabled: room.chatEnabled },
        viewerCount: viewerCount(),
        viewers: Array.from(room.viewers.values()).map((v) => v.connId),
        tracks: room.tracks,
        messages: store.messagesForStream(stream.id, 50),
        iceServers: iceServers(),
        limits: { maxP2PViewers: this.config.MAX_P2P_VIEWERS },
        capabilities: capabilities(),
      });
      // Ask the host to publish offers to viewers already waiting in the room.
      for (const viewer of room.viewers.values()) {
        send(ws, { type: 'viewer-joined', connId: viewer.connId });
      }
      this.broadcastPresence(room);
    } else {
      if (stream.visibility === 'private') {
        const access = token ? verifyToken(token) : null;
        const hasAccessToken = Boolean(access && access.typ === 'access' && access.sid === stream.id);
        const isOwner = Boolean(user && user.id === stream.ownerId);
        const isAdmin = Boolean(user && user.role === 'admin');
        const isInvited = Boolean(user && (stream.allowlist || []).includes(user.email));
        if (!hasAccessToken && !isOwner && !isAdmin && !isInvited) {
          return deny('access_denied', 'This private stream requires an access key or an invitation.', 4401);
        }
      }

      if (room.mediaMode === 'webrtc' && room.viewers.size >= this.config.MAX_P2P_VIEWERS) {
        return deny(
          'capacity',
          `This broadcast has reached the ${this.config.MAX_P2P_VIEWERS}-viewer peer-to-peer delivery limit. Configure an SFU/HLS delivery service (SFU_WS_URL, HLS_PLAYBACK_BASE_URL, CDN_PUBLIC_BASE_URL) to serve larger audiences.`,
          4001,
        );
      }

      const clientIdRaw = sanitizeText(url.searchParams.get('clientId'), 64).replace(/[^\w:.-]/g, '');
      const clientId = clientIdRaw || newId('anon');
      const name = sanitizeText(url.searchParams.get('name'), NAME_MAX_LEN) || user?.displayName || 'Guest';
      const connId = newId('v');
      const isBlocked =
        (user && Boolean(store.findBlock(stream.id, 'user', user.id))) ||
        Boolean(store.findBlock(stream.id, 'client', clientId));
      const viewer = {
        ws,
        connId,
        role: user?.role === 'admin' ? 'admin' : 'viewer',
        userId: user?.id || null,
        clientId,
        name,
        blocked: isBlocked,
        joinedAt: Date.now(),
        bufferStart: null,
        chatTimes: [],
        finalized: false,
      };
      room.viewers.set(connId, viewer);

      const analytics = ensureAnalytics(stream);
      const uniqueKey = viewer.userId || viewer.clientId;
      if (!analytics.uniqueViewerIds.includes(uniqueKey) && analytics.uniqueViewerIds.length < UNIQUE_VIEWER_CAP) {
        analytics.uniqueViewerIds.push(uniqueKey);
      }
      analytics.totalJoins += 1;
      analytics.peakViewers = Math.max(analytics.peakViewers, viewerCount());
      stream.lifetime.peakViewers = Math.max(stream.lifetime.peakViewers, analytics.peakViewers);
      store.save();

      send(ws, {
        type: 'welcome',
        connId,
        role: viewer.role,
        you: { id: viewer.userId, name: viewer.name, clientId, blocked: viewer.blocked },
        stream: { slug: stream.slug, title: stream.title, status: stream.status, mediaMode: stream.mediaMode, chatEnabled: room.chatEnabled },
        viewerCount: viewerCount(),
        hostOnline: Boolean(room.host),
        tracks: room.tracks,
        messages: store.messagesForStream(stream.id, 50),
        iceServers: iceServers(),
        limits: { maxP2PViewers: this.config.MAX_P2P_VIEWERS },
        capabilities: capabilities(),
      });
      if (room.host) send(room.host.ws, { type: 'viewer-joined', connId });
      this.broadcastPresence(room);
    }

    ws.on('message', (raw) => {
      let msg;
      try {
        const text = typeof raw === 'string' ? raw : raw.toString('utf8');
        if (text.length > 96 * 1024) return;
        msg = JSON.parse(text);
      } catch {
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;
      try {
        this.handleMessage(room, stream, role === 'host' ? room.host : room.viewers.get(ws.__connId), ws, msg);
      } catch (error) {
        console.error('[hub] message error:', error.message);
      }
    });

    // Bind the connection id on the socket so handlers can find the participant.
    if (role === 'host') {
      ws.__connId = room.host?.connId;
    } else {
      for (const [cid, viewer] of room.viewers) {
        if (viewer.ws === ws) ws.__connId = cid;
      }
    }

    let closed = false;
    const onClose = () => {
      if (closed) return;
      closed = true;
      this.handleClose(room, stream, ws);
    };
    ws.on('close', onClose);
    ws.on('error', onClose);
  }

  participantFor(room, ws) {
    if (room.host && room.host.ws === ws) return room.host;
    for (const viewer of room.viewers.values()) {
      if (viewer.ws === ws) return viewer;
    }
    return null;
  }

  handleMessage(room, stream, _participantHint, ws, msg) {
    const sender = this.participantFor(room, ws);
    if (!sender) return;
    const store = this.store;
    const isHost = sender.role === 'host';
    const isModerator = sender.role === 'host' || sender.role === 'admin';

    switch (msg.type) {
      /* ---------------- signaling ---------------- */
      case 'offer': {
        if (!isHost) return;
        const viewer = room.viewers.get(String(msg.to || ''));
        const sid = cleanStreamId(msg.streamId);
        if (viewer) send(viewer.ws, { type: 'offer', sdp: msg.sdp, streamId: sid });
        return;
      }
      case 'answer': {
        if (isHost) return;
        if (room.host) {
          send(room.host.ws, {
            type: 'answer',
            from: sender.connId,
            sdp: msg.sdp,
            streamId: cleanStreamId(msg.streamId),
          });
        }
        return;
      }
      case 'ice': {
        const sid = cleanStreamId(msg.streamId);
        if (isHost) {
          const viewer = room.viewers.get(String(msg.to || ''));
          if (viewer) send(viewer.ws, { type: 'ice', candidate: msg.candidate, streamId: sid });
        } else if (room.host) {
          send(room.host.ws, {
            type: 'ice',
            from: sender.connId,
            candidate: msg.candidate,
            streamId: sid,
          });
        }
        return;
      }
      case 'stream-remove': {
        if (!isHost) return;
        const viewer = room.viewers.get(String(msg.to || ''));
        if (viewer) send(viewer.ws, { type: 'stream-remove', streamId: cleanStreamId(msg.streamId) });
        return;
      }
      case 'tracks': {
        if (!isHost) return;
        const tracks = Array.isArray(msg.tracks) ? msg.tracks.slice(0, 6) : [];
        room.tracks = tracks.map((track) => ({
          id: String(track.id || '').slice(0, 120),
          kind: track.kind === 'audio' ? 'audio' : 'video',
          source: ['screen', 'camera', 'mic', 'audio'].includes(track.source) ? track.source : 'camera',
          label: sanitizeText(track.label, 60),
          streamId: String(track.streamId || '').replace(/[^\w-]/g, '').slice(0, 64),
          active: track.active !== false,
        }));
        this.broadcast(room, { type: 'tracks', tracks: room.tracks }, { skipHost: true });
        return;
      }
      case 'request-offer': {
        if (isHost) return;
        if (room.host) {
          send(room.host.ws, { type: 'request-offer', from: sender.connId, streamId: cleanStreamId(msg.streamId) });
        }
        return;
      }
      case 'stats': {
        if (!isHost) return;
        const analytics = ensureAnalytics(stream);
        const bytesDelta = Math.max(0, Math.min(Number(msg.bytesDelta) || 0, 512 * 1024 * 1024));
        room.egressKbps = Math.max(0, Math.min(Number(msg.egressKbps) || 0, 10_000_000));
        analytics.egressBytes += bytesDelta;
        stream.lifetime.egressBytes += bytesDelta;
        store.data.metrics.totalBandwidthBytes = (store.data.metrics.totalBandwidthBytes || 0) + bytesDelta;
        store.save();
        return;
      }

      /* ---------------- chat ---------------- */
      case 'chat': {
        if (!room.chatEnabled && !isModerator) {
          send(ws, { type: 'error', code: 'chat_disabled', message: 'Chat is currently disabled for this stream.' });
          return;
        }
        if (sender.blocked) {
          send(ws, { type: 'error', code: 'blocked', message: 'You have been blocked from chat in this stream.' });
          return;
        }
        if (!isHost) {
          const now = Date.now();
          sender.chatTimes = (sender.chatTimes || []).filter((t) => now - t < CHAT_RATE_WINDOW_MS);
          if (sender.chatTimes.length >= CHAT_RATE_COUNT) {
            send(ws, { type: 'error', code: 'rate_limited', message: 'You are sending messages too quickly. Slow down.' });
            return;
          }
          sender.chatTimes.push(now);
        }
        const text = sanitizeText(msg.text, CHAT_MAX_LEN);
        if (!text) return;
        const message = {
          id: newId('msg'),
          streamId: stream.id,
          userId: sender.userId || null,
          clientId: sender.clientId,
          name: sender.name,
          role: sender.role,
          text,
          createdAt: Date.now(),
          deleted: false,
        };
        store.data.messages.push(message);
        store.pruneMessages();
        store.save();
        this.broadcast(room, { type: 'chat', message });
        return;
      }
      case 'chat-toggle': {
        if (!isHost) return;
        stream.chatEnabled = Boolean(msg.enabled);
        room.chatEnabled = stream.chatEnabled;
        store.save();
        this.broadcast(room, { type: 'chat-settings', enabled: room.chatEnabled });
        return;
      }
      case 'moderate': {
        if (!isModerator) {
          send(ws, { type: 'error', code: 'forbidden', message: 'Moderator permissions required.' });
          return;
        }
        const action = String(msg.action || '');
        if (action === 'delete') {
          const message = store.findMessageById(String(msg.messageId || ''));
          if (!message || message.streamId !== stream.id) return;
          message.deleted = true;
          message.deletedBy = sender.name;
          message.deletedAt = Date.now();
          store.save();
          this.broadcast(room, { type: 'chat-deleted', id: message.id, by: sender.name });
          return;
        }
        if (action === 'block' || action === 'unblock') {
          const targetType = msg.targetType === 'client' ? 'client' : 'user';
          const targetId = sanitizeText(msg.targetId, 80);
          if (!targetId) return;
          if (action === 'block') {
            if (!store.findBlock(stream.id, targetType, targetId)) {
              store.data.blocks.push({
                id: newId('blk'),
                streamId: stream.id,
                targetType,
                targetId,
                name: sanitizeText(msg.name, NAME_MAX_LEN),
                createdAt: Date.now(),
                by: sender.name,
              });
            }
          } else {
            store.data.blocks = store.data.blocks.filter(
              (block) => !(block.streamId === stream.id && block.targetType === targetType && block.targetId === targetId),
            );
          }
          for (const viewer of room.viewers.values()) {
            const matches =
              targetType === 'user' ? viewer.userId === targetId : viewer.clientId === targetId;
            if (!matches) continue;
            viewer.blocked = action === 'block';
            if (viewer.blocked) {
              send(viewer.ws, { type: 'blocked', reason: `You were blocked from chat by ${sender.name}.` });
            } else {
              send(viewer.ws, { type: 'unblocked' });
            }
          }
          store.save();
          this.broadcast(room, {
            type: 'moderation',
            action,
            targetType,
            targetId,
            name: sanitizeText(msg.name, NAME_MAX_LEN),
            by: sender.name,
          });
          return;
        }
        return;
      }

      /* ---------------- viewer analytics events ---------------- */
      case 'report': {
        if (isHost) return;
        const analytics = ensureAnalytics(stream);
        const event = String(msg.event || '');
        if (event === 'buffer_start') {
          analytics.bufferingEvents += 1;
          stream.lifetime.bufferingEvents += 1;
          sender.bufferStart = Date.now();
        } else if (event === 'buffer_end') {
          if (sender.bufferStart) {
            analytics.bufferingMs += Date.now() - sender.bufferStart;
            sender.bufferStart = null;
          }
        } else if (event === 'reconnect') {
          analytics.reconnects += 1;
          stream.lifetime.reconnects += 1;
        } else if (event === 'error') {
          analytics.playbackErrors += 1;
          stream.lifetime.playbackErrors += 1;
        } else {
          return;
        }
        store.save();
        return;
      }
      default:
        return;
    }
  }

  finalizeViewer(room, stream, viewer) {
    if (viewer.finalized) return;
    viewer.finalized = true;
    const analytics = ensureAnalytics(stream);
    const elapsed = Math.max(0, Math.round((Date.now() - viewer.joinedAt) / 1000));
    analytics.watchSeconds += elapsed;
    analytics.watchSessions += 1;
    stream.lifetime.watchSeconds += elapsed;
    stream.lifetime.sessions += 1;
    if (viewer.bufferStart) {
      analytics.bufferingMs += Date.now() - viewer.bufferStart;
      viewer.bufferStart = null;
    }
    this.store.save();
  }

  handleClose(room, stream, ws) {
    if (room.host && room.host.ws === ws) {
      room.host = null;
      this.broadcastPresence(room);
      this.maybeDispose(room, stream);
      return;
    }
    for (const [connId, viewer] of room.viewers) {
      if (viewer.ws !== ws) continue;
      room.viewers.delete(connId);
      this.finalizeViewer(room, stream, viewer);
      if (room.host) send(room.host.ws, { type: 'viewer-left', connId });
      this.broadcastPresence(room);
      break;
    }
    this.maybeDispose(room, stream);
  }

  maybeDispose(room, stream) {
    if (!room.host && room.viewers.size === 0 && stream.status !== 'live') {
      this.rooms.delete(room.streamId);
    }
  }

  broadcastPresence(room) {
    this.broadcast(room, {
      type: 'presence',
      viewerCount: room.viewers.size,
      hostOnline: Boolean(room.host),
      chatEnabled: room.chatEnabled,
    });
  }

  broadcast(room, payload, { skipHost = false } = {}) {
    if (!room.host && room.viewers.size === 0) return;
    const text = JSON.stringify(payload);
    if (!skipHost && room.host) {
      try {
        if (room.host.ws.readyState === 1) room.host.ws.send(text);
      } catch {
        /* ignore */
      }
    }
    for (const viewer of room.viewers.values()) {
      try {
        if (viewer.ws.readyState === 1) viewer.ws.send(text);
      } catch {
        /* ignore */
      }
    }
  }

  /* ---------------- operations used by REST routes ---------------- */

  resetBroadcastAnalytics(stream) {
    const analytics = ensureAnalytics(stream);
    analytics.peakViewers = 0;
    analytics.uniqueViewerIds = [];
    analytics.watchSeconds = 0;
    analytics.watchSessions = 0;
    analytics.bufferingEvents = 0;
    analytics.bufferingMs = 0;
    analytics.reconnects = 0;
    analytics.playbackErrors = 0;
    analytics.totalJoins = 0;
    analytics.egressBytes = 0;
    stream.lifetime.broadcasts += 1;
    const room = this.rooms.get(stream.id);
    if (room) room.egressKbps = 0;
    this.store.save();
  }

  announceLive(stream) {
    const room = this.rooms.get(stream.id);
    if (room) this.broadcast(room, { type: 'stream-state', status: 'live' });
  }

  endStream(stream, reason = 'host_stopped') {
    const room = this.rooms.get(stream.id);
    if (!room) return;
    this.broadcast(room, { type: 'stream-state', status: 'offline', reason });
    for (const viewer of room.viewers.values()) {
      this.finalizeViewer(room, stream, viewer);
      try {
        viewer.ws.close(4002, 'stream_ended');
      } catch {
        /* ignore */
      }
    }
    room.viewers.clear();
    if (room.host) {
      try {
        room.host.ws.close(4002, 'stream_ended');
      } catch {
        /* ignore */
      }
      room.host = null;
    }
    this.rooms.delete(stream.id);
  }

  disconnectUser(userId, message = 'Your account has been suspended.') {
    for (const room of this.rooms.values()) {
      for (const viewer of Array.from(room.viewers.values())) {
        if (viewer.userId !== userId) continue;
        send(viewer.ws, { type: 'error', code: 'account_suspended', message });
        try {
          viewer.ws.close(4004, 'suspended');
        } catch {
          /* ignore */
        }
      }
    }
  }

  stats(streamId) {
    const room = this.rooms.get(streamId);
    if (!room) {
      return { viewers: 0, hostOnline: false, egressKbps: 0, tracks: 0, chatEnabled: false };
    }
    return {
      viewers: room.viewers.size,
      hostOnline: Boolean(room.host),
      egressKbps: room.egressKbps,
      tracks: room.tracks.length,
      chatEnabled: room.chatEnabled,
    };
  }

  activeRooms() {
    return Array.from(this.rooms.values()).map((room) => ({
      streamId: room.streamId,
      slug: room.slug,
      viewers: room.viewers.size,
      hostOnline: Boolean(room.host),
      egressKbps: room.egressKbps,
      mediaMode: room.mediaMode,
      createdAt: room.createdAt,
    }));
  }

  close() {
    if (this.heartbeat) clearInterval(this.heartbeat);
    for (const room of this.rooms.values()) {
      if (room.host) {
        try {
          room.host.ws.close(1001, 'server_shutdown');
        } catch {
          /* ignore */
        }
      }
      for (const viewer of room.viewers.values()) {
        try {
          viewer.ws.close(1001, 'server_shutdown');
        } catch {
          /* ignore */
        }
      }
    }
    this.rooms.clear();
    if (this.wss) this.wss.close();
  }
}
