import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { App as CapacitorApp } from '@capacitor/app';
import {
  Bluetooth,
  BluetoothConnected,
  ChevronLeft,
  ChevronRight,
  Delete,
  Heart,
  Keyboard,
  Laptop,
  ListMusic,
  Loader2,
  Minus,
  Pause,
  Play,
  Plus,
  RefreshCw,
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
  BluetoothDeviceItem,
  BluetoothStatus,
  ConnectionMode,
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
  btStatus: BluetoothStatus;
  btPairedDevices: BluetoothDeviceItem[];
  btLoadingDevices: boolean;
  connectionMode: ConnectionMode;
  useBluetoothForVolume: boolean;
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
  onRefreshBtDevices: () => void;
  onConnectBtDevice: (address?: string) => void;
  onDisconnectBt: () => void;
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

// Target display: 466 x 466 px @ 1.75" (376.58 PPI = 14.83 px/mm)
const SIZE = 466;
const RING_RADIUS = 225;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const VOL_ARC_RADIUS = 213;
const VOL_ARC_SWEEP = 108;

const RECENT_SEARCHES_KEY = 'pulse466_recent_searches_v1';

const KEYBOARD_ALPHA_ROWS = [
  ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'],
  ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l'],
  ['z', 'x', 'c', 'v', 'b', 'n', 'm'],
];

const KEYBOARD_NUM_ROWS = [
  ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'],
  ['-', '/', '&', "'", '!', '?', '.', ',', '+'],
  ['(', ')', ':', '@', '#', '$', '*'],
];

function loadRecentSearches(): string[] {
  try {
    const raw = window.localStorage.getItem(RECENT_SEARCHES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).slice(0, 6);
  } catch {
    return [];
  }
}

function saveRecentSearch(query: string): string[] {
  const trimmed = query.trim();
  if (!trimmed) return loadRecentSearches();
  const prev = loadRecentSearches().filter((q) => q.toLowerCase() !== trimmed.toLowerCase());
  const next = [trimmed, ...prev].slice(0, 6);
  try {
    window.localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
  return next;
}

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
  btStatus,
  btPairedDevices,
  btLoadingDevices,
  connectionMode,
  useBluetoothForVolume,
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
  onRefreshBtDevices,
  onConnectBtDevice,
  onDisconnectBt,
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
  const [showBtPicker, setShowBtPicker] = useState(false);

  // Search & Circular-Safe In-App Watch Keyboard state
  const [searchQuery, setSearchQuery] = useState('');
  const [showWatchKeyboard, setShowWatchKeyboard] = useState(false);
  const [useSystemKeyboard, setUseSystemKeyboard] = useState(false);
  const [keyboardNumbersMode, setKeyboardNumbersMode] = useState(false);
  const [recentSearches, setRecentSearches] = useState<string[]>(() => loadRecentSearches());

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
    if (screen === 'search' && showWatchKeyboard) {
      setShowWatchKeyboard(false);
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
  }, [activePlaylistView, aodMode, libraryTab, onExitAod, screen, showExitConfirm, showWatchKeyboard]);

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
    }, 340);
    return () => window.clearTimeout(timer);
  }, [onClearSearch, onSearchTracks, screen, searchQuery]);

  // Only auto-focus native <input> when user explicitly switches to System Keyboard (or on desktop)
  useEffect(() => {
    if (screen === 'search' && useSystemKeyboard) {
      const id = window.setTimeout(() => searchInputRef.current?.focus(), 60);
      return () => window.clearTimeout(id);
    }
  }, [screen, useSystemKeyboard]);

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
    // Never auto-trigger Android's fullscreen keyboard on open; let user tap bar (Watch KB) or recent chip
    setShowWatchKeyboard(false);
    setUseSystemKeyboard(false);
    setKeyboardNumbersMode(false);
    setScreen('search');
  };

  const submitSearchNow = (queryToRun?: string) => {
    const active = (queryToRun ?? searchQuery).trim();
    setShowWatchKeyboard(false);
    if (!active) return;
    setRecentSearches(saveRecentSearch(active));
    onSearchTracks(active);
  };

  const handleWatchKeyPress = (key: string) => {
    setSearchQuery((prev) => (prev.length >= 60 ? prev : prev + key));
  };

  const handleWatchBackspace = () => {
    setSearchQuery((prev) => prev.slice(0, -1));
  };

  const openDevices = (expandBt = false) => {
    onRefreshDevices();
    onRefreshBtDevices();
    if (expandBt) {
      setShowBtPicker(true);
    }
    setScreen('devices');
  };

  const openVolume = () => {
    onRefreshDevices();
    setScreen('volume');
  };

  const shapeRadiusClass = shape === 'round' ? 'rounded-full' : 'rounded-[44px]';
  const showMiddleLeftBack = !aodMode && screen !== 'player' && !showExitConfirm && !(screen === 'search' && showWatchKeyboard);
  const activeKeyRows = keyboardNumbersMode ? KEYBOARD_NUM_ROWS : KEYBOARD_ALPHA_ROWS;

  return (
    <div
      onWheel={handleWheel}
      onTouchStart={handleContainerTouchStart}
      onTouchEnd={handleContainerTouchEnd}
      role="region"
      aria-label="466 by 466 Android Spotify Controller (376.58 PPI calibrated)"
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
            className="absolute right-[32px] bg-black/92 border border-white/15 px-3 py-1.5 rounded-xl font-mono tabular-nums text-[16px] font-semibold text-white"
            style={{ top: '50%', transform: 'translateY(-50%)' }}
          >
            {playback.volumePercent}%
          </div>
        </div>
      )}

      {/* Optional Circular Safe-Zone Guide (329x329 inscribed square) */}
      {showSafeZone && (
        <div
          className="pointer-events-none absolute inset-0 z-40 flex items-center justify-center"
          aria-hidden="true"
        >
          <div className="w-[329px] h-[329px] border border-dashed border-[#1DB954]/60 relative">
            <span className="absolute -top-5 left-0 font-mono text-[11px] text-[#1DB954]/80">
              329 × 329 safe inset · 376.58 PPI
            </span>
          </div>
        </div>
      )}

      {/* MIDDLE-LEFT BACK BUTTON (48px / 3.24mm target at widest horizontal chord — never clips on round screens) */}
      {showMiddleLeftBack && (
        <button
          type="button"
          onClick={handleBack}
          aria-label="Go back"
          className="absolute left-[12px] z-30 w-[48px] h-[48px] rounded-full bg-[#161A20]/95 hover:bg-[#232933] border border-white/22 shadow-[0_4px_16px_rgba(0,0,0,0.85)] flex items-center justify-center text-white active:scale-90 transition-transform"
          style={{ top: '50%', transform: 'translateY(-50%)' }}
        >
          <ChevronLeft className="w-6 h-6" />
        </button>
      )}

      {/* EXIT CONFIRMATION POPUP (Triggered by Back gesture / hardware Back on Home screen) */}
      {showExitConfirm && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="exit-dialog-title"
          className="absolute inset-0 z-50 bg-black/88 flex items-center justify-center px-[50px]"
        >
          <div className="w-full max-w-[310px] rounded-3xl bg-[#15181E] border border-white/15 p-6 text-center shadow-[0_18px_44px_rgba(0,0,0,0.9)]">
            <h2 id="exit-dialog-title" className="text-[20px] font-bold text-white">
              Exit Spotty Watch?
            </h2>
            <p className="mt-2.5 text-[14px] text-[#A4ACB8] leading-relaxed">
              Spotify playback on your phone will continue running.
            </p>
            <div className="mt-5 grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setShowExitConfirm(false)}
                className="min-h-[52px] rounded-2xl bg-white/[0.11] hover:bg-white/[0.18] text-[15px] font-semibold text-white active:scale-95 transition-colors"
              >
                Stay
              </button>
              <button
                type="button"
                onClick={handleConfirmExit}
                className="min-h-[52px] rounded-2xl bg-[#1DB954] hover:bg-[#1ED760] text-[15px] font-semibold text-black active:scale-95 transition-colors"
              >
                Exit
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ALWAYS-ON DISPLAY (AOD) LOW-POWER VIEW (376.58 PPI calibrated) */}
      {aodMode ? (
        <div
          onClick={onExitAod}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') onExitAod();
          }}
          aria-label="Wake display from Always-On mode"
          className="relative z-10 w-full h-full flex flex-col items-center justify-center px-[56px] text-center cursor-pointer"
        >
          <span className="font-mono tabular-nums text-[48px] font-normal tracking-tight text-white/92 leading-none">
            {clockText}
          </span>
          <p className="mt-5 text-[20px] font-semibold text-white/85 truncate max-w-[310px]">
            {playback.track.title}
          </p>
          <p className="mt-1.5 text-[15px] text-white/50 truncate max-w-[270px]">
            {playback.track.artist}
          </p>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onTogglePlay();
            }}
            aria-label={playback.isPlaying ? 'Pause' : 'Play'}
            className="mt-7 w-[72px] h-[72px] rounded-full border border-white/25 flex items-center justify-center text-white/90 active:scale-95 transition-transform"
          >
            {playback.isPlaying ? (
              <Pause className="w-7 h-7" strokeWidth={2} />
            ) : (
              <Play className="w-7 h-7 translate-x-0.5" strokeWidth={2} />
            )}
          </button>
          <span className="mt-5 text-[13px] text-white/40">Tap anywhere to wake</span>
        </div>
      ) : (
        <div className="relative z-10 w-full h-full flex flex-col">
          {/* SCREEN 1: NOW PLAYING (Recalibrated for 1.75" 466×466 @ 376.58 PPI) */}
          {screen === 'player' && (
            <div className="w-full h-full flex flex-col justify-between pt-[18px] pb-[20px]">
              {/* Top Curve Header: 12-Hour Digital Clock & Hybrid Source */}
              <div className="flex items-center justify-center space-x-2 text-[14px] tracking-[0.01em]">
                <span className="font-mono tabular-nums font-semibold text-[#F5F7FA]">
                  {clockText}
                </span>
                <span className="text-white/35" aria-hidden="true">
                  ·
                </span>
                {connectionMode === 'hybrid' ? (
                  <span className="inline-flex items-center space-x-1 text-[#1DB954] font-semibold">
                    <BluetoothConnected className="w-3.5 h-3.5" />
                    <span>BT + Spotify</span>
                  </span>
                ) : connectionMode === 'bluetooth' ? (
                  <span className="inline-flex items-center space-x-1 text-[#1DB954] font-semibold">
                    <BluetoothConnected className="w-3.5 h-3.5" />
                    <span>Bluetooth</span>
                  </span>
                ) : (
                  <span className="text-[#A8B0BC] font-medium">
                    {isLiveMode ? 'Spotify' : 'Preview'}
                  </span>
                )}
              </div>

              {/* Centered Track Info Stack (Album Art + Title + Artist + Time with generous 376.58 PPI spacing) */}
              <div className="px-[48px] flex flex-col items-center text-center">
                <div className="w-[68px] h-[68px] rounded-2xl overflow-hidden shrink-0 ring-1 ring-white/15 shadow-[0_6px_18px_rgba(0,0,0,0.65)]">
                  <AlbumArt
                    src={playback.track.artworkUrl}
                    alt={`${playback.track.title} cover art`}
                    className="w-full h-full"
                  />
                </div>
                <h1 className="mt-2.5 text-[20px] font-bold leading-snug text-white truncate max-w-[320px] tracking-[0.01em]">
                  {playback.track.title}
                </h1>
                <p className="mt-1 text-[15px] font-medium text-[#B8C0CC] truncate max-w-[290px]">
                  {playback.track.artist}
                </p>
                <button
                  type="button"
                  onClick={() => setShowRemaining((prev) => !prev)}
                  className="mt-1.5 font-mono tabular-nums text-[13px] text-[#969FAE] hover:text-white transition-colors"
                  title="Toggle elapsed or remaining time"
                >
                  {formatTime(playback.progressMs)}
                  <span className="mx-1.5 text-white/35">/</span>
                  {showRemaining
                    ? `-${formatTime(Math.max(0, playback.track.durationMs - playback.progressMs))}`
                    : formatTime(playback.track.durationMs)}
                </button>
              </div>

              {/* Interactive Touch Seek Bar */}
              <div className="px-[56px]" data-no-swipe="true">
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
                  <div className="relative w-full h-[6px] rounded-full bg-white/16 overflow-visible">
                    <div
                      className="h-full rounded-full bg-[#1DB954]"
                      style={{ width: `${progressRatio * 100}%` }}
                    />
                    <div
                      className="absolute w-[15px] h-[15px] rounded-full bg-white shadow-md"
                      style={{
                        left: `${progressRatio * 100}%`,
                        top: '50%',
                        transform: 'translate(-50%, -50%)',
                      }}
                    />
                  </div>
                </div>
              </div>

              {/* Primary Ergonomic Thumb Transport Controls (62px / 80px / 62px with generous 32px separation) */}
              <div className="flex items-center justify-center px-[26px]">
                <button
                  type="button"
                  onClick={onPrevious}
                  aria-label="Previous track"
                  className="w-[62px] h-[62px] rounded-full bg-white/[0.1] hover:bg-white/[0.16] active:scale-90 text-white flex items-center justify-center transition-[transform,background-color] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1DB954]"
                >
                  <SkipBack className="w-7 h-7 fill-current" />
                </button>

                <button
                  type="button"
                  onClick={onTogglePlay}
                  aria-label={playback.isPlaying ? 'Pause' : 'Play'}
                  style={{ marginLeft: '32px', marginRight: '32px' }}
                  className="w-[80px] h-[80px] rounded-full bg-[#1DB954] hover:bg-[#1ED760] active:scale-92 text-black flex items-center justify-center shadow-[0_8px_24px_rgba(29,185,84,0.34)] transition-[transform,background-color] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                >
                  {playback.isPlaying ? (
                    <Pause className="w-9 h-9 fill-current" />
                  ) : (
                    <Play className="w-9 h-9 fill-current translate-x-0.5" />
                  )}
                </button>

                <button
                  type="button"
                  onClick={onNext}
                  aria-label="Next track"
                  className="w-[62px] h-[62px] rounded-full bg-white/[0.1] hover:bg-white/[0.16] active:scale-90 text-white flex items-center justify-center transition-[transform,background-color] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1DB954]"
                >
                  <SkipForward className="w-7 h-7 fill-current" />
                </button>
              </div>

              {/* Lower Secondary Arc Controls (5x 50px targets with crisp 10px spacing inside circular chord) */}
              <div className="flex items-center justify-center space-x-2.5 px-[42px]">
                <button
                  type="button"
                  onClick={onToggleLike}
                  aria-label={playback.isLiked ? 'Remove from Liked Songs' : 'Save to Liked Songs'}
                  aria-pressed={playback.isLiked}
                  title="Like track"
                  className={`w-[50px] h-[50px] rounded-full flex items-center justify-center active:scale-90 transition-[transform,background-color,color] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1DB954] ${
                    playback.isLiked
                      ? 'bg-[#1DB954]/20 text-[#1DB954]'
                      : 'bg-white/[0.08] text-[#C8CFD9] hover:bg-white/[0.14] hover:text-white'
                  }`}
                >
                  <Heart
                    className={`w-[22px] h-[22px] ${playback.isLiked ? 'fill-current' : ''}`}
                  />
                </button>

                <button
                  type="button"
                  onClick={openSearch}
                  aria-label="Search tracks"
                  title="Search Spotify"
                  className="w-[50px] h-[50px] rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-[#C8CFD9] hover:text-white flex items-center justify-center active:scale-90 transition-[transform,background-color,color] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1DB954]"
                >
                  <Search className="w-[22px] h-[22px]" />
                </button>

                <button
                  type="button"
                  onClick={() => openLibrary('playlists')}
                  aria-label="Playlists and Queue"
                  title="Playlists & Queue"
                  className="w-[50px] h-[50px] rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-[#C8CFD9] hover:text-white flex items-center justify-center active:scale-90 transition-[transform,background-color,color] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1DB954]"
                >
                  <ListMusic className="w-[22px] h-[22px]" />
                </button>

                <button
                  type="button"
                  onClick={openVolume}
                  aria-label={`Volume ${playback.volumePercent} percent`}
                  title="Volume"
                  className="w-[50px] h-[50px] rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-[#C8CFD9] hover:text-white flex items-center justify-center active:scale-90 transition-[transform,background-color,color] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1DB954]"
                >
                  {playback.volumePercent === 0 ? (
                    <VolumeX className="w-[22px] h-[22px]" />
                  ) : (
                    <Volume2 className="w-[22px] h-[22px]" />
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => openDevices(false)}
                  aria-label="Devices and playback options"
                  title="Devices & Modes"
                  className={`w-[50px] h-[50px] rounded-full flex items-center justify-center active:scale-90 transition-[transform,background-color,color] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1DB954] ${
                    btStatus.connected
                      ? 'bg-[#1DB954]/20 text-[#1DB954]'
                      : 'bg-white/[0.08] hover:bg-white/[0.14] text-[#C8CFD9] hover:text-white'
                  }`}
                >
                  {btStatus.connected ? (
                    <BluetoothConnected className="w-[22px] h-[22px]" />
                  ) : (
                    <Smartphone className="w-[22px] h-[22px]" />
                  )}
                </button>
              </div>

              {/* Bottom Output Device Anchor */}
              <div className="flex justify-center px-[96px]">
                <button
                  type="button"
                  onClick={() => {
                    if (isNativeApp && !isLiveMode && !btStatus.connected) {
                      onConnectSpotify();
                    } else {
                      openDevices(false);
                    }
                  }}
                  className={`min-h-[28px] px-3 text-[13px] font-medium truncate max-w-[230px] transition-colors ${
                    isNativeApp && !isLiveMode && !btStatus.connected
                      ? 'text-[#1DB954] hover:text-[#1ED760]'
                      : 'text-[#A4ACB8] hover:text-white'
                  }`}
                >
                  {feedback
                    ? feedback
                    : btStatus.connected && !isLiveMode
                      ? `${btStatus.deviceName || 'Phone'} (BT Offline)`
                      : isNativeApp && !isLiveMode
                        ? isConnecting
                          ? 'Opening Spotify...'
                          : 'Tap to Connect Spotify'
                        : noActiveDevice && !btStatus.connected
                          ? 'Open Spotify on your phone'
                          : targetDeviceLabel}
                </button>
              </div>
            </div>
          )}

          {/* SCREEN 2: PLAYLISTS (with Liked Songs pinned on top) & QUEUE */}
          {screen === 'queue' && (
            <div className="w-full h-full flex flex-col pt-[26px] pb-[24px]">
              {libraryTab === 'playlists' && activePlaylistView !== null ? (
                <div className="text-center px-[76px] pb-2.5">
                  <h2 className="text-[17px] font-bold text-white truncate">
                    {activePlaylistView === 'liked' ? 'Liked Songs' : activePlaylistView.name}
                  </h2>
                  <p className="mt-0.5 text-[12px] text-[#969FAE] truncate">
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
                    <div className="flex items-center p-1 rounded-xl bg-white/[0.09]">
                      <button
                        type="button"
                        onClick={() => {
                          setLibraryTab('playlists');
                          setActivePlaylistView(null);
                          onRefreshPlaylists();
                          onRefreshLiked();
                        }}
                        className={`min-h-[40px] px-4 rounded-lg text-[14px] font-semibold transition-colors whitespace-nowrap ${
                          libraryTab === 'playlists'
                            ? 'bg-[#1DB954] text-black'
                            : 'text-[#C2C9D4] hover:text-white'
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
                        className={`min-h-[40px] px-4 rounded-lg text-[14px] font-semibold transition-colors whitespace-nowrap ${
                          libraryTab === 'queue'
                            ? 'bg-[#1DB954] text-black'
                            : 'text-[#C2C9D4] hover:text-white'
                        }`}
                      >
                        Queue
                      </button>
                    </div>
                  </div>
                  <div className="text-center pb-2 px-[76px] text-[12px] text-[#969FAE] truncate">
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

              {/* Scrollable List (pl-[68px] clears 48px Middle-Left Back button cleanly) */}
              <div className="watch-scroll flex-1 overflow-y-auto pl-[68px] pr-[34px] pb-[58px] space-y-2.5">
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
                        className="w-full min-h-[66px] px-3 py-2.5 rounded-2xl bg-[#1DB954]/18 ring-1 ring-[#1DB954]/45 hover:bg-[#1DB954]/24 flex items-center space-x-3 text-left transition-colors active:scale-[0.98]"
                      >
                        <div className="w-[46px] h-[46px] rounded-xl bg-[#1DB954] flex items-center justify-center shrink-0 text-black">
                          <Heart className="w-6 h-6 fill-current" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-[16px] font-bold text-white truncate">Liked Songs</p>
                          <p className="text-[13px] text-[#C2F0D2] truncate">
                            {likedTotal} saved tracks
                          </p>
                        </div>
                        <ChevronRight className="w-5 h-5 text-[#1DB954] shrink-0" />
                      </button>

                      {/* RECONNECT NOTICE IF OLD TOKEN LACKS PLAYLIST SCOPE */}
                      {playlistsNeedsReconnect && isLiveMode && (
                        <button
                          type="button"
                          onClick={onConnectSpotify}
                          className="w-full min-h-[54px] px-3 py-2 rounded-2xl bg-white/[0.08] border border-[#1DB954]/45 text-center text-[13px] font-semibold text-[#1DB954] hover:bg-white/[0.12] transition-colors"
                        >
                          Reconnect Spotify to load Playlists
                        </button>
                      )}

                      {/* USER PLAYLISTS */}
                      {playlistsLoading && playlists.length === 0 ? (
                        <div className="py-8 flex flex-col items-center justify-center space-y-2 text-[#A4ACB8]">
                          <Loader2 className="w-6 h-6 animate-spin text-[#1DB954]" />
                          <span className="text-[13px]">Loading Playlists...</span>
                        </div>
                      ) : playlists.length === 0 && !playlistsNeedsReconnect ? (
                        <div className="py-6 px-3 text-center text-[13px] text-[#969FAE]">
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
                            className="w-full min-h-[66px] px-3 py-2.5 rounded-2xl bg-white/[0.07] hover:bg-white/[0.13] flex items-center space-x-3 text-left transition-colors active:scale-[0.98]"
                          >
                            <div className="w-[46px] h-[46px] rounded-xl overflow-hidden shrink-0 bg-white/[0.08]">
                              <AlbumArt
                                src={pl.artworkUrl}
                                alt={pl.name}
                                className="w-full h-full"
                              />
                            </div>
                            <div className="min-w-0 flex-1">
                              <p className="text-[16px] font-semibold text-white truncate">
                                {pl.name}
                              </p>
                              <p className="text-[13px] text-[#A4ACB8] truncate">
                                {pl.trackCount} {pl.trackCount === 1 ? 'track' : 'tracks'}
                              </p>
                            </div>
                            <ChevronRight className="w-5 h-5 text-[#969FAE] shrink-0" />
                          </button>
                        ))
                      )}
                    </>
                  ) : activePlaylistView === 'liked' ? (
                    /* LIKED SONGS TRACK LIST */
                    likedLoading && likedTracks.length === 0 ? (
                      <div className="py-12 flex flex-col items-center justify-center space-y-2 text-[#A4ACB8]">
                        <Loader2 className="w-6 h-6 animate-spin text-[#1DB954]" />
                        <span className="text-[13px]">Loading Liked Songs...</span>
                      </div>
                    ) : likedTracks.length === 0 ? (
                      <div className="py-10 px-4 text-center text-[13px] text-[#A4ACB8]">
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
                              className={`w-full min-h-[66px] px-3 py-2.5 rounded-2xl flex items-center space-x-3 text-left transition-colors active:scale-[0.98] ${
                                isCurrent
                                  ? 'bg-[#1DB954]/18 ring-1 ring-[#1DB954]/45'
                                  : 'bg-white/[0.07] hover:bg-white/[0.12]'
                              }`}
                            >
                              <div className="w-[46px] h-[46px] rounded-xl overflow-hidden shrink-0">
                                <AlbumArt
                                  src={item.artworkUrl}
                                  alt={item.title}
                                  className="w-full h-full"
                                />
                              </div>
                              <div className="min-w-0 flex-1">
                                <p
                                  className={`text-[15px] font-semibold truncate ${
                                    isCurrent ? 'text-[#1DB954]' : 'text-white'
                                  }`}
                                >
                                  {item.title}
                                </p>
                                <p className="text-[13px] text-[#A4ACB8] truncate">{item.artist}</p>
                              </div>
                              <span className="font-mono tabular-nums text-[12px] text-[#969FAE] shrink-0">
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
                            className="w-full min-h-[52px] mt-1 rounded-2xl bg-white/[0.09] hover:bg-white/[0.15] text-[14px] font-semibold text-white flex items-center justify-center space-x-2 transition-colors"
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
                      <div className="py-12 flex flex-col items-center justify-center space-y-2 text-[#A4ACB8]">
                        <Loader2 className="w-6 h-6 animate-spin text-[#1DB954]" />
                        <span className="text-[13px]">Loading tracks...</span>
                      </div>
                    ) : playlistTracks.length === 0 ? (
                      <div className="py-10 px-4 text-center text-[13px] text-[#A4ACB8]">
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
                              className={`w-full min-h-[66px] px-3 py-2.5 rounded-2xl flex items-center space-x-3 text-left transition-colors active:scale-[0.98] ${
                                isCurrent
                                  ? 'bg-[#1DB954]/18 ring-1 ring-[#1DB954]/45'
                                  : 'bg-white/[0.07] hover:bg-white/[0.12]'
                              }`}
                            >
                              <div className="w-[46px] h-[46px] rounded-xl overflow-hidden shrink-0">
                                <AlbumArt
                                  src={item.artworkUrl}
                                  alt={item.title}
                                  className="w-full h-full"
                                />
                              </div>
                              <div className="min-w-0 flex-1">
                                <p
                                  className={`text-[15px] font-semibold truncate ${
                                    isCurrent ? 'text-[#1DB954]' : 'text-white'
                                  }`}
                                >
                                  {item.title}
                                </p>
                                <p className="text-[13px] text-[#A4ACB8] truncate">{item.artist}</p>
                              </div>
                              <span className="font-mono tabular-nums text-[12px] text-[#969FAE] shrink-0">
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
                            className="w-full min-h-[52px] mt-1 rounded-2xl bg-white/[0.09] hover:bg-white/[0.15] text-[14px] font-semibold text-white flex items-center justify-center space-x-2 transition-colors"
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
                        className={`w-full min-h-[66px] px-3 py-2.5 rounded-2xl flex items-center space-x-3 text-left transition-colors active:scale-[0.98] ${
                          isCurrent
                            ? 'bg-[#1DB954]/18 ring-1 ring-[#1DB954]/45'
                            : 'bg-white/[0.07] hover:bg-white/[0.12]'
                        }`}
                      >
                        <div className="w-[46px] h-[46px] rounded-xl overflow-hidden shrink-0">
                          <AlbumArt
                            src={item.artworkUrl}
                            alt={item.title}
                            className="w-full h-full"
                          />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p
                            className={`text-[15px] font-semibold truncate ${
                              isCurrent ? 'text-[#1DB954]' : 'text-white'
                            }`}
                          >
                            {item.title}
                          </p>
                          <p className="text-[13px] text-[#A4ACB8] truncate">{item.artist}</p>
                        </div>
                        <span className="font-mono tabular-nums text-[12px] text-[#969FAE] shrink-0">
                          {formatTime(item.durationMs)}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {/* SCREEN 3: SEARCH WITH CIRCULAR-SAFE IN-APP WATCH KEYBOARD (Avoids Android 8.0 Fullscreen IME) */}
          {screen === 'search' && (
            <div className="w-full h-full flex flex-col pt-[24px] pb-[20px]">
              {/* Top Header + Keyboard Mode Switcher */}
              <div className="text-center px-[76px] pb-2">
                <div className="flex items-center justify-center space-x-2">
                  <h2 className="text-[17px] font-bold text-white">Search</h2>
                  <button
                    type="button"
                    onClick={() => {
                      const nextSys = !useSystemKeyboard;
                      setUseSystemKeyboard(nextSys);
                      if (nextSys) {
                        setShowWatchKeyboard(false);
                      } else {
                        setShowWatchKeyboard(true);
                      }
                    }}
                    className="min-h-[28px] px-2.5 rounded-lg bg-white/[0.1] hover:bg-white/[0.16] text-[11px] font-semibold text-[#C8CFD9] flex items-center space-x-1 transition-colors"
                    title="Switch between built-in circular Watch Keyboard and Android System/Voice Keyboard"
                  >
                    <Keyboard className="w-3.5 h-3.5 text-[#1DB954]" />
                    <span>{useSystemKeyboard ? 'Watch KB' : 'Sys KB'}</span>
                  </button>
                </div>
                <p className="mt-0.5 text-[12px] text-[#969FAE] truncate">
                  Play on {targetDeviceLabel}
                </p>
              </div>

              {/* Search Bar (Tapping opens Circular-Safe Watch KB by default; real <input> only in Sys KB mode) */}
              <div
                className={showWatchKeyboard ? 'px-[58px] pb-2' : 'pl-[68px] pr-[34px] pb-2.5'}
              >
                {useSystemKeyboard ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      submitSearchNow();
                    }}
                    className="relative flex items-center h-[48px] rounded-2xl bg-white/[0.1] border border-[#1DB954]/70"
                  >
                    <Search className="w-4 h-4 text-[#A4ACB8] ml-3.5 shrink-0" />
                    <input
                      ref={searchInputRef}
                      type="search"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="System / Voice keyboard..."
                      aria-label="Search Spotify tracks"
                      className="w-full h-full bg-transparent px-2.5 text-[15px] text-white placeholder:text-[#8E96A4] focus:outline-none"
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
                        className="w-[42px] h-[42px] flex items-center justify-center text-[#A4ACB8] hover:text-white shrink-0"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    )}
                  </form>
                ) : (
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => setShowWatchKeyboard(true)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') setShowWatchKeyboard(true);
                    }}
                    aria-label="Tap to type with Watch Keyboard"
                    className={`relative flex items-center h-[48px] rounded-2xl bg-white/[0.1] border transition-colors cursor-pointer ${
                      showWatchKeyboard ? 'border-[#1DB954]' : 'border-white/15'
                    }`}
                  >
                    <Search className="w-4 h-4 text-[#1DB954] ml-3.5 shrink-0" />
                    <div className="min-w-0 flex-1 px-2.5 text-[16px] truncate">
                      {searchQuery ? (
                        <span className="text-white font-medium">
                          {searchQuery}
                          {showWatchKeyboard && (
                            <span className="inline-block w-[2px] h-[16px] bg-[#1DB954] ml-0.5 align-middle" />
                          )}
                        </span>
                      ) : (
                        <span className="text-[#8E96A4]">
                          {showWatchKeyboard ? 'Type below...' : 'Tap to type song...'}
                        </span>
                      )}
                    </div>
                    {searchQuery && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSearchQuery('');
                          onClearSearch();
                        }}
                        aria-label="Clear search"
                        className="w-[42px] h-[42px] flex items-center justify-center text-[#A4ACB8] hover:text-white shrink-0"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* CIRCULAR-SAFE BUILT-IN WATCH KEYBOARD (Zero fullscreen hijack, zero bezel cutoff!) */}
              {showWatchKeyboard && !useSystemKeyboard ? (
                <div
                  className="flex-1 flex flex-col items-center justify-between pt-1 pb-2"
                  data-no-swipe="true"
                >
                  {/* Live preview status strip */}
                  <div className="text-[12px] text-[#969FAE] h-[18px] flex items-center justify-center">
                    {searchLoading ? (
                      <span className="text-[#1DB954]">Searching...</span>
                    ) : searchQuery.trim() && searchResults.length > 0 ? (
                      <button
                        type="button"
                        onClick={() => submitSearchNow()}
                        className="text-[#1DB954] font-semibold"
                      >
                        {searchResults.length} tracks ready · Tap Go
                      </button>
                    ) : (
                      <span>Watch Keyboard · Text stays visible</span>
                    )}
                  </div>

                  {/* Tapered rows matching 466px circular screen chord */}
                  <div className="w-full flex flex-col items-center space-y-1.5">
                    {/* Row 1 (10 keys at equator: 10*39 + 9*3 = 417px inside 458px chord) */}
                    <div className="flex items-center justify-center space-x-[3px]">
                      {activeKeyRows[0].map((key) => (
                        <button
                          key={key}
                          type="button"
                          onClick={() => handleWatchKeyPress(key)}
                          className="w-[39px] h-[46px] rounded-xl bg-[#1C2028] active:bg-[#1DB954] active:text-black text-[17px] font-semibold text-white flex items-center justify-center"
                        >
                          {key}
                        </button>
                      ))}
                    </div>

                    {/* Row 2 (9 keys at equator: 9*42 + 8*4 = 410px inside 464px chord) */}
                    <div className="flex items-center justify-center space-x-[4px]">
                      {activeKeyRows[1].map((key) => (
                        <button
                          key={key}
                          type="button"
                          onClick={() => handleWatchKeyPress(key)}
                          className="w-[42px] h-[46px] rounded-xl bg-[#1C2028] active:bg-[#1DB954] active:text-black text-[17px] font-semibold text-white flex items-center justify-center"
                        >
                          {key}
                        </button>
                      ))}
                    </div>

                    {/* Row 3 (7 keys + Backspace: 7*42 + 52 + 7*4 = 374px inside 423px chord) */}
                    <div className="flex items-center justify-center space-x-[4px]">
                      {activeKeyRows[2].map((key) => (
                        <button
                          key={key}
                          type="button"
                          onClick={() => handleWatchKeyPress(key)}
                          className="w-[42px] h-[46px] rounded-xl bg-[#1C2028] active:bg-[#1DB954] active:text-black text-[17px] font-semibold text-white flex items-center justify-center"
                        >
                          {key}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={handleWatchBackspace}
                        aria-label="Backspace"
                        className="w-[52px] h-[46px] rounded-xl bg-[#2A303C] active:bg-white/25 text-white flex items-center justify-center"
                      >
                        <Delete className="w-5 h-5" />
                      </button>
                    </div>

                    {/* Row 4 (123 + Space + Go: 60 + 132 + 86 + 12 = 290px inside 355px chord) */}
                    <div className="flex items-center justify-center space-x-[6px]">
                      <button
                        type="button"
                        onClick={() => setKeyboardNumbersMode((prev) => !prev)}
                        className="w-[60px] h-[46px] rounded-xl bg-[#2A303C] active:bg-white/25 text-[14px] font-semibold text-white flex items-center justify-center"
                      >
                        {keyboardNumbersMode ? 'ABC' : '123'}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleWatchKeyPress(' ')}
                        className="w-[132px] h-[46px] rounded-xl bg-[#1C2028] active:bg-white/20 text-[14px] font-medium text-[#C8CFD9] flex items-center justify-center"
                      >
                        Space
                      </button>
                      <button
                        type="button"
                        onClick={() => submitSearchNow()}
                        className="w-[86px] h-[46px] rounded-xl bg-[#1DB954] active:bg-[#1ED760] text-[15px] font-bold text-black flex items-center justify-center"
                      >
                        Go
                      </button>
                    </div>
                  </div>

                  {/* Bottom Hide Keyboard action */}
                  <button
                    type="button"
                    onClick={() => setShowWatchKeyboard(false)}
                    className="min-h-[26px] px-4 text-[12px] font-medium text-[#969FAE] hover:text-white"
                  >
                    Hide Keyboard
                  </button>
                </div>
              ) : (
                /* Search Results & 1-Tap Recent Searches List */
                <div className="watch-scroll flex-1 overflow-y-auto pl-[68px] pr-[34px] pb-[58px] space-y-2.5">
                  {searchLoading ? (
                    <div className="py-10 flex flex-col items-center justify-center space-y-2 text-[#A4ACB8]">
                      <Loader2 className="w-6 h-6 animate-spin text-[#1DB954]" />
                      <span className="text-[13px]">Searching Spotify...</span>
                    </div>
                  ) : searchError ? (
                    <div className="py-8 px-4 text-center space-y-2.5">
                      <p className="text-[13px] text-[#F59E0B] leading-relaxed">{searchError}</p>
                      <button
                        type="button"
                        onClick={() => onSearchTracks(searchQuery)}
                        className="min-h-[42px] px-4 rounded-xl bg-white/[0.11] text-[13px] font-semibold text-white"
                      >
                        Try Again
                      </button>
                    </div>
                  ) : !searchQuery.trim() ? (
                    <div className="space-y-3 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          setUseSystemKeyboard(false);
                          setShowWatchKeyboard(true);
                        }}
                        className="w-full min-h-[52px] px-4 rounded-2xl bg-[#1DB954] hover:bg-[#1ED760] text-black text-[15px] font-bold flex items-center justify-center space-x-2 active:scale-95 transition-transform"
                      >
                        <Keyboard className="w-5 h-5" />
                        <span>Open Watch Keyboard</span>
                      </button>

                      {recentSearches.length > 0 ? (
                        <div className="space-y-2 pt-1">
                          <p className="text-[12px] font-semibold text-[#969FAE] px-1">
                            Recent Searches
                          </p>
                          {recentSearches.map((recent) => (
                            <button
                              key={recent}
                              type="button"
                              onClick={() => {
                                setSearchQuery(recent);
                                submitSearchNow(recent);
                              }}
                              className="w-full min-h-[48px] px-3.5 rounded-2xl bg-white/[0.07] hover:bg-white/[0.13] flex items-center space-x-3 text-left transition-colors active:scale-[0.98]"
                            >
                              <Search className="w-4 h-4 text-[#1DB954] shrink-0" />
                              <span className="text-[14px] font-medium text-white truncate flex-1">
                                {recent}
                              </span>
                            </button>
                          ))}
                        </div>
                      ) : (
                        <p className="pt-3 px-2 text-center text-[13px] text-[#969FAE] leading-relaxed">
                          Use Watch Keyboard for full visibility, or tap <strong className="text-white">Sys KB</strong> for voice typing.
                        </p>
                      )}
                    </div>
                  ) : searchResults.length === 0 ? (
                    <div className="py-10 px-4 text-center text-[13px] text-[#969FAE]">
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
                            setRecentSearches(saveRecentSearch(searchQuery));
                            onSelectTrack(item);
                            setScreen('player');
                          }}
                          className={`w-full min-h-[66px] px-3 py-2.5 rounded-2xl flex items-center space-x-3 text-left transition-colors active:scale-[0.98] ${
                            isCurrent
                              ? 'bg-[#1DB954]/18 ring-1 ring-[#1DB954]/45'
                              : 'bg-white/[0.07] hover:bg-white/[0.12]'
                          }`}
                        >
                          <div className="w-[46px] h-[46px] rounded-xl overflow-hidden shrink-0">
                            <AlbumArt
                              src={item.artworkUrl}
                              alt={item.title}
                              className="w-full h-full"
                            />
                          </div>
                          <div className="min-w-0 flex-1">
                            <p
                              className={`text-[15px] font-semibold truncate ${
                                isCurrent ? 'text-[#1DB954]' : 'text-white'
                              }`}
                            >
                              {item.title}
                            </p>
                            <p className="text-[13px] text-[#A4ACB8] truncate">{item.artist}</p>
                          </div>
                          <Play className="w-5 h-5 text-[#1DB954] fill-current shrink-0" />
                        </button>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          )}

          {/* SCREEN 4: VOLUME DIAL (376.58 PPI recalibrated touch bar + big targets) */}
          {screen === 'volume' && (
            <div className="w-full h-full flex flex-col justify-between pt-[26px] pb-[30px] px-[70px]">
              <div className="text-center">
                <h2 className="text-[18px] font-bold text-white">Volume</h2>
              </div>

              <div className="flex flex-col items-center">
                <span className="font-mono tabular-nums text-[58px] font-semibold leading-none text-white">
                  {playback.volumePercent}
                  <span className="text-[24px] text-[#A4ACB8] ml-1">%</span>
                </span>
                <p className="mt-2.5 text-[14px] text-[#969FAE] truncate max-w-[240px]">
                  {targetDeviceLabel}
                </p>

                {/* Custom Touch-Accurate Volume Bar */}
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
                    className="h-[36px] flex items-center cursor-pointer rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1DB954]"
                  >
                    <div className="relative w-full h-[10px] rounded-full bg-white/16 overflow-visible">
                      <div
                        className="h-full rounded-full bg-[#1DB954]"
                        style={{ width: `${playback.volumePercent}%` }}
                      />
                      <div
                        className="absolute w-[22px] h-[22px] rounded-full bg-white shadow-md ring-2 ring-[#1DB954]"
                        style={{
                          left: `${playback.volumePercent}%`,
                          top: '50%',
                          transform: 'translate(-50%, -50%)',
                        }}
                      />
                    </div>
                  </div>
                </div>

                {/* Big wrist-friendly - / Mute / + buttons (68px / 60px / 68px for 376.58 PPI) */}
                <div className="flex items-center justify-center space-x-5 mt-5">
                  <button
                    type="button"
                    onClick={() => onAdjustVolume(-10)}
                    aria-label="Decrease volume"
                    className="w-[66px] h-[66px] rounded-full bg-white/[0.1] hover:bg-white/[0.17] active:scale-90 flex items-center justify-center text-white transition-transform"
                  >
                    <Minus className="w-7 h-7" />
                  </button>

                  <button
                    type="button"
                    onClick={handleToggleMute}
                    aria-label={playback.volumePercent === 0 ? 'Unmute' : 'Mute'}
                    className={`w-[58px] h-[58px] rounded-full flex items-center justify-center active:scale-90 transition-colors ${
                      playback.volumePercent === 0
                        ? 'bg-[#1DB954] text-black'
                        : 'bg-white/[0.09] text-white hover:bg-white/[0.16]'
                    }`}
                  >
                    {playback.volumePercent === 0 ? (
                      <VolumeX className="w-6 h-6" />
                    ) : (
                      <Volume2 className="w-6 h-6" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => onAdjustVolume(10)}
                    aria-label="Increase volume"
                    className="w-[66px] h-[66px] rounded-full bg-white/[0.1] hover:bg-white/[0.17] active:scale-90 flex items-center justify-center text-white transition-transform"
                  >
                    <Plus className="w-7 h-7" />
                  </button>
                </div>
              </div>

              {useBluetoothForVolume ? (
                <p className="text-center text-[12px] font-medium text-[#1DB954] leading-snug">
                  Bluetooth · {btStatus.deviceName || 'Phone'} Media Volume
                </p>
              ) : volumeError || activeDeviceObj?.supportsVolume === false ? (
                <button
                  type="button"
                  onClick={() => openDevices(true)}
                  className="w-full min-h-[38px] px-3 rounded-xl bg-[#1DB954]/18 border border-[#1DB954]/45 text-[12px] font-semibold text-[#1DB954] hover:bg-[#1DB954]/25 active:scale-95 transition-colors"
                >
                  Connect Phone Bluetooth for Volume
                </button>
              ) : (
                <p className="text-center text-[12px] text-[#8E96A4] leading-snug">
                  Tap or drag bar to adjust volume
                </p>
              )}
            </div>
          )}

          {/* SCREEN 5: DEVICES, BLUETOOTH HYBRID & SPOTIFY ACCOUNT */}
          {screen === 'devices' && (
            <div className="w-full h-full flex flex-col pt-[26px] pb-[26px]">
              <div className="text-center px-[76px] pb-3">
                <h2 className="text-[18px] font-bold text-white">Output & Modes</h2>
              </div>

              <div className="watch-scroll flex-1 overflow-y-auto pl-[68px] pr-[34px] pb-[52px] space-y-3">
                {/* Shuffle & Repeat Row */}
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={onToggleShuffle}
                    aria-pressed={playback.shuffle}
                    className={`min-h-[54px] px-3 rounded-2xl flex items-center justify-center space-x-2 text-[14px] font-semibold transition-colors active:scale-95 ${
                      playback.shuffle
                        ? 'bg-[#1DB954] text-black'
                        : 'bg-white/[0.09] text-white hover:bg-white/[0.15]'
                    }`}
                  >
                    <Shuffle className="w-4 h-4 shrink-0" />
                    <span className="whitespace-nowrap">Shuffle</span>
                  </button>

                  <button
                    type="button"
                    onClick={onCycleRepeat}
                    className={`min-h-[54px] px-3 rounded-2xl flex items-center justify-center space-x-2 text-[14px] font-semibold transition-colors active:scale-95 ${
                      playback.repeat !== 'off'
                        ? 'bg-[#1DB954] text-black'
                        : 'bg-white/[0.09] text-white hover:bg-white/[0.15]'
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

                {/* PHONE BLUETOOTH COMPANION (Offline Playback + Direct Galaxy S25 Volume + Spotify Bridge) */}
                <div className="rounded-2xl bg-white/[0.07] border border-white/10 p-3 space-y-2.5">
                  <div className="flex items-center justify-between space-x-2">
                    <div className="flex items-center space-x-2 min-w-0">
                      {btStatus.connected ? (
                        <BluetoothConnected className="w-5 h-5 text-[#1DB954] shrink-0" />
                      ) : (
                        <Bluetooth className="w-5 h-5 text-[#969FAE] shrink-0" />
                      )}
                      <div className="min-w-0">
                        <p className="text-[14px] font-bold text-white truncate">
                          {btStatus.connected
                            ? btStatus.deviceName || 'Phone Connected'
                            : 'Phone Bluetooth'}
                        </p>
                        <p className="text-[11px] text-[#969FAE] truncate">
                          {btStatus.connected
                            ? 'Offline controls & volume active'
                            : btStatus.connecting
                              ? 'Connecting via Bluetooth...'
                              : 'Offline volume & media bridge'}
                        </p>
                      </div>
                    </div>
                    {isNativeApp && !btStatus.connected && (
                      <button
                        type="button"
                        onClick={() => {
                          setShowBtPicker(true);
                          onRefreshBtDevices();
                        }}
                        aria-label="Refresh paired Bluetooth phones"
                        className="w-[34px] h-[34px] rounded-full bg-white/[0.09] hover:bg-white/[0.16] flex items-center justify-center text-[#C8CFD9] shrink-0 active:scale-90"
                      >
                        <RefreshCw className={`w-4 h-4 ${btLoadingDevices ? 'animate-spin' : ''}`} />
                      </button>
                    )}
                  </div>

                  {btStatus.lastError && !btStatus.connected && (
                    <p className="text-[12px] text-[#F59E0B] leading-snug">
                      {btStatus.lastError}
                    </p>
                  )}

                  {btStatus.connected ? (
                    <button
                      type="button"
                      onClick={onDisconnectBt}
                      className="w-full min-h-[44px] rounded-xl bg-white/[0.1] hover:bg-white/[0.16] text-[13px] font-semibold text-white active:scale-95 transition-colors"
                    >
                      Disconnect Bluetooth
                    </button>
                  ) : !isNativeApp ? (
                    <p className="text-[12px] text-[#969FAE] leading-snug">
                      Install both APKs (Watch + Phone Companion) to control Galaxy S25 volume &amp; music offline over Bluetooth.
                    </p>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={btStatus.connecting}
                        onClick={() => {
                          setShowBtPicker((prev) => !prev);
                          onRefreshBtDevices();
                        }}
                        className="w-full min-h-[46px] rounded-xl bg-[#1DB954] hover:bg-[#1ED760] disabled:opacity-60 text-black text-[13px] font-bold active:scale-95 transition-colors"
                      >
                        {btStatus.connecting
                          ? 'Connecting...'
                          : showBtPicker
                            ? 'Hide Paired Devices'
                            : 'Select Paired Phone'}
                      </button>

                      {showBtPicker && (
                        <div className="space-y-1.5 pt-1">
                          {btLoadingDevices ? (
                            <div className="py-3 flex items-center justify-center space-x-2 text-[12px] text-[#A4ACB8]">
                              <Loader2 className="w-4 h-4 animate-spin text-[#1DB954]" />
                              <span>Loading paired devices...</span>
                            </div>
                          ) : btPairedDevices.length === 0 ? (
                            <p className="text-[12px] text-[#969FAE] text-center py-2 leading-snug">
                              No paired Bluetooth devices found. Pair your Galaxy S25 in Watch Bluetooth Settings first.
                            </p>
                          ) : (
                            btPairedDevices.map((dev) => (
                              <button
                                key={dev.address}
                                type="button"
                                disabled={btStatus.connecting}
                                onClick={() => onConnectBtDevice(dev.address)}
                                className="w-full min-h-[50px] px-3 rounded-xl bg-black/55 hover:bg-white/[0.12] border border-white/10 flex items-center space-x-2.5 text-left active:scale-[0.98] transition-colors"
                              >
                                <Smartphone className="w-4 h-4 text-[#1DB954] shrink-0" />
                                <div className="min-w-0 flex-1">
                                  <p className="text-[14px] font-semibold text-white truncate">
                                    {dev.name}
                                  </p>
                                  <p className="text-[11px] text-[#8E96A4] font-mono truncate">
                                    {dev.isPhone ? 'Phone · Tap to connect' : dev.address}
                                  </p>
                                </div>
                              </button>
                            ))
                          )}
                        </div>
                      )}
                    </>
                  )}
                </div>

                {/* Spotify Connect Device List */}
                <div className="space-y-2">
                  {devices.length === 0 ? (
                    <div className="py-4 px-3 rounded-2xl bg-white/[0.06] text-center text-[13px] text-[#A4ACB8]">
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
                            if (device.id !== 'bluetooth-phone') {
                              onTransferDevice(device.id);
                            }
                            setScreen('player');
                          }}
                          className={`w-full min-h-[62px] px-3.5 rounded-2xl flex items-center space-x-3 text-left transition-colors active:scale-[0.98] ${
                            device.isActive
                              ? 'bg-[#1DB954]/18 ring-1 ring-[#1DB954]/45 text-[#1DB954]'
                              : 'bg-white/[0.07] hover:bg-white/[0.13] text-white'
                          }`}
                        >
                          <DeviceIcon className="w-[20px] h-[20px] shrink-0" />
                          <div className="min-w-0 flex-1">
                            <p className="text-[15px] font-semibold truncate">{device.name}</p>
                            <p className="text-[12px] text-[#969FAE]">{device.type}</p>
                          </div>
                          {device.isActive && (
                            <span className="text-[12px] font-semibold text-[#1DB954] shrink-0">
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
                  className={`w-full min-h-[54px] rounded-2xl text-[15px] font-semibold transition-colors active:scale-95 ${
                    isLiveMode
                      ? 'bg-white/[0.09] text-[#E5E9F0] hover:bg-white/[0.15]'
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
