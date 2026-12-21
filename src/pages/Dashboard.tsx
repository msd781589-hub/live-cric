import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { api, copyText, errorMessage, streamShareUrl } from '../lib/api';
import { shareLink } from '../lib/share';
import { toast } from '../lib/toast';
import { useAuth } from '../context/AuthContext';
import { Brand, Icon } from '../components/Icons';
import {
  avatarColor,
  formatBytes,
  formatDuration,
  formatElapsed,
  formatNumber,
  initials,
  timeAgo,
} from '../lib/format';
import type { Capabilities, HostOverview, HostStream } from '../lib/types';

type IconName = Parameters<typeof Icon>[0]['name'];

interface StreamFormState {
  id: string | null;
  title: string;
  description: string;
  category: string;
  visibility: 'public' | 'private';
  chatEnabled: boolean;
  mediaMode: 'webrtc' | 'hls';
  hlsPlaybackUrl: string;
}

const CATEGORIES = [
  'General',
  'Gaming',
  'Technology',
  'Education',
  'Music',
  'Sports',
  'Business',
  'Entertainment',
];

function viewerUrlFor(stream: HostStream): string {
  return streamShareUrl(window.location.origin, {
    watchPath: stream.watchPath,
    visibility: stream.visibility,
    shareKey: stream.shareKey,
  });
}

function StatCard({
  icon,
  label,
  value,
  sub,
}: {
  icon: IconName;
  label: string;
  value: string;
  sub: string;
}) {
  return (
    <div className="stat-card">
      <div className="stat-icon">
        <Icon name={icon} size={18} />
      </div>
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      <div className="stat-sub">{sub}</div>
    </div>
  );
}

function CapRow({
  ok,
  icon,
  label,
  hint,
}: {
  ok: boolean;
  icon: IconName;
  label: string;
  hint: string;
}) {
  return (
    <div className="cap-row">
      <span className="cap-label">
        <Icon name={icon} size={16} /> {label}
      </span>
      <span className={`badge ${ok ? 'badge-soft' : 'badge-offline'}`}>
        {ok ? 'Configured' : 'Not configured'}
      </span>
      <span className="cap-hint">{hint}</span>
    </div>
  );
}

export function Dashboard() {
  const { user, loading: authLoading, refresh, logout } = useAuth();
  const navigate = useNavigate();

  const [overview, setOverview] = useState<HostOverview | null>(null);
  const [streams, setStreams] = useState<HostStream[]>([]);
  const [caps, setCaps] = useState<Capabilities | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [becoming, setBecoming] = useState(false);
  const [form, setForm] = useState<StreamFormState | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');

  const isHost = Boolean(user && (user.role === 'host' || user.role === 'admin'));

  const load = useCallback(async () => {
    if (!isHost) {
      setLoading(false);
      return;
    }
    try {
      const [ov, list] = await Promise.all([
        api<HostOverview>('/api/host/overview'),
        api<{ streams: HostStream[]; capabilities: Capabilities; maxP2PViewers: number }>(
          '/api/host/streams',
        ),
      ]);
      setOverview(ov);
      setStreams(list.streams || []);
      setCaps(list.capabilities || ov.capabilities);
      setLoadError('');
    } catch (error) {
      setLoadError(errorMessage(error));
    } finally {
      setLoading(false);
    }
  }, [isHost]);

  useEffect(() => {
    if (!authLoading) void load();
  }, [authLoading, load]);

  useEffect(() => {
    if (!isHost) return undefined;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, 7000);
    return () => window.clearInterval(timer);
  }, [isHost, load]);

  const handleLogout = async () => {
    await logout();
    navigate('/');
  };

  const becomeHost = async () => {
    setBecoming(true);
    try {
      await api('/api/auth/become-host', { method: 'POST' });
      const next = await refresh();
      if (next && (next.role === 'host' || next.role === 'admin')) {
        toast('Host access enabled. Create your first stream!', 'success');
      } else {
        toast('Could not enable host access. Please try again.', 'error');
      }
    } catch (error) {
      toast(errorMessage(error), 'error');
    } finally {
      setBecoming(false);
    }
  };

  const openCreate = () => {
    setFormError('');
    setForm({
      id: null,
      title: '',
      description: '',
      category: 'General',
      visibility: 'public',
      chatEnabled: true,
      mediaMode: 'webrtc',
      hlsPlaybackUrl: '',
    });
  };

  const openEdit = (stream: HostStream) => {
    setFormError('');
    setForm({
      id: stream.id,
      title: stream.title,
      description: stream.description || '',
      category: stream.category || 'General',
      visibility: stream.visibility,
      chatEnabled: stream.chatEnabled,
      mediaMode: stream.mediaMode,
      hlsPlaybackUrl: stream.hlsPlaybackUrl || '',
    });
  };

  const closeForm = () => {
    if (!saving) setForm(null);
  };

  const patchForm = (patch: Partial<StreamFormState>) =>
    setForm((prev) => (prev ? { ...prev, ...patch } : prev));

  const submitForm = async (event: FormEvent) => {
    event.preventDefault();
    if (!form) return;
    const title = form.title.trim();
    if (title.length < 3) {
      setFormError('Title must be at least 3 characters.');
      return;
    }
    if (form.mediaMode === 'hls' && !form.hlsPlaybackUrl.trim()) {
      setFormError(
        'HLS streams need a playback URL (or configure HLS_PLAYBACK_BASE_URL on the server).',
      );
      return;
    }
    setSaving(true);
    setFormError('');
    const payload = {
      title,
      description: form.description.trim(),
      category: form.category.trim() || 'General',
      visibility: form.visibility,
      chatEnabled: form.chatEnabled,
      mediaMode: form.mediaMode,
      hlsPlaybackUrl: form.hlsPlaybackUrl.trim(),
    };
    try {
      if (form.id) {
        await api(`/api/host/streams/${form.id}`, { method: 'PATCH', body: payload });
      } else {
        await api('/api/host/streams', { method: 'POST', body: payload });
      }
      toast(
        form.id ? 'Stream updated.' : 'Stream created — open the studio to go live.',
        'success',
      );
      setForm(null);
      await load();
    } catch (error) {
      setFormError(errorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  const stopStream = async (stream: HostStream) => {
    setBusyId(stream.id);
    try {
      await api(`/api/host/streams/${stream.id}/stop`, { method: 'POST' });
      toast('Broadcast stopped.', 'success');
      await load();
    } catch (error) {
      toast(errorMessage(error), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const deleteStream = async (stream: HostStream) => {
    if (
      !window.confirm(`Delete “${stream.title}”? This permanently removes the stream and its analytics.`)
    ) {
      return;
    }
    setBusyId(stream.id);
    try {
      await api(`/api/host/streams/${stream.id}`, { method: 'DELETE' });
      toast('Stream deleted.', 'success');
      await load();
    } catch (error) {
      toast(errorMessage(error), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const copyStreamLink = async (stream: HostStream) => {
    const ok = await copyText(viewerUrlFor(stream));
    toast(
      ok ? 'Stream link copied to clipboard.' : 'Could not copy the link — copy it from the address bar.',
      ok ? 'success' : 'error',
    );
  };

  const shareStreamLink = async (stream: HostStream) => {
    await shareLink(stream.title, viewerUrlFor(stream));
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
    return <Navigate to="/login?next=%2Fdashboard" replace />;
  }

  return (
    <div className="dash-shell">
      <header className="dash-top">
        <Brand to="/" />
        <span className="dash-tag">Host dashboard</span>
        <div className="dash-top-actions">
          <Link className="btn btn-ghost btn-sm" to="/">
            <Icon name="globe" size={15} /> Public site
          </Link>
          {user.role === 'admin' && (
            <Link className="btn btn-ghost btn-sm" to="/admin">
              <Icon name="shield" size={15} /> Admin console
            </Link>
          )}
          <div className="user-chip">
            <span className="avatar" style={{ background: avatarColor(user.id) }}>
              {initials(user.displayName)}
            </span>
            <span className="user-chip-text">
              <strong>{user.displayName}</strong>
              <small>{user.role}</small>
            </span>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void handleLogout()}>
            <Icon name="logout" size={15} /> Sign out
          </button>
        </div>
      </header>

      <main className="dash-main">
        <div className="dash-head">
          <div>
            <h1>Host dashboard</h1>
            <p className="muted">Create streams, go live from the studio and track analytics.</p>
          </div>
          {isHost && (
            <div className="row">
              <button type="button" className="btn btn-ghost" onClick={() => void load()}>
                <Icon name="refresh" size={15} /> Refresh
              </button>
              <button type="button" className="btn btn-primary" onClick={openCreate}>
                <Icon name="plus" size={16} /> New stream
              </button>
            </div>
          )}
        </div>

        {!isHost ? (
          <section className="panel gate">
            <div className="gate-icon">
              <Icon name="broadcast" size={26} />
            </div>
            <h2>Become a host to start broadcasting</h2>
            <p className="muted">
              Your account is registered as a viewer. Enable host access to create streams, share your
              screen, camera and microphone, and manage broadcasts.
            </p>
            <button
              type="button"
              className="btn btn-primary btn-lg"
              disabled={becoming}
              onClick={() => void becomeHost()}
            >
              {becoming ? 'Enabling host access…' : 'Enable host access'}
            </button>
          </section>
        ) : loading ? (
          <div className="loading-block">
            <span className="spinner" /> Loading your dashboard…
          </div>
        ) : (
          <>
            {loadError && (
              <div className="banner banner-error" role="alert">
                <Icon name="alert" size={16} />
                <span>{loadError}</span>
                <button type="button" className="btn btn-outline btn-sm" onClick={() => void load()}>
                  Retry
                </button>
              </div>
            )}

            {overview && (
              <div className="stat-grid">
                <StatCard
                  icon="broadcast"
                  label="Live streams"
                  value={formatNumber(overview.totals.liveStreams)}
                  sub={`${overview.totals.streams} total stream${overview.totals.streams === 1 ? '' : 's'}`}
                />
                <StatCard
                  icon="eye"
                  label="Current viewers"
                  value={formatNumber(overview.totals.viewers)}
                  sub="across live streams"
                />
                <StatCard
                  icon="users"
                  label="Peak viewers"
                  value={formatNumber(overview.totals.peakViewers)}
                  sub={`${formatNumber(overview.totals.uniqueViewers)} unique viewers`}
                />
                <StatCard
                  icon="clock"
                  label="Avg. watch time"
                  value={formatDuration(overview.totals.avgWatchSeconds)}
                  sub={`${formatNumber(overview.totals.sessions)} sessions`}
                />
                <StatCard
                  icon="activity"
                  label="Watch time"
                  value={formatDuration(overview.totals.watchSeconds)}
                  sub="all broadcasts"
                />
                <StatCard
                  icon="server"
                  label="Egress"
                  value={formatBytes(overview.totals.egressBytes)}
                  sub="estimated delivered video"
                />
                <StatCard
                  icon="gauge"
                  label="Buffering events"
                  value={formatNumber(overview.totals.bufferingEvents)}
                  sub={`${formatNumber(overview.totals.reconnects)} reconnections`}
                />
                <StatCard
                  icon="alert"
                  label="Playback errors"
                  value={formatNumber(overview.totals.playbackErrors)}
                  sub="reported by players"
                />
              </div>
            )}

            <section className="panel">
              <div className="panel-head">
                <h3>Your streams</h3>
                <span className="badge badge-soft">{streams.length}</span>
              </div>
              {streams.length === 0 ? (
                <div className="empty">
                  <Icon name="broadcast" size={26} />
                  <h4>No streams yet</h4>
                  <p className="muted">
                    Create your first stream to get a unique viewer URL and open the live studio.
                  </p>
                  <button type="button" className="btn btn-primary" onClick={openCreate}>
                    <Icon name="plus" size={16} /> Create stream
                  </button>
                </div>
              ) : (
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Stream</th>
                        <th>Status</th>
                        <th>Access</th>
                        <th>Viewers</th>
                        <th>Peak</th>
                        <th>Created</th>
                        <th className="right">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {streams.map((stream) => (
                        <tr key={stream.id}>
                          <td>
                            <div className="cell-title">{stream.title}</div>
                            <div className="cell-sub">
                              {stream.category || 'General'} · {stream.watchPath} ·{' '}
                              {stream.mediaMode === 'hls' ? 'HLS' : 'WebRTC P2P'}
                            </div>
                          </td>
                          <td>
                            {stream.status === 'live' ? (
                              <span className="badge badge-live">
                                <span className="dot" />
                                LIVE · {formatElapsed(stream.startedAt, null)}
                              </span>
                            ) : (
                              <span className="badge badge-offline">Offline</span>
                            )}
                          </td>
                          <td>
                            {stream.visibility === 'private' ? (
                              <span className="badge badge-private">
                                <Icon name="lock" size={12} /> Private
                              </span>
                            ) : (
                              <span className="badge badge-soft">
                                <Icon name="globe" size={12} /> Public
                              </span>
                            )}
                          </td>
                          <td>{formatNumber(stream.viewers)}</td>
                          <td>
                            {formatNumber(
                              Math.max(stream.peakViewers, stream.analytics?.current?.peakViewers || 0),
                            )}
                          </td>
                          <td className="muted nowrap">{timeAgo(stream.createdAt)}</td>
                          <td>
                            <div className="row actions">
                              <Link
                                className="btn btn-primary btn-sm"
                                to={`/dashboard/streams/${stream.id}`}
                              >
                                <Icon name="broadcast" size={14} />{' '}
                                {stream.status === 'live' ? 'Rejoin studio' : 'Open studio'}
                              </Link>
                              {stream.status === 'live' && (
                                <button
                                  type="button"
                                  className="btn btn-outline btn-sm"
                                  disabled={busyId === stream.id}
                                  onClick={() => void stopStream(stream)}
                                >
                                  <Icon name="stop" size={14} /> Stop
                                </button>
                              )}
                              <button
                                type="button"
                                className="icon-btn"
                                title="Copy viewer link"
                                aria-label="Copy viewer link"
                                onClick={() => void copyStreamLink(stream)}
                              >
                                <Icon name="copy" size={15} />
                              </button>
                              <button
                                type="button"
                                className="icon-btn"
                                title="Share viewer link"
                                aria-label="Share viewer link"
                                onClick={() => void shareStreamLink(stream)}
                              >
                                <Icon name="share" size={15} />
                              </button>
                              <button
                                type="button"
                                className="icon-btn"
                                title="Edit stream"
                                aria-label="Edit stream"
                                onClick={() => openEdit(stream)}
                              >
                                <Icon name="edit" size={15} />
                              </button>
                              <button
                                type="button"
                                className="icon-btn danger"
                                title="Delete stream"
                                aria-label="Delete stream"
                                disabled={busyId === stream.id}
                                onClick={() => void deleteStream(stream)}
                              >
                                <Icon name="trash" size={15} />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {caps && (
              <section className="panel">
                <div className="panel-head">
                  <h3>Streaming infrastructure</h3>
                  <span className="badge badge-soft">Scalable architecture</span>
                </div>
                <div className="cap-list">
                  <CapRow
                    ok={caps.webrtcMesh}
                    icon="broadcast"
                    label="WebRTC peer-to-peer delivery"
                    hint="Low-latency screen, camera and mic streaming to a mesh of viewers. Works out of the box."
                  />
                  <CapRow
                    ok={caps.turn}
                    icon="server"
                    label="TURN relay (NAT traversal)"
                    hint="Set TURN_URLS, TURN_USERNAME and TURN_SECRET to relay viewers behind restrictive firewalls."
                  />
                  <CapRow
                    ok={caps.sfu}
                    icon="cpu"
                    label="SFU fan-out for large audiences"
                    hint="Set SFU_WS_URL and SFU_API_KEY to offload large broadcasts from the peer-to-peer mesh."
                  />
                  <CapRow
                    ok={caps.hlsDelivery}
                    icon="film"
                    label="HLS / LL-HLS delivery"
                    hint="Set HLS_PLAYBACK_BASE_URL so HLS-mode streams play with adaptive bitrate."
                  />
                  <CapRow
                    ok={caps.cdn}
                    icon="globe"
                    label="CDN distribution"
                    hint="Set CDN_PUBLIC_BASE_URL to serve HLS playlists and segments from CDN edge nodes."
                  />
                  <CapRow
                    ok={caps.rtmpIngest}
                    icon="link"
                    label="RTMP ingest"
                    hint="Set RTMP_INGEST_URL to accept external encoders such as OBS or hardware encoders."
                  />
                  <CapRow
                    ok={caps.whipIngest}
                    icon="activity"
                    label="WHIP ingest"
                    hint="Set WHIP_INGEST_URL to ingest WebRTC streams from standard encoders."
                  />
                  <CapRow
                    ok={caps.monitoring}
                    icon="gauge"
                    label="External monitoring"
                    hint="Set MONITORING_ENDPOINT and MONITORING_TOKEN to forward health and room metrics."
                  />
                </div>
                <p className="muted small">
                  The built-in WebRTC mesh is tuned for small and medium audiences. The external services
                  above are optional adapters for scaling toward large concurrent audiences — configure
                  their credentials in Settings → Environment variables. See the project README for the
                  full scaling plan.
                </p>
              </section>
            )}
          </>
        )}
      </main>

      {form && (
        <div className="modal-backdrop" onClick={closeForm}>
          <div
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-label={form.id ? 'Edit stream' : 'Create stream'}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-head">
              <h3>{form.id ? 'Edit stream' : 'Create a new stream'}</h3>
              <button type="button" className="icon-btn" aria-label="Close" onClick={closeForm}>
                <Icon name="close" size={16} />
              </button>
            </div>
            <form onSubmit={(event) => void submitForm(event)}>
              <div className="field">
                <label htmlFor="stream-title">Title</label>
                <input
                  id="stream-title"
                  className="input"
                  maxLength={120}
                  value={form.title}
                  onChange={(event) => patchForm({ title: event.target.value })}
                  placeholder="e.g. Live coding: building a streaming platform"
                  autoFocus
                />
              </div>
              <div className="field">
                <label htmlFor="stream-desc">Description</label>
                <textarea
                  id="stream-desc"
                  className="textarea"
                  rows={3}
                  maxLength={2000}
                  value={form.description}
                  onChange={(event) => patchForm({ description: event.target.value })}
                  placeholder="Tell viewers what this stream is about."
                />
              </div>
              <div className="form-grid">
                <div className="field">
                  <label htmlFor="stream-category">Category</label>
                  <select
                    id="stream-category"
                    className="select"
                    value={form.category}
                    onChange={(event) => patchForm({ category: event.target.value })}
                  >
                    {CATEGORIES.map((category) => (
                      <option key={category} value={category}>
                        {category}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="stream-visibility">Visibility</label>
                  <select
                    id="stream-visibility"
                    className="select"
                    value={form.visibility}
                    onChange={(event) =>
                      patchForm({ visibility: event.target.value as 'public' | 'private' })
                    }
                  >
                    <option value="public">Public — anyone with the link</option>
                    <option value="private">Private — authorised viewers only</option>
                  </select>
                </div>
              </div>
              <div className="form-grid">
                <div className="field">
                  <label htmlFor="stream-mode">Delivery mode</label>
                  <select
                    id="stream-mode"
                    className="select"
                    value={form.mediaMode}
                    onChange={(event) =>
                      patchForm({ mediaMode: event.target.value as 'webrtc' | 'hls' })
                    }
                  >
                    <option value="webrtc">WebRTC — low latency (built-in)</option>
                    <option value="hls">HLS — adaptive bitrate via CDN</option>
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="stream-chat">Live chat</label>
                  <select
                    id="stream-chat"
                    className="select"
                    value={form.chatEnabled ? 'on' : 'off'}
                    onChange={(event) => patchForm({ chatEnabled: event.target.value === 'on' })}
                  >
                    <option value="on">Enabled</option>
                    <option value="off">Disabled</option>
                  </select>
                </div>
              </div>
              {form.mediaMode === 'hls' && (
                <div className="field">
                  <label htmlFor="stream-hls">HLS playback URL</label>
                  <input
                    id="stream-hls"
                    className="input"
                    value={form.hlsPlaybackUrl}
                    onChange={(event) => patchForm({ hlsPlaybackUrl: event.target.value })}
                    placeholder="https://cdn.example.com/live/stream.m3u8"
                  />
                  <span className="hint">
                    Publish with your external encoder/ingest service and paste the playback URL here.
                    Leave empty to use the server's HLS_PLAYBACK_BASE_URL.
                  </span>
                </div>
              )}
              {form.visibility === 'private' && (
                <div className="banner banner-info">
                  <Icon name="lock" size={15} />
                  <span>
                    A private stream gets a secret share key and a per-stream access list. You can
                    manage the allowlist and rotate the key inside the studio.
                  </span>
                </div>
              )}
              {formError && (
                <div className="banner banner-error" role="alert">
                  <Icon name="alert" size={15} />
                  <span>{formError}</span>
                </div>
              )}
              <div className="modal-actions">
                <button type="button" className="btn btn-ghost" onClick={closeForm} disabled={saving}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={saving}>
                  {saving ? 'Saving…' : form.id ? 'Save changes' : 'Create stream'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
