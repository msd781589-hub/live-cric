import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';
import type { PublicStream } from '../lib/types';
import { useAuth } from '../context/AuthContext';
import { StreamCard } from '../components/StreamCard';
import { Icon } from '../components/Icons';
import { formatCompact } from '../lib/format';

interface StreamsResponse {
  streams: PublicStream[];
  total: number;
  liveCount: number;
  query: string;
}

const FEATURES = [
  {
    icon: 'screen' as const,
    title: 'Share your screen, a tab or a window',
    text: 'Pick an entire display, a single browser tab or an application window. Add your camera on top so your audience always sees you.',
  },
  {
    icon: 'mic' as const,
    title: 'Camera and microphone control',
    text: 'Turn camera and mic on or off at any moment. System audio from shared tabs is mixed with your microphone automatically.',
  },
  {
    icon: 'broadcast' as const,
    title: 'Ultra-low-latency WebRTC',
    text: 'WebRTC peer-to-peer delivery keeps the delay between you and your viewers under a second — perfect for live interaction.',
  },
  {
    icon: 'globe' as const,
    title: 'HLS / LL-HLS + CDN ready',
    text: 'Choose HLS delivery for large audiences: adaptive-bitrate renditions served through a CDN with quality selection in the player.',
  },
  {
    icon: 'chat' as const,
    title: 'Live chat with moderation',
    text: 'Real-time chat for every stream. Hosts can pause chat, remove messages and block viewers; administrators can moderate too.',
  },
  {
    icon: 'gauge' as const,
    title: 'Real streaming analytics',
    text: 'Current viewers, peak audience, unique viewers, average watch time, buffering events, reconnections, playback errors and egress.',
  },
];

export function Home() {
  const { user } = useAuth();
  const [streams, setStreams] = useState<PublicStream[]>([]);
  const [liveCount, setLiveCount] = useState(0);
  const [total, setTotal] = useState(0);
  const [categories, setCategories] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'live'>('all');
  const [category, setCategory] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const requestRef = useRef(0);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query.trim()), 300);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    api<StreamsResponse>('/api/streams?limit=120')
      .then((data) => {
        const unique = Array.from(new Set(data.streams.map((s) => s.category).filter(Boolean))).sort();
        setCategories(unique);
      })
      .catch(() => undefined);
  }, []);

  const load = useCallback(async (silent = false) => {
    const ticket = requestRef.current + 1;
    requestRef.current = ticket;
    if (!silent) setLoading(true);
    try {
      const params = new URLSearchParams({ limit: '48' });
      if (debouncedQuery) params.set('q', debouncedQuery);
      if (filter === 'live') params.set('filter', 'live');
      if (category) params.set('category', category);
      const data = await api<StreamsResponse>(`/api/streams?${params.toString()}`);
      if (requestRef.current !== ticket) return;
      setStreams(data.streams);
      setLiveCount(data.liveCount);
      setTotal(data.total);
      setError('');
    } catch (err) {
      if (requestRef.current !== ticket) return;
      setError(errorMessage(err));
    } finally {
      if (requestRef.current === ticket) setLoading(false);
    }
  }, [debouncedQuery, filter, category]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load(true);
    }, 15000);
    return () => clearInterval(timer);
  }, [load]);

  const hostCta = useMemo(() => {
    if (!user) return { to: '/register?as=host', label: 'Start streaming free' };
    if (user.role === 'host' || user.role === 'admin') return { to: '/dashboard', label: 'Open host dashboard' };
    return { to: '/dashboard', label: 'Become a host' };
  }, [user]);

  const scrollToLive = () => {
    document.getElementById('live')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div className="home">
      <section className="hero">
        <div className="hero-glow" aria-hidden="true" />
        <div className="container hero-grid">
          <div className="hero-copy">
            <span className="eyebrow">
              <span className="live-dot" /> Live streaming for everyone
            </span>
            <h1>
              Go live in seconds. <span className="gradient-text">Share your screen</span>, camera and mic.
            </h1>
            <p className="hero-sub">
              LiveX blends low-latency WebRTC with HLS/CDN-ready delivery, real-time chat and honest analytics — wrapped
              in a studio that feels effortless on desktop, tablet and mobile.
            </p>
            <div className="hero-cta">
              <Link to={hostCta.to} className="btn btn-primary btn-lg">
                <Icon name="broadcast" size={18} />
                {hostCta.label}
              </Link>
              <button type="button" className="btn btn-outline btn-lg" onClick={scrollToLive}>
                <Icon name="play" size={16} />
                Explore live streams
              </button>
            </div>
            <div className="hero-stats">
              <div>
                <strong>{formatCompact(liveCount)}</strong>
                <span>live now</span>
              </div>
              <div>
                <strong>{formatCompact(total)}</strong>
                <span>public streams</span>
              </div>
              <div>
                <strong>&lt;1s</strong>
                <span>WebRTC latency</span>
              </div>
            </div>
          </div>

          <div className="hero-visual" aria-hidden="true">
            <div className="hero-frame">
              <div className="hero-frame-bar">
                <span className="dot" />
                <span className="dot" />
                <span className="dot" />
                <span className="hero-frame-url">livex / watch / design-review</span>
              </div>
              <div className="hero-frame-screen">
                <div className="hero-screen-grid" />
                <span className="badge badge-live hero-live">
                  <span className="live-dot" /> LIVE
                </span>
                <span className="hero-viewers">
                  <Icon name="eye" size={14} /> 1,284 watching
                </span>
                <div className="hero-pip">
                  <Icon name="user" size={26} />
                </div>
              </div>
              <div className="hero-frame-chat">
                <div className="hero-msg">
                  <span className="avatar avatar-xs" style={{ background: '#7c5cff' }}>A</span>
                  <div>
                    <strong>Amara</strong>
                    <p>Screen share looks crisp!</p>
                  </div>
                </div>
                <div className="hero-msg">
                  <span className="avatar avatar-xs" style={{ background: '#22d3ee' }}>J</span>
                  <div>
                    <strong>Jonas</strong>
                    <p>Camera + screen together is so smooth.</p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section id="live" className="section container">
        <div className="section-head">
          <div>
            <span className="eyebrow">Live right now</span>
            <h2>Public streams on LiveX</h2>
            <p className="muted">Watch what creators are broadcasting this moment, or pick a replay-ready room to follow.</p>
          </div>
        </div>

        <div className="discover-bar">
          <div className="search-field">
            <Icon name="search" size={18} />
            <input
              type="search"
              placeholder="Search streams, hosts, categories…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label="Search public streams"
            />
            {query && (
              <button type="button" className="icon-btn ghost" aria-label="Clear search" onClick={() => setQuery('')}>
                <Icon name="close" size={15} />
              </button>
            )}
          </div>
          <div className="segmented" role="group" aria-label="Filter streams">
            <button type="button" className={filter === 'all' ? 'active' : ''} onClick={() => setFilter('all')}>
              All streams
            </button>
            <button type="button" className={filter === 'live' ? 'active' : ''} onClick={() => setFilter('live')}>
              <span className="live-dot" /> Live only
            </button>
          </div>
        </div>

        {categories.length > 0 && (
          <div className="chip-row" role="group" aria-label="Filter by category">
            <button type="button" className={`chip${category === '' ? ' active' : ''}`} onClick={() => setCategory('')}>
              All categories
            </button>
            {categories.map((item) => (
              <button
                key={item}
                type="button"
                className={`chip${category === item ? ' active' : ''}`}
                onClick={() => setCategory(item)}
              >
                {item}
              </button>
            ))}
          </div>
        )}

        {loading && streams.length === 0 ? (
          <div className="stream-grid" aria-busy="true">
            {Array.from({ length: 6 }).map((_, index) => (
              <div key={index} className="stream-card skeleton">
                <div className="stream-thumb skeleton-block" />
                <div className="stream-card-body">
                  <div className="skeleton-line" />
                  <div className="skeleton-line short" />
                </div>
              </div>
            ))}
          </div>
        ) : error ? (
          <div className="state-box error">
            <Icon name="alert" size={22} />
            <h3>Could not load live streams</h3>
            <p>{error}</p>
            <button type="button" className="btn btn-outline btn-sm" onClick={() => void load()}>
              <Icon name="refresh" size={15} /> Try again
            </button>
          </div>
        ) : streams.length === 0 ? (
          <div className="state-box">
            <Icon name="film" size={26} />
            <h3>{debouncedQuery || category || filter === 'live' ? 'No streams match your filters' : 'No public streams yet'}</h3>
            <p>
              {debouncedQuery || category || filter === 'live'
                ? 'Try a different search term, category or switch back to all streams.'
                : 'Be the first to broadcast on LiveX — your stream link is created together with your broadcast.'}
            </p>
            {debouncedQuery || category || filter === 'live' ? (
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={() => {
                  setQuery('');
                  setCategory('');
                  setFilter('all');
                }}
              >
                Clear filters
              </button>
            ) : (
              <Link to={hostCta.to} className="btn btn-primary btn-sm">
                <Icon name="broadcast" size={15} /> Go live
              </Link>
            )}
          </div>
        ) : (
          <>
            <div className="results-meta muted small">
              Showing {streams.length} of {total} public stream{total === 1 ? '' : 's'}
              {debouncedQuery ? ` for “${debouncedQuery}”` : ''}
            </div>
            <div className="stream-grid">
              {streams.map((stream) => (
                <StreamCard key={stream.id} stream={stream} />
              ))}
            </div>
          </>
        )}
      </section>

      <section id="features" className="section section-alt">
        <div className="container">
          <div className="section-head center">
            <span className="eyebrow">Everything in one studio</span>
            <h2>Built for broadcasters who care about quality</h2>
            <p className="muted">Every stream gets its own viewer URL, real-time chat, analytics and access controls.</p>
          </div>
          <div className="feature-grid">
            {FEATURES.map((feature) => (
              <article key={feature.title} className="feature-card">
                <span className="feature-icon">
                  <Icon name={feature.icon} size={22} />
                </span>
                <h3>{feature.title}</h3>
                <p>{feature.text}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section id="scale" className="section container">
        <div className="scale-grid">
          <div>
            <span className="eyebrow">Streaming infrastructure</span>
            <h2>Designed to scale toward millions of viewers</h2>
            <p className="muted">
              LiveX separates application traffic from video delivery and keeps signalling stateless, so capacity can
              grow horizontally as your audience grows.
            </p>
            <ul className="check-list">
              <li><Icon name="check" size={16} /> WebRTC mesh for low-latency, interactive rooms</li>
              <li><Icon name="check" size={16} /> SFU and TURN relays for audiences beyond the peer mesh limit</li>
              <li><Icon name="check" size={16} /> HLS / LL-HLS renditions with adaptive bitrate through a CDN</li>
              <li><Icon name="check" size={16} /> Stateless app servers behind a load balancer</li>
              <li><Icon name="check" size={16} /> Health monitoring and alerting hooks</li>
            </ul>
            <div className="info-note">
              <Icon name="info" size={16} />
              <span>
                Honest note: this deployment runs as a single application node with peer-to-peer WebRTC rooms. The
                external SFU, CDN and HLS services are optional integrations — when they are not configured, LiveX
                tells you exactly which environment variable to set. A 10-million concurrent-viewer target is an
                architecture goal, not a measured capacity of this deployment.
              </span>
            </div>
          </div>
          <div className="arch-card">
            <div className="arch-row">
              <span className="arch-node host">Host studio</span>
              <span className="arch-arrow"><Icon name="arrowRight" size={16} /></span>
              <div className="arch-stack">
                <span className="arch-node accent">WebRTC mesh</span>
                <span className="arch-node accent">SFU (optional)</span>
              </div>
            </div>
            <div className="arch-row">
              <span className="arch-node">Signalling &amp; API</span>
              <span className="arch-arrow"><Icon name="arrowRight" size={16} /></span>
              <span className="arch-node">Load balancer</span>
            </div>
            <div className="arch-row">
              <span className="arch-node">HLS / LL-HLS encoder</span>
              <span className="arch-arrow"><Icon name="arrowRight" size={16} /></span>
              <span className="arch-node accent">CDN edge</span>
            </div>
            <div className="arch-row">
              <span className="arch-node">Viewers</span>
              <span className="arch-arrow"><Icon name="arrowRight" size={16} /></span>
              <div className="arch-stack">
                <span className="arch-node">Desktop</span>
                <span className="arch-node">Tablet</span>
                <span className="arch-node">Mobile</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="section container">
        <div className="cta-panel">
          <div>
            <h2>Ready to share your screen with the world?</h2>
            <p className="muted">Create a free account, open the studio and copy your unique stream link.</p>
          </div>
          <div className="cta-actions">
            <Link to={hostCta.to} className="btn btn-primary btn-lg">
              <Icon name="broadcast" size={18} /> {hostCta.label}
            </Link>
            {!user && (
              <Link to="/login" className="btn btn-outline btn-lg">
                Log in
              </Link>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
