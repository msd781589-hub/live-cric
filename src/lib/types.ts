export type Role = 'viewer' | 'host' | 'admin';

export interface User {
  id: string;
  email: string;
  displayName: string;
  role: Role;
  status: 'active' | 'suspended';
  createdAt: number;
  lastLoginAt: number | null;
  streamCount?: number;
  liveStreamCount?: number;
}

export interface Capabilities {
  webrtcMesh: boolean;
  turn: boolean;
  sfu: boolean;
  rtmpIngest: boolean;
  whipIngest: boolean;
  hlsDelivery: boolean;
  cdn: boolean;
  monitoring: boolean;
}

export interface PublicStream {
  id: string;
  slug: string;
  title: string;
  description: string;
  category: string;
  host: string;
  visibility: 'public' | 'private';
  status: 'live' | 'offline';
  isLive: boolean;
  chatEnabled: boolean;
  mediaMode: 'webrtc' | 'hls';
  viewers: number;
  hostOnline: boolean;
  peakViewers: number;
  totalViews: number;
  startedAt: number | null;
  endedAt: number | null;
  createdAt: number;
  watchPath: string;
}

export type StreamMeta = Partial<PublicStream> & {
  slug: string;
  requiresAccess: boolean;
  private?: boolean;
  accessVia?: string;
};

export interface AnalyticsSlice {
  viewers: number;
  peakViewers: number;
  uniqueViewers: number;
  totalJoins: number;
  watchSeconds: number;
  watchSessions: number;
  avgWatchSeconds: number;
  bufferingEvents: number;
  bufferingMs: number;
  reconnects: number;
  playbackErrors: number;
  egressKbps: number;
  egressBytes: number;
}

export interface AnalyticsLifetime {
  peakViewers: number;
  uniqueViewers: number;
  watchSeconds: number;
  sessions: number;
  avgWatchSeconds: number;
  bufferingEvents: number;
  reconnects: number;
  playbackErrors: number;
  egressBytes: number;
  broadcasts: number;
}

export interface AnalyticsSummary {
  current: AnalyticsSlice;
  lifetime: AnalyticsLifetime;
}

export interface HostStream extends PublicStream {
  shareKey: string;
  allowlist: string[];
  hlsPlaybackUrl: string;
  analytics: AnalyticsSummary;
}

export interface ChatMessage {
  id: string;
  streamId?: string;
  userId: string | null;
  clientId?: string;
  name: string;
  role: string;
  text: string;
  createdAt: number;
  deleted: boolean;
  deletedBy?: string;
}

export interface PublishedTrack {
  id: string;
  kind: 'video' | 'audio';
  source: 'screen' | 'camera' | 'mic' | 'audio';
  label: string;
  streamId?: string;
  active?: boolean;
}

export interface PlaybackResponse {
  stream: PublicStream;
  media: {
    mode: 'webrtc' | 'hls';
    hlsUrl: string;
    iceServers: RTCIceServer[];
    signalingPath: string;
  };
  accessToken: string | null;
  accessVia: string;
  limits: { maxP2PViewers: number };
  capabilities: Capabilities;
}

export interface AccessResponse {
  accessToken: string;
  via: string;
  stream?: PublicStream;
}

export interface HostOverview {
  totals: {
    streams: number;
    liveStreams: number;
    viewers: number;
    peakViewers: number;
    watchSeconds: number;
    sessions: number;
    avgWatchSeconds: number;
    uniqueViewers: number;
    egressBytes: number;
    bufferingEvents: number;
    reconnects: number;
    playbackErrors: number;
  };
  capabilities: Capabilities;
}

export interface HealthComponent {
  name: string;
  status: 'operational' | 'configuration_required';
  detail: string;
}

export interface HealthReport {
  status: string;
  components: HealthComponent[];
  configured: number;
  total: number;
}

export interface SystemSnapshot {
  cpuCores: number;
  loadAverage: number[];
  cpuLoadPercent: number;
  totalMemoryMb: number;
  freeMemoryMb: number;
  processMemoryMb: number;
  heapUsedMb: number;
  uptimeSeconds: number;
  processUptimeSeconds: number;
  platform: string;
  nodeVersion: string;
}

export interface EnvReferenceItem {
  name: string;
  purpose: string;
  required: boolean;
  configured: boolean;
}

export interface ActiveRoom {
  streamId: string;
  slug: string;
  viewers: number;
  hostOnline: boolean;
  egressKbps: number;
  mediaMode: string;
  createdAt: number;
}

export interface AdminOverview {
  users: {
    total: number;
    hosts: number;
    viewers: number;
    admins: number;
    suspended: number;
    activeLast24h: number;
  };
  streams: { total: number; live: number; publicLive: number; privateLive: number };
  live: {
    activeRooms: number;
    concurrentViewers: number;
    peakConcurrentViewers: number;
    egressKbps: number;
    rooms: ActiveRoom[];
  };
  bandwidth: { totalBytes: number; liveKbps: number; sampledAt: number };
  analytics: {
    watchSeconds: number;
    sessions: number;
    avgWatchSeconds: number;
    bufferingEvents: number;
    reconnects: number;
    playbackErrors: number;
    broadcasts: number;
  };
  topStreams: (PublicStream & { ownerEmail: string })[];
  system: SystemSnapshot;
  health: HealthReport;
  capabilities: Capabilities;
  env: EnvReferenceItem[];
}

export interface AdminStream extends PublicStream {
  ownerEmail: string;
  ownerId: string;
  ownerStatus: string;
  views?: number;
  egressKbps: number;
  uniqueViewers: number;
  avgWatchSeconds: number;
  bufferingEvents: number;
  reconnects: number;
  playbackErrors: number;
  egressBytes: number;
}

export interface AdminAnalytics {
  totals: {
    registeredUsers: number;
    hosts: number;
    activeStreams: number;
    concurrentViewers: number;
    peakConcurrentViewers: number;
    bandwidthBytes: number;
    watchSeconds: number;
    sessions: number;
    avgWatchSeconds: number;
    bufferingEvents: number;
    bufferingMs: number;
    reconnects: number;
    playbackErrors: number;
    egressBytes: number;
  };
  system: SystemSnapshot;
}
