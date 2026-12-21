import { Link } from 'react-router-dom';
import { formatCompact } from '../lib/format';
import type { PublicStream } from '../lib/types';
import { Icon } from './Icons';

const GRADIENTS = [
  'linear-gradient(135deg,#2a1e6b 0%,#5b2a86 45%,#0b6f8a 100%)',
  'linear-gradient(135deg,#0f2a4a 0%,#1e4d7b 50%,#7c5cff 100%)',
  'linear-gradient(135deg,#3b1b4e 0%,#8a2f6b 50%,#ff4d8d 100%)',
  'linear-gradient(135deg,#123b33 0%,#0f766e 55%,#22d3ee 100%)',
  'linear-gradient(135deg,#4a1e1e 0%,#9a3412 55%,#f59e0b 100%)',
  'linear-gradient(135deg,#1e293b 0%,#334155 50%,#60a5fa 100%)',
];

function gradientFor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) hash = (hash * 33 + seed.charCodeAt(i)) >>> 0;
  return GRADIENTS[hash % GRADIENTS.length];
}

export function StreamCard({ stream }: { stream: PublicStream }) {
  const live = stream.isLive && stream.status === 'live';
  return (
    <Link to={stream.watchPath} className="stream-card" aria-label={`Watch ${stream.title}`}>
      <div className="stream-thumb" style={{ background: gradientFor(stream.slug) }}>
        <div className="thumb-grid" />
        <span className="category-chip">{stream.category || 'General'}</span>
        {live ? (
          <span className="badge badge-live thumb-badge">
            <span className="live-dot" /> LIVE
          </span>
        ) : (
          <span className="badge badge-offline thumb-badge">OFFLINE</span>
        )}
        <span className="thumb-play">
          <Icon name="play" size={22} />
        </span>
        {live && (
          <span className="thumb-viewers">
            <Icon name="eye" size={14} /> {formatCompact(stream.viewers)} watching
          </span>
        )}
      </div>
      <div className="stream-card-body">
        <h3 className="stream-card-title">{stream.title}</h3>
        <p className="stream-card-desc">{stream.description || 'Live broadcast on LiveX.'}</p>
        <div className="stream-card-meta">
          <span className="host-line">
            <span className="avatar avatar-xs">{stream.host.slice(0, 1).toUpperCase()}</span>
            {stream.host}
          </span>
          <span className={`status-text${live ? ' live' : ''}`}>
            {live ? (stream.hostOnline ? 'Broadcast in progress' : 'Host reconnecting…') : 'Offline'}
          </span>
        </div>
      </div>
    </Link>
  );
}
