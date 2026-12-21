/**
 * Mixes the microphone track and optional system/tab audio captured by screen
 * sharing into a single outgoing audio track so viewers hear both sources
 * through one WebRTC audio channel.
 */
export class AudioMixer {
  ctx: AudioContext;
  private dest: MediaStreamAudioDestinationNode;
  private inputs = new Map<string, { node: MediaStreamAudioSourceNode; gain: GainNode }>();

  constructor() {
    const Ctor: typeof AudioContext =
      window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.ctx = new Ctor({ sampleRate: 48000 });
    this.dest = this.ctx.createMediaStreamDestination();
  }

  async resume(): Promise<void> {
    if (this.ctx.state !== 'running') {
      try {
        await this.ctx.resume();
      } catch {
        /* ignore */
      }
    }
  }

  add(id: string, track: MediaStreamTrack): void {
    this.remove(id);
    try {
      const node = this.ctx.createMediaStreamSource(new MediaStream([track]));
      const gain = this.ctx.createGain();
      gain.gain.value = 1;
      node.connect(gain);
      gain.connect(this.dest);
      this.inputs.set(id, { node, gain });
    } catch {
      /* track not mixable */
    }
  }

  remove(id: string): void {
    const input = this.inputs.get(id);
    if (!input) return;
    try {
      input.node.disconnect();
      input.gain.disconnect();
    } catch {
      /* ignore */
    }
    this.inputs.delete(id);
  }

  has(id: string): boolean {
    return this.inputs.has(id);
  }

  get stream(): MediaStream {
    return this.dest.stream;
  }

  close(): void {
    this.inputs.clear();
    try {
      void this.ctx.close();
    } catch {
      /* ignore */
    }
  }
}

export async function listMediaDevices(): Promise<{ cameras: MediaDeviceInfo[]; microphones: MediaDeviceInfo[] }> {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return {
      cameras: devices.filter((device) => device.kind === 'videoinput'),
      microphones: devices.filter((device) => device.kind === 'audioinput'),
    };
  } catch {
    return { cameras: [], microphones: [] };
  }
}

export function describeMediaError(error: unknown): string {
  const err = error as { name?: string; message?: string };
  switch (err?.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'Permission denied. Allow camera, microphone or screen capture access in your browser and try again.';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return 'No matching device was found. Connect a camera or microphone and try again.';
    case 'NotReadableError':
      return 'The device is already in use by another application or tab.';
    case 'AbortError':
      return 'Screen capture was cancelled.';
    case 'OverconstrainedError':
      return 'The requested media settings are not supported by this device.';
    default:
      return err?.message || 'Unable to access the requested media device.';
  }
}

export function isDisplayCaptureSupported(): boolean {
  return typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getDisplayMedia);
}

export function isWebRtcSupported(): boolean {
  return typeof window !== 'undefined' && typeof window.RTCPeerConnection !== 'undefined';
}
