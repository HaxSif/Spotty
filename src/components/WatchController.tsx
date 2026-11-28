import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { App as CapacitorApp } from '@capacitor/app';
import {
  ChevronLeft,
  ChevronRight,
  Heart,
  Laptop,
  ListMusic,
  Loader2,
  Minus,
  Pause,
  Play,
  Plus,
  Repeat,
  Repeat1,
  Search,
  Shuffle,
  SkipBack,
  SkipForward,
  Smartphone,
  Speaker,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type {
  DisplayShape,
  PlaybackDevice,
  PlaybackState,
  PlaylistSummary,
  TrackItem,
  WatchScreen,
} from '../types';
import { AlbumArt } from './AlbumArt';

interface WatchControllerProps {
  playback: PlaybackState;
  devices: PlaybackDevice[];
  queue: TrackItem[];
  likedTracks: TrackItem[];
  likedTotal: number;
  likedLoading: boolean;
  likedLoadingMore: boolean;
  likedHasMore: boolean;
  playlists: PlaylistSummary[];
  playlistsLoading: boolean;
  playlistsNeedsReconnect: boolean;
  playlistTracks: TrackItem[];
  playlistTotal: number;
  playlistTracksLoading: boolean;
  playlistTracksLoadingMore: boolean;
  playlistHasMore: boolean;
  searchResults: TrackItem[];
  searchLoading: boolean;
  searchError: string | null;
  volumeError: string | null;
  isNativeApp?: boolean;
  isLiveMode: boolean;
  isConnecting: boolean;
  noActiveDevice: boolean;
  feedback: string | null;
  shape: DisplayShape;
  aodMode: boolean;
  showSafeZone: boolean;
  onExitAod: () => void;
  onTogglePlay: () => void;
  onNext: () => void;
  onPrevious: () => void;
  onSeek: (positionMs: number) => void;
  onSetVolume: (percent: number) => void;
  onAdjustVolume: (delta: number) => void;
  onToggleLike: () => void;
  onToggleShuffle: () => void;
  onCycleRepeat: () => void;
  onSelectTrack: (track: TrackItem, upcomingTracks?: TrackItem[], contextUri?: string) => void;
  onTransferDevice: (deviceId: string) => void;
  onConnectSpotify: () => void;
  onDisconnectSpotify: () => void;
  onRefreshDevices: () => void;
  onRefreshQueue: () => void;
  onRefreshLiked: () => void;
  onLoadMoreLiked: () => void;
  onRefreshPlaylists: () => void;
  onOpenPlaylist: (playlistId: string) => void;
  onLoadMorePlaylistTracks: (playlistId: string) => void;
  onSearchTracks: (query: string) => void;
  onClearSearch: () => void;
}

const SIZE = 466;
const RING_RADIUS = 225;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const VOL_ARC_RADIUS = 213;
const VOL_ARC_SWEEP = 108;

function formatTime(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}

function formatClock12h(date: Date): string {
  const rawHours = date.getHours();
  const period = rawHours >= 12 ? 'PM' : 'AM';
  const hours = rawHours % 12 || 12;
  const minutes = date.getMinutes().toString().padStart(2, '0');
  return `${hours}:${minutes} ${period}`;
}

function getDeviceIcon(type: string) {
  const normalized = type.toLowerCase();
  if (normalized.includes('computer')) return Laptop;
  if (normalized.includes('phone')) return Smartphone;
  return Speaker;
}

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

function describeArc(cx: number, cy: number, r: number, startAngle: number, endAngle: number) {
  const start = polarToCartesian(cx, cy, r, endAngle);
  const end = polarToCartesian(cx, cy, r, startAngle);
  const largeArc = endAngle - startAngle <= 180 ? '0' : '1';
  return `M ${start.x} ${start.y} A ${r} ${r} 0 ${largeArc} 0 ${end.x} ${end.y}`;
}

export function WatchController({
  playback,
  devices,
  queue,
  likedTracks,
  likedTotal,
  likedLoading,
  likedLoadingMore,
  likedHasMore,
  playlists,
  playlistsLoading,
  playlistsNeedsReconnect,
  playlistTracks,
  playlistTotal,
  playlistTracksLoading,
  playlistTracksLoadingMore,
  playlistHasMore,
  searchResults,
  searchLoading,
  searchError,
  volumeError,
  isNativeApp = false,
  isLiveMode,
  isConnecting,
  noActiveDevice,
  feedback,
  shape,
  aodMode,
  showSafeZone,
  onExitAod,
  onTogglePlay,
  onNext,
  onPrevious,
  onSeek,
  onSetVolume,
  onAdjustVolume,
  onToggleLike,
  onToggleShuffle,
  onCycleRepeat,
  onSelectTrack,
  onTransferDevice,
  onConnectSpotify,
  onDisconnectSpotify,
  onRefreshDevices,
  onRefreshQueue,
  onRefreshLiked,
  onLoadMoreLiked,
  onRefreshPlaylists,
  onOpenPlaylist,
  onLoadMorePlaylistTracks,
  onSearchTracks,
  onClearSearch,
}: WatchControllerProps) {
  const [screen, setScreen] = useState<WatchScreen>('player');
  const [libraryTab, setLibraryTab] = useState<'playlists' | 'queue'>('playlists');
  const [activePlaylistView, setActivePlaylistView] = useState<'liked' | PlaylistSummary | null>(null);
  const [showExitConfirm, setShowExitConfirm] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [clockText, setClockText] = useState(() => formatClock12h(new Date()));
  const [showVolumeHud, setShowVolumeHud] = useState(false);
  const [showRemaining, setShowRemaining] = useState(false);

  const hudTimeoutRef = useRef<number | null>(null);
  const seekBarRef = useRef<HTMLDivElement | null>(null);
  const volumeBarRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const preMuteVolumeRef = useRef<number>(65);
  const swipeStartRef = useRef<{ x: number; y: number; width: number; height: number; fromEdge: boolean } | null>(null);

  // Update 12-hour digital watch clock every 15s (low CPU/battery)
  useEffect(() => {
    const updateClock = () => {
      setClockText(formatClock12h(new Date()));
    };
    const timer = window.setInterval(updateClock, 15_000);
    return () => window.clearInterval(timer);
  }, []);

  // Unified Back navigation handler (hardware back button, edge-swipe back, and middle-left button)
  const handleBack = useCallback(() => {
    if (showExitConfirm) {
      setShowExitConfirm(false);
      return;
    }
    if (aodMode) {
      onExitAod();
      return;
    }
    if (screen === 'queue' && libraryTab === 'playlists' && activePlaylistView !== null) {
      setActivePlaylistView(null);
      return;
    }
    if (screen !== 'player') {
      setScreen('player');
      return;
    }
    setShowExitConfirm(true);
  }, [activePlaylistView, aodMode, libraryTab, onExitAod, screen, showExitConfirm]);

  const handleBackRef = useRef(handleBack);
  useEffect(() => {
    handleBackRef.current = handleBack;
  }, [handleBack]);

  // Android hardware Back button & system Back gesture via Capacitor App plugin
  useEffect(() => {
    if (!isNativeApp) return;
    const listenerPromise = CapacitorApp.addListener('backButton', () => {
      handleBackRef.current();
    });
    return () => {
      void listenerPromise.then((handle) => handle.remove());
    };
  }, [isNativeApp]);

  // Desktop Escape key mirrors Android Back for easy preview testing
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleBackRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Touch left-edge swipe-right back gesture (works at any CSS scale on Android 8.0 watch)
  const handleContainerTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length !== 1) {
      swipeStartRef.current = null;
      return;
    }
    const target = e.target as HTMLElement | null;
    if (target && target.closest('[data-no-swipe="true"]')) {
      swipeStartRef.current = null;
      return;
    }
    const touch = e.touches[0];
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = touch.clientX - rect.left;
    swipeStartRef.current = {
      x: touch.clientX,
      y: touch.clientY,
      width: rect.width || SIZE,
      height: rect.height || SIZE,
      fromEdge: relX <= (rect.width || SIZE) * 0.24,
    };
  };

  const handleContainerTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    const start = swipeStartRef.current;
    swipeStartRef.current = null;
    if (!start || !start.fromEdge || e.changedTouches.length !== 1) return;
    const touch = e.changedTouches[0];
    const dx = touch.clientX - start.x;
    const dy = Math.abs(touch.clientY - start.y);
    if (dx >= start.width * 0.16 && dy < start.height * 0.18 && dx > dy * 1.4) {
      handleBack();
    }
  };

  const handleConfirmExit = () => {
    setShowExitConfirm(false);
    if (isNativeApp) {
      void CapacitorApp.exitApp();
    }
  };

  // Debounced live Spotify search
  useEffect(() => {
    if (screen !== 'search') return;
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      onClearSearch();
      return;
    }
    const timer = window.setTimeout(() => {
      onSearchTracks(trimmed);
    }, 320);
    return () => window.clearTimeout(timer);
  }, [onClearSearch, onSearchTracks, screen, searchQuery]);

  // Focus search input when opening Search view
  useEffect(() => {
    if (screen === 'search') {
      const id = window.setTimeout(() => searchInputRef.current?.focus(), 60);
      return () => window.clearTimeout(id);
    }
  }, [screen]);

  const triggerVolumeHud = () => {
    setShowVolumeHud(true);
    if (hudTimeoutRef.current) {
      window.clearTimeout(hudTimeoutRef.current);
    }
    hudTimeoutRef.current = window.setTimeout(() => {
      setShowVolumeHud(false);
    }, 1500);
  };

  // Rotary bezel / mouse wheel adjusts volume from Now Playing or Volume view
  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (screen === 'queue' || screen === 'devices' || screen === 'search' || showExitConfirm) return;
    e.preventDefault();
    const step = e.deltaY < 0 ? 5 : -5;
    onAdjustVolume(step);
    triggerVolumeHud();
  };

  const progressRatio = useMemo(() => {
    if (!playback.track.durationMs) return 0;
    return Math.max(0, Math.min(1, playback.progressMs / playback.track.durationMs));
  }, [playback.progressMs, playback.track.durationMs]);

  const progressDashOffset = RING_CIRCUMFERENCE * (1 - progressRatio);

  const targetDeviceLabel = useMemo(() => {
    const active = devices.find((d) => d.isActive);
    if (active) return active.name;
    const phone = devices.find((d) => d.type.toLowerCase() === 'smartphone');
    if (phone) return phone.name;
    return playback.device?.name || 'Phone / Spotify';
  }, [devices, playback.device?.name]);

  const activeDeviceObj = useMemo(() => {
    return (
      devices.find((d) => d.isActive) ||
      playback.device ||
      devices.find((d) => d.type.toLowerCase() === 'smartphone') ||
      devices[0] ||
      null
    );
  }, [devices, playback.device]);

  const handleSeekPointer = (clientX: number) => {
    const el = seekBarRef.current;
    if (!el || !playback.track.durationMs) return;
    const rect = el.getBoundingClientRect();
    if (!rect.width) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    onSeek(ratio * playback.track.durationMs);
  };

  const handleSeekMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    handleSeekPointer(e.clientX);
    const onMove = (ev: MouseEvent) => handleSeekPointer(ev.clientX);
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const handleSeekTouch = (e: React.TouchEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (e.touches[0]) {
      handleSeekPointer(e.touches[0].clientX);
    }
  };

  // Custom touch-accurate Volume slider (reliable inside CSS transform: scale on Android 8.0 WebView)
  const handleVolumePointer = (clientX: number) => {
    const el = volumeBarRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (!rect.width) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    onSetVolume(Math.round(ratio * 100));
  };

  const handleVolumeMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    handleVolumePointer(e.clientX);
    const onMove = (ev: MouseEvent) => handleVolumePointer(ev.clientX);
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const handleVolumeTouch = (e: React.TouchEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (e.touches[0]) {
      handleVolumePointer(e.touches[0].clientX);
    }
  };

  const handleToggleMute = () => {
    if (playback.volumePercent > 0) {
      preMuteVolumeRef.current = playback.volumePercent;
      onSetVolume(0);
    } else {
      onSetVolume(preMuteVolumeRef.current || 60);
    }
    triggerVolumeHud();
  };

  // Right-bezel volume arc path
  const volStartAngle = 90 - VOL_ARC_SWEEP / 2;
  const volEndAngle = 90 + VOL_ARC_SWEEP / 2;
  const volTrackPath = describeArc(SIZE / 2, SIZE / 2, VOL_ARC_RADIUS, volStartAngle, volEndAngle);
  const volFillAngle = volEndAngle - (VOL_ARC_SWEEP * playback.volumePercent) / 100;
  const volFillPath =
    playback.volumePercent > 0
      ? describeArc(SIZE / 2, SIZE / 2, VOL_ARC_RADIUS, volFillAngle, volEndAngle)
      : '';

  const openLibrary = (tab: 'playlists' | 'queue' = 'playlists') => {
    setLibraryTab(tab);
    setActivePlaylistView(null);
    onRefreshDevices();
    if (tab === 'playlists') {
      onRefreshPlaylists();
      onRefreshLiked();
    } else {
      onRefreshQueue();
    }
    setScreen('queue');
  };

  const openSearch = () => {
    onRefreshDevices();
    setScreen('search');
  };

  const openDevices = () => {
    onRefreshDevices();
    setScreen('devices');
  };

  const openVolume = () => {
    onRefreshDevices();
    setScreen('volume');
  };

  const shapeRadiusClass = shape === 'round' ? 'rounded-full' : 'rounded-[44px]';

  return (
    <div
      onWheel={handleWheel}
      onTouchStart={handleContainerTouchStart}
      onTouchEnd={handleContainerTouchEnd}
      role="region"
      aria-label="466 by 466 Android Spotify Controller"
      className={`relative w-[466px] h-[466px] bg-black text-[#F5F7FA] overflow-hidden select-none touch-manipulation ${shapeRadiusClass}`}
    >
      {/* Ambient blurred album backdrop (disabled in AOD for 0% OLED power burn) */}
      {!aodMode && (
        <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
          <AlbumArt
            src={playback.track.artworkUrl}
            alt=""
            className="w-full h-full scale-110 blur-2xl opacity-30 transition-opacity duration-300"
          />
          <div
            className="absolute inset-0"
            style={{
              background:
                'radial-gradient(circle at 50% 42%, rgba(0,0,0,0.5) 0%, rgba(0,0,0,0.88) 62%, #000000 100%)',
            }}
          />
        </div>
      )}

      {/* Perimeter Progress Indicator */}
      {shape === 'round' ? (
        <svg
          width={SIZE}
          height={SIZE}
          viewBox={`0 0 ${SIZE} ${SIZE}`}
          className="pointer-events-none absolute inset-0 z-20 -rotate-90"
          style={{ transform: 'rotate(-90deg)' }}
          aria-hidden="true"
        >
          <circle
            cx={SIZE / 2}
            cy={SIZE / 2}
            r={RING_RADIUS}
            fill="none"
            stroke={aodMode ? 'rgba(255,255,255,0.08)' : 'rgba(255,255,255,0.12)'}
            strokeWidth={aodMode ? 2 : 5}
          />
          <circle
            cx={SIZE / 2}
            cy={SIZE / 2}
            r={RING_RADIUS}
            fill="none"
            stroke={aodMode ? 'rgba(29,185,84,0.55)' : '#1DB954'}
            strokeWidth={aodMode ? 2 : 5}
            strokeLinecap="round"
            strokeDasharray={RING_CIRCUMFERENCE}
            strokeDashoffset={progressDashOffset}
            className="transition-[stroke-dashoffset] duration-300 ease-out"
          />
        </svg>
      ) : (
        <div
          className="pointer-events-none absolute top-0 left-0 right-0 h-[5px] bg-white/10 z-20"
          aria-hidden="true"
        >
          <div
            className="h-full bg-[#1DB954] transition-transform duration-300 origin-left"
            style={{ transform: `scaleX(${progressRatio})` }}
          />
        </div>
      )}

      {/* Rotary Bezel Volume HUD Overlay */}
      {!aodMode && showVolumeHud && (
        <div className="pointer-events-none absolute inset-0 z-30" aria-live="polite">
          <svg
            width={SIZE}
            height={SIZE}
            viewBox={`0 0 ${SIZE} ${SIZE}`}
            className="absolute inset-0"
          >
            <path
              d={volTrackPath}
              fill="none"
              stroke="rgba(255,255,255,0.16)"
              strokeWidth="6"
              strokeLinecap="round"
            />
            {volFillPath && (
              <path
                d={volFillPath}
                fill="none"
                stroke="#1DB954"
                strokeWidth="6"
                strokeLinecap="round"
              />
            )}
          </svg>
          <div
            className="absolute right-[34px] bg-black/90 border border-white/12 px-2.5 py-1.5 rounded-xl font-mono tabular-nums text-[14px] font-semibold text-white"
            style={{ top: '50%', transform: 'translateY(-50%)' }}
          >
            {playback.volumePercent}%
          </div>
        </div>
      )}

      {/* Optional Wear OS Circular Safe-Zone Guide (329x329 inscribed square) */}
      {showSafeZone && (
        <div
          className="pointer-events-none absolute inset-0 z-40 flex items-center justify-center"
          aria-hidden="true"
        >
          <div className="w-[329px] h-[329px] border border-dashed border-[#1DB954]/60 relative">
            <span className="absolute -top-5 left-0 font-mono text-[10px] text-[#1DB954]/80">
              329 × 329 safe inset
            </span>
          </div>
        </div>
      )}

      {/* MIDDLE-LEFT BACK BUTTON (Positioned at the widest horizontal chord so it NEVER clips on round screens) */}
      {!aodMode && screen !== 'player' && !showExitConfirm && (
        <button
          type="button"
          onClick={handleBack}
          aria-label="Go back"
          className="absolute left-[14px] z-30 w-[42px] h-[42px] rounded-full bg-[#161A20]/95 hover:bg-[#232933] border border-white/20 shadow-[0_4px_14px_rgba(0,0,0,0.8)] flex items-center justify-center text-white active:scale-90 transition-transform"
          style={{ top: '50%', transform: 'translateY(-50%)' }}
        >
          <ChevronLeft className="w-5 h-5" />
        </button>
      )}

      {/* EXIT CONFIRMATION POPUP (Triggered by Back gesture / hardware Back on Home screen) */}
      {showExitConfirm && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="exit-dialog-title"
          className="absolute inset-0 z-50 bg-black/88 flex items-center justify-center px-[56px]"
        >
          <div className="w-full max-w-[290px] rounded-3xl bg-[#15181E] border border-white/15 p-6 text-center shadow-[0_18px_44px_rgba(0,0,0,0.9)]">
            <h2 id="exit-dialog-title" className="text-[18px] font-bold text-white">
              Exit Pulse 466?
            </h2>
            <p className="mt-2 text-[13px] text-[#9AA2AE] leading-relaxed">
              Spotify playback on your phone will continue running.
            </p>
            <div className="mt-5 grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setShowExitConfirm(false)}
                className="min-h-[46px] rounded-2xl bg-white/[0.1] hover:bg-white/[0.16] text-[13px] font-semibold text-white active:scale-95 transition-colors"
              >
                Stay
              </button>
              <button
                type="button"
                onClick={handleConfirmExit}
                className="min-h-[46px] rounded-2xl bg-[#1DB954] hover:bg-[#1ED760] text-[13px] font-semibold text-black active:scale-95 transition-colors"
              >
                Exit
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ALWAYS-ON DISPLAY (AOD) LOW-POWER VIEW */}
      {aodMode ? (
        <div
          onClick={onExitAod}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') onExitAod();
          }}
          aria-label="Wake display from Always-On mode"
          className="relative z-10 w-full h-full flex flex-col items-center justify-center px-[64px] text-center cursor-pointer"
        >
          <span className="font-mono tabular-nums text-[44px] font-normal tracking-tight text-white/90 leading-none">
            {clockText}
          </span>
          <p className="mt-5 text-[18px] font-semibold text-white/80 truncate max-w-[300px]">
            {playback.track.title}
          </p>
          <p className="mt-1.5 text-[14px] text-white/45 truncate max-w-[260px]">
            {playback.track.artist}
          </p>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onTogglePlay();
            }}
            aria-label={playback.isPlaying ? 'Pause' : 'Play'}
            className="mt-8 w-[64px] h-[64px] rounded-full border border-white/25 flex items-center justify-center text-white/85 active:scale-95 transition-transform"
          >
            {playback.isPlaying ? (
              <Pause className="w-6 h-6" strokeWidth={2} />
            ) : (
              <Play className="w-6 h-6 translate-x-0.5" strokeWidth={2} />
            )}
          </button>
          <span className="mt-6 text-[11px] text-white/35">Tap anywhere to wake</span>
        </div>
      ) : (
        <div className="relative z-10 w-full h-full flex flex-col">
          {/* SCREEN 1: NOW PLAYING (Centered circular layout with balanced breathing space) */}
          {screen === 'player' && (
            <div className="w-full h-full flex flex-col justify-between pt-[22px] pb-[24px]">
              {/* Top Curve Header: 12-Hour Digital Clock & Source */}
              <div className="flex items-center justify-center space-x-2 text-[12px] tracking-[0.01em]">
                <span className="font-mono tabular-nums font-semibold text-[#F5F7FA]">
                  {clockText}
                </span>
                <span className="text-white/35" aria-hidden="true">
                  ·
                </span>
                <span className="text-[#A0A8B4] font-medium">
                  {isLiveMode ? 'Spotify' : 'Preview'}
                </span>
              </div>

              {/* Centered Track Info Stack (Album Art + Title + Artist + Time with generous spacing) */}
              <div className="px-[56px] flex flex-col items-center text-center">
                <div className="w-[62px] h-[62px] rounded-2xl overflow-hidden shrink-0 ring-1 ring-white/15 shadow-[0_6px_18px_rgba(0,0,0,0.65)]">
                  <AlbumArt
                    src={playback.track.artworkUrl}
                    alt={`${playback.track.title} cover art`}
                    className="w-full h-full"
                  />
                </div>
                <h1 className="mt-3 text-[18px] font-bold leading-snug text-white truncate max-w-[300px] tracking-[0.01em]">
                  {playback.track.title}
                </h1>
                <p className="mt-1.5 text-[13px] font-medium text-[#B0B8C4] truncate max-w-[270px]">
                  {playback.track.artist}
                </p>
                <button
                  type="button"
                  onClick={() => setShowRemaining((prev) => !prev)}
                  className="mt-2 font-mono tabular-nums text-[12px] text-[#8E96A4] hover:text-white transition-colors"
                  title="Toggle elapsed or remaining time"
                >
                  {formatTime(playback.progressMs)}
                  <span className="mx-1.5 text-white/30">/</span>
                  {showRemaining
                    ? `-${formatTime(Math.max(0, playback.track.durationMs - playback.progressMs))}`
                    : formatTime(playback.track.durationMs)}
                </button>
              </div>

              {/* Interactive Touch Seek Bar */}
              <div className="px-[62px]" data-no-swipe="true">
                <div
                  ref={seekBarRef}
                  role="slider"
                  tabIndex={0}
                  aria-label="Track seek position"
                  aria-valuemin={0}
                  aria-valuemax={playback.track.durationMs}
                  aria-valuenow={playback.progressMs}
                  onMouseDown={handleSeekMouseDown}
                  onTouchStart={handleSeekTouch}
                  onTouchMove={handleSeekTouch}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowRight') onSeek(playback.progressMs + 10_000);
                    if (e.key === 'ArrowLeft') onSeek(playback.progressMs - 10_000);
                  }}
                  className="h-[24px] flex items-center cursor-pointer group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1DB954] rounded-full"
                >
                  <div className="relative w-full h-[5px] rounded-full bg-white/15 overflow-visible">
                    <div
                      className="h-full rounded-full bg-[#1DB954]"
                      style={{ width: `${progressRatio * 100}%` }}
                    />
                    <div
                      className="absolute w-[13px] h-[13px] rounded-full bg-white shadow-md"
                      style={{
                        left: `${progressRatio * 100}%`,
                        top: '50%',
                        transform: 'translate(-50%, -50%)',
                      }}
                    />
                  </div>
                </div>
              </div>

              {/* Primary Ergonomic Thumb Transport Controls */}
              <div className="flex items-center justify-center space-x-6 px-[34px]">
                <button
                  type="button"
                  onClick={onPrevious}
                  aria-label="Previous track"
                  className="w-[56px] h-[56px] rounded-full bg-white/[0.09] hover:bg-white/[0.16] active:scale-90 text-white flex items-center justify-center transition-[transform,background-color] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1DB954]"
                >
                  <SkipBack className="w-6 h-6 fill-current" />
                </button>

                <button
                  type="button"
                  onClick={onTogglePlay}
                  aria-label={playback.isPlaying ? 'Pause' : 'Play'}
                  className="w-[74px] h-[74px] rounded-full bg-[#1DB954] hover:bg-[#1ED760] active:scale-92 text-black flex items-center justify-center shadow-[0_8px_24px_rgba(29,185,84,0.34)] transition-[transform,background-color] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                >
                  {playback.isPlaying ? (
                    <Pause className="w-8 h-8 fill-current" />
                  ) : (
                    <Play className="w-8 h-8 fill-current translate-x-0.5" />
                  )}
                </button>

                <button
                  type="button"
                  onClick={onNext}
                  aria-label="Next track"
                  className="w-[56px] h-[56px] rounded-full bg-white/[0.09] hover:bg-white/[0.16] active:scale-90 text-white flex items-center justify-center transition-[transform,background-color] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1DB954]"
                >
                  <SkipForward className="w-6 h-6 fill-current" />
                </button>
              </div>

              {/* Lower Secondary Arc Controls (5x 44px targets inside circular safe chord) */}
              <div className="flex items-center justify-center space-x-2.5 px-[56px]">
                <button
                  type="button"
                  onClick={onToggleLike}
                  aria-label={playback.isLiked ? 'Remove from Liked Songs' : 'Save to Liked Songs'}
                  aria-pressed={playback.isLiked}
                  title="Like track"
                  className={`w-[44px] h-[44px] rounded-full flex items-center justify-center active:scale-90 transition-[transform,background-color,color] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1DB954] ${
                    playback.isLiked
                      ? 'bg-[#1DB954]/18 text-[#1DB954]'
                      : 'bg-white/[0.07] text-[#C2C9D4] hover:bg-white/[0.13] hover:text-white'
                  }`}
                >
                  <Heart
                    className={`w-[19px] h-[19px] ${playback.isLiked ? 'fill-current' : ''}`}
                  />
                </button>

                <button
                  type="button"
                  onClick={openSearch}
                  aria-label="Search tracks"
                  title="Search Spotify"
                  className="w-[44px] h-[44px] rounded-full bg-white/[0.07] hover:bg-white/[0.13] text-[#C2C9D4] hover:text-white flex items-center justify-center active:scale-90 transition-[transform,background-color,color] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1DB954]"
                >
                  <Search className="w-[19px] h-[19px]" />
                </button>

                <button
                  type="button"
                  onClick={() => openLibrary('playlists')}
                  aria-label="Playlists and Queue"
                  title="Playlists & Queue"
                  className="w-[44px] h-[44px] rounded-full bg-white/[0.07] hover:bg-white/[0.13] text-[#C2C9D4] hover:text-white flex items-center justify-center active:scale-90 transition-[transform,background-color,color] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1DB954]"
                >
                  <ListMusic className="w-[19px] h-[19px]" />
                </button>

                <button
                  type="button"
                  onClick={openVolume}
                  aria-label={`Volume ${playback.volumePercent} percent`}
                  title="Volume"
                  className="w-[44px] h-[44px] rounded-full bg-white/[0.07] hover:bg-white/[0.13] text-[#C2C9D4] hover:text-white flex items-center justify-center active:scale-90 transition-[transform,background-color,color] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1DB954]"
                >
                  {playback.volumePercent === 0 ? (
                    <VolumeX className="w-[19px] h-[19px]" />
                  ) : (
                    <Volume2 className="w-[19px] h-[19px]" />
                  )}
                </button>

                <button
                  type="button"
                  onClick={openDevices}
                  aria-label="Devices and playback options"
                  title="Devices & Modes"
                  className="w-[44px] h-[44px] rounded-full bg-white/[0.07] hover:bg-white/[0.13] text-[#C2C9D4] hover:text-white flex items-center justify-center active:scale-90 transition-[transform,background-color,color] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1DB954]"
                >
                  <Smartphone className="w-[19px] h-[19px]" />
                </button>
              </div>

              {/* Bottom Output Device Anchor */}
              <div className="flex justify-center px-[96px]">
                <button
                  type="button"
                  onClick={() => {
                    if (isNativeApp && !isLiveMode) {
                      onConnectSpotify();
                    } else {
                      openDevices();
                    }
                  }}
                  className={`min-h-[26px] px-3 text-[12px] font-medium truncate max-w-[230px] transition-colors ${
                    isNativeApp && !isLiveMode
                      ? 'text-[#1DB954] hover:text-[#1ED760]'
                      : 'text-[#9AA2AE] hover:text-white'
                  }`}
                >
                  {feedback
                    ? feedback
                    : isNativeApp && !isLiveMode
                      ? isConnecting
                        ? 'Opening Spotify...'
                        : 'Tap to Connect Spotify'
                      : noActiveDevice
                        ? 'Open Spotify on your phone'
                        : targetDeviceLabel}
                </button>
              </div>
            </div>
          )}

          {/* SCREEN 2: PLAYLISTS (with Liked Songs pinned on top) & QUEUE */}
          {screen === 'queue' && (
            <div className="w-full h-full flex flex-col pt-[26px] pb-[24px]">
              {/* Centered Top Header: Tabs (when on root) or Active Playlist Title (when inside Liked/Playlist) */}
              {libraryTab === 'playlists' && activePlaylistView !== null ? (
                <div className="text-center px-[76px] pb-2.5">
                  <h2 className="text-[15px] font-bold text-white truncate">
                    {activePlaylistView === 'liked' ? 'Liked Songs' : activePlaylistView.name}
                  </h2>
                  <p className="mt-0.5 text-[11px] text-[#8E96A4] truncate">
                    <span className="font-mono tabular-nums">
                      {activePlaylistView === 'liked' ? likedTotal : playlistTotal}
                    </span>{' '}
                    tracks
                    <span className="mx-1.5 text-white/30">·</span>
                    <span>{targetDeviceLabel}</span>
                  </p>
                </div>
              ) : (
                <>
                  <div className="flex items-center justify-center px-[76px] pb-2">
                    <div className="flex items-center p-1 rounded-xl bg-white/[0.08]">
                      <button
                        type="button"
                        onClick={() => {
                          setLibraryTab('playlists');
                          setActivePlaylistView(null);
                          onRefreshPlaylists();
                          onRefreshLiked();
                        }}
                        className={`min-h-[34px] px-3.5 rounded-lg text-[12px] font-semibold transition-colors whitespace-nowrap ${
                          libraryTab === 'playlists'
                            ? 'bg-[#1DB954] text-black'
                            : 'text-[#B8C0CC] hover:text-white'
                        }`}
                      >
                        Playlists
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setLibraryTab('queue');
                          setActivePlaylistView(null);
                          onRefreshQueue();
                        }}
                        className={`min-h-[34px] px-3.5 rounded-lg text-[12px] font-semibold transition-colors whitespace-nowrap ${
                          libraryTab === 'queue'
                            ? 'bg-[#1DB954] text-black'
                            : 'text-[#B8C0CC] hover:text-white'
                        }`}
                      >
                        Queue
                      </button>
                    </div>
                  </div>
                  <div className="text-center pb-2 px-[76px] text-[11px] text-[#8E96A4] truncate">
                    {libraryTab === 'playlists' ? (
                      <>
                        <span className="font-mono tabular-nums">{playlists.length + 1}</span> collections
                        <span className="mx-1.5 text-white/30">·</span>
                        <span>{targetDeviceLabel}</span>
                      </>
                    ) : (
                      <>
                        <span className="font-mono tabular-nums">{queue.length}</span> up next
                        <span className="mx-1.5 text-white/30">·</span>
                        <span>{targetDeviceLabel}</span>
                      </>
                    )}
                  </div>
                </>
              )}

              {/* Scrollable List (Extra left padding pl-[64px] clears the Middle-Left Back button cleanly) */}
              <div className="watch-scroll flex-1 overflow-y-auto pl-[64px] pr-[38px] pb-[56px] space-y-2">
                {libraryTab === 'playlists' ? (
                  activePlaylistView === null ? (
                    <>
                      {/* TOP PINNED ITEM: LIKED SONGS */}
                      <button
                        type="button"
                        onClick={() => {
                          setActivePlaylistView('liked');
                          onRefreshLiked();
                        }}
                        className="w-full min-h-[58px] px-3 py-2 rounded-2xl bg-[#1DB954]/16 ring-1 ring-[#1DB954]/40 hover:bg-[#1DB954]/22 flex items-center space-x-3 text-left transition-colors active:scale-[0.98]"
                      >
                        <div className="w-[42px] h-[42px] rounded-xl bg-[#1DB954] flex items-center justify-center shrink-0 text-black">
                          <Heart className="w-5 h-5 fill-current" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-[14px] font-bold text-white truncate">Liked Songs</p>
                          <p className="text-[12px] text-[#B8E6C8] truncate">
                            {likedTotal} saved tracks
                          </p>
                        </div>
                        <ChevronRight className="w-4 h-4 text-[#1DB954] shrink-0" />
                      </button>

                      {/* RECONNECT NOTICE IF OLD TOKEN LACKS PLAYLIST SCOPE */}
                      {playlistsNeedsReconnect && isLiveMode && (
                        <button
                          type="button"
                          onClick={onConnectSpotify}
                          className="w-full min-h-[48px] px-3 py-2 rounded-2xl bg-white/[0.08] border border-[#1DB954]/40 text-center text-[12px] font-semibold text-[#1DB954] hover:bg-white/[0.12] transition-colors"
                        >
                          Reconnect Spotify to load Playlists
                        </button>
                      )}

                      {/* USER PLAYLISTS */}
                      {playlistsLoading && playlists.length === 0 ? (
                        <div className="py-8 flex flex-col items-center justify-center space-y-2 text-[#9AA2AE]">
                          <Loader2 className="w-5 h-5 animate-spin text-[#1DB954]" />
                          <span className="text-[12px]">Loading Playlists...</span>
                        </div>
                      ) : playlists.length === 0 && !playlistsNeedsReconnect ? (
                        <div className="py-6 px-3 text-center text-[12px] text-[#8E96A4]">
                          No playlists found in your Spotify library.
                        </div>
                      ) : (
                        playlists.map((pl) => (
                          <button
                            key={pl.id}
                            type="button"
                            onClick={() => {
                              setActivePlaylistView(pl);
                              onOpenPlaylist(pl.id);
                            }}
                            className="w-full min-h-[58px] px-3 py-2 rounded-2xl bg-white/[0.06] hover:bg-white/[0.12] flex items-center space-x-3 text-left transition-colors active:scale-[0.98]"
                          >
                            <div className="w-[42px] h-[42px] rounded-xl overflow-hidden shrink-0 bg-white/[0.08]">
                              <AlbumArt
                                src={pl.artworkUrl}
                                alt={pl.name}
                                className="w-full h-full"
                              />
                            </div>
                            <div className="min-w-0 flex-1">
                              <p className="text-[14px] font-semibold text-white truncate">
                                {pl.name}
                              </p>
                              <p className="text-[12px] text-[#9AA2AE] truncate">
                                {pl.trackCount} {pl.trackCount === 1 ? 'track' : 'tracks'}
                              </p>
                            </div>
                            <ChevronRight className="w-4 h-4 text-[#8E96A4] shrink-0" />
                          </button>
                        ))
                      )}
                    </>
                  ) : activePlaylistView === 'liked' ? (
                    /* LIKED SONGS TRACK LIST */
                    likedLoading && likedTracks.length === 0 ? (
                      <div className="py-12 flex flex-col items-center justify-center space-y-2 text-[#9AA2AE]">
                        <Loader2 className="w-5 h-5 animate-spin text-[#1DB954]" />
                        <span className="text-[12px]">Loading Liked Songs...</span>
                      </div>
                    ) : likedTracks.length === 0 ? (
                      <div className="py-10 px-4 text-center text-[12px] text-[#9AA2AE]">
                        {isLiveMode
                          ? 'No Liked Songs found in your Spotify library.'
                          : 'Tap the heart on a track or connect Spotify to browse your Liked Songs.'}
                      </div>
                    ) : (
                      <>
                        {likedTracks.map((item, idx) => {
                          const isCurrent = item.id === playback.track.id;
                          return (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() => {
                                onSelectTrack(item, likedTracks.slice(idx + 1, idx + 25));
                                setScreen('player');
                              }}
                              className={`w-full min-h-[58px] px-3 py-2 rounded-2xl flex items-center space-x-3 text-left transition-colors active:scale-[0.98] ${
                                isCurrent
                                  ? 'bg-[#1DB954]/16 ring-1 ring-[#1DB954]/40'
                                  : 'bg-white/[0.06] hover:bg-white/[0.11]'
                              }`}
                            >
                              <div className="w-[42px] h-[42px] rounded-xl overflow-hidden shrink-0">
                                <AlbumArt
                                  src={item.artworkUrl}
                                  alt={item.title}
                                  className="w-full h-full"
                                />
                              </div>
                              <div className="min-w-0 flex-1">
                                <p
                                  className={`text-[14px] font-semibold truncate ${
                                    isCurrent ? 'text-[#1DB954]' : 'text-white'
                                  }`}
                                >
                                  {item.title}
                                </p>
                                <p className="text-[12px] text-[#9AA2AE] truncate">{item.artist}</p>
                              </div>
                              <span className="font-mono tabular-nums text-[11px] text-[#8A93A2] shrink-0">
                                {formatTime(item.durationMs)}
                              </span>
                            </button>
                          );
                        })}

                        {likedHasMore && (
                          <button
                            type="button"
                            disabled={likedLoadingMore}
                            onClick={onLoadMoreLiked}
                            className="w-full min-h-[46px] mt-1 rounded-2xl bg-white/[0.08] hover:bg-white/[0.14] text-[12px] font-semibold text-white flex items-center justify-center space-x-2 transition-colors"
                          >
                            {likedLoadingMore ? (
                              <>
                                <Loader2 className="w-4 h-4 animate-spin text-[#1DB954]" />
                                <span>Loading...</span>
                              </>
                            ) : (
                              <span>Load more Liked Songs</span>
                            )}
                          </button>
                        )}
                      </>
                    )
                  ) : (
                    /* SELECTED PLAYLIST TRACK LIST */
                    playlistTracksLoading && playlistTracks.length === 0 ? (
                      <div className="py-12 flex flex-col items-center justify-center space-y-2 text-[#9AA2AE]">
                        <Loader2 className="w-5 h-5 animate-spin text-[#1DB954]" />
                        <span className="text-[12px]">Loading tracks...</span>
                      </div>
                    ) : playlistTracks.length === 0 ? (
                      <div className="py-10 px-4 text-center text-[12px] text-[#9AA2AE]">
                        No playable tracks in this playlist.
                      </div>
                    ) : (
                      <>
                        {playlistTracks.map((item, idx) => {
                          const isCurrent = item.id === playback.track.id;
                          return (
                            <button
                              key={`${item.id}-${idx}`}
                              type="button"
                              onClick={() => {
                                onSelectTrack(
                                  item,
                                  playlistTracks.slice(idx + 1, idx + 25),
                                  activePlaylistView.uri
                                );
                                setScreen('player');
                              }}
                              className={`w-full min-h-[58px] px-3 py-2 rounded-2xl flex items-center space-x-3 text-left transition-colors active:scale-[0.98] ${
                                isCurrent
                                  ? 'bg-[#1DB954]/16 ring-1 ring-[#1DB954]/40'
                                  : 'bg-white/[0.06] hover:bg-white/[0.11]'
                              }`}
                            >
                              <div className="w-[42px] h-[42px] rounded-xl overflow-hidden shrink-0">
                                <AlbumArt
                                  src={item.artworkUrl}
                                  alt={item.title}
                                  className="w-full h-full"
                                />
                              </div>
                              <div className="min-w-0 flex-1">
                                <p
                                  className={`text-[14px] font-semibold truncate ${
                                    isCurrent ? 'text-[#1DB954]' : 'text-white'
                                  }`}
                                >
                                  {item.title}
                                </p>
                                <p className="text-[12px] text-[#9AA2AE] truncate">{item.artist}</p>
                              </div>
                              <span className="font-mono tabular-nums text-[11px] text-[#8A93A2] shrink-0">
                                {formatTime(item.durationMs)}
                              </span>
                            </button>
                          );
                        })}

                        {playlistHasMore && (
                          <button
                            type="button"
                            disabled={playlistTracksLoadingMore}
                            onClick={() => onLoadMorePlaylistTracks(activePlaylistView.id)}
                            className="w-full min-h-[46px] mt-1 rounded-2xl bg-white/[0.08] hover:bg-white/[0.14] text-[12px] font-semibold text-white flex items-center justify-center space-x-2 transition-colors"
                          >
                            {playlistTracksLoadingMore ? (
                              <>
                                <Loader2 className="w-4 h-4 animate-spin text-[#1DB954]" />
                                <span>Loading...</span>
                              </>
                            ) : (
                              <span>Load more tracks</span>
                            )}
                          </button>
                        )}
                      </>
                    )
                  )
                ) : (
                  /* QUEUE TAB */
                  queue.map((item, idx) => {
                    const isCurrent = item.id === playback.track.id;
                    return (
                      <button
                        key={`${item.id}-${idx}`}
                        type="button"
                        onClick={() => {
                          onSelectTrack(item, queue.slice(idx + 1, idx + 25));
                          setScreen('player');
                        }}
                        className={`w-full min-h-[58px] px-3 py-2 rounded-2xl flex items-center space-x-3 text-left transition-colors active:scale-[0.98] ${
                          isCurrent
                            ? 'bg-[#1DB954]/16 ring-1 ring-[#1DB954]/40'
                            : 'bg-white/[0.06] hover:bg-white/[0.11]'
                        }`}
                      >
                        <div className="w-[42px] h-[42px] rounded-xl overflow-hidden shrink-0">
                          <AlbumArt
                            src={item.artworkUrl}
                            alt={item.title}
                            className="w-full h-full"
                          />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p
                            className={`text-[14px] font-semibold truncate ${
                              isCurrent ? 'text-[#1DB954]' : 'text-white'
                            }`}
                          >
                            {item.title}
                          </p>
                          <p className="text-[12px] text-[#9AA2AE] truncate">{item.artist}</p>
                        </div>
                        <span className="font-mono tabular-nums text-[11px] text-[#8A93A2] shrink-0">
                          {formatTime(item.durationMs)}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {/* SCREEN 3: SEARCH & REMOTE PLAY ON PHONE */}
          {screen === 'search' && (
            <div className="w-full h-full flex flex-col pt-[26px] pb-[24px]">
              <div className="text-center px-[76px] pb-2">
                <h2 className="text-[15px] font-bold text-white">Search</h2>
                <p className="text-[11px] text-[#8E96A4] truncate">
                  Play on {targetDeviceLabel}
                </p>
              </div>

              {/* Search Input */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  onSearchTracks(searchQuery);
                }}
                className="pl-[64px] pr-[38px] pb-2.5"
              >
                <div className="relative flex items-center h-[44px] rounded-2xl bg-white/[0.09] border border-white/12 focus-within:border-[#1DB954] transition-colors">
                  <Search className="w-4 h-4 text-[#9AA2AE] ml-3.5 shrink-0" />
                  <input
                    ref={searchInputRef}
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={isLiveMode ? 'Song, artist, album...' : 'Search preview tracks...'}
                    aria-label="Search Spotify tracks"
                    className="w-full h-full bg-transparent px-2.5 text-[14px] text-white placeholder:text-[#7F8896] focus:outline-none"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery('');
                        onClearSearch();
                        searchInputRef.current?.focus();
                      }}
                      aria-label="Clear search"
                      className="w-[40px] h-[40px] flex items-center justify-center text-[#9AA2AE] hover:text-white shrink-0"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </form>

              {/* Search Results List */}
              <div className="watch-scroll flex-1 overflow-y-auto pl-[64px] pr-[38px] pb-[56px] space-y-2">
                {searchLoading ? (
                  <div className="py-10 flex flex-col items-center justify-center space-y-2 text-[#9AA2AE]">
                    <Loader2 className="w-5 h-5 animate-spin text-[#1DB954]" />
                    <span className="text-[12px]">Searching Spotify...</span>
                  </div>
                ) : searchError ? (
                  <div className="py-8 px-4 text-center space-y-2">
                    <p className="text-[12px] text-[#F59E0B] leading-relaxed">{searchError}</p>
                    <button
                      type="button"
                      onClick={() => onSearchTracks(searchQuery)}
                      className="min-h-[38px] px-4 rounded-xl bg-white/[0.1] text-[12px] font-semibold text-white"
                    >
                      Try Again
                    </button>
                  </div>
                ) : !searchQuery.trim() ? (
                  <div className="py-10 px-4 text-center text-[12px] text-[#8E96A4] leading-relaxed">
                    Type a song or artist to play it immediately on{' '}
                    <span className="text-white font-medium">{targetDeviceLabel}</span>.
                  </div>
                ) : searchResults.length === 0 ? (
                  <div className="py-10 px-4 text-center text-[12px] text-[#8E96A4]">
                    No tracks found for &ldquo;{searchQuery.trim()}&rdquo;.
                  </div>
                ) : (
                  searchResults.map((item) => {
                    const isCurrent = item.id === playback.track.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          onSelectTrack(item);
                          setScreen('player');
                        }}
                        className={`w-full min-h-[58px] px-3 py-2 rounded-2xl flex items-center space-x-3 text-left transition-colors active:scale-[0.98] ${
                          isCurrent
                            ? 'bg-[#1DB954]/16 ring-1 ring-[#1DB954]/40'
                            : 'bg-white/[0.06] hover:bg-white/[0.11]'
                        }`}
                      >
                        <div className="w-[42px] h-[42px] rounded-xl overflow-hidden shrink-0">
                          <AlbumArt
                            src={item.artworkUrl}
                            alt={item.title}
                            className="w-full h-full"
                          />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p
                            className={`text-[14px] font-semibold truncate ${
                              isCurrent ? 'text-[#1DB954]' : 'text-white'
                            }`}
                          >
                            {item.title}
                          </p>
                          <p className="text-[12px] text-[#9AA2AE] truncate">{item.artist}</p>
                        </div>
                        <Play className="w-4 h-4 text-[#1DB954] fill-current shrink-0" />
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {/* SCREEN 4: VOLUME DIAL (Touch-accurate custom bar + debounced Spotify API control) */}
          {screen === 'volume' && (
            <div className="w-full h-full flex flex-col justify-between pt-[28px] pb-[34px] px-[68px]">
              <div className="text-center">
                <h2 className="text-[16px] font-bold text-white">Volume</h2>
              </div>

              <div className="flex flex-col items-center">
                <span className="font-mono tabular-nums text-[52px] font-semibold leading-none text-white">
                  {playback.volumePercent}
                  <span className="text-[22px] text-[#9AA2AE] ml-1">%</span>
                </span>
                <p className="mt-2.5 text-[12px] text-[#8E96A4] truncate max-w-[230px]">
                  {targetDeviceLabel}
                </p>

                {/* Custom Touch-Accurate Volume Bar (Works cleanly inside scaled Android 8.0 WebView) */}
                <div className="w-full max-w-[260px] mt-5" data-no-swipe="true">
                  <div
                    ref={volumeBarRef}
                    role="slider"
                    tabIndex={0}
                    aria-label="Volume slider"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={playback.volumePercent}
                    onMouseDown={handleVolumeMouseDown}
                    onTouchStart={handleVolumeTouch}
                    onTouchMove={handleVolumeTouch}
                    onKeyDown={(e) => {
                      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') onAdjustVolume(5);
                      if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') onAdjustVolume(-5);
                    }}
                    className="h-[32px] flex items-center cursor-pointer rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1DB954]"
                  >
                    <div className="relative w-full h-[8px] rounded-full bg-white/15 overflow-visible">
                      <div
                        className="h-full rounded-full bg-[#1DB954]"
                        style={{ width: `${playback.volumePercent}%` }}
                      />
                      <div
                        className="absolute w-[18px] h-[18px] rounded-full bg-white shadow-md ring-2 ring-[#1DB954]"
                        style={{
                          left: `${playback.volumePercent}%`,
                          top: '50%',
                          transform: 'translate(-50%, -50%)',
                        }}
                      />
                    </div>
                  </div>
                </div>

                {/* Big wrist-friendly - / Mute / + buttons */}
                <div className="flex items-center justify-center space-x-5 mt-5">
                  <button
                    type="button"
                    onClick={() => onAdjustVolume(-10)}
                    aria-label="Decrease volume"
                    className="w-[60px] h-[60px] rounded-full bg-white/[0.09] hover:bg-white/[0.16] active:scale-90 flex items-center justify-center text-white transition-transform"
                  >
                    <Minus className="w-6 h-6" />
                  </button>

                  <button
                    type="button"
                    onClick={handleToggleMute}
                    aria-label={playback.volumePercent === 0 ? 'Unmute' : 'Mute'}
                    className={`w-[54px] h-[54px] rounded-full flex items-center justify-center active:scale-90 transition-colors ${
                      playback.volumePercent === 0
                        ? 'bg-[#1DB954] text-black'
                        : 'bg-white/[0.08] text-white hover:bg-white/[0.15]'
                    }`}
                  >
                    {playback.volumePercent === 0 ? (
                      <VolumeX className="w-5 h-5" />
                    ) : (
                      <Volume2 className="w-5 h-5" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => onAdjustVolume(10)}
                    aria-label="Increase volume"
                    className="w-[60px] h-[60px] rounded-full bg-white/[0.09] hover:bg-white/[0.16] active:scale-90 flex items-center justify-center text-white transition-transform"
                  >
                    <Plus className="w-6 h-6" />
                  </button>
                </div>
              </div>

              <p
                className={`text-center text-[11px] leading-snug ${
                  volumeError || activeDeviceObj?.supportsVolume === false
                    ? 'text-[#F59E0B]'
                    : 'text-[#7D8592]'
                }`}
              >
                {volumeError
                  ? volumeError
                  : activeDeviceObj?.supportsVolume === false
                    ? 'This phone blocks remote Spotify volume'
                    : 'Tap or drag bar to adjust volume'}
              </p>
            </div>
          )}

          {/* SCREEN 5: DEVICES, MODES & SPOTIFY ACCOUNT */}
          {screen === 'devices' && (
            <div className="w-full h-full flex flex-col pt-[26px] pb-[28px]">
              <div className="text-center px-[76px] pb-3">
                <h2 className="text-[16px] font-bold text-white">Output & Modes</h2>
              </div>

              <div className="watch-scroll flex-1 overflow-y-auto pl-[64px] pr-[38px] pb-[48px] space-y-3">
                {/* Shuffle & Repeat Row */}
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={onToggleShuffle}
                    aria-pressed={playback.shuffle}
                    className={`min-h-[48px] px-3 rounded-2xl flex items-center justify-center space-x-2 text-[13px] font-semibold transition-colors active:scale-95 ${
                      playback.shuffle
                        ? 'bg-[#1DB954] text-black'
                        : 'bg-white/[0.08] text-white hover:bg-white/[0.14]'
                    }`}
                  >
                    <Shuffle className="w-4 h-4 shrink-0" />
                    <span className="whitespace-nowrap">Shuffle</span>
                  </button>

                  <button
                    type="button"
                    onClick={onCycleRepeat}
                    className={`min-h-[48px] px-3 rounded-2xl flex items-center justify-center space-x-2 text-[13px] font-semibold transition-colors active:scale-95 ${
                      playback.repeat !== 'off'
                        ? 'bg-[#1DB954] text-black'
                        : 'bg-white/[0.08] text-white hover:bg-white/[0.14]'
                    }`}
                  >
                    {playback.repeat === 'track' ? (
                      <Repeat1 className="w-4 h-4 shrink-0" />
                    ) : (
                      <Repeat className="w-4 h-4 shrink-0" />
                    )}
                    <span className="whitespace-nowrap">
                      {playback.repeat === 'off'
                        ? 'Repeat'
                        : playback.repeat === 'context'
                          ? 'All'
                          : 'Track'}
                    </span>
                  </button>
                </div>

                {/* Device list */}
                <div className="space-y-1.5">
                  {devices.length === 0 ? (
                    <div className="py-4 px-3 rounded-2xl bg-white/[0.05] text-center text-[12px] text-[#9AA2AE]">
                      No active Spotify devices found. Open Spotify on your phone to connect.
                    </div>
                  ) : (
                    devices.map((device) => {
                      const DeviceIcon = getDeviceIcon(device.type);
                      return (
                        <button
                          key={device.id}
                          type="button"
                          onClick={() => {
                            onTransferDevice(device.id);
                            setScreen('player');
                          }}
                          className={`w-full min-h-[54px] px-3.5 rounded-2xl flex items-center space-x-3 text-left transition-colors active:scale-[0.98] ${
                            device.isActive
                              ? 'bg-[#1DB954]/16 ring-1 ring-[#1DB954]/40 text-[#1DB954]'
                              : 'bg-white/[0.06] hover:bg-white/[0.12] text-white'
                          }`}
                        >
                          <DeviceIcon className="w-[18px] h-[18px] shrink-0" />
                          <div className="min-w-0 flex-1">
                            <p className="text-[13px] font-semibold truncate">{device.name}</p>
                            <p className="text-[11px] text-[#8E96A4]">{device.type}</p>
                          </div>
                          {device.isActive && (
                            <span className="text-[11px] font-semibold text-[#1DB954] shrink-0">
                              Active
                            </span>
                          )}
                        </button>
                      );
                    })
                  )}
                </div>

                {/* Connect / Disconnect Spotify directly from watch */}
                <button
                  type="button"
                  disabled={isConnecting}
                  onClick={isLiveMode ? onDisconnectSpotify : onConnectSpotify}
                  className={`w-full min-h-[48px] rounded-2xl text-[13px] font-semibold transition-colors active:scale-95 ${
                    isLiveMode
                      ? 'bg-white/[0.08] text-[#E5E9F0] hover:bg-white/[0.14]'
                      : 'bg-[#1DB954] text-black hover:bg-[#1ED760]'
                  }`}
                >
                  {isConnecting
                    ? 'Opening Spotify...'
                    : isLiveMode
                      ? 'Disconnect Spotify'
                      : 'Connect Spotify'}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
