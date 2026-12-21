import type { PublishedTrack } from './types';

export type ViewerRtcState = 'idle' | 'connecting' | 'connected' | 'reconnecting';

export interface ViewerMedia {
  main: MediaStream | null;
  camera: MediaStream | null;
  mainHasVideo: boolean;
  cameraHasVideo: boolean;
  mainSource: 'screen' | 'camera' | 'audio' | null;
}

interface PcEntry {
  pc: RTCPeerConnection;
  stream: MediaStream;
  hasVideo: boolean;
  streamId: string;
  pendingIce: RTCIceCandidateInit[];
  hadDisconnect: boolean;
}

export interface ViewerRtcOptions {
  iceServers: RTCIceServer[];
  send: (msg: Record<string, unknown>) => boolean;
  onChange: (state: ViewerRtcState, media: ViewerMedia) => void;
  onReconnected?: () => void;
  onError?: (message: string) => void;
}

interface OfferMessage {
  sdp?: string;
  streamId?: string;
}

interface IceMessage {
  candidate?: RTCIceCandidateInit;
  streamId?: string;
}

function sidOf(value: unknown): string {
  const clean = String(value || '').replace(/[^\w-]/g, '').slice(0, 24);
  return clean || 'main';
}

/**
 * Viewer-side WebRTC engine. One peer connection per published stream
 * ("main" for the primary screen/camera feed, "camera" for the picture-in-picture
 * camera). Offers are answered with a fresh connection each time, which makes
 * renegotiation (camera/mic toggles, late joins, reconnects) deterministic.
 */
export class ViewerRtc {
  private readonly opts: ViewerRtcOptions;
  private pcs = new Map<string, PcEntry>();
  private tracks: PublishedTrack[] = [];
  private sources = new Map<string, 'screen' | 'camera' | 'audio'>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private attempts = new Map<string, number>();
  private lastState: ViewerRtcState = 'idle';
  private destroyed = false;

  constructor(options: ViewerRtcOptions) {
    this.opts = options;
  }

  /** Applies the host's published track metadata (from welcome / tracks messages). */
  setTracks(tracks: PublishedTrack[]): void {
    if (this.destroyed) return;
    const clean = (Array.isArray(tracks) ? tracks : []).filter((t) => t && t.active !== false);
    this.tracks = clean;
    this.sources.clear();
    const required = new Set<string>();
    for (const track of clean) {
      const sid = sidOf(track.streamId);
      required.add(sid);
      if (track.kind === 'video') this.sources.set(sid, track.source === 'camera' ? 'camera' : 'screen');
      else if (!this.sources.has(sid)) this.sources.set(sid, 'audio');
    }
    for (const sid of Array.from(this.pcs.keys())) {
      if (!required.has(sid)) this.closeEntry(sid);
    }
    for (const sid of Array.from(this.timers.keys())) {
      if (!required.has(sid)) this.cancelTimer(sid);
    }
    for (const sid of required) {
      if (!this.pcs.has(sid) && !this.timers.has(sid)) {
        // Give the host's proactive offer a moment to arrive before requesting one.
        this.scheduleRequest(sid, 1100);
      }
    }
    this.notify();
  }

  async handleOffer(msg: OfferMessage): Promise<void> {
    if (this.destroyed || !msg?.sdp) return;
    if (!this.opts.send({ type: '__noop__' })) {
      /* socket not ready — offers only arrive over the socket, so this is just a guard */
    }
    const sid = sidOf(msg.streamId);
    this.cancelTimer(sid);
    this.closeEntry(sid, false);
    let pc: RTCPeerConnection;
    try {
      pc = new RTCPeerConnection({ iceServers: this.opts.iceServers });
    } catch (error) {
      this.opts.onError?.(`WebRTC is unavailable in this browser (${(error as Error).message}).`);
      return;
    }
    const entry: PcEntry = {
      pc,
      stream: new MediaStream(),
      hasVideo: false,
      streamId: sid,
      pendingIce: [],
      hadDisconnect: false,
    };
    this.pcs.set(sid, entry);
    pc.ontrack = (event) => {
      if (this.pcs.get(sid) !== entry) return;
      const track = event.track;
      if (!entry.stream.getTracks().includes(track)) entry.stream.addTrack(track);
      if (track.kind === 'video') entry.hasVideo = true;
      track.onended = () => {
        if (this.pcs.get(sid) === entry) entry.hasVideo = false;
      };
      this.notify();
    };
    pc.onicecandidate = (event) => {
      if (this.pcs.get(sid) !== entry || !event.candidate) return;
      this.opts.send({ type: 'ice', streamId: sid, candidate: event.candidate.toJSON() });
    };
    pc.onconnectionstatechange = () => this.handleConnState(sid, entry);
    try {
      await pc.setRemoteDescription({ type: 'offer', sdp: msg.sdp });
      for (const candidate of entry.pendingIce.splice(0)) {
        try {
          await pc.addIceCandidate(candidate);
        } catch {
          /* ignore stale candidates */
        }
      }
      const answer = await pc.createAnswer();
      if (this.pcs.get(sid) !== entry) return;
      await pc.setLocalDescription(answer);
      if (this.pcs.get(sid) !== entry) return;
      this.opts.send({
        type: 'answer',
        streamId: sid,
        sdp: pc.localDescription?.sdp || answer.sdp,
      });
      this.notify();
    } catch (error) {
      console.warn('[viewer] answer failed', (error as Error).message);
      if (this.pcs.get(sid) === entry) {
        this.attempts.set(sid, (this.attempts.get(sid) || 0) + 1);
        this.closeEntry(sid);
        this.scheduleRequest(sid, 900);
      }
    }
  }

  handleIce(msg: IceMessage): void {
    if (this.destroyed || !msg?.candidate) return;
    const sid = sidOf(msg.streamId);
    const entry = this.pcs.get(sid);
    if (!entry) return;
    if (entry.pc.remoteDescription) {
      entry.pc.addIceCandidate(msg.candidate).catch(() => {
        /* ignore invalid candidates */
      });
    } else {
      entry.pendingIce.push(msg.candidate);
    }
  }

  handleStreamRemoved(streamId: string): void {
    if (this.destroyed) return;
    const sid = sidOf(streamId);
    this.cancelTimer(sid);
    this.closeEntry(sid);
    this.notify();
  }

  /** Call when the signaling socket drops: peer connections may survive. */
  handleSignalingLost(): void {
    if (this.destroyed) return;
    this.notify();
  }

  /** Call on each (re)connect handshake with the current track list. */
  syncTracks(tracks: PublishedTrack[]): void {
    this.setTracks(tracks);
  }

  private handleConnState(sid: string, entry: PcEntry): void {
    if (this.pcs.get(sid) !== entry) return;
    const state = entry.pc.connectionState;
    if (state === 'connected') {
      const hadDisconnect = entry.hadDisconnect;
      entry.hadDisconnect = false;
      this.attempts.delete(sid);
      this.notify();
      if (hadDisconnect) this.opts.onReconnected?.();
      return;
    }
    if (state === 'disconnected') {
      entry.hadDisconnect = true;
      this.notify();
      return;
    }
    if (state === 'failed') {
      this.attempts.set(sid, (this.attempts.get(sid) || 0) + 1);
      this.closeEntry(sid);
      this.notify();
      const attempt = this.attempts.get(sid) || 1;
      const delay = Math.min(8000, 600 * 2 ** (attempt - 1));
      this.scheduleRequest(sid, delay);
      this.opts.onError?.('Playback connection interrupted — reconnecting…');
    }
  }

  private scheduleRequest(sid: string, delay: number): void {
    if (this.destroyed) return;
    this.cancelTimer(sid);
    if (!this.requiredStreams().has(sid)) return;
    const timer = setTimeout(() => {
      this.timers.delete(sid);
      if (this.destroyed || this.pcs.has(sid)) return;
      if (!this.requiredStreams().has(sid)) return;
      this.opts.send({ type: 'request-offer', streamId: sid });
      // If no offer arrives, keep trying while the stream is still published.
      const retry = setTimeout(() => {
        this.timers.delete(sid);
        if (!this.destroyed && !this.pcs.has(sid) && this.requiredStreams().has(sid)) {
          this.scheduleRequest(sid, 1200);
        }
      }, 3200);
      this.timers.set(sid, retry);
    }, delay);
    this.timers.set(sid, timer);
  }

  private cancelTimer(sid: string): void {
    const timer = this.timers.get(sid);
    if (timer) clearTimeout(timer);
    this.timers.delete(sid);
  }

  private requiredStreams(): Set<string> {
    const set = new Set<string>();
    for (const track of this.tracks) set.add(sidOf(track.streamId));
    return set;
  }

  private closeEntry(sid: string, notify = true): void {
    const entry = this.pcs.get(sid);
    if (!entry) return;
    this.pcs.delete(sid);
    entry.pc.onicecandidate = null;
    entry.pc.ontrack = null;
    entry.pc.onconnectionstatechange = null;
    for (const track of entry.stream.getTracks()) track.onended = null;
    try {
      entry.pc.close();
    } catch {
      /* ignore */
    }
    if (notify) this.notify();
  }

  private notify(): void {
    if (this.destroyed) return;
    const required = this.requiredStreams();
    let connected = 0;
    let connecting = 0;
    for (const entry of this.pcs.values()) {
      const state = entry.pc.connectionState;
      if (state === 'connected') connected += 1;
      else if (state === 'connecting' || state === 'new' || state === 'disconnected') connecting += 1;
    }
    let state: ViewerRtcState;
    if (this.pcs.size === 0) state = required.size > 0 ? 'connecting' : 'idle';
    else if (connected > 0) state = 'connected';
    else if (connecting > 0) state = 'connecting';
    else state = 'reconnecting';
    this.lastState = state;

    const mainEntry = this.pcs.get('main') || null;
    const cameraEntry = this.pcs.get('camera') || null;
    const mainSource =
      this.sources.get('main') ||
      (this.sources.get('camera') && !this.sources.get('main') ? 'camera' : null) ||
      (required.has('main') ? null : null);
    const cameraSource = this.sources.get('camera') === 'camera' ? 'camera' : null;
    const media: ViewerMedia = {
      main: mainEntry ? mainEntry.stream : null,
      camera: cameraEntry && cameraSource ? cameraEntry.stream : null,
      mainHasVideo: Boolean(mainEntry?.hasVideo || (mainSource === 'camera' && cameraEntry?.hasVideo)),
      cameraHasVideo: Boolean(cameraEntry?.hasVideo),
      mainSource: mainSource || null,
    };
    // When a host shares only a camera, the track metadata says streamId "main"
    // with source "camera"; make sure it is treated as the main video source.
    if (mainEntry && cameraSource) {
      media.camera = null;
    }
    this.opts.onChange(state, media);
  }

  getState(): ViewerRtcState {
    return this.lastState;
  }

  destroy(): void {
    this.destroyed = true;
    for (const sid of Array.from(this.timers.keys())) this.cancelTimer(sid);
    for (const sid of Array.from(this.pcs.keys())) this.closeEntry(sid, false);
    this.pcs.clear();
    this.tracks = [];
  }
}
