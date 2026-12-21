import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';

const EMPTY = () => ({
  version: 1,
  users: [],
  streams: [],
  messages: [],
  blocks: [],
  metrics: {
    totalBandwidthBytes: 0,
    totalSessions: 0,
    startedAt: Date.now(),
  },
});

export function newId(prefix) {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

export function newShareKey() {
  return `k_${crypto.randomBytes(18).toString('base64url')}`;
}

/**
 * Dependency-free JSON document store with atomic writes.
 * The public surface (collections + save()) is intentionally small so it can be
 * swapped for Postgres/Redis in a horizontally scaled deployment.
 */
export class Store {
  constructor(file) {
    this.file = file || path.join(config.DATA_DIR, 'livex.json');
    this.data = EMPTY();
    this.timer = null;
    this.load();
  }

  load() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      if (fs.existsSync(this.file)) {
        const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        this.data = { ...EMPTY(), ...parsed };
        this.data.metrics = { ...EMPTY().metrics, ...(parsed.metrics || {}) };
        for (const key of ['users', 'streams', 'messages', 'blocks']) {
          if (!Array.isArray(this.data[key])) this.data[key] = [];
        }
      }
    } catch (error) {
      console.error('[store] failed to load, starting with empty dataset:', error.message);
      this.data = EMPTY();
    }
  }

  save() {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, 150);
    if (typeof this.timer.unref === 'function') this.timer.unref();
  }

  flush() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.data));
      fs.renameSync(tmp, this.file);
    } catch (error) {
      console.error('[store] failed to persist:', error.message);
    }
  }

  // ---- users ----
  findUserById(id) {
    return this.data.users.find((user) => user.id === id) || null;
  }

  findUserByEmail(email) {
    const needle = String(email || '').toLowerCase();
    return this.data.users.find((user) => user.email === needle) || null;
  }

  createUser({ email, displayName, passwordHash, role }) {
    const user = {
      id: newId('usr'),
      email: String(email).toLowerCase(),
      displayName,
      passwordHash,
      role,
      status: 'active',
      createdAt: Date.now(),
      lastLoginAt: null,
    };
    this.data.users.push(user);
    this.save();
    return user;
  }

  // ---- streams ----
  findStreamById(id) {
    return this.data.streams.find((stream) => stream.id === id) || null;
  }

  findStreamBySlug(slug) {
    const needle = String(slug || '').toLowerCase();
    return this.data.streams.find((stream) => stream.slug === needle) || null;
  }

  uniqueSlug(title) {
    const base =
      String(title || 'live')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40) || 'live';
    let slug = '';
    do {
      slug = `${base}-${crypto.randomBytes(3).toString('hex')}`;
    } while (this.data.streams.some((stream) => stream.slug === slug));
    return slug;
  }

  // ---- messages ----
  messagesForStream(streamId, limit = 50) {
    const all = this.data.messages.filter((message) => message.streamId === streamId);
    return all.slice(-limit);
  }

  findMessageById(id) {
    return this.data.messages.find((message) => message.id === id) || null;
  }

  // ---- blocks ----
  findBlock(streamId, targetType, targetId) {
    return (
      this.data.blocks.find(
        (block) => block.streamId === streamId && block.targetType === targetType && block.targetId === targetId,
      ) || null
    );
  }

  pruneMessages() {
    // Keep the newest 4000 chat messages overall.
    if (this.data.messages.length > 4000) {
      this.data.messages = this.data.messages.slice(-4000);
    }
  }
}

export function emptyAnalytics() {
  return {
    peakViewers: 0,
    uniqueViewerIds: [],
    watchSeconds: 0,
    watchSessions: 0,
    bufferingEvents: 0,
    bufferingMs: 0,
    reconnects: 0,
    playbackErrors: 0,
    totalJoins: 0,
  };
}
