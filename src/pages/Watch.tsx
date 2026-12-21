import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { api, errorMessage, getClientId, getGuestName, setGuestName, streamShareUrl } from '../lib/api';
import { shareLink } from '../lib/share';
import { useAuth } from '../context/AuthContext';
import { useLiveSocket } from '../hooks/useLiveSocket';
import { ViewerRtc } from '../lib/viewerRtc';
import type { ViewerMedia, ViewerRtcState } from '../lib/viewerRtc';
import type {
  AccessResponse,
  ChatMessage,
  PlaybackResponse,
  PublicStream,
  PublishedTrack,
  StreamMeta,
} from '../lib/types';
import { Player } from '../components/Player';
import { Chat } from '../components/Chat';
import { Icon } from '../components/Icons';
import { toast } from '../lib/toast';
import { formatCompact, formatNumber, timeAgo } from '../lib/format';
import type { SocketMessage } from '../lib/socket';

type Phase = 'loading' | 'gate' | 'ready' | 'error';

const EMPTY_MEDIA: ViewerMedia = {
  main: null,
  camera: null,
  mainHasVideo: false,
  cameraHasVideo: false,
  mainSource: null,
};

const tokenKey = (slug: string) => `lx_t_${slug}`;

export function Watch() {
  const { slug = '' } = useParams();
  const [search] = useSearchParams();
  const { user } = useAuth();
  const clientId = useMemo(() => getClientId(), []);

  const [phase, setPhase] = useState<Phase>('loading');
  const [error, setError] = useState('');
  const [meta, setMeta] = useState<StreamMeta | null>(null);
  const [playback, setPlayback] = useState<PlaybackResponse | null>(null);
  const [token, setToken] = useState('');

  const [isLive, setIsLive] = useState(false);
  const [hostOnline, setHostOnline] = useState(false);
  const [chatEnabled, setChatEnabled] = useState(true);
  const [viewers, setViewers] = useState(0);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [tracks, setTracks] = useState<PublishedTrack[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);

  const [selfName, setSelfName] = useState(() => getGuestName());
  const [self, setSelf] = useState({ clientId, userId: null as string | null, name: '' });
  const [selfRole, setSelfRole] = useState('viewer');
  const [blocked, setBlocked] = useState(false);

  const [media, setMedia] = useState<ViewerMedia>(EMPTY_MEDIA);
  const [rtcState, setRtcState] = useState<ViewerRtcState>('idle');

  const [keyInput, setKeyInput] = useState('');
  const [gateBusy, setGateBusy] = useState(false);
  const [gateError, setGateError] = useState('');

  const rtcRef = useRef<ViewerRtc | null>(null);
  const sendRef = useRef<(msg: Record<string, unknown>) => boolean>(() => false);
  const bfcacheTimer = useRef<number | null>(null);

  const displayName = user?.displayName || selfName;
  const socketEnabled = phase === 'ready';

  const {
    state: socketState,
    send,
    on,
    onOpen,
    onClose,
  } = useLiveSocket({
    role: 'viewer',
    slug,
    token: token || undefined,
    name: displayName,
    clientId,
    enabled: socketEnabled,
  });

  sendRef.current = send;

  const report = useCallback((event: 'buffer_start' | 'buffer_end' | 'reconnect' | 'error') => {
    const sent = sendRef.current({ type: 'report', event });
    if (!sent) {
      void api(`/api/streams/${encodeURIComponent(slug)}/report`, {
        method: 'POST',
        body: { event },
        keepalive: true,
      }).catch(() => undefined);
    }
  }, [slug]);

  /* ---------------- access + playback bootstrap ---------------- */
  const loadPlayback = useCallback(
    async (accessToken: string) => {
      const query = accessToken ? `?t=${encodeURIComponent(accessToken)}` : '';
      const data = await api<PlaybackResponse>(`/api/streams/${encodeURIComponent(slug)}/playback${query}`);
      const effectiveToken = data.accessToken || accessToken;
      if (effectiveToken) {
        try {
          sessionStorage.setItem(tokenKey(slug), effectiveToken);
        } catch {
          /* ignore */
        }
      }
      setToken(effectiveToken);
      setPlayback(data);
      const stream = data.stream as PublicStream;
      setIsLive(stream.status === 'live');
      setHostOnline(Boolean(stream.hostOnline));
      setChatEnabled(Boolean(stream.chatEnabled));
      setViewers(Number(stream.viewers) || 0);
      setStartedAt(stream.startedAt ?? null);
      setPhase('ready');
    },
    [slug],
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setPhase('loading');
      setError('');
      setGateError('');
      setMedia(EMPTY_MEDIA);
      setRtcState('idle');
      setMessages([]);
      setTracks([]);

      const urlToken = search.get('t') || '';
      const urlKey = search.get('key') || '';
      let accessToken = urlToken;
      if (!accessToken) {
        try {
          accessToken = sessionStorage.getItem(tokenKey(slug)) || '';
        } catch {
          accessToken = '';
        }
      }

      try {
        let metaRes: StreamMeta | null = null;

        if (urlKey) {
          // Exchange the share key for a signed, short-lived access token.
          try {
            const res = await api<AccessResponse>(`/api/streams/${encodeURIComponent(slug)}/access`, {
              method: 'POST',
              body: { key: urlKey },
            });
            accessToken = res.accessToken;
            try {
              sessionStorage.setItem(tokenKey(slug), accessToken);
            } catch {
              /* ignore */
            }
          } catch (err) {
            if (cancelled) return;
            // Invalid key — still fetch meta to decide between gate and public access.
            setGateError(errorMessage(err));
            accessToken = '';
          }
        }

        const metaQuery = accessToken ? `?t=${encodeURIComponent(accessToken)}` : '';
        metaRes = await api<StreamMeta>(`/api/streams/${encodeURIComponent(slug)}${metaQuery}`);
        if (cancelled) return;
        setMeta(metaRes);

        if (metaRes.requiresAccess) {
          // Try automatic access: owner, admin, invited account, or stored token.
          let unlocked: string | null = null;
          if (accessToken) {
            // A token that failed to unlock is stale; clear it.
            try {
              accessToken = accessToken;
            } catch {
              /* ignore */
            }
          }
          try {
            const res = await api<AccessResponse>(`/api/streams/${encodeURIComponent(slug)}/access`, {
              method: 'POST',
              body: {},
            });
            unlocked = res.accessToken;
          } catch {
            unlocked = null;
          }
          if (cancelled) return;
          if (!unlocked) {
            setPhase('gate');
            return;
          }
          accessToken = unlocked;
          try {
            sessionStorage.setItem(tokenKey(slug), accessToken);
          } catch {
            /* ignore */
          }
        }

        await loadPlayback(accessToken);
      } catch (err) {
        if (cancelled) return;
        setError(errorMessage(err));
        setPhase('error');
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug]);

  const submitKey = async (event: FormEvent) => {
    event.preventDefault();
    const key = keyInput.trim();
    if (!key) {
      setGateError('Enter the access key shared by the host.');
      return;
    }
    setGateBusy(true);
    setGateError('');
    try {
      const res = await api<AccessResponse>(`/api/streams/${encodeURIComponent(slug)}/access`, {
        method: 'POST',
        body: { key },
      });
      try {
        sessionStorage.setItem(tokenKey(slug), res.accessToken);
      } catch {
        /* ignore */
      }
      setToken(res.accessToken);
      await loadPlayback(res.accessToken);
    } catch (err) {
      setGateError(errorMessage(err));
    } finally {
      setGateBusy(false);
    }
  };

  /* ---------------- live socket + WebRTC engine ---------------- */
  useEffect(() => {
    if (phase !== 'ready' || !playback) return undefined;
    const rtc = new ViewerRtc({
      iceServers: playback.media.iceServers || [],
      send: (msg) => send(msg),
      onChange: (state, nextMedia) => {
        setRtcState(state);
        setMedia(nextMedia);
      },
      onReconnected: () => {
        report('reconnect');
        toast('Playback reconnected.', 'success');
      },
      onError: (message) => {
        report('error');
        if (message) toast(message, 'error');
      },
    });
    rtcRef.current = rtc;

    const offs = [
      on('welcome', (msg: SocketMessage) => {
        const m = msg as Record<string, any>;
        const you = m.you || {};
        setSelf({
          clientId: you.clientId || clientId,
          userId: you.id || null,
          name: you.name || displayName,
        });
        setSelfRole(String(m.role || 'viewer'));
        setBlocked(Boolean(you.blocked));
        if (m.stream?.status) setIsLive(m.stream.status === 'live');
        if (typeof m.stream?.chatEnabled === 'boolean') setChatEnabled(m.stream.chatEnabled);
        if (typeof m.viewerCount === 'number') setViewers(m.viewerCount);
        if (typeof m.hostOnline === 'boolean') setHostOnline(m.hostOnline);
        if (Array.isArray(m.messages)) setMessages(m.messages);
        const nextTracks: PublishedTrack[] = Array.isArray(m.tracks) ? m.tracks : [];
        setTracks(nextTracks);
        rtc.syncTracks(nextTracks);
      }),
      on('presence', (msg: SocketMessage) => {
        const m = msg as Record<string, any>;
        if (typeof m.viewerCount === 'number') setViewers(m.viewerCount);
        if (typeof m.hostOnline === 'boolean') setHostOnline(m.hostOnline);
        if (typeof m.chatEnabled === 'boolean') setChatEnabled(m.chatEnabled);
      }),
      on('tracks', (msg: SocketMessage) => {
        const m = msg as Record<string, any>;
        const nextTracks: PublishedTrack[] = Array.isArray(m.tracks) ? m.tracks : [];
        setTracks(nextTracks);
        rtc.setTracks(nextTracks);
      }),
      on('offer', (msg: SocketMessage) => {
        const m = msg as Record<string, any>;
        void rtc.handleOffer({ sdp: m.sdp, streamId: m.streamId });
      }),
      on('ice', (msg: SocketMessage) => {
        const m = msg as Record<string, any>;
        rtc.handleIce({ candidate: m.candidate, streamId: m.streamId });
      }),
      on('stream-remove', (msg: SocketMessage) => {
        const m = msg as Record<string, any>;
        rtc.handleStreamRemoved(String(m.streamId || 'main'));
      }),
      on('stream-state', (msg: SocketMessage) => {
        const m = msg as Record<string, any>;
        if (m.status === 'live') {
          setIsLive(true);
          setStartedAt((prev) => prev ?? Date.now());
          toast('Stream is live!', 'success');
        } else {
          setIsLive(false);
          setHostOnline(false);
          setTracks([]);
          rtc.setTracks([]);
          toast(m.reason === 'host_stopped' ? 'The host ended the broadcast.' : 'The broadcast went offline.', 'info');
        }
      }),
      on('chat', (msg: SocketMessage) => {
        const m = msg as Record<string, any>;
        const message = m.message as ChatMessage | undefined;
        if (!message) return;
        setMessages((prev) => (prev.some((item) => item.id === message.id) ? prev : [...prev, message].slice(-300)));
      }),
      on('chat-deleted', (msg: SocketMessage) => {
        const m = msg as Record<string, any>;
        setMessages((prev) =>
          prev.map((item) => (item.id === m.id ? { ...item, deleted: true, deletedBy: m.by } : item)),
        );
      }),
      on('chat-settings', (msg: SocketMessage) => {
        const m = msg as Record<string, any>;
        setChatEnabled(Boolean(m.enabled));
        toast(m.enabled ? 'Chat has been enabled.' : 'Chat has been disabled by the host.', 'info');
      }),
      on('blocked', (msg: SocketMessage) => {
        const m = msg as Record<string, any>;
        setBlocked(true);
        toast(m.reason || 'You were blocked from chat by a moderator.', 'error');
      }),
      on('unblocked', () => {
        setBlocked(false);
        toast('You can chat again.', 'success');
      }),
      on('error', (msg: SocketMessage) => {
        const m = msg as Record<string, any>;
        toast(String(m.message || 'Room error.'), 'error');
      }),
      onOpen(() => {
        rtc.setSignalingConnected?.(true);
      }),
      onClose((info?: { code?: number; reason?: string }) => {
        rtc.handleSignalingLost();
        if (info?.code === 4401 || info?.code === 4403) {
          toast('Access to this stream is no longer valid.', 'error');
        }
      }),
    ];

    return () => {
      for (const off of offs) off();
      rtc.destroy();
      rtcRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, playback, slug, displayName]);

  /* ---------------- socket connectivity -> engine ---------------- */
  useEffect(() => {
    const rtc = rtcRef.current as (ViewerRtc & { setSignalingConnected?: (v: boolean) => void }) | null;
    if (!rtc) return;
    if (socketState === 'connected') rtc.setSignalingConnected?.(true);
    if (socketState === 'reconnecting' || socketState === 'closed') {
      rtc.setSignalingConnected?.(false);
      if (isLive) rtc.handleSignalingLost();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [socketState]);

  /* ---------------- buffering end reporting ---------------- */
  useEffect(() => {
    const video = document.querySelector('.player-video') as HTMLVideoElement | null;
    if (!video) return undefined;
    const onPlaying = () => report('buffer_end');
    video.addEventListener('playing', onPlaying);
    return () => {
      video.removeEventListener('playing', onPlaying);
      if (bfcacheTimer.current) window.clearTimeout(bfcacheTimer.current);
    };
  }, [phase, report]);

  /* ---------------- chat actions ---------------- */
  const sendChat = useCallback(
    (text: string) => {
      if (!sendRef.current({ type: 'chat', text })) toast('Chat connection is not ready yet.', 'error');
    },
    [],
  );
  const deleteMessage = useCallback((id: string) => {
    sendRef.current({ type: 'moderate', action: 'delete', messageId: id });
  }, []);
  const blockUser = useCallback(
    (target: { targetType: 'client' | 'user'; targetId: string; name: string }) => {
      sendRef.current({ type: 'moderate', action: 'block', ...target });
    },
    [],
  );
  const renameSelf = useCallback((name: string) => {
    setGuestName(name);
    setSelfName(name);
    toast('Chat name updated.', 'success');
  }, []);

  /* ---------------- share ---------------- */
  const shareUrl = useMemo(() => {
    if (!playback) return window.location.href;
    return streamShareUrl(window.location.origin, {
      watchPath: playback.stream.watchPath,
      visibility: playback.stream.visibility,
      // The server only exposes shareKey to authorized hosts; viewers share their own working URL.
      shareKey: search.get('key') || undefined,
    });
  }, [playback, search]);

  const onShare = useCallback(async () => {
    const title = playback?.stream.title || 'LiveX stream';
    const outcome = await shareLink(title, shareUrl);
    if (outcome === 'copied') toast('Stream link copied to clipboard.', 'success');
    if (outcome === 'shared') toast('Stream link shared.', 'success');
    if (outcome === 'failed') toast('Could not share the link — copy it from the address bar.', 'error');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playback, shareUrl]);

  const copyLink = useCallback(async () => {
    const outcome = await shareLink(playback?.stream.title || 'LiveX stream', shareUrl);
    if (outcome === 'copied') toast('Stream link copied to clipboard.', 'success');
    if (outcome === 'failed') toast('Copy failed.', 'error');
  }, [playback, shareUrl]);

  /* ---------------- render ---------------- */
  if (phase === 'loading') {
    return (
      <main className="page-main">
        <div className="container">
          <div className="watch-skeleton">
            <div className="skeleton skeleton-line" style={{ width: '40%', height: 28 }} />
            <div className="skeleton skeleton-block watch-skeleton-video" />
            <div className="skeleton skeleton-line" style={{ width: '70%' }} />
            <div className="skeleton skeleton-line" style={{ width: '30%' }} />
          </div>
        </div>
      </main>
    );
  }

  if (phase === 'error') {
    return (
      <main className="page-main">
        <div className="container">
          <div className="state-box">
            <span className="state-icon error">
              <Icon name="alert" size={30} />
            </span>
            <h1>Stream unavailable</h1>
            <p className="muted">{error || 'This stream could not be found or has been removed.'}</p>
            <div className="cta-actions">
              <Link to="/" className="btn btn-primary">
                Browse live streams
              </Link>
              <button type="button" className="btn btn-outline" onClick={() => window.location.reload()}>
                <Icon name="refresh" size={16} /> Retry
              </button>
            </div>
          </div>
        </div>
      </main>
    );
  }

  if (phase === 'gate') {
    const title = meta?.title || 'Private stream';
    const host = meta?.host || 'Host';
    return (
      <main className="page-main">
        <div className="container">
          <div className="gate-card">
            <span className="gate-icon">
              <Icon name="lock" size={32} />
            </span>
            <h1>Private stream</h1>
            <p className="muted">
              <strong>{title}</strong> by {host} is private. Enter the access key shared by the host, or sign in with
              an invited account.
            </p>
            <form className="gate-form" onSubmit={submitKey}>
              <label className="field">
                <span>Access key</span>
                <input
                  className="input"
                  value={keyInput}
                  onChange={(event) => setKeyInput(event.target.value)}
                  placeholder="e.g. ab12cd34…"
                  autoFocus
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
              {gateError && (
                <div className="form-error">
                  <Icon name="alert" size={15} /> {gateError}
                </div>
              )}
              <button type="submit" className="btn btn-primary btn-block btn-lg" disabled={gateBusy}>
                {gateBusy ? <span className="spinner spinner-sm" /> : <Icon name="lock" size={16} />}
                {gateBusy ? 'Verifying…' : 'Unlock stream'}
              </button>
            </form>
            <div className="gate-divider">
              <span>or</span>
            </div>
            {user ? (
              <p className="muted small">
                Signed in as <strong>{user.displayName}</strong>. Only the host and invited viewers can access this
                stream.
              </p>
            ) : (
              <p className="muted small">
                <Link to="/login" className="text-link">
                  Sign in
                </Link>{' '}
                with an invited account for automatic access. Invited viewers don&apos;t need the key.
              </p>
            )}
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => window.location.reload()}>
              <Icon name="refresh" size={14} /> Already unlocked? Reload
            </button>
          </div>
        </div>
      </main>
    );
  }

  const stream = playback?.stream || null;
  const mediaMode = playback?.media.mode || 'webrtc';
  const hlsUrl = playback?.media.hlsUrl || '';
  const canModerate = Boolean(user && (user.role === 'host' || user.role === 'admin') && stream && playback);

  return (
    <main className="page-main">
      <div className="container watch-page">
        <div className="watch-head">
          <div className="watch-head-main">
            <div className="watch-title-row">
              {stream?.category && <span className="badge badge-soft">{stream.category}</span>}
              {stream?.visibility === 'private' && (
                <span className="badge badge-private">
                  <Icon name="lock" size={12} /> Private
                </span>
              )}
              {isLive ? (
                <span className="badge badge-live">
                  <span className="live-dot" /> Live
                </span>
              ) : (
                <span className="badge badge-offline">Offline</span>
              )}
            </div>
            <h1 className="watch-title">{stream?.title || meta?.title || 'LiveX stream'}</h1>
            <div className="watch-meta">
              <span className="avatar avatar-xs" style={{ background: 'var(--accent)' }}>
                {(stream?.host || meta?.host || 'H').slice(0, 2).toUpperCase()}
              </span>
              <strong>{stream?.host || meta?.host || 'Host'}</strong>
              {isLive && startedAt && <span className="muted">Started {timeAgo(startedAt)}</span>}
              <span className="text-link copy-link" role="button" tabIndex={0} onClick={copyLink}>
                <Icon name="link" size={14} /> Copy stream link
              </span>
              <button type="button" className="btn btn-outline btn-sm" onClick={onShare}>
                <Icon name="share" size={14} /> Share
              </button>
            </div>
          </div>
        </div>

        <div className="watch-grid">
          <div className="watch-main">
            <Player
              stream={stream}
              isLive={isLive}
              hostOnline={hostOnline}
              viewers={viewers}
              media={media}
              rtcState={rtcState}
              socketState={socketState}
              hlsUrl={hlsUrl}
              mediaMode={mediaMode}
              startedAt={startedAt}
              onShare={onShare}
              onEvent={report}
            />

            {mediaMode === 'hls' && isLive && (
              <div className="info-note">
                <Icon name="info" size={16} /> Delivering via HLS adaptive bitrate
                {playback?.capabilities.cdn ? ' through the configured CDN' : ''}. Quality can be selected in the player.
              </div>
            )}

            <div className="watch-stats">
              <div className="stat">
                <span className="stat-label">Viewers now</span>
                <span className="stat-value">{formatNumber(viewers)}</span>
              </div>
              <div className="stat">
                <span className="stat-label">Unique viewers</span>
                <span className="stat-value">{formatCompact(stream?.totalViews ?? 0)}</span>
              </div>
              <div className="stat">
                <span className="stat-label">Peak viewers</span>
                <span className="stat-value">{formatNumber(stream?.peakViewers ?? 0)}</span>
              </div>
              <div className="stat">
                <span className="stat-label">Delivery</span>
                <span className="stat-value">{mediaMode === 'hls' ? 'HLS' : 'WebRTC P2P'}</span>
              </div>
            </div>

            {stream?.description && (
              <div className="watch-about card">
                <h3>About this stream</h3>
                <p>{stream.description}</p>
              </div>
            )}

            {tracks.length > 0 && (
              <div className="watch-tracks">
                {tracks.map((track) => (
                  <span key={track.id} className="badge badge-soft">
                    <Icon name={track.kind === 'video' ? (track.source === 'camera' ? 'camera' : 'screen') : 'mic'} size={12} />
                    {track.label || `${track.source} ${track.kind}`}
                  </span>
                ))}
              </div>
            )}
          </div>

          <aside className="watch-side">
            <Chat
              messages={messages}
              chatEnabled={chatEnabled}
              canModerate={canModerate}
              self={{ clientId: self.clientId || clientId, userId: user?.id || self.userId || null, name: user?.displayName || selfName }}
              selfRole={user?.role || selfRole}
              blocked={blocked}
              connected={socketState === 'connected'}
              isLive={isLive}
              onSend={sendChat}
              onDelete={deleteMessage}
              onBlock={blockUser}
              onRename={renameSelf}
            />
          </aside>
        </div>
      </div>
    </main>
  );
}
