import { AudioMixer, describeMediaError } from './webrtc';
import type { PublishedTrack } from './types';

export type DisplayMode = 'screen' | 'tab' | 'window';

export interface BroadcasterState {
  screen: boolean;
  camera: boolean;
  mic: boolean;
  screenLabel: string | null;
  cameraLabel: string | null;
  micLabel: string | null;
  cameraDeviceId: string | null;
  micDeviceId: string | null;
  activeStreamIds: string[];
}

export interface BroadcasterOptions {
  iceServers: RTCIceServer[];
  send: (msg: Record<string, unknown>) => boolean;
  onState: (state: BroadcasterState) => void;
  onNotice?: (message: string, kind: 'info' | 'error') => void;
  onStats?: (stats: { egressKbps: number }) => void;
}

const MAIN = 'main';
const CAMERA_PIP = 'camera';

interface ViewerSession {
  connId: string;
  pcs: Map<string, RTCPeerConnection>;
}

/**
 * Host-side media engine. Owns the local screen/camera/microphone tracks,
 * mixes system audio with the microphone and publishes them to every viewer
 * over per-stream WebRTC peer connections ("main" + optional "camera" PiP).
 */
export class Broadcaster {
  private readonly opts: BroadcasterOptions;
  private mixer: AudioMixer | null = null;
  private screenStream: MediaStream | null = null;
  private cameraStream: MediaStream | null = null;
  private micStream: MediaStream | null = null;
  private screenVideo: MediaStreamTrack | null = null;
  private systemAudio: MediaStreamTrack | null = null;
  private cameraTrack: MediaStreamTrack | null = null;
  private micTrack: MediaStreamTrack | null = null;
  private screenLabel: string | null = null;
  private cameraLabel: string | null = null;
  private micLabel: string | null = null;
  private cameraDeviceId: string | null = null;
  private micDeviceId: string | null = null;
  private sessions = new Map<string, ViewerSession>();
  private connected = false;
  private statsTimer: ReturnType<typeof setInterval> | null = null;
  private prevBytes = 0;
  private destroyed = false;

  constructor(options: BroadcasterOptions) {
    this.opts = options;
  }

  /* ------------------------------------------------------------------ */
  /* Signaling lifecycle                                                  */
  /* ------------------------------------------------------------------ */

  setSignalingConnected(connected: boolean): void {
    this.connected = connected;
    if (connected) {
      this.publishTracks();
      this.startStats();
    } else {
      this.stopStats();
      this.prevBytes = 0;
    }
  }

  /** Called when the hub reports a viewer joined (or rejoined after a reconnect). */
  addViewer(connId: string): void {
    let session = this.sessions.get(connId);
    const isNew = !session;
    if (!session) {
      session = { connId, pcs: new Map() };
      this.sessions.set(connId, session);
    }
    if (!this.connected) return;
    const active = this.activeStreamIds();
    // Fresh viewers always get offers. Existing viewers only get re-offered when
    // their peer connections are missing or no longer healthy.
    for (const streamId of active) {
      const pc = session.pcs.get(streamId);
      const healthy = pc && ['connected', 'connecting', 'new'].includes(pc.connectionState);
      if (isNew || !healthy) void this.createOffer(session, streamId);
    }
  }

  removeViewer(connId: string): void {
    const session = this.sessions.get(connId);
    if (!session) return;
    for (const pc of session.pcs.values()) {
      this.safeClosePc(pc);
    }
    this.sessions.delete(connId);
  }

  handleRequestOffer(connId: string, streamId: string): void {
    let session = this.sessions.get(connId);
    if (!session) {
      session = { connId, pcs: new Map() };
      this.sessions.set(connId, session);
    }
    if (!this.connected) return;
    const wanted = streamId && streamId !== 'main' ? [streamId] : this.activeStreamIds();
    for (const sid of wanted) {
      if (this.streamTracksFor(sid).length > 0) void this.createOffer(session, sid);
    }
  }

  async handleAnswer(connId: string, streamId: string, sdp: string): Promise<void> {
    const session = this.sessions.get(connId);
    const pc = session?.pcs.get(streamId || MAIN);
    if (!pc || !sdp) return;
    if (pc.signalingState !== 'have-local-offer') return;
    try {
      await pc.setRemoteDescription({ type: 'answer', sdp });
    } catch (error) {
      console.warn('[broadcaster] answer rejected', (error as Error).message);
    }
  }

  handleRemoteIce(connId: string, streamId: string, candidate: RTCIceCandidateInit): void {
    const session = this.sessions.get(connId);
    const pc = session?.pcs.get(streamId || MAIN);
    if (!pc || !candidate) return;
    pc.addIceCandidate(candidate).catch(() => {
      /* candidates arriving before remote description are rare for host; ignore */
    });
  }

  /* ------------------------------------------------------------------ */
  /* Local media                                                          */
  /* ------------------------------------------------------------------ */

  static screenSharingSupported(): boolean {
    return typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getDisplayMedia);
  }

  async startScreen(mode: DisplayMode): Promise<void> {
    if (!Broadcaster.screenSharingSupported()) {
      throw new Error(
        'Screen sharing is not supported on this device/browser. Use a desktop browser (Chrome, Edge, Firefox or Safari).',
      );
    }
    const surface = mode === 'screen' ? 'monitor' : mode === 'tab' ? 'browser' : 'window';
    let stream: MediaStream | null = null;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          // Chromium accepts displaySurface as a hint; user can still pick anything.
          displaySurface: surface,
          frameRate: { ideal: 30, max: 60 },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        } as MediaTrackConstraints,
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch (error) {
      const name = (error as Error)?.name;
      if (name === 'TypeError' || name === 'OverconstrainedError') {
        stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      } else {
        throw new Error(describeMediaError(error));
      }
    }
    if (this.screenStream) this.releaseScreen();
    this.screenStream = stream;
    this.screenVideo = stream.getVideoTracks()[0] || null;
    this.systemAudio = stream.getAudioTracks()[0] || null;
    const settings = this.screenVideo?.getSettings?.() as { displaySurface?: string } | undefined;
    const kind =
      settings?.displaySurface === 'window'
        ? 'Window'
        : settings?.displaySurface === 'browser'
          ? 'Browser tab'
          : mode === 'window'
            ? 'Window'
            : mode === 'tab'
              ? 'Browser tab'
              : 'Entire screen';
    this.screenLabel = this.screenVideo?.label ? `${kind} · ${this.screenVideo.label}`.slice(0, 90) : kind;
    if (this.screenVideo) {
      this.screenVideo.onended = () => {
        if (this.screenVideo && this.screenStream) {
          this.opts.onNotice?.('Screen sharing stopped.', 'info');
          this.releaseScreen();
          this.refreshPublishing();
        }
      };
    }
    if (this.systemAudio) {
      this.ensureMixer();
      this.mixer?.add('system', this.systemAudio);
      void this.mixer?.resume();
      this.systemAudio.onended = () => {
        this.mixer?.remove('system');
        this.systemAudio = null;
        this.refreshPublishing();
      };
    }
    this.refreshPublishing();
  }

  stopScreen(): void {
    if (!this.screenStream) return;
    this.releaseScreen();
    this.refreshPublishing();
  }

  private releaseScreen(): void {
    this.mixer?.remove('system');
    for (const track of this.screenStream?.getTracks() || []) {
      track.onended = null;
      track.stop();
    }
    this.screenStream = null;
    this.screenVideo = null;
    this.systemAudio = null;
    this.screenLabel = null;
  }

  async enableCamera(deviceId?: string): Promise<void> {
    const constraints: MediaStreamConstraints = {
      video: deviceId
        ? { deviceId: { exact: deviceId }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }
        : { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 }, facingMode: 'user' },
      audio: false,
    };
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia(constraints);
    } catch (error) {
      throw new Error(describeMediaError(error));
    }
    const track = stream.getVideoTracks()[0];
    if (!track) {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error('No camera video track was provided by the device.');
    }
    this.releaseCamera();
    this.cameraStream = stream;
    this.cameraTrack = track;
    this.cameraLabel = track.label || 'Camera';
    this.cameraDeviceId = track.getSettings().deviceId || deviceId || null;
    track.onended = () => {
      if (this.cameraTrack === track) {
        this.opts.onNotice?.('Camera disconnected.', 'info');
        this.disableCamera();
      }
    };
    this.refreshPublishing();
  }

  disableCamera(): void {
    if (!this.cameraStream) return;
    this.releaseCamera();
    this.refreshPublishing();
  }

  private releaseCamera(): void {
    for (const track of this.cameraStream?.getTracks() || []) {
      track.onended = null;
      track.stop();
    }
    this.cameraStream = null;
    this.cameraTrack = null;
    this.cameraLabel = null;
    this.cameraDeviceId = null;
  }

  async enableMic(deviceId?: string): Promise<void> {
    const audio: MediaTrackConstraints = {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
    };
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio, video: false });
    } catch (error) {
      throw new Error(describeMediaError(error));
    }
    const track = stream.getAudioTracks()[0];
    if (!track) {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error('No microphone audio track was provided by the device.');
    }
    this.releaseMic();
    this.micStream = stream;
    this.micTrack = track;
    this.micLabel = track.label || 'Microphone';
    this.micDeviceId = track.getSettings().deviceId || deviceId || null;
    track.onended = () => {
      if (this.micTrack === track) {
        this.opts.onNotice?.('Microphone disconnected.', 'info');
        this.disableMic();
      }
    };
    this.ensureMixer();
    this.mixer?.add('mic', track);
    void this.mixer?.resume();
    this.refreshPublishing();
  }

  disableMic(): void {
    if (!this.micStream) return;
    this.releaseMic();
    this.refreshPublishing();
  }

  private releaseMic(): void {
    this.mixer?.remove('mic');
    for (const track of this.micStream?.getTracks() || []) {
      track.onended = null;
      track.stop();
    }
    this.micStream = null;
    this.micTrack = null;
    this.micLabel = null;
    this.micDeviceId = null;
  }

  private ensureMixer(): void {
    if (this.mixer) return;
    try {
      this.mixer = new AudioMixer();
    } catch {
      this.mixer = null;
    }
  }

  private mixedAudioTrack(): MediaStreamTrack | null {
    if (!this.mixer) return null;
    return this.mixer.stream.getAudioTracks()[0] || null;
  }

  /* ------------------------------------------------------------------ */
  /* Preview + state                                                     */
  /* ------------------------------------------------------------------ */

  screenPreviewStream(): MediaStream | null {
    return this.screenVideo ? new MediaStream([this.screenVideo]) : null;
  }

  cameraPreviewStream(): MediaStream | null {
    return this.cameraTrack ? new MediaStream([this.cameraTrack]) : null;
  }

  hasAudio(): boolean {
    return Boolean(this.micTrack || this.systemAudio);
  }

  /** The primary video track shared on "main": screen when present, otherwise camera. */
  private primaryVideoTrack(): MediaStreamTrack | null {
    return this.screenVideo || this.cameraTrack || null;
  }

  activeStreamIds(): string[] {
    const ids: string[] = [];
    if (this.primaryVideoTrack() || this.hasAudio()) ids.push(MAIN);
    if (this.screenVideo && this.cameraTrack) ids.push(CAMERA_PIP);
    return ids;
  }

  tracksMeta(): PublishedTrack[] {
    const list: PublishedTrack[] = [];
    if (this.screenVideo) {
      list.push({
        id: this.screenVideo.id,
        kind: 'video',
        source: 'screen',
        label: this.screenLabel || 'Screen share',
        streamId: MAIN,
        active: true,
      });
    }
    if (this.cameraTrack) {
      list.push({
        id: this.cameraTrack.id,
        kind: 'video',
        source: 'camera',
        label: this.cameraLabel || 'Camera',
        streamId: this.screenVideo ? CAMERA_PIP : MAIN,
        active: true,
      });
    }
    const audio = this.mixedAudioTrack();
    if (audio && this.hasAudio()) {
      list.push({
        id: audio.id,
        kind: 'audio',
        source: this.micTrack ? 'mic' : 'audio',
        label: this.micTrack ? this.micLabel || 'Microphone' : this.screenLabel || 'System audio',
        streamId: MAIN,
        active: true,
      });
    }
    return list;
  }

  private streamTracksFor(streamId: string): MediaStreamTrack[] {
    if (streamId === CAMERA_PIP) {
      return this.screenVideo && this.cameraTrack ? [this.cameraTrack] : [];
    }
    const tracks: MediaStreamTrack[] = [];
    const video = this.primaryVideoTrack();
    if (video) tracks.push(video);
    const audio = this.mixedAudioTrack();
    if (audio && this.hasAudio()) tracks.push(audio);
    return tracks;
  }

  private emitState(): void {
    this.opts.onState({
      screen: Boolean(this.screenVideo),
      camera: Boolean(this.cameraTrack),
      mic: Boolean(this.micTrack),
      screenLabel: this.screenLabel,
      cameraLabel: this.cameraLabel,
      micLabel: this.micLabel,
      cameraDeviceId: this.cameraDeviceId,
      micDeviceId: this.micDeviceId,
      activeStreamIds: this.activeStreamIds(),
    });
  }

  private publishTracks(): void {
    this.opts.send({ type: 'tracks', tracks: this.tracksMeta() });
  }

  /** Re-publish metadata and renegotiate every viewer after a local change. */
  refreshPublishing(): void {
    if (this.destroyed) return;
    this.emitState();
    if (!this.connected) return;
    this.publishTracks();
    const active = this.activeStreamIds();
    for (const session of this.sessions.values()) {
      for (const streamId of Array.from(session.pcs.keys())) {
        if (!active.includes(streamId)) {
          this.opts.send({ type: 'stream-remove', to: session.connId, streamId });
          const pc = session.pcs.get(streamId);
          session.pcs.delete(streamId);
          if (pc) this.safeClosePc(pc);
        }
      }
      for (const streamId of active) {
        void this.createOffer(session, streamId);
      }
    }
  }

  private async createOffer(session: ViewerSession, streamId: string): Promise<void> {
    const tracks = this.streamTracksFor(streamId);
    if (tracks.length === 0) return;
    const previous = session.pcs.get(streamId);
    if (previous) {
      session.pcs.delete(streamId);
      this.safeClosePc(previous);
    }
    let pc: RTCPeerConnection;
    try {
      pc = new RTCPeerConnection({ iceServers: this.opts.iceServers });
    } catch (error) {
      this.opts.onNotice?.(`WebRTC is unavailable in this browser (${(error as Error).message}).`, 'error');
      return;
    }
    session.pcs.set(streamId, pc);
    const group = new MediaStream(tracks);
    for (const track of tracks) pc.addTrack(track, group);
    pc.onicecandidate = (event) => {
      if (!event.candidate) return;
      this.opts.send({
        type: 'ice',
        to: session.connId,
        streamId,
        candidate: event.candidate.toJSON(),
      });
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' && session.pcs.get(streamId) === pc && this.connected) {
        // Peer connection failed — renegotiate once after a short delay.
        session.pcs.delete(streamId);
        this.safeClosePc(pc);
        setTimeout(() => {
          if (this.destroyed || !this.connected) return;
          if (this.sessions.get(session.connId) !== session) return;
          if (!session.pcs.has(streamId) && this.activeStreamIds().includes(streamId)) {
            void this.createOffer(session, streamId);
          }
        }, 1500);
      }
    };
    try {
      const offer = await pc.createOffer();
      if (session.pcs.get(streamId) !== pc) return;
      await pc.setLocalDescription(offer);
      if (session.pcs.get(streamId) !== pc) return;
      this.opts.send({
        type: 'offer',
        to: session.connId,
        streamId,
        sdp: pc.localDescription?.sdp || offer.sdp,
      });
    } catch (error) {
      console.warn('[broadcaster] offer failed', (error as Error).message);
    }
  }

  private safeClosePc(pc: RTCPeerConnection): void {
    pc.onicecandidate = null;
    pc.onconnectionstatechange = null;
    try {
      pc.close();
    } catch {
      /* ignore */
    }
  }

  /* ------------------------------------------------------------------ */
  /* Egress accounting                                                    */
  /* ------------------------------------------------------------------ */

  private startStats(): void {
    if (this.statsTimer) return;
    this.prevBytes = 0;
    this.statsTimer = setInterval(() => {
      void this.sampleStats();
    }, 2000);
  }

  private stopStats(): void {
    if (this.statsTimer) clearInterval(this.statsTimer);
    this.statsTimer = null;
  }

  private async sampleStats(): Promise<void> {
    if (!this.connected || this.destroyed) return;
    let totalBytes = 0;
    for (const session of this.sessions.values()) {
      for (const pc of session.pcs.values()) {
        if (pc.connectionState !== 'connected') continue;
        try {
          const report = await pc.getStats();
          report.forEach((entry) => {
            const stat = entry as RTCStats & { type?: string; kind?: string; bytesSent?: number };
            if (stat.type === 'outbound-rtp' && typeof stat.bytesSent === 'number') {
              totalBytes += stat.bytesSent;
            }
          });
        } catch {
          /* ignore */
        }
      }
    }
    const delta = Math.max(0, totalBytes - this.prevBytes);
    this.prevBytes = totalBytes;
    if (delta > 0) {
      const egressKbps = Math.round((delta * 8) / 2 / 1000);
      this.opts.send({ type: 'stats', bytesDelta: delta, egressKbps });
      this.opts.onStats?.({ egressKbps });
    } else {
      this.opts.send({ type: 'stats', bytesDelta: 0, egressKbps: 0 });
      this.opts.onStats?.({ egressKbps: 0 });
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.stopStats();
    for (const session of this.sessions.values()) {
      for (const pc of session.pcs.values()) this.safeClosePc(pc);
    }
    this.sessions.clear();
    if (this.screenStream) this.releaseScreen();
    if (this.cameraStream) this.releaseCamera();
    if (this.micStream) this.releaseMic();
    this.mixer?.close();
    this.mixer = null;
  }
}
