import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';
import { toast } from '../lib/toast';
import { useAuth } from '../context/AuthContext';
import { Brand, Icon } from '../components/Icons';
import {
  avatarColor,
  formatBitrate,
  formatBytes,
  formatDuration,
  formatElapsed,
  formatNumber,
  initials,
  timeAgo,
} from '../lib/format';
import type {
  AdminOverview,
  AdminStream,
  Capabilities,
  EnvReferenceItem,
  HealthReport,
  SystemSnapshot,
} from '../lib/types';

type IconName = Parameters<typeof Icon>[0]['name'];
type AdminTab = 'overview' | 'users' | 'streams' | 'health';

interface AdminUserRow {
  id: string;
  email: string;
  displayName: string;
  role: string;
  status: string;
  createdAt: number;
  lastLoginAt?: number | null;
  streamCount: number;
  liveStreamCount: number;
}

interface HealthPack {
  health: HealthReport;
  system: SystemSnapshot;
  capabilities: Capabilities;
  env: EnvReferenceItem[];
}

interface HealthComponentRow {
  name: string;
  status: string;
  detail?: string;
}

const TABS: { id: AdminTab; label: string; icon: IconName }[] = [
  { id: 'overview', label: 'Overview', icon: 'dashboard' },
  { id: 'users', label: 'Users & hosts', icon: 'users' },
  { id: 'streams', label: 'Streams', icon: 'broadcast' },
  { id: 'health', label: 'Health & infrastructure', icon: 'server' },
];

const CAP_ROWS: { key: keyof Capabilities; label: string; setup: string }[] = [
  { key: 'webrtcMesh', label: 'WebRTC peer-to-peer delivery', setup: 'Built in — no configuration needed' },
  { key: 'turn', label: 'TURN relay', setup: 'TURN_URLS · TURN_USERNAME · TURN_SECRET' },
  { key: 'sfu', label: 'SFU fan-out', setup: 'SFU_WS_URL · SFU_API_KEY' },
  { key: 'hlsDelivery', label: 'HLS / LL-HLS delivery', setup: 'HLS_PLAYBACK_BASE_URL' },
  { key: 'cdn', label: 'CDN distribution', setup: 'CDN_PUBLIC_BASE_URL' },
  { key: 'rtmpIngest', label: 'RTMP ingest', setup: 'RTMP_INGEST_URL' },
  { key: 'whipIngest', label: 'WHIP ingest', setup: 'WHIP_INGEST_URL' },
  { key: 'monitoring', label: 'External monitoring', setup: 'MONITORING_ENDPOINT · MONITORING_TOKEN' },
];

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

function statusClass(status: string | undefined): string {
  const value = String(status || '').toLowerCase();
  if (['ok', 'healthy', 'up', 'active', 'configured', 'online'].includes(value)) return 'badge-soft';
  if (['degraded', 'warning', 'partial', 'offline'].includes(value)) return 'badge-private';
  if (['down', 'error', 'critical', 'suspended', 'unavailable'].includes(value)) return 'badge-live';
  return 'badge-offline';
}

export function Admin() {
  const { user, loading: authLoading, logout } = useAuth();
  const navigate = useNavigate();
  const isAdmin = Boolean(user && user.role === 'admin');

  const [tab, setTab] = useState<AdminTab>('overview');
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [healthPack, setHealthPack] = useState<HealthPack | null>(null);
  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [streams, setStreams] = useState<AdminStream[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [userQuery, setUserQuery] = useState('');
  const [appliedUserQuery, setAppliedUserQuery] = useState('');
  const [streamQuery, setStreamQuery] = useState('');
  const [appliedStreamQuery, setAppliedStreamQuery] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadOverview = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const data = await api<AdminOverview>('/api/admin/overview');
      setOverview(data);
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  const loadHealth = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api<HealthPack>('/api/admin/health');
      setHealthPack(data);
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  const loadUsers = useCallback(async (query: string) => {
    setLoading(true);
    try {
      const suffix = query ? `?q=${encodeURIComponent(query)}` : '';
      const data = await api<{ users: AdminUserRow[] }>(`/api/admin/users${suffix}`);
      setUsers(data.users || []);
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  const loadStreams = useCallback(async (query: string) => {
    setLoading(true);
    try {
      const suffix = query ? `?q=${encodeURIComponent(query)}` : '';
      const data = await api<{ streams: AdminStream[] }>(`/api/admin/streams${suffix}`);
      setStreams(data.streams || []);
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (authLoading || !isAdmin) return undefined;
    if (tab === 'overview') {
      void loadOverview();
      const timer = window.setInterval(() => {
        if (document.visibilityState === 'visible') void loadOverview(true);
      }, 8000);
      return () => window.clearInterval(timer);
    }
    if (tab === 'users') {
      void loadUsers(appliedUserQuery);
      return undefined;
    }
    if (tab === 'streams') {
      void loadStreams(appliedStreamQuery);
      return undefined;
    }
    void loadHealth();
    return undefined;
  }, [
    authLoading,
    isAdmin,
    tab,
    appliedUserQuery,
    appliedStreamQuery,
    loadOverview,
    loadUsers,
    loadStreams,
    loadHealth,
  ]);

  const refreshActiveTab = () => {
    if (tab === 'overview') void loadOverview();
    else if (tab === 'users') void loadUsers(appliedUserQuery);
    else if (tab === 'streams') void loadStreams(appliedStreamQuery);
    else void loadHealth();
  };

  const submitUserSearch = (event: FormEvent) => {
    event.preventDefault();
    setAppliedUserQuery(userQuery.trim());
  };

  const submitStreamSearch = (event: FormEvent) => {
    event.preventDefault();
    setAppliedStreamQuery(streamQuery.trim());
  };

  const patchUser = async (row: AdminUserRow, patch: { status?: string; role?: string }) => {
    setBusyId(row.id);
    try {
      await api(`/api/admin/users/${row.id}`, { method: 'PATCH', body: patch });
      toast('User updated.', 'success');
      await loadUsers(appliedUserQuery);
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const deleteUser = async (row: AdminUserRow) => {
    if (!window.confirm(`Permanently delete the account “${row.email}” and all of its streams?`)) return;
    setBusyId(row.id);
    try {
      await api(`/api/admin/users/${row.id}`, { method: 'DELETE' });
      toast('Account removed.', 'success');
      await loadUsers(appliedUserQuery);
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const stopAdminStream = async (stream: AdminStream) => {
    setBusyId(stream.id);
    try {
      await api(`/api/admin/streams/${stream.id}/stop`, { method: 'POST' });
      toast('Broadcast stopped by administrator.', 'success');
      await loadStreams(appliedStreamQuery);
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const deleteAdminStream = async (stream: AdminStream) => {
    if (!window.confirm(`Permanently delete the stream “${stream.title}”?`)) return;
    setBusyId(stream.id);
    try {
      await api(`/api/admin/streams/${stream.id}`, { method: 'DELETE' });
      toast('Stream removed.', 'success');
      await loadStreams(appliedStreamQuery);
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleLogout = async () => {
    await logout();
    navigate('/');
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
    return <Navigate to="/login?next=%2Fadmin" replace />;
  }

  const shell = (content: React.ReactNode) => (
    <div className="dash-shell">
      <header className="dash-top">
        <Brand to="/" />
        <span className="dash-tag dash-tag-admin">
          <Icon name="shield" size={13} /> Admin console
        </span>
        <div className="dash-top-actions">
          <Link className="btn btn-ghost btn-sm" to="/dashboard">
            <Icon name="dashboard" size={15} /> Host dashboard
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
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void handleLogout()}>
            <Icon name="logout" size={15} /> Sign out
          </button>
        </div>
      </header>
      <main className="dash-main">{content}</main>
    </div>
  );

  if (!isAdmin) {
    return shell(
      <section className="panel gate">
        <div className="gate-icon">
          <Icon name="lock" size={26} />
        </div>
        <h2>Administrator access required</h2>
        <p className="muted">
          This console is restricted to platform administrators. Your account does not have
          administrator permissions.
        </p>
        <div className="row">
          <Link className="btn btn-primary" to="/">
            <Icon name="globe" size={15} /> Back to LiveX
          </Link>
          <Link className="btn btn-ghost" to="/dashboard">
            <Icon name="dashboard" size={15} /> Host dashboard
          </Link>
        </div>
      </section>,
    );
  }

  const overviewContent = () => (
    <>
      {!overview && loading && (
        <div className="loading-block">
          <span className="spinner" /> Loading platform overview…
        </div>
      )}
      {overview && (
        <>
          <div className="stat-grid">
            <StatCard
              icon="users"
              label="Registered users"
              value={formatNumber(overview.users.total)}
              sub={`${formatNumber(overview.users.hosts)} hosts · ${formatNumber(overview.users.viewers)} viewers · ${formatNumber(overview.users.admins)} admins`}
            />
            <StatCard
              icon="broadcast"
              label="Active streams"
              value={formatNumber(overview.streams.live)}
              sub={`${formatNumber(overview.streams.publicLive)} public · ${formatNumber(overview.streams.privateLive)} private · ${formatNumber(overview.streams.total)} total`}
            />
            <StatCard
              icon="eye"
              label="Concurrent viewers"
              value={formatNumber(overview.live.concurrentViewers)}
              sub={`peak ${formatNumber(overview.live.peakConcurrentViewers)} · ${formatNumber(overview.live.activeRooms)} active room${overview.live.activeRooms === 1 ? '' : 's'}`}
            />
            <StatCard
              icon="server"
              label="Bandwidth usage"
              value={formatBytes(overview.bandwidth.totalBytes)}
              sub={`${formatBitrate(overview.bandwidth.liveKbps)} live egress`}
            />
            <StatCard
              icon="clock"
              label="Watch time"
              value={formatDuration(overview.analytics.watchSeconds)}
              sub={`avg ${formatDuration(overview.analytics.avgWatchSeconds)} · ${formatNumber(overview.analytics.sessions)} sessions`}
            />
            <StatCard
              icon="gauge"
              label="Buffering / reconnects"
              value={`${formatNumber(overview.analytics.bufferingEvents)} / ${formatNumber(overview.analytics.reconnects)}`}
              sub={`${formatNumber(overview.analytics.playbackErrors)} playback errors`}
            />
            <StatCard
              icon="ban"
              label="Suspended accounts"
              value={formatNumber(overview.users.suspended)}
              sub={`${formatNumber(overview.users.activeLast24h)} active in last 24h`}
            />
            <StatCard
              icon="activity"
              label="Broadcasts delivered"
              value={formatNumber(overview.analytics.broadcasts)}
              sub="total broadcast sessions started"
            />
          </div>

          <div className="admin-cols">
            <section className="panel">
              <div className="panel-head">
                <h3>Streaming infrastructure health</h3>
                <span className={`badge ${statusClass(overview.health.status)}`}>
                  {overview.health.status || 'unknown'}
                </span>
              </div>
              <p className="muted small">
                {overview.health.configured} of {overview.health.total} capability groups configured.
              </p>
              <div className="cap-list">
                {(overview.health.components as unknown as HealthComponentRow[]).map((component) => (
                  <div className="cap-row" key={component.name}>
                    <span className="cap-label">
                      <Icon name="check" size={15} /> {component.name}
                    </span>
                    <span className={`badge ${statusClass(component.status)}`}>{component.status}</span>
                    <span className="cap-hint">{component.detail || ''}</span>
                  </div>
                ))}
              </div>
            </section>

            <section className="panel">
              <div className="panel-head">
                <h3>Server resources</h3>
                <span className="badge badge-soft">Live snapshot</span>
              </div>
              <div className="metric-list">
                <MetricRow label="CPU load" value={`${overview.system.cpuLoadPercent.toFixed(1)}% · ${overview.system.cpuCores} cores`} />
                <MetricRow label="Load average" value={overview.system.loadAverage.map((n) => n.toFixed(2)).join(' · ')} />
                <MetricRow label="Memory" value={`${formatBytes((overview.system.totalMemoryMb - overview.system.freeMemoryMb) * 1024 * 1024)} / ${formatBytes(overview.system.totalMemoryMb * 1024 * 1024)}`} />
                <MetricRow label="Process memory" value={`${overview.system.processMemoryMb.toFixed(1)} MB`} />
                <MetricRow label="Heap used" value={`${overview.system.heapUsedMb.toFixed(1)} MB`} />
                <MetricRow label="Server uptime" value={formatDuration(overview.system.uptimeSeconds)} />
                <MetricRow label="Runtime" value={`Node ${overview.system.nodeVersion} · ${overview.system.platform}`} />
                <MetricRow label="Bandwidth sample" value={`${formatBytes(overview.bandwidth.totalBytes)} total · ${formatBitrate(overview.bandwidth.liveKbps)} live`} />
              </div>
            </section>
          </div>

          <section className="panel">
            <div className="panel-head">
              <h3>Active broadcasts</h3>
              <span className="badge badge-soft">{overview.live.rooms.length}</span>
            </div>
            {overview.live.rooms.length === 0 ? (
              <div className="empty">
                <Icon name="broadcast" size={24} />
                <h4>No active broadcasts</h4>
                <p className="muted">Broadcasts appear here as soon as a host goes live.</p>
              </div>
            ) : (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Stream</th>
                      <th>Viewers</th>
                      <th>Host online</th>
                      <th>Egress</th>
                      <th>Delivery</th>
                      <th>Live since</th>
                      <th className="right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {overview.live.rooms.map((room) => (
                      <tr key={room.streamId}>
                        <td>
                          <div className="cell-title">/{room.slug}</div>
                        </td>
                        <td>{formatNumber(room.viewers)}</td>
                        <td>
                          {room.hostOnline ? (
                            <span className="badge badge-soft">Online</span>
                          ) : (
                            <span className="badge badge-offline">Disconnected</span>
                          )}
                        </td>
                        <td>{formatBitrate(room.egressKbps)}</td>
                        <td>{room.mediaMode === 'hls' ? 'HLS' : 'WebRTC'}</td>
                        <td className="muted nowrap">{formatElapsed(room.createdAt, null)}</td>
                        <td>
                          <div className="row actions">
                            <Link className="btn btn-ghost btn-sm" to={`/watch/${room.slug}`} target="_blank" rel="noreferrer">
                              <Icon name="eye" size={14} /> View
                            </Link>
                            <button
                              type="button"
                              className="btn btn-outline btn-sm"
                              disabled={busyId === room.streamId}
                              onClick={() => {
                                const target = overview.topStreams.find((item) => item.id === room.streamId);
                                if (target) {
                                  void stopAdminStream({
                                    ...(target as unknown as AdminStream),
                                    id: room.streamId,
                                  });
                                } else {
                                  void (async () => {
                                    setBusyId(room.streamId);
                                    try {
                                      await api(`/api/admin/streams/${room.streamId}/stop`, { method: 'POST' });
                                      toast('Broadcast stopped by administrator.', 'success');
                                      await loadOverview();
                                    } catch (err) {
                                      toast(errorMessage(err), 'error');
                                    } finally {
                                      setBusyId(null);
                                    }
                                  })();
                                }
                              }}
                            >
                              <Icon name="stop" size={14} /> Stop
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

          <section className="panel">
            <div className="panel-head">
              <h3>Top streams</h3>
              <span className="badge badge-soft">{overview.topStreams.length}</span>
            </div>
            {overview.topStreams.length === 0 ? (
              <div className="empty">
                <Icon name="film" size={24} />
                <h4>No stream activity yet</h4>
                <p className="muted">Streams with viewers or live broadcasts are ranked here.</p>
              </div>
            ) : (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Stream</th>
                      <th>Host</th>
                      <th>Status</th>
                      <th>Viewers</th>
                      <th>Peak</th>
                      <th>Access</th>
                      <th className="right">Link</th>
                    </tr>
                  </thead>
                  <tbody>
                    {overview.topStreams.map((stream) => (
                      <tr key={stream.id}>
                        <td>
                          <div className="cell-title">{stream.title}</div>
                          <div className="cell-sub">{stream.watchPath}</div>
                        </td>
                        <td>{stream.ownerEmail}</td>
                        <td>
                          {stream.isLive ? (
                            <span className="badge badge-live">
                              <span className="dot" /> LIVE
                            </span>
                          ) : (
                            <span className="badge badge-offline">Offline</span>
                          )}
                        </td>
                        <td>{formatNumber(stream.viewers)}</td>
                        <td>{formatNumber(stream.peakViewers)}</td>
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
                        <td>
                          <Link className="btn btn-ghost btn-sm" to={stream.watchPath} target="_blank" rel="noreferrer">
                            <Icon name="eye" size={14} /> Open
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </>
  );

  const usersContent = () => (
    <section className="panel">
      <div className="panel-head">
        <h3>Registered users & hosts</h3>
        <form className="search-inline" onSubmit={submitUserSearch}>
          <input
            className="input input-sm"
            placeholder="Search name or e-mail…"
            value={userQuery}
            onChange={(event) => setUserQuery(event.target.value)}
            aria-label="Search users"
          />
          <button type="submit" className="btn btn-outline btn-sm">
            <Icon name="search" size={14} /> Search
          </button>
        </form>
      </div>
      {!loading && users.length === 0 ? (
        <div className="empty">
          <Icon name="users" size={24} />
          <h4>No users found</h4>
          <p className="muted">
            {appliedUserQuery ? 'No accounts match your search.' : 'Registered accounts appear here.'}
          </p>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>User</th>
                <th>Role</th>
                <th>Status</th>
                <th>Streams</th>
                <th>Last login</th>
                <th className="right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {users.map((row) => {
                const isSelf = row.id === user.id;
                const suspended = row.status === 'suspended';
                return (
                  <tr key={row.id}>
                    <td>
                      <div className="row">
                        <span className="avatar" style={{ background: avatarColor(row.id) }}>
                          {initials(row.displayName)}
                        </span>
                        <span>
                          <div className="cell-title">
                            {row.displayName} {isSelf && <span className="badge badge-soft">You</span>}
                          </div>
                          <div className="cell-sub">{row.email}</div>
                        </span>
                      </div>
                    </td>
                    <td>
                      <select
                        className="select select-sm"
                        value={row.role}
                        disabled={isSelf || busyId === row.id}
                        onChange={(event) => void patchUser(row, { role: event.target.value })}
                        aria-label={`Role for ${row.email}`}
                      >
                        <option value="viewer">Viewer</option>
                        <option value="host">Host</option>
                        <option value="admin">Admin</option>
                      </select>
                    </td>
                    <td>
                      <span className={`badge ${suspended ? 'badge-live' : 'badge-soft'}`}>
                        {suspended ? 'Suspended' : 'Active'}
                      </span>
                    </td>
                    <td>
                      {formatNumber(row.streamCount)}
                      {row.liveStreamCount > 0 && (
                        <span className="muted"> · {formatNumber(row.liveStreamCount)} live</span>
                      )}
                    </td>
                    <td className="muted nowrap">{row.lastLoginAt ? timeAgo(row.lastLoginAt) : 'Never'}</td>
                    <td>
                      <div className="row actions">
                        <button
                          type="button"
                          className="btn btn-outline btn-sm"
                          disabled={isSelf || busyId === row.id}
                          onClick={() => void patchUser(row, { status: suspended ? 'active' : 'suspended' })}
                        >
                          <Icon name={suspended ? 'check' : 'ban'} size={14} />
                          {suspended ? 'Reactivate' : 'Suspend'}
                        </button>
                        <button
                          type="button"
                          className="icon-btn danger"
                          title="Delete account"
                          aria-label={`Delete account ${row.email}`}
                          disabled={isSelf || busyId === row.id}
                          onClick={() => void deleteUser(row)}
                        >
                          <Icon name="trash" size={15} />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );

  const streamsContent = () => (
    <section className="panel">
      <div className="panel-head">
        <h3>All live streams</h3>
        <form className="search-inline" onSubmit={submitStreamSearch}>
          <input
            className="input input-sm"
            placeholder="Search title, host or slug…"
            value={streamQuery}
            onChange={(event) => setStreamQuery(event.target.value)}
            aria-label="Search streams"
          />
          <button type="submit" className="btn btn-outline btn-sm">
            <Icon name="search" size={14} /> Search
          </button>
        </form>
      </div>
      {!loading && streams.length === 0 ? (
        <div className="empty">
          <Icon name="broadcast" size={24} />
          <h4>No streams found</h4>
          <p className="muted">
            {appliedStreamQuery ? 'No streams match your search.' : 'Hosts have not created any streams yet.'}
          </p>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Stream</th>
                <th>Host</th>
                <th>Status</th>
                <th>Access</th>
                <th>Viewers</th>
                <th>Egress</th>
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
                      {stream.watchPath} · {stream.mediaMode === 'hls' ? 'HLS' : 'WebRTC'}
                    </div>
                  </td>
                  <td>
                    <div className="cell-sub">{stream.ownerEmail}</div>
                  </td>
                  <td>
                    {stream.isLive ? (
                      <span className="badge badge-live">
                        <span className="dot" /> LIVE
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
                  <td>
                    {formatNumber(stream.viewers)}
                    <span className="muted"> / {formatNumber(stream.peakViewers)} peak</span>
                  </td>
                  <td>{formatBitrate(stream.egressKbps || 0)}</td>
                  <td className="muted nowrap">{timeAgo(stream.createdAt)}</td>
                  <td>
                    <div className="row actions">
                      <Link className="btn btn-ghost btn-sm" to={stream.watchPath} target="_blank" rel="noreferrer">
                        <Icon name="eye" size={14} /> View
                      </Link>
                      {stream.isLive && (
                        <button
                          type="button"
                          className="btn btn-outline btn-sm"
                          disabled={busyId === stream.id}
                          onClick={() => void stopAdminStream(stream)}
                        >
                          <Icon name="stop" size={14} /> Stop
                        </button>
                      )}
                      <button
                        type="button"
                        className="icon-btn danger"
                        title="Delete stream"
                        aria-label={`Delete stream ${stream.title}`}
                        disabled={busyId === stream.id}
                        onClick={() => void deleteAdminStream(stream)}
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
  );

  const healthContent = () =>
    healthPack ? (
      <>
        <section className="panel">
          <div className="panel-head">
            <h3>Service health</h3>
            <span className={`badge ${statusClass(healthPack.health.status)}`}>
              {healthPack.health.status || 'unknown'}
            </span>
          </div>
          <p className="muted small">
            {healthPack.health.configured} of {healthPack.health.total} capability groups configured ·
            unconfigured optional services are shown with their required environment variables below.
          </p>
          <div className="cap-list">
            {(healthPack.health.components as unknown as HealthComponentRow[]).map((component) => (
              <div className="cap-row" key={component.name}>
                <span className="cap-label">
                  <Icon name="check" size={15} /> {component.name}
                </span>
                <span className={`badge ${statusClass(component.status)}`}>{component.status}</span>
                <span className="cap-hint">{component.detail || ''}</span>
              </div>
            ))}
          </div>
        </section>

        <div className="admin-cols">
          <section className="panel">
            <div className="panel-head">
              <h3>Streaming capabilities</h3>
              <span className="badge badge-soft">Scaling adapters</span>
            </div>
            <div className="cap-list">
              {CAP_ROWS.map((row) => {
                const ok = Boolean(healthPack.capabilities?.[row.key]);
                return (
                  <div className="cap-row" key={row.key}>
                    <span className="cap-label">{row.label}</span>
                    <span className={`badge ${ok ? 'badge-soft' : 'badge-offline'}`}>
                      {ok ? 'Configured' : 'Not configured'}
                    </span>
                    <span className="cap-hint">{row.setup}</span>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <h3>Server resources</h3>
              <span className="badge badge-soft">Live snapshot</span>
            </div>
            <div className="metric-list">
              <MetricRow label="CPU load" value={`${healthPack.system.cpuLoadPercent.toFixed(1)}% · ${healthPack.system.cpuCores} cores`} />
              <MetricRow label="Load average" value={healthPack.system.loadAverage.map((n) => n.toFixed(2)).join(' · ')} />
              <MetricRow label="Memory" value={`${formatBytes((healthPack.system.totalMemoryMb - healthPack.system.freeMemoryMb) * 1024 * 1024)} / ${formatBytes(healthPack.system.totalMemoryMb * 1024 * 1024)}`} />
              <MetricRow label="Process memory" value={`${healthPack.system.processMemoryMb.toFixed(1)} MB`} />
              <MetricRow label="Server uptime" value={formatDuration(healthPack.system.uptimeSeconds)} />
              <MetricRow label="Runtime" value={`Node ${healthPack.system.nodeVersion} · ${healthPack.system.platform}`} />
            </div>
          </section>
        </div>

        <section className="panel">
          <div className="panel-head">
            <h3>Environment variable reference</h3>
            <span className="badge badge-soft">{healthPack.env.length}</span>
          </div>
          <p className="muted small">
            Configure these names in Settings → Environment variables. Values stay server-side and are
            never exposed to visitors; only configured/not-configured status is shown here.
          </p>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Variable</th>
                  <th>Purpose</th>
                  <th>Requirement</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {healthPack.env.map((item) => (
                  <tr key={item.name}>
                    <td>
                      <code className="code">{item.name}</code>
                    </td>
                    <td>{item.purpose}</td>
                    <td>{item.required ? 'Required' : 'Optional'}</td>
                    <td>
                      <span className={`badge ${item.configured ? 'badge-soft' : 'badge-offline'}`}>
                        {item.configured ? 'Configured' : 'Not configured'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </>
    ) : (
      <div className="loading-block">
        <span className="spinner" /> Loading infrastructure status…
      </div>
    );

  return shell(
    <>
      <div className="dash-head">
        <div>
          <h1>Admin console</h1>
          <p className="muted">Platform-wide monitoring, account management and streaming infrastructure status.</p>
        </div>
        <div className="row">
          <button type="button" className="btn btn-ghost" onClick={refreshActiveTab}>
            <Icon name="refresh" size={15} /> Refresh
          </button>
        </div>
      </div>

      <div className="tabs" role="tablist" aria-label="Admin sections">
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            className={`tab ${tab === item.id ? 'active' : ''}`}
            onClick={() => setTab(item.id)}
          >
            <Icon name={item.icon} size={15} /> {item.label}
          </button>
        ))}
      </div>

      {error && (
        <div className="banner banner-error" role="alert">
          <Icon name="alert" size={16} />
          <span>{error}</span>
          <button type="button" className="btn btn-outline btn-sm" onClick={refreshActiveTab}>
            Retry
          </button>
        </div>
      )}

      {tab === 'overview' && overviewContent()}
      {tab === 'users' && usersContent()}
      {tab === 'streams' && streamsContent()}
      {tab === 'health' && healthContent()}
    </>,
  );
}

function MetricRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="metric-row">
      <span className="metric-label">{label}</span>
      <span className="metric-value">{value}</span>
    </div>
  );
}
