import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { api, copyText, errorMessage, getClientId, streamShareUrl } from '../lib/api';
import { shareLink } from '../lib/share';
import { toast } from '../lib/toast';
import { useAuth } from '../context/AuthContext';
import { useLiveSocket } from '../hooks/useLiveSocket';
import { Broadcaster, type BroadcasterState, type DisplayMode } from '../lib/broadcaster';
import { isDisplayCaptureSupported, isWebRtcSupported, listMediaDevices } from '../lib/webrtc';
import { Chat } from '../components/Chat';
import { Brand, Icon } from '../components/Icons';
import {
  avatarColor,
  formatBitrate,
  formatDuration,
  formatElapsed,
  formatNumber,
  initials,
} from '../lib/format';
import type {
  AnalyticsSummary,
  Capabilities,
  ChatMessage,
  HostStream,
} from '../lib/types';

type IconName = Parameters<typeof Icon>[0]['name'];

interface StartResponse {
  hostToken: string;
  alreadyLive?: boolean;
  stream: HostStream;
  media?: { mode?: string; hlsUrl?: string | null; iceServers?: RTCIceServer[] };
  limits?: { maxP2PViewers?: number };
  capabilities?: Capabilities;
}

interface AnalyticsResponse {
  analytics: AnalyticsSummary;
  stream?: HostStream;
}

const EMPTY_STATE: BroadcasterState = {
  screen: false,
  camera: false,
  mic: false,
  screenLabel: null,
  cameraLabel: null,
  micLabel: null,
  cameraDeviceId: null,
  micDeviceId: null,
  activeStreamIds: [],
};

const DISPLAY_MODES: { mode: DisplayMode; label: string; hint: string; icon: IconName }[] = [
  { mode: 'screen', label: 'Entire screen', hint: 'Share a full monitor or display', icon: 'screen' },
  { mode: 'window', label: 'Application window', hint: 'Share a single desktop app window', icon: 'film' },
  { mode: 'tab', label: 'Browser tab', hint: 'Share one browser tab with its audio', icon: 'globe' },
];

function errText(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return 'The media device could not be started.';
}

function shareUrlFor(stream: HostStream): string {
  return streamShareUrl(window.location.origin, {
    watchPath: stream.watchPath,
    visibility: stream.visibility,
    shareKey: stream.shareKey,
  });
}

export function Studio() {
  const { id } = useParams<{ id: string }>();
  const { user, loading: authLoading } = useAuth();

  const [stream, setStream] = useState<HostStream | null>(null);
  const [analytics, setAnalytics] = useState<AnalyticsSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [live, setLive] = useState(false);
  const [starting, setStarting] = useState(false);
  const [hostToken, setHostToken] = useState<string | null>(null);
  const [caps, setCaps] = useState<Capabilities | null>(null);
  const [maxP2PViewers, setMaxP2PViewers] = useState<number | null>(null);
  const [hlsUrl, setHlsUrl] = useState<string | null>(null);

  const [bcState, setBcState] = useState<BroadcasterState>(EMPTY_STATE);
  const [devices, setDevices] = useState<{ cameras: MediaDeviceInfo[]; microphones: MediaDeviceInfo[] }>({
    cameras: [],
    microphones: [],
  });
  const [cameraChoice, setCameraChoice] = useState('');
  const [micChoice, setMicChoice] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [egressKbps, setEgressKbps] = useState(0);
  const [viewerCount, setViewerCount] = useState(0);
  const [chatEnabled, setChatEnabled] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [now, setNow] = useState(() => Date.now());

  const [allowInput, setAllowInput] = useState('');
  const [savingAccess, setSavingAccess] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [shareUrl, setShareUrl] = useState<string | null>(null);

  const bcRef = useRef<Broadcaster | null>(null);
  const sendRef = useRef<(msg: Record<string, unknown>) => boolean>(() => false);
  const previewScreenRef = useRef<HTMLVideoElement | null>(null);
  const previewCameraRef = useRef<HTMLVideoElement | null>(null);
  const joinedRef = useRef<Set<string>>(new Set());

  const isOwner = Boolean(stream && user);
  const socketEnabled = Boolean(live && hostToken && stream?.slug && isOwner);
  const socket = useLiveSocket({
    role: 'host',
    slug: stream?.slug || '',
    token: hostToken || undefined,
    enabled: socketEnabled,
  });
  sendRef.current = socket.send;

  const destroyBroadcaster = useCallback(() => {
    if (bcRef.current) {
      try {
        bcRef.current.destroy();
      } catch {
        /* ignore */
      }
      bcRef.current = null;
    }
    setBcState(EMPTY_STATE);
    setEgressKbps(0);
    joinedRef.current.clear();
  }, []);

  const appendMessage = useCallback((msg: ChatMessage) => {
    setMessages((prev) => {
      if (prev.some((item) => item.id === msg.id)) return prev;
      return [...prev, msg].slice(-300);
    });
  }, []);

  const loadAnalytics = useCallback(async () => {
    if (!id) return;
    try {
      const data = await api<AnalyticsResponse>(`/api/host/streams/${id}/analytics`);
      setAnalytics(data.analytics);
    } catch {
      /* analytics polling is best effort */
    }
  }, [id]);

  useEffect(() => {
    if (authLoading || !user || !id) return;
    let cancelled = false;
    setLoading(true);
    (async () => {
      try {
        const data = await api<{ stream: HostStream }>(`/api/host/streams/${id}`);
        if (cancelled) return;
        setStream(data.stream);
        setChatEnabled(Boolean(data.stream.chatEnabled));
        setLive(data.stream.status === 'live');
        setLoadError('');
      } catch (error) {
        if (!cancelled) setLoadError(errorMessage(error));
      } finally {
        if (!cancelled) setLoading(false);
      }
      void loadAnalytics();
    })();
    return () => {
      cancelled = true;
    };
  }, [authLoading, user, id, loadAnalytics]);

  // Keep the clock ticking while a broadcast is live.
  useEffect(() => {
    if (!live) return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [live]);

  // Poll analytics while the studio is attached.
  useEffect(() => {
    if (!live || !id) return undefined;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void loadAnalytics();
    }, 8000);
    return () => window.clearInterval(timer);
  }, [live, id, loadAnalytics]);

  useEffect(
    () => () => {
      destroyBroadcaster();
    },
    [destroyBroadcaster],
  );

  /* ---------------- socket event wiring ---------------- */

  useEffect(
    () =>
      socket.on('welcome', (msg) => {
        setCaps((msg.capabilities as Capabilities) || null);
        setMaxP2PViewers(Number(msg.limits?.maxP2PViewers) || null);
        if (typeof msg.viewerCount === 'number') setViewerCount(msg.viewerCount);
        if (typeof msg.stream?.chatEnabled === 'boolean') setChatEnabled(msg.stream.chatEnabled);
        if (Array.isArray(msg.messages)) setMessages(msg.messages as ChatMessage[]);
        destroyBroadcaster();
        joinedRef.current = new Set();
        const bc = new Broadcaster({
          iceServers: Array.isArray(msg.iceServers) ? (msg.iceServers as RTCIceServer[]) : [],
          send: (out) => sendRef.current(out),
          onState: (next) => setBcState(next),
          onNotice: (message, kind) => toast(message, kind === 'error' ? 'error' : 'info'),
          onStats: (stats) => setEgressKbps(Math.max(0, Math.round(stats.egressKbps || 0))),
        });
        bcRef.current = bc;
        setBcState(EMPTY_STATE);
      }),
    [socket, destroyBroadcaster],
  );

  useEffect(
    () =>
      socket.on('viewer-joined', (msg) => {
        const connId = String(msg.connId || '');
        if (!connId) return;
        joinedRef.current.add(connId);
        bcRef.current?.addViewer(connId);
      }),
    [socket],
  );

  useEffect(
    () =>
      socket.on('viewer-left', (msg) => {
        const connId = String(msg.connId || '');
        if (!connId) return;
        joinedRef.current.delete(connId);
        bcRef.current?.removeViewer(connId);
      }),
    [socket],
  );

  useEffect(
    () =>
      socket.on('request-offer', (msg) => {
        const from = String(msg.from || '');
        const streamId = String(msg.streamId || 'main');
        if (!from) return;
        joinedRef.current.add(from);
        bcRef.current?.handleRequestOffer(from, streamId);
      }),
    [socket],
  );

  useEffect(
    () =>
      socket.on('answer', (msg) => {
        const from = String(msg.from || '');
        if (!from) return;
        bcRef.current?.handleAnswer(from, String(msg.streamId || 'main'), String(msg.sdp || ''));
      }),
    [socket],
  );

  useEffect(
    () =>
      socket.on('ice', (msg) => {
        const from = String(msg.from || '');
        if (!from || !msg.candidate) return;
        bcRef.current?.handleRemoteIce(
          from,
          String(msg.streamId || 'main'),
          msg.candidate as RTCIceCandidateInit,
        );
      }),
    [socket],
  );

  useEffect(
    () =>
      socket.on('presence', (msg) => {
        if (typeof msg.viewerCount === 'number') setViewerCount(msg.viewerCount);
        if (typeof msg.chatEnabled === 'boolean') setChatEnabled(msg.chatEnabled);
      }),
    [socket],
  );

  useEffect(
    () =>
      socket.on('chat', (msg) => {
        if (msg.message) appendMessage(msg.message as ChatMessage);
      }),
    [socket, appendMessage],
  );

  useEffect(
    () =>
      socket.on('chat-deleted', (msg) => {
        setMessages((prev) =>
          prev.map((item) => (item.id === msg.id ? { ...item, deleted: true } : item)),
        );
      }),
    [socket],
  );

  useEffect(
    () =>
      socket.on('chat-settings', (msg) => {
        if (typeof msg.enabled === 'boolean') setChatEnabled(msg.enabled);
      }),
    [socket],
  );

  useEffect(
    () =>
      socket.on('stream-state', (msg) => {
        const status = String(msg.status || '');
        if (status === 'live') {
          setLive(true);
        } else if (status === 'offline') {
          destroyBroadcaster();
          setHostToken(null);
          setLive(false);
          setShareUrl(null);
          if (msg.reason) toast(String(msg.reason), 'info');
        }
      }),
    [socket, destroyBroadcaster],
  );

  useEffect(
    () =>
      socket.on('error', (msg) => {
        if (msg.code === 'unknown_type') return;
        if (msg.message) toast(String(msg.message), 'error');
      }),
    [socket],
  );

  /* ---------------- media previews ---------------- */

  useEffect(() => {
    const video = previewScreenRef.current;
    if (!video) return;
    const src = bcRef.current?.screenPreviewStream ? bcRef.current.screenPreviewStream() : null;
    if (video.srcObject !== src) {
      video.srcObject = src;
      if (src) void video.play().catch(() => undefined);
    }
  }, [bcState.screen, bcState.screenLabel]);

  useEffect(() => {
    const video = previewCameraRef.current;
    if (!video) return;
    const src = bcRef.current?.cameraPreviewStream ? bcRef.current.cameraPreviewStream() : null;
    if (video.srcObject !== src) {
      video.srcObject = src;
      if (src) void video.play().catch(() => undefined);
    }
  }, [bcState.camera, bcState.cameraLabel]);

  /* ---------------- actions ---------------- */

  const goLive = async () => {
    if (!id) return;
    setStarting(true);
    try {
      const data = await api<StartResponse>(`/api/host/streams/${id}/start`, { method: 'POST' });
      setStream(data.stream);
      setChatEnabled(Boolean(data.stream.chatEnabled));
      setLive(true);
      setHostToken(data.hostToken);
      setHlsUrl(data.media?.hlsUrl || null);
      if (typeof data.limits?.maxP2PViewers === 'number') setMaxP2PViewers(data.limits.maxP2PViewers);
      if (data.capabilities) setCaps(data.capabilities);
      setNow(Date.now());
      toast(data.alreadyLive ? 'Studio re-attached to the live broadcast.' : 'You are live! Share your stream link.', 'success');
      void loadAnalytics();
    } catch (error) {
      toast(errorMessage(error), 'error');
    } finally {
      setStarting(false);
    }
  };

  const stopLive = async () => {
    if (!id) return;
    if (!window.confirm('End the live broadcast for all viewers?')) return;
    setBusy('stop');
    try {
      await api(`/api/host/streams/${id}/stop`, { method: 'POST' });
      destroyBroadcaster();
      setHostToken(null);
      setLive(false);
      setEgressKbps(0);
      setViewerCount(0);
      toast('Broadcast ended.', 'success');
      void loadAnalytics();
    } catch (error) {
      toast(errorMessage(error), 'error');
    } finally {
      setBusy(null);
    }
  };

  const refreshDevices = useCallback(async () => {
    const list = await listMediaDevices();
    setDevices(list);
    setCameraChoice((prev) => prev || list.cameras[0]?.deviceId || '');
    setMicChoice((prev) => prev || list.microphones[0]?.deviceId || '');
  }, []);

  const handleMedia = async (key: string, action: () => Promise<void>) => {
    const bc = bcRef.current;
    if (!bc) {
      toast('Connect to the broadcast first — click “Go live”.', 'error');
      return;
    }
    setBusy(key);
    try {
      await action();
      void refreshDevices();
    } catch (error) {
      toast(errText(error), 'error');
    } finally {
      setBusy(null);
    }
  };

  const startScreen = (mode: DisplayMode) =>
    handleMedia(`screen-${mode}`, async () => {
      await bcRef.current?.startScreen(mode);
    });

  const stopScreen = () => {
    try {
      bcRef.current?.stopScreen();
    } catch (error) {
      toast(errText(error), 'error');
    }
  };

  const startCamera = () =>
    handleMedia('camera', async () => {
      await bcRef.current?.enableCamera(cameraChoice || undefined);
    });

  const stopCamera = () => {
    try {
      bcRef.current?.disableCamera();
    } catch (error) {
      toast(errText(error), 'error');
    }
  };

  const startMic = () =>
    handleMedia('mic', async () => {
      await bcRef.current?.enableMic(micChoice || undefined);
    });

  const stopMic = () => {
    try {
      bcRef.current?.disableMic();
    } catch (error) {
      toast(errText(error), 'error');
    }
  };

  const sendChat = (text: string) => {
    const ok = socket.send({ type: 'chat', text });
    if (!ok) toast('Chat is not connected yet. Try again in a moment.', 'error');
  };

  const deleteMessage = (messageId: string) => {
    const ok = socket.send({ type: 'moderate', action: 'delete', messageId });
    if (!ok) toast('Moderation requires an active studio connection.', 'error');
  };

  const blockSender = (target: { targetType: string; targetId: string; name: string }) => {
    if (!window.confirm(`Block ${target.name} from chat in this stream?`)) return;
    const ok = socket.send({
      type: 'moderate',
      action: 'block',
      targetType: target.targetType,
      targetId: target.targetId,
      name: target.name,
    });
    if (!ok) toast('Moderation requires an active studio connection.', 'error');
    else toast(`${target.name} was blocked from chat.`, 'success');
  };

  const toggleChat = () => {
    const next = !chatEnabled;
    const ok = socket.send({ type: 'chat-toggle', enabled: next });
    if (!ok) {
      toast('Connect to the broadcast to change chat settings.', 'error');
      return;
    }
    setChatEnabled(next);
  };

  const copyStreamLink = async () => {
    if (!stream) return;
    const url = shareUrlFor(stream);
    try {
      await copyText(url);
      toast('Stream link copied to clipboard.', 'success');
    } catch {
      toast('Could not copy automatically — select and copy the link.', 'error');
    }
  };

  const shareStream = async () => {
    if (!stream) return;
    const url = shareUrlFor(stream);
    const result = await shareLink(stream.title, url);
    if (result === 'copied') toast('Stream link copied — ready to share.', 'success');
    else if (result === 'failed') toast('Sharing is not available in this browser.', 'error');
  };

  const rotateKey = async () => {
    if (!id) return;
    if (!window.confirm('Generate a new private access key? Previously shared private links stop working immediately.')) return;
    setRotating(true);
    try {
      const data = await api<{ stream: HostStream }>(`/api/host/streams/${id}/rotate-key`, { method: 'POST' });
      setStream(data.stream);
      setShareUrl(null);
      toast('Private access key rotated. Share the new link with your viewers.', 'success');
    } catch (error) {
      toast(errorMessage(error), 'error');
    } finally {
      setRotating(false);
    }
  };

  const saveAllowlist = async (emails: string[]) => {
    if (!id) return;
    setSavingAccess(true);
    try {
      const data = await api<{ stream: HostStream }>(`/api/host/streams/${id}/allowlist`, {
        method: 'PUT',
        body: { emails },
      });
      setStream(data.stream);
      toast('Allowed viewers saved.', 'success');
    } catch (error) {
      toast(errorMessage(error), 'error');
    } finally {
      setSavingAccess(false);
    }
  };

  const addAllowed = () => {
    const parsed = allowInput
      .split(/[\s,;]+/)
      .map((item) => item.trim().toLowerCase())
      .filter((item) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(item));
    const current = stream?.allowlist || [];
    const merged = Array.from(new Set([...current, ...parsed]));
    if (merged.length === current.length) {
      toast('Enter one or more valid e-mail addresses to allow.', 'error');
      return;
    }
    setAllowInput('');
    void saveAllowlist(merged);
  };

  const removeAllowed = (email: string) => {
    const current = stream?.allowlist || [];
    void saveAllowlist(current.filter((item) => item !== email));
  };

  if (authLoading) {
    return (
      <div className="dash-shell">
        <div className="loading-block">
          <span className="spinner" /> Checking your session…
        </div>
      </div>
    );
  }
  if (!user) {
    return <Navigate to={`/login?next=${encodeURIComponent(`/studio/${id || ''}`)}`} replace />;
  }

  if (loading) {
    return (
      <div className="dash-shell">
        <div className="loading-block">
          <span className="spinner" /> Loading live studio…
        </div>
      </div>
    );
  }

  if (loadError || !stream) {
    return (
      <div className="dash-shell">
        <header className="dash-top">
          <Brand to="/" />
          <span className="dash-tag">Live studio</span>
        </header>
        <main className="dash-main">
          <section className="panel gate">
            <div className="gate-icon">
              <Icon name="alert" size={26} />
            </div>
            <h2>Stream not available</h2>
            <p className="muted">{loadError || 'This stream could not be found or belongs to another host.'}</p>
            <Link className="btn btn-primary" to="/dashboard">
              <Icon name="dashboard" size={15} /> Back to dashboard
            </Link>
          </section>
        </main>
      </div>
    );
  }

  const attached = Boolean(hostToken);
  const isHls = stream.mediaMode === 'hls';
  const socketBadge =
    socket.state === 'connected' ? 'badge-soft' : socket.state === 'closed' ? 'badge-offline' : 'badge-private';
  const socketLabel =
    socket.state === 'connected'
      ? 'Studio connected'
      : socket.state === 'connecting'
        ? 'Connecting…'
        : socket.state === 'reconnecting'
          ? 'Reconnecting…'
          : 'Disconnected';
  const displaySupported = isDisplayCaptureSupported();
  const rtcSupported = isWebRtcSupported();
  const viewers = Math.max(viewerCount, Number(analytics?.current?.viewers ?? 0));
  const allowlist = stream.allowlist || [];

  return (
    <div className="dash-shell">
      <header className="dash-top">
        <Brand to="/" />
        <span className="dash-tag">Live studio</span>
        <div className="dash-top-actions">
          <Link className="btn btn-ghost btn-sm" to="/dashboard">
            <Icon name="dashboard" size={15} /> Dashboard
          </Link>
          <Link className="btn btn-ghost btn-sm" to={stream.watchPath} target="_blank" rel="noreferrer">
            <Icon name="eye" size={15} /> Viewer page
          </Link>
          <div className="user-chip">
            <span className="avatar" style={{ background: avatarColor(user.id) }}>
              {initials(user.displayName)}
            </span>
            <span className="user-chip-text">
              <strong>{user.displayName}</strong>
              <small>{user.role}</small>
            </span>
          </div>
        </div>
      </header>

      <main className="studio-main">
        <div className="studio-head">
          <div className="studio-title">
            <div className="row">
              <h1>{stream.title}</h1>
              {live ? (
                <span className="badge badge-live">
                  <span className="dot" /> LIVE
                </span>
              ) : (
                <span className="badge badge-offline">Offline</span>
              )}
              {stream.visibility === 'private' ? (
                <span className="badge badge-private">
                  <Icon name="lock" size={12} /> Private
                </span>
              ) : (
                <span className="badge badge-soft">
                  <Icon name="globe" size={12} /> Public
                </span>
              )}
            </div>
            <p className="muted">
              {stream.description || 'No description set.'} · Created{' '}
              {new Date(stream.createdAt).toLocaleDateString()}
            </p>
            <div className="studio-link-row">
              <code className="code studio-link">{shareUrlFor(stream)}</code>
              <button type="button" className="btn btn-outline btn-sm" onClick={() => void copyStreamLink()}>
                <Icon name="copy" size={14} /> Copy link
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void shareStream()}>
                <Icon name="share" size={14} /> Share
              </button>
            </div>
          </div>
          <div className="studio-head-actions">
            {live && attached ? (
              <button type="button" className="btn btn-danger btn-lg" disabled={busy === 'stop'} onClick={() => void stopLive()}>
                <Icon name="stop" size={16} /> {busy === 'stop' ? 'Stopping…' : 'Stop broadcast'}
              </button>
            ) : live && !attached ? (
              <button type="button" className="btn btn-primary btn-lg" disabled={starting} onClick={() => void goLive()}>
                <Icon name="broadcast" size={16} /> {starting ? 'Attaching…' : 'Re-attach to broadcast'}
              </button>
            ) : (
              <button type="button" className="btn btn-primary btn-lg" disabled={starting} onClick={() => void goLive()}>
                <Icon name="broadcast" size={16} /> {starting ? 'Starting…' : 'Go live'}
              </button>
            )}
          </div>
        </div>

        {!live && (
          <div className="banner banner-info">
            <Icon name="info" size={16} />
            <span>
              Your stream page is ready at <strong>{shareUrlFor(stream)}</strong>. Click{' '}
              <strong>Go live</strong> when you are ready to broadcast — viewers can join at any time,
              including after you have gone live.
            </span>
          </div>
        )}

        {live && isHls && (
          <div className="banner banner-info">
            <Icon name="film" size={16} />
            <span>
              HLS delivery is active for this stream. Send your encoder output to the ingest and
              viewers will receive the broadcast through the HLS playback URL
              {hlsUrl ? (
                <>
                  : <code className="code">{hlsUrl}</code>
                </>
              ) : null}
              .
            </span>
          </div>
        )}

        {live && attached && !isHls && !rtcSupported && (
          <div className="banner banner-error" role="alert">
            <Icon name="alert" size={16} />
            <span>
              This browser does not support WebRTC screen or camera capture. Use a current desktop
              browser, or switch the stream to HLS delivery in the dashboard for external encoders.
            </span>
          </div>
        )}

        <div className="studio-grid">
          <div className="studio-left">
            {isHls ? (
              <section className="panel">
                <div className="panel-head">
                  <h3>External encoder ingest</h3>
                  <span className="badge badge-soft">HLS delivery</span>
                </div>
                <p className="muted small">
                  This stream is configured for HLS distribution. Point an external encoder (OBS,
                  ffmpeg, hardware encoder or hosted ingest) at your ingest endpoint and playback is
                  delivered through the configured HLS/CDN pipeline.
                </p>
                <div className="metric-list">
                  <div className="metric-row">
                    <span className="metric-label">Playback URL</span>
                    <span className="metric-value">
                      {hlsUrl ? <code className="code">{hlsUrl}</code> : 'Configured by playback base URL'}
                    </span>
                  </div>
                  <div className="metric-row">
                    <span className="metric-label">RTMP ingest</span>
                    <span className="metric-value">
                      {caps?.rtmpIngest ? 'Configured' : 'Not configured'}
                    </span>
                  </div>
                  <div className="metric-row">
                    <span className="metric-label">WHIP ingest</span>
                    <span className="metric-value">
                      {caps?.whipIngest ? 'Configured' : 'Not configured'}
                    </span>
                  </div>
                  <div className="metric-row">
                    <span className="metric-label">CDN distribution</span>
                    <span className="metric-value">{caps?.cdn ? 'Configured' : 'Not configured'}</span>
                  </div>
                </div>
                {(!caps?.rtmpIngest && !caps?.whipIngest) && (
                  <div className="banner banner-warn">
                    <Icon name="alert" size={15} />
                    <span>
                      No external ingest is configured yet. Add RTMP_INGEST_URL or WHIP_INGEST_URL
                      (and HLS_PLAYBACK_BASE_URL / CDN_PUBLIC_BASE_URL) in Settings → Environment
                      variables to accept encoder input.
                    </span>
                  </div>
                )}
              </section>
            ) : (
              <>
                <section className="panel">
                  <div className="panel-head">
                    <h3>Screen sharing</h3>
                    {bcState.screen ? (
                      <span className="badge badge-live">
                        <span className="dot" /> Sharing
                      </span>
                    ) : (
                      <span className="badge badge-offline">Not sharing</span>
                    )}
                  </div>
                  <div className="preview-frame">
                    <video ref={previewScreenRef} muted playsInline autoPlay className="preview-video" />
                    {!bcState.screen && (
                      <div className="preview-placeholder">
                        <Icon name="screen" size={26} />
                        <p className="muted">
                          {attached
                            ? 'Choose what to share — entire screen, an application window or a browser tab.'
                            : 'Go live first, then start sharing your screen.'}
                        </p>
                      </div>
                    )}
                  </div>
                  <div className="share-modes">
                    {DISPLAY_MODES.map((item) => (
                      <button
                        key={item.mode}
                        type="button"
                        className="mode-btn"
                        disabled={!attached || busy !== null || !displaySupported || !rtcSupported || bcState.screen}
                        onClick={() => void startScreen(item.mode)}
                      >
                        <Icon name={item.icon} size={18} />
                        <span className="mode-label">{item.label}</span>
                        <span className="mode-hint">{item.hint}</span>
                      </button>
                    ))}
                  </div>
                  {!displaySupported && (
                    <p className="muted small">
                      This browser does not support screen capture. Screen sharing requires a current
                      desktop browser.
                    </p>
                  )}
                  <div className="row controls-row">
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      disabled={!bcState.screen}
                      onClick={stopScreen}
                    >
                      <Icon name="stop" size={14} /> Stop screen share
                    </button>
                    {bcState.screenLabel && (
                      <span className="muted small">Sharing “{bcState.screenLabel}”</span>
                    )}
                  </div>
                </section>

                <section className="panel">
                  <div className="panel-head">
                    <h3>Camera & microphone</h3>
                    <div className="row">
                      <span className={`badge ${bcState.camera ? 'badge-live' : 'badge-offline'}`}>
                        <Icon name="camera" size={12} /> Camera {bcState.camera ? 'on' : 'off'}
                      </span>
                      <span className={`badge ${bcState.mic ? 'badge-live' : 'badge-offline'}`}>
                        <Icon name="mic" size={12} /> Mic {bcState.mic ? 'on' : 'off'}
                      </span>
                    </div>
                  </div>
                  <div className="camera-row">
                    <div className="preview-frame preview-frame-sm">
                      <video ref={previewCameraRef} muted playsInline autoPlay className="preview-video mirror" />
                      {!bcState.camera && (
                        <div className="preview-placeholder">
                          <Icon name="camera" size={22} />
                          <p className="muted">Camera preview</p>
                        </div>
                      )}
                    </div>
                    <div className="camera-controls">
                      <label className="field">
                        <span className="field-label">Camera device</span>
                        <select
                          className="select"
                          value={cameraChoice}
                          disabled={bcState.camera || !attached}
                          onChange={(event) => setCameraChoice(event.target.value)}
                        >
                          {devices.cameras.length === 0 && <option value="">Default camera</option>}
                          {devices.cameras.map((device, index) => (
                            <option key={device.deviceId || index} value={device.deviceId}>
                              {device.label || `Camera ${index + 1}`}
                            </option>
                          ))}
                        </select>
                      </label>
                      <div className="row controls-row">
                        {bcState.camera ? (
                          <button type="button" className="btn btn-outline" onClick={stopCamera}>
                            <Icon name="camera-off" size={15} /> Stop camera
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-primary"
                            disabled={!attached || busy !== null || !rtcSupported}
                            onClick={() => void startCamera()}
                          >
                            <Icon name="camera" size={15} /> Start camera
                          </button>
                        )}
                      </div>

                      <label className="field">
                        <span className="field-label">Microphone device</span>
                        <select
                          className="select"
                          value={micChoice}
                          disabled={bcState.mic || !attached}
                          onChange={(event) => setMicChoice(event.target.value)}
                        >
                          {devices.microphones.length === 0 && <option value="">Default microphone</option>}
                          {devices.microphones.map((device, index) => (
                            <option key={device.deviceId || index} value={device.deviceId}>
                              {device.label || `Microphone ${index + 1}`}
                            </option>
                          ))}
                        </select>
                      </label>
                      <div className="row controls-row">
                        {bcState.mic ? (
                          <button type="button" className="btn btn-outline" onClick={stopMic}>
                            <Icon name="mic-off" size={15} /> Mute microphone
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-primary"
                            disabled={!attached || busy !== null || !rtcSupported}
                            onClick={() => void startMic()}
                          >
                            <Icon name="mic" size={15} /> Enable microphone
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                  <p className="muted small">
                    Screen and camera can be shared at the same time — viewers receive the screen as
                    the main picture with the camera picture-in-picture, plus live microphone audio.
                  </p>
                </section>
              </>
            )}

            <section className="panel">
              <div className="panel-head">
                <h3>Viewer access</h3>
                <span className={`badge ${stream.visibility === 'private' ? 'badge-private' : 'badge-soft'}`}>
                  {stream.visibility === 'private' ? 'Private stream' : 'Public stream'}
                </span>
              </div>
              <div className="access-grid">
                <div className="access-col">
                  <h4>Stream link</h4>
                  <p className="muted small">
                    {stream.visibility === 'private'
                      ? 'Only signed-in viewers on the allowlist — or viewers using an active private link — can watch.'
                      : 'Anyone with this link can watch without signing in.'}
                  </p>
                  <div className="studio-link-row">
                    <code className="code studio-link">{shareUrl || shareUrlFor(stream)}</code>
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      onClick={async () => {
                        try {
                          await copyText(shareUrl || shareUrlFor(stream));
                          toast('Stream link copied to clipboard.', 'success');
                        } catch {
                          toast('Could not copy automatically — select and copy the link.', 'error');
                        }
                      }}
                    >
                      <Icon name="copy" size={14} /> Copy
                    </button>
                  </div>
                  {stream.visibility === 'private' && (
                    <div className="row controls-row">
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        disabled={rotating}
                        onClick={() => void rotateKey()}
                      >
                        <Icon name="refresh" size={14} /> {rotating ? 'Rotating…' : 'Rotate access key'}
                      </button>
                    </div>
                  )}
                </div>
                <div className="access-col">
                  <h4>Allowed viewers</h4>
                  <p className="muted small">
                    {stream.visibility === 'private'
                      ? 'Signed-in viewers with these e-mail addresses can always watch this private stream.'
                      : 'The allowlist applies when this stream is set to private. Edit the stream in the dashboard to switch visibility.'}
                  </p>
                  <div className="allow-list">
                    {allowlist.length === 0 ? (
                      <span className="muted small">No allowed viewers added yet.</span>
                    ) : (
                      allowlist.map((email) => (
                        <span className="allow-chip" key={email}>
                          {email}
                          <button
                            type="button"
                            className="icon-btn icon-btn-sm"
                            aria-label={`Remove ${email} from allowlist`}
                            disabled={savingAccess}
                            onClick={() => removeAllowed(email)}
                          >
                            <Icon name="x" size={12} />
                          </button>
                        </span>
                      ))
                    )}
                  </div>
                  <div className="search-inline">
                    <input
                      className="input input-sm"
                      placeholder="viewer@example.com"
                      value={allowInput}
                      onChange={(event) => setAllowInput(event.target.value)}
                      aria-label="Add allowed viewer e-mail"
                    />
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      disabled={savingAccess}
                      onClick={addAllowed}
                    >
                      <Icon name="plus" size={14} /> Add
                    </button>
                  </div>
                </div>
              </div>
            </section>
          </div>

          <div className="studio-right">
            <section className="panel">
              <div className="panel-head">
                <h3>Broadcast status</h3>
                <span className={`badge ${live ? 'badge-live' : 'badge-offline'}`}>
                  {live ? 'On air' : 'Offline'}
                </span>
              </div>
              <div className="metric-list">
                <div className="metric-row">
                  <span className="metric-label">Elapsed</span>
                  <span className="metric-value">
                    {live ? formatElapsed(stream.startedAt, now) : 'Not broadcasting'}
                  </span>
                </div>
                <div className="metric-row">
                  <span className="metric-label">Studio connection</span>
                  <span className="metric-value">
                    <span className={`badge ${socketBadge}`}>{socketLabel}</span>
                  </span>
                </div>
                <div className="metric-row">
                  <span className="metric-label">Viewers now</span>
                  <span className="metric-value">
                    <Icon name="eye" size={14} /> {formatNumber(viewers)}
                  </span>
                </div>
                <div className="metric-row">
                  <span className="metric-label">Peak viewers</span>
                  <span className="metric-value">
                    {formatNumber(
                      Math.max(
                        Number(analytics?.current?.peakViewers ?? 0),
                        Number(analytics?.lifetime?.peakViewers ?? 0),
                      ),
                    )}
                  </span>
                </div>
                <div className="metric-row">
                  <span className="metric-label">Total unique viewers</span>
                  <span className="metric-value">{formatNumber(Number(analytics?.lifetime?.uniqueViewers ?? 0))}</span>
                </div>
                <div className="metric-row">
                  <span className="metric-label">Avg watch duration</span>
                  <span className="metric-value">
                    {formatDuration(Number(analytics?.lifetime?.avgWatchSeconds ?? 0))}
                  </span>
                </div>
                <div className="metric-row">
                  <span className="metric-label">Egress bitrate</span>
                  <span className="metric-value">{formatBitrate(egressKbps)}</span>
                </div>
                <div className="metric-row">
                  <span className="metric-label">Buffering events</span>
                  <span className="metric-value">
                    {formatNumber(Number(analytics?.lifetime?.bufferingEvents ?? 0))}
                  </span>
                </div>
                <div className="metric-row">
                  <span className="metric-label">Reconnections</span>
                  <span className="metric-value">
                    {formatNumber(Number(analytics?.lifetime?.reconnects ?? 0))}
                  </span>
                </div>
                <div className="metric-row">
                  <span className="metric-label">Playback errors</span>
                  <span className="metric-value">
                    {formatNumber(Number(analytics?.lifetime?.playbackErrors ?? 0))}
                  </span>
                </div>
                <div className="metric-row">
                  <span className="metric-label">Active sources</span>
                  <span className="metric-value">
                    {bcState.screen ? 'Screen' : '—'} · {bcState.camera ? 'Camera' : '—'} ·{' '}
                    {bcState.mic ? 'Mic' : '—'}
                  </span>
                </div>
                {maxP2PViewers !== null && (
                  <div className="metric-row">
                    <span className="metric-label">Direct WebRTC capacity</span>
                    <span className="metric-value">{maxP2PViewers} viewers per host</span>
                  </div>
                )}
              </div>
              {viewers > (maxP2PViewers ?? 12) && (
                <div className="banner banner-warn">
                  <Icon name="alert" size={15} />
                  <span>
                    Viewer count exceeds direct peer-to-peer capacity. Configure SFU_WS_URL or HLS/CDN
                    delivery for large audiences.
                  </span>
                </div>
              )}
            </section>

            <section className="panel panel-chat">
              <div className="panel-head">
                <h3>Live chat</h3>
                <div className="row">
                  <span className={`badge ${chatEnabled ? 'badge-soft' : 'badge-offline'}`}>
                    {chatEnabled ? 'Chat enabled' : 'Chat disabled'}
                  </span>
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    disabled={!attached}
                    onClick={toggleChat}
                    title={attached ? undefined : 'Go live to control chat'}
                  >
                    <Icon name={chatEnabled ? 'eye-off' : 'message'} size={14} />
                    {chatEnabled ? 'Disable chat' : 'Enable chat'}
                  </button>
                </div>
              </div>
              <Chat
                messages={messages}
                chatEnabled={chatEnabled}
                canModerate
                self={{ clientId: getClientId(), userId: user.id, name: user.displayName }}
                selfRole="host"
                blocked={false}
                connected={socket.state === 'connected'}
                isLive={live}
                onSend={sendChat}
                onDelete={deleteMessage}
                onBlock={blockSender}
                onRename={() => undefined}
              />
            </section>
          </div>
        </div>
      </main>
    </div>
  );
}
