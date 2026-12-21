import { useCallback, useEffect, useRef, useState } from 'react';
import type { PublicStream } from '../lib/types';
import type { ViewerMedia, ViewerRtcState } from '../lib/viewerRtc';
import type { SocketState } from '../lib/socket';
import { Icon } from './Icons';
import { formatCompact, formatElapsed } from '../lib/format';

interface HlsLevel {
  index: number;
  height: number;
  bitrate: number;
  name: string;
}

interface PlayerProps {
  stream: PublicStream | null;
  isLive: boolean;
  hostOnline: boolean;
  viewers: number;
  media: ViewerMedia;
  rtcState: ViewerRtcState;
  socketState: SocketState;
  hlsUrl?: string;
  mediaMode?: 'webrtc' | 'hls';
  startedAt?: number | null;
  onShare: () => void;
  onEvent?: (event: 'buffer_start' | 'reconnect' | 'error') => void;
}

/**
 * Professional live video player.
 * - WebRTC mode: renders the primary screen/camera feed with a picture-in-picture
 *   camera overlay when both are shared, plus full playback controls.
 * - HLS mode: hls.js with adaptive bitrate and manual quality selection.
 */
export function Player({
  stream,
  isLive,
  hostOnline,
  viewers,
  media,
  rtcState,
  socketState,
  hlsUrl,
  mediaMode = 'webrtc',
  startedAt,
  onShare,
  onEvent,
}: PlayerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const pipRef = useRef<HTMLVideoElement | null>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const hlsRef = useRef<any>(null);

  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [fullscreen, setFullscreen] = useState(false);
  const [needsGesture, setNeedsGesture] = useState(false);
  const [levels, setLevels] = useState<HlsLevel[]>([]);
  const [level, setLevel] = useState(-1);
  const [hlsReady, setHlsReady] = useState(false);
  const [elapsed, setElapsed] = useState('00:00');
  const [buffering, setBuffering] = useState(false);

  const hlsMode = mediaMode === 'hls' && Boolean(hlsUrl);

  /* ---------------- elapsed timer ---------------- */
  useEffect(() => {
    if (!isLive || !startedAt) {
      setElapsed('00:00');
      return undefined;
    }
    const update = () => setElapsed(formatElapsed(startedAt, null));
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [isLive, startedAt]);

  /* ---------------- attach WebRTC media ---------------- */
  useEffect(() => {
    const video = videoRef.current;
    if (!video || hlsMode) return;
    const streamObj = media.main;
    if (streamObj) {
      if (video.srcObject !== streamObj) video.srcObject = streamObj;
      video.muted = muted;
      video.volume = volume;
      void video
        .play()
        .then(() => setNeedsGesture(false))
        .catch(() => setNeedsGesture(true));
    } else {
      video.srcObject = null;
      setPlaying(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [media.main, hlsMode]);

  /* ---------------- attach PiP camera ---------------- */
  useEffect(() => {
    const pip = pipRef.current;
    if (!pip) return;
    if (media.camera && media.cameraHasVideo) {
      if (pip.srcObject !== media.camera) pip.srcObject = media.camera;
      pip.muted = true;
      void pip.play().catch(() => undefined);
    } else {
      pip.srcObject = null;
    }
  }, [media.camera, media.cameraHasVideo]);

  /* ---------------- HLS setup ---------------- */
  useEffect(() => {
    if (!hlsMode || !hlsUrl) {
      setLevels([]);
      setHlsReady(false);
      return undefined;
    }
    const video = videoRef.current;
    if (!video) return undefined;
    let cancelled = false;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let hls: any = null;

    (async () => {
      try {
        const mod = await import('hls.js');
        const Hls = mod.default;
        if (cancelled) return;
        if (Hls.isSupported()) {
          hls = new Hls({ enableWorker: true, lowLatencyMode: true, backBufferLength: 30 });
          hlsRef.current = hls;
          hls.loadSource(hlsUrl);
          hls.attachMedia(video);
          hls.on(Hls.Events.MANIFEST_PARSED, (_event: unknown, data: { levels?: Array<Record<string, number>> }) => {
            if (cancelled) return;
            const parsed: HlsLevel[] = (data.levels || []).map((item, index) => ({
              index,
              height: Number(item.height) || 0,
              bitrate: Number(item.bitrate) || 0,
              name: item.height ? `${item.height}p` : `${Math.round((Number(item.bitrate) || 0) / 1000)} kbps`,
            }));
            setLevels(parsed);
            setHlsReady(true);
            setNeedsGesture(false);
            void video.play().catch(() => setNeedsGesture(true));
          });
          hls.on(Hls.Events.LEVEL_SWITCHED, (_event: unknown, data: { level?: number }) => {
            if (!cancelled) setLevel(Number(data.level) || 0);
          });
          hls.on(Hls.Events.ERROR, (_event: unknown, data: { fatal?: boolean; type?: string; details?: string }) => {
            if (!data.fatal || cancelled || !hls) return;
            if (data.type === 'networkError') {
              onEvent?.('error');
              hls.startLoad();
            } else if (data.type === 'mediaError') {
              onEvent?.('error');
              hls.recoverMediaError();
            } else {
              onEvent?.('error');
            }
          });
        } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
          video.src = hlsUrl;
          setHlsReady(true);
          setNeedsGesture(false);
          void video.play().catch(() => setNeedsGesture(true));
        } else {
          onEvent?.('error');
        }
      } catch {
        onEvent?.('error');
      }
    })();

    return () => {
      cancelled = true;
      setHlsReady(false);
      if (hls) {
        try {
          hls.destroy();
        } catch {
          /* ignore */
        }
      }
      hlsRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hlsMode, hlsUrl]);

  /* ---------------- video events ---------------- */
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return undefined;
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    const onWaiting = () => {
      setBuffering(true);
      onEvent?.('buffer_start');
    };
    const onPlaying = () => setBuffering(false);
    const onError = () => {
      if (hlsMode) return;
      onEvent?.('error');
    };
    const onFsChange = () => setFullscreen(Boolean(document.fullscreenElement));
    video.addEventListener('play', onPlay);
    video.addEventListener('pause', onPause);
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('playing', onPlaying);
    video.addEventListener('error', onError);
    document.addEventListener('fullscreenchange', onFsChange);
    return () => {
      video.removeEventListener('play', onPlay);
      video.removeEventListener('pause', onPause);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('error', onError);
      document.removeEventListener('fullscreenchange', onFsChange);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hlsMode]);

  /* ---------------- controls ---------------- */
  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      void video
        .play()
        .then(() => setNeedsGesture(false))
        .catch(() => setNeedsGesture(true));
    } else {
      video.pause();
    }
  }, []);

  const toggleMute = useCallback(() => {
    const video = videoRef.current;
    const next = !muted;
    setMuted(next);
    if (video) video.muted = next;
  }, [muted]);

  const changeVolume = useCallback((value: number) => {
    const video = videoRef.current;
    setVolume(value);
    setMuted(value === 0);
    if (video) {
      video.volume = value;
      video.muted = value === 0;
    }
  }, []);

  const toggleFullscreen = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => undefined);
    } else if (el.requestFullscreen) {
      void el.requestFullscreen().catch(() => undefined);
    }
  }, []);

  const changeQuality = useCallback(
    (value: number) => {
      setLevel(value);
      if (hlsRef.current) {
        hlsRef.current.currentLevel = value;
        if (value >= 0 && mediaMode === 'hls') onEvent?.('buffer_start');
      }
    },
    [mediaMode, onEvent],
  );

  const hasMainVideo = hlsMode ? hlsReady : media.mainHasVideo;
  const offline = !isLive;
  const showPip = !hlsMode && media.cameraHasVideo && Boolean(media.camera) && media.mainSource === 'screen';
  const reconnecting = isLive && (rtcState === 'reconnecting' || socketState === 'reconnecting') && !hlsMode;

  return (
    <div className="player" ref={containerRef}>
      <div className="player-stage">
        <video
          ref={videoRef}
          className="player-video"
          playsInline
          autoPlay
          muted={muted}
          poster={undefined}
        />

        {showPip && (
          <div className="player-pip">
            <video ref={pipRef} playsInline autoPlay muted />
            <span className="player-pip-label">
              <Icon name="camera" size={12} /> Camera
            </span>
          </div>
        )}

        {/* top overlay: status */}
        <div className="player-top">
          <div className="player-top-left">
            {isLive ? (
              <span className="badge badge-live">
                <span className="live-dot" /> LIVE
              </span>
            ) : (
              <span className="badge badge-offline">OFFLINE</span>
            )}
            {isLive && <span className="player-timer">{elapsed}</span>}
            {isLive && media.mainSource && !offline && (
              <span className="badge badge-soft">
                <Icon name={media.mainSource === 'camera' ? 'camera' : 'screen'} size={12} />
                {media.mainSource === 'camera' ? 'Camera' : 'Screen'}
              </span>
            )}
            {buffering && isLive && hasMainVideo && <span className="player-buffering">Buffering…</span>}
          </div>
          <div className="player-top-right">
            <span className="player-viewers" title="Current viewers">
              <Icon name="eye" size={14} /> {formatCompact(viewers)}
            </span>
            <button type="button" className="icon-btn player-btn" onClick={onShare} title="Share stream link">
              <Icon name="share" size={16} />
            </button>
          </div>
        </div>

        {/* offline overlay */}
        {offline && (
          <div className="player-overlay">
            <div className="player-overlay-card">
              <span className="player-overlay-icon">
                <Icon name="broadcast" size={30} />
              </span>
              <h3>{hostOnline ? 'Stream is offline' : 'Broadcast not started'}</h3>
              <p className="muted">
                {hostOnline
                  ? 'The host is connected but has not started the broadcast yet. This page will switch to live automatically.'
                  : 'The host has not started this broadcast or it has ended. The player will connect automatically when the stream goes live.'}
              </p>
            </div>
          </div>
        )}

        {/* connecting overlay */}
        {!offline && !hasMainVideo && (
          <div className="player-overlay">
            <div className="player-overlay-card">
              {rtcState === 'reconnecting' && !hlsMode ? (
                <>
                  <span className="player-overlay-icon warn">
                    <Icon name="refresh" size={28} />
                  </span>
                  <h3>Connection interrupted</h3>
                  <p className="muted">Trying to reconnect to the broadcast automatically…</p>
                </>
              ) : (
                <>
                  <span className="spinner" />
                  <h3>{hlsMode ? 'Loading HLS stream…' : 'Connecting to broadcast…'}</h3>
                  <p className="muted">
                    {hlsMode
                      ? 'Fetching the adaptive-bitrate playlist.'
                      : 'Waiting for the host to publish media to your connection.'}
                  </p>
                </>
              )}
            </div>
          </div>
        )}

        {/* autoplay gesture overlay */}
        {!offline && hasMainVideo && needsGesture && !playing && (
          <button type="button" className="player-gesture" onClick={togglePlay} aria-label="Play stream">
            <span className="player-gesture-btn">
              <Icon name="play" size={30} />
            </span>
            <span>Click to watch</span>
          </button>
        )}

        {reconnecting && hasMainVideo && (
          <div className="player-reconnect-banner">
            <Icon name="refresh" size={14} /> Reconnecting — playback may pause briefly…
          </div>
        )}

        {/* control bar */}
        <div className="player-controls">
          <button
            type="button"
            className="icon-btn player-btn player-play"
            onClick={togglePlay}
            title={playing ? 'Pause' : 'Play'}
            aria-label={playing ? 'Pause' : 'Play'}
            disabled={offline || !hasMainVideo}
          >
            <Icon name={playing ? 'pause' : 'play'} size={20} />
          </button>

          <button
            type="button"
            className="icon-btn player-btn"
            onClick={toggleMute}
            title={muted ? 'Unmute' : 'Mute'}
            aria-label={muted ? 'Unmute' : 'Mute'}
          >
            <Icon name={muted || volume === 0 ? 'volumeMute' : 'volume'} size={18} />
          </button>
          <input
            type="range"
            className="player-volume"
            min={0}
            max={1}
            step={0.05}
            value={muted ? 0 : volume}
            onChange={(event) => changeVolume(Number(event.target.value))}
            aria-label="Volume"
          />

          <div className="player-spacer" />

          <label className="player-quality" title="Video quality">
            <span>Quality</span>
            {hlsMode ? (
              <select
                value={level}
                onChange={(event) => changeQuality(Number(event.target.value))}
                aria-label="Video quality"
              >
                <option value={-1}>Auto</option>
                {levels.map((item) => (
                  <option key={item.index} value={item.index}>
                    {item.name}
                  </option>
                ))}
              </select>
            ) : (
              <select value={0} onChange={() => undefined} aria-label="Video quality" disabled={false}>
                <option value={0}>Auto (WebRTC)</option>
              </select>
            )}
          </label>

          <button
            type="button"
            className="icon-btn player-btn"
            onClick={toggleFullscreen}
            title={fullscreen ? 'Exit full screen' : 'Full screen'}
            aria-label={fullscreen ? 'Exit full screen' : 'Full screen'}
          >
            <Icon name={fullscreen ? 'exitFullscreen' : 'fullscreen'} size={18} />
          </button>
        </div>
      </div>
    </div>
  );
}
