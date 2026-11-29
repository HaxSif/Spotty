import React, { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { App as CapacitorApp } from '@capacitor/app';
import {
  Battery,
  BatteryCharging,
  Bluetooth,
  BluetoothConnected,
  ChevronLeft,
  ChevronRight,
  Clock,
  Delete,
  Heart,
  KeyRound,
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
  Sun,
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
  TrackPlaySource,
  WatchScreen,
} from '../types';
import {
  btAddHardwareVolumeListener,
  clearPendingNormalImageQueue,
  setDeviceAodKeepAwake,
  setDeviceRotaryVolumeActive,
  subscribeDeviceBattery,
  triggerWatchHaptic,
  type DeviceBatteryStatus,
} from '../lib/pulseBluetooth';
import { AlbumArt } from './AlbumArt';
import { SplashOverlay } from './SplashOverlay';
import { TrackListView } from './TrackListView';

interface WatchControllerProps {
  playback: PlaybackState;
  devices: PlaybackDevice[];
  queue: TrackItem[];
  queueLoading: boolean;
  likedTracks: TrackItem[];
  likedStartOffset: number;
  likedTotal: number;
  likedLoading: boolean;
  likedLoadingMore: boolean;
  likedLoadingPrev: boolean;
  likedHasMore: boolean;
  likedHasPrev: boolean;
  playlists: PlaylistSummary[];
  playlistsLoading: boolean;
  playlistsNeedsReconnect: boolean;
  playlistTracks: TrackItem[];
  playlistStartOffset: number;
  playlistTotal: number;
  playlistTracksLoading: boolean;
  playlistTracksLoadingMore: boolean;
  playlistTracksLoadingPrev: boolean;
  playlistHasMore: boolean;
  playlistHasPrev: boolean;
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
  onEnterAod: () => void;
  onExitAod: () => void;
  onProgressVisibilityChange?: (visible: boolean) => void;
  onTogglePlay: () => void;
  onNext: () => void;
  onPrevious: () => void;
  onSeek: (positionMs: number) => void;
  onSetVolume: (percent: number) => void;
  onAdjustVolume: (delta: number) => void;
  onToggleLike?: () => void;
  onToggleShuffle: () => void;
  onCycleRepeat: () => void;
  onSelectTrack: (
    track: TrackItem,
    upcomingTracks?: TrackItem[],
    contextUri?: string,
    source?: TrackPlaySource
  ) => void;
  onTransferDevice: (deviceId: string) => void;
  customClientId: string;
  hasDefaultClientId: boolean;
  onSaveCustomClientId: (clientId: string) => boolean;
  onResetCustomClientId: () => void;
  onConnectSpotify: () => void;
  onDisconnectSpotify: () => void;
  onRefreshBtDevices: () => void;
  onConnectBtDevice: (address?: string) => void;
  onDisconnectBt: () => void;
  onRefreshDevices: () => void;
  onRefreshQueue: (force?: boolean) => void;
  onRefreshLiked: (force?: boolean) => void;
  onLoadMoreLiked: () => void;
  onLoadPreviousLiked: () => void;
  onRefreshPlaylists: (force?: boolean) => void;
  onOpenPlaylist: (playlistId: string, force?: boolean) => void;
  onLoadMorePlaylistTracks: (playlistId: string) => void;
  onLoadPreviousPlaylistTracks: (playlistId: string) => void;
  onSearchTracks: (query: string) => void;
  onClearSearch: () => void;
}

// Target display: 466 x 466 px @ 1.75" (376.58 PPI = 14.83 px/mm)
const SIZE = 466;
const RING_RADIUS = 225;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const AOD_PROGRESS_RADIUS = 210;
const AOD_PROGRESS_CIRCUMFERENCE = 2 * Math.PI * AOD_PROGRESS_RADIUS;
const VOL_ARC_RADIUS = 213;
const VOL_ARC_SWEEP = 108;

// Subtle orbital burn-in protection offsets (cycles every 60s in AOD Mod)
const AOD_PIXEL_SHIFT: ReadonlyArray<{ x: number; y: number }> = [
  { x: 0, y: 0 },
  { x: 3, y: -2 },
  { x: 4, y: 1 },
  { x: 2, y: 3 },
  { x: -2, y: 3 },
  { x: -4, y: 1 },
  { x: -3, y: -2 },
  { x: 0, y: -3 },
];

const AOD_WEEKDAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const AOD_MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

// Precomputed 60 horological dial ticks around the 466×466 perimeter
const AOD_DIAL_TICKS = Array.from({ length: 60 }, (_, index) => {
  const angleDeg = index * 6;
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  const isCardinal = index % 15 === 0;
  const isHour = index % 5 === 0;
  const outerR = isCardinal ? 226 : isHour ? 225 : 224;
  const innerR = isCardinal ? 215 : isHour ? 218 : 220.5;
  const cx = SIZE / 2;
  const cy = SIZE / 2;
  return {
    index,
    isCardinal,
    isHour,
    x1: cx + outerR * Math.cos(rad),
    y1: cy + outerR * Math.sin(rad),
    x2: cx + innerR * Math.cos(rad),
    y2: cy + innerR * Math.sin(rad),
  };
});

const RECENT_SEARCHES_KEY = 'pulse466_recent_searches_v1';
const AOD_BRIGHTNESS_KEY = 'spotty_aod_brightness_v1';
const AUTO_AOD_KEY = 'spotty_auto_aod_v1';

type AutoAodOption = 0 | 30 | 60;
type PlayingOrigin =
  | { type: 'liked'; offset?: number }
  | { type: 'playlist'; playlist: PlaylistSummary; offset?: number }
  | 'queue'
  | 'search'
  | null;

function loadSavedAodBrightness(): 'dim' | 'glow' {
  try {
    return window.localStorage.getItem(AOD_BRIGHTNESS_KEY) === 'glow' ? 'glow' : 'dim';
  } catch {
    return 'dim';
  }
}

function loadSavedAutoAod(): AutoAodOption {
  try {
    const raw = Number(window.localStorage.getItem(AUTO_AOD_KEY));
    if (raw === 30 || raw === 60) return raw;
    return 0;
  } catch {
    return 0;
  }
}

function isSameTrack(a: TrackItem, b: TrackItem): boolean {
  if (a.id && b.id && a.id === b.id) return true;
  const aTitle = a.title.trim().toLowerCase();
  const bTitle = b.title.trim().toLowerCase();
  if (!aTitle || aTitle !== bTitle) return false;
  const aArtist = a.artist.trim().toLowerCase();
  const bArtist = b.artist.trim().toLowerCase();
  return !aArtist || !bArtist || aArtist === bArtist;
}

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

interface ClockSnapshot {
  compact: string;
  hours: string;
  minutes: string;
  period: string;
  dateLine: string;
}

function getClockSnapshot(date: Date): ClockSnapshot {
  const rawHours = date.getHours();
  const period = rawHours >= 12 ? 'PM' : 'AM';
  const hoursNum = rawHours % 12 || 12;
  const hours = String(hoursNum);
  const minutes = date.getMinutes().toString().padStart(2, '0');
  const weekday = AOD_WEEKDAYS[date.getDay()] ?? 'MON';
  const month = AOD_MONTHS[date.getMonth()] ?? 'JAN';
  const day = date.getDate();
  return {
    compact: `${hours}:${minutes} ${period}`,
    hours,
    minutes,
    period,
    dateLine: `${weekday} · ${month} ${day}`,
  };
}

/**
 * Static 60-tick horological perimeter dial for AOD MODE.
 * Rendered once via React.memo (zero SVG diffing on 5-second progress ticks).
 */
const AodDialTicks = memo(function AodDialTicks() {
  return (
    <>
      {AOD_DIAL_TICKS.map((tick) => {
        const stroke = tick.isCardinal
          ? 'rgba(29,185,84,0.72)'
          : tick.isHour
            ? 'rgba(255,255,255,0.34)'
            : 'rgba(255,255,255,0.11)';
        const width = tick.isCardinal ? 2.1 : tick.isHour ? 1.5 : 1;
        return (
          <line
            key={tick.index}
            x1={tick.x1}
            y1={tick.y1}
            x2={tick.x2}
            y2={tick.y2}
            stroke={stroke}
            strokeWidth={width}
            strokeLinecap="round"
          />
        );
      })}
    </>
  );
});

interface PlaylistsRootListProps {
  likedTotal: number;
  playlists: PlaylistSummary[];
  playlistsLoading: boolean;
  playlistsNeedsReconnect: boolean;
  isLiveMode: boolean;
  onOpenLiked: () => void;
  onOpenPlaylist: (pl: PlaylistSummary) => void;
  onConnectSpotify: () => void;
}

/**
 * Memoized Playlists root list (Liked Songs + up to 50 user playlists) with
 * Android 8.0 CSS layout/paint containment for 60fps watch scrolling.
 */
const PlaylistsRootList = memo(function PlaylistsRootList({
  likedTotal,
  playlists,
  playlistsLoading,
  playlistsNeedsReconnect,
  isLiveMode,
  onOpenLiked,
  onOpenPlaylist,
  onConnectSpotify,
}: PlaylistsRootListProps) {
  return (
    <>
      {/* TOP PINNED ITEM: LIKED SONGS */}
      <button
        type="button"
        onClick={onOpenLiked}
        className="watch-row w-full min-h-[66px] px-3 py-2.5 rounded-2xl bg-[#1DB954]/18 ring-1 ring-[#1DB954]/45 active:bg-[#1DB954]/26 flex items-center space-x-3 text-left transition-transform duration-100 active:scale-[0.98]"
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
          className="watch-row w-full min-h-[54px] px-3 py-2 rounded-2xl bg-white/[0.08] border border-[#1DB954]/45 text-center text-[13px] font-semibold text-[#1DB954] active:bg-white/[0.14]"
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
            onClick={() => onOpenPlaylist(pl)}
            className="watch-row w-full min-h-[66px] px-3 py-2.5 rounded-2xl bg-white/[0.07] active:bg-white/[0.14] flex items-center space-x-3 text-left transition-transform duration-100 active:scale-[0.98]"
          >
            <div className="w-[46px] h-[46px] rounded-xl overflow-hidden shrink-0 bg-white/[0.08]">
              <AlbumArt
                src={pl.artworkUrl}
                alt={pl.name}
                btSize={84}
                lazy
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
  );
});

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

export const WatchController = memo(function WatchController({
  playback,
  devices,
  queue,
  queueLoading,
  likedTracks,
  likedStartOffset,
  likedTotal,
  likedLoading,
  likedLoadingMore,
  likedLoadingPrev,
  likedHasMore,
  likedHasPrev,
  playlists,
  playlistsLoading,
  playlistsNeedsReconnect,
  playlistTracks,
  playlistStartOffset,
  playlistTotal,
  playlistTracksLoading,
  playlistTracksLoadingMore,
  playlistTracksLoadingPrev,
  playlistHasMore,
  playlistHasPrev,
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
  onEnterAod,
  onExitAod,
  onProgressVisibilityChange,
  onTogglePlay,
  onNext,
  onPrevious,
  onSeek,
  onSetVolume,
  onAdjustVolume,
  onToggleShuffle,
  onCycleRepeat,
  onSelectTrack,
  onTransferDevice,
  customClientId,
  hasDefaultClientId,
  onSaveCustomClientId,
  onResetCustomClientId,
  onConnectSpotify,
  onDisconnectSpotify,
  onRefreshBtDevices,
  onConnectBtDevice,
  onDisconnectBt,
  onRefreshDevices,
  onRefreshQueue,
  onRefreshLiked,
  onLoadMoreLiked,
  onLoadPreviousLiked,
  onRefreshPlaylists,
  onOpenPlaylist,
  onLoadMorePlaylistTracks,
  onLoadPreviousPlaylistTracks,
  onSearchTracks,
  onClearSearch,
}: WatchControllerProps) {
  const [screen, setScreen] = useState<WatchScreen>('player');
  const [libraryTab, setLibraryTab] = useState<'playlists' | 'queue'>('playlists');
  const [activePlaylistView, setActivePlaylistView] = useState<'liked' | PlaylistSummary | null>(null);
  const [showExitConfirm, setShowExitConfirm] = useState(false);
  const [showBtPicker, setShowBtPicker] = useState(false);
  const [showClientIdEditor, setShowClientIdEditor] = useState(false);
  const [clientIdDraft, setClientIdDraft] = useState(customClientId);

  // Search & Circular-Safe In-App Watch Keyboard state
  const [searchQuery, setSearchQuery] = useState('');
  const [showWatchKeyboard, setShowWatchKeyboard] = useState(false);
  const [useSystemKeyboard, setUseSystemKeyboard] = useState(false);
  const [keyboardNumbersMode, setKeyboardNumbersMode] = useState(false);
  const [recentSearches, setRecentSearches] = useState<string[]>(() => loadRecentSearches());

  const [clockInfo, setClockInfo] = useState<ClockSnapshot>(() => getClockSnapshot(new Date()));
  const [batteryStatus, setBatteryStatus] = useState<DeviceBatteryStatus | null>(null);
  const [aodShiftIndex, setAodShiftIndex] = useState(0);
  const [aodBrightness, setAodBrightness] = useState<'dim' | 'glow'>(() => loadSavedAodBrightness());
  const [autoAodSeconds, setAutoAodSeconds] = useState<AutoAodOption>(() => loadSavedAutoAod());
  const [aodWakeArmed, setAodWakeArmed] = useState(false);
  const [playingOrigin, setPlayingOrigin] = useState<PlayingOrigin>(null);
  const [showVolumeHud, setShowVolumeHud] = useState(false);
  const [showRemaining, setShowRemaining] = useState(false);
  const [draggingSeekMs, setDraggingSeekMs] = useState<number | null>(null);
  const [draggingVolumePercent, setDraggingVolumePercent] = useState<number | null>(null);

  const hudTimeoutRef = useRef<number | null>(null);
  const aodWakeTimerRef = useRef<number | null>(null);
  const autoAodTimerRef = useRef<number | null>(null);
  const seekBarRef = useRef<HTMLDivElement | null>(null);
  const seekBarRectRef = useRef<{ left: number; width: number } | null>(null);
  const seekRafRef = useRef<number | null>(null);
  const draggingSeekMsRef = useRef<number | null>(null);
  const volumeBarRef = useRef<HTMLDivElement | null>(null);
  const volumeBarRectRef = useRef<{ left: number; width: number } | null>(null);
  const volumeRafRef = useRef<number | null>(null);
  const draggingVolumeRef = useRef<number | null>(null);
  const lastVolSendAtRef = useRef<number>(0);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const libraryScrollRef = useRef<HTMLDivElement | null>(null);
  const searchScrollRef = useRef<HTMLDivElement | null>(null);
  const savedScrollTopRef = useRef<Record<string, number>>({});
  const scrollAnchorRef = useRef<{
    listKey: string;
    trackKey: string;
    offsetFromTop: number;
    direction: 'next' | 'prev';
    prevFirstKey: string;
  } | null>(null);
  const pendingCenterTrackRef = useRef<{
    listKey: string;
    direction: 'forward' | 'backward';
    stepsLeft: number;
    targetOffset: number | null;
    triedFlip: boolean;
  } | null>(null);
  const preMuteVolumeRef = useRef<number>(65);
  const trackSlideDirRef = useRef<'next' | 'prev' | null>(null);
  const libraryNavDirRef = useRef<'forward' | 'back' | 'tab' | null>(null);
  const trackSwipeRef = useRef<HTMLDivElement | null>(null);
  const edgeBackRef = useRef<HTMLDivElement | null>(null);
  const swipeResetTimerRef = useRef<number | null>(null);
  const swipeStartRef = useRef<{
    x: number;
    y: number;
    width: number;
    height: number;
    fromEdge: boolean;
    mode: 'idle' | 'edge' | 'track' | 'vertical';
  } | null>(null);

  // Keep draft synced when custom Client ID updates from Phone Companion over Bluetooth
  useEffect(() => {
    setClientIdDraft(customClientId);
  }, [customClientId]);

  // Cleanup any pending slider rAFs or swipe reset timers on unmount
  useEffect(() => {
    return () => {
      if (seekRafRef.current !== null) window.cancelAnimationFrame(seekRafRef.current);
      if (volumeRafRef.current !== null) window.cancelAnimationFrame(volumeRafRef.current);
      if (swipeResetTimerRef.current !== null) window.clearTimeout(swipeResetTimerRef.current);
    };
  }, []);

  const activeLibraryScrollKey =
    libraryTab === 'queue'
      ? 'queue'
      : activePlaylistView === null
        ? 'playlists-root'
        : activePlaylistView === 'liked'
          ? 'liked'
          : `playlist:${activePlaylistView.id}`;

  // Drop queued off-screen thumbnail fetches whenever leaving a list view so Player commands get instant BT priority
  useEffect(() => {
    if (screen !== 'queue' && screen !== 'search') {
      clearPendingNormalImageQueue();
    }
  }, [screen]);

  // Subscribe to native Android watch battery percentage (with Web Battery API fallback)
  useEffect(() => {
    return subscribeDeviceBattery((status) => {
      setBatteryStatus(status);
    });
  }, []);

  // Pause 1-second progress ticking whenever browsing Lists/Search/Volume/Devices (0 background repaints while scrolling)
  useEffect(() => {
    onProgressVisibilityChange?.(aodMode || screen === 'player');
  }, [aodMode, onProgressVisibilityChange, screen]);

  // Update 12-hour digital watch clock strictly on minute boundaries (6x fewer wakeups than 10s polling)
  useEffect(() => {
    let timerId: number | null = null;
    const syncClock = () => {
      const now = new Date();
      const next = getClockSnapshot(now);
      setClockInfo((prev) =>
        prev.compact === next.compact && prev.dateLine === next.dateLine ? prev : next
      );
      const msUntilNextMinute = (60 - now.getSeconds()) * 1000 - now.getMilliseconds() + 60;
      timerId = window.setTimeout(syncClock, Math.max(1000, msUntilNextMinute));
    };
    syncClock();

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        if (timerId !== null) window.clearTimeout(timerId);
        syncClock();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      if (timerId !== null) window.clearTimeout(timerId);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, []);

  // Persist AOD brightness preference
  useEffect(() => {
    try {
      window.localStorage.setItem(AOD_BRIGHTNESS_KEY, aodBrightness);
    } catch {
      // Ignore storage error
    }
  }, [aodBrightness]);

  // Persist Auto-AOD inactivity preference
  useEffect(() => {
    try {
      window.localStorage.setItem(AUTO_AOD_KEY, String(autoAodSeconds));
    } catch {
      // Ignore storage error
    }
  }, [autoAodSeconds]);

  // Keep Android watch display awake & dimmed in AOD MODE even when system screen timeout is 1 minute
  useEffect(() => {
    const targetBrightness = aodBrightness === 'dim' ? 0.1 : 0.26;
    void setDeviceAodKeepAwake(aodMode, targetBrightness);

    if (!aodMode) {
      setAodShiftIndex(0);
      setAodWakeArmed(false);
      if (aodWakeTimerRef.current) {
        window.clearTimeout(aodWakeTimerRef.current);
        aodWakeTimerRef.current = null;
      }
      return;
    }

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void setDeviceAodKeepAwake(true, targetBrightness);
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    // Subtle AMOLED burn-in protection shift every 60 seconds
    const shiftTimer = window.setInterval(() => {
      setAodShiftIndex((prev) => (prev + 1) % AOD_PIXEL_SHIFT.length);
    }, 60_000);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.clearInterval(shiftTimer);
    };
  }, [aodBrightness, aodMode]);

  // Auto-AOD inactivity timer on Home screen (zero re-renders per touch via ref)
  const resetAutoAodTimer = useCallback(() => {
    if (autoAodTimerRef.current) {
      window.clearTimeout(autoAodTimerRef.current);
      autoAodTimerRef.current = null;
    }
    if (autoAodSeconds <= 0 || aodMode || screen !== 'player' || showExitConfirm) {
      return;
    }
    autoAodTimerRef.current = window.setTimeout(() => {
      autoAodTimerRef.current = null;
      triggerWatchHaptic(10);
      onEnterAod();
    }, autoAodSeconds * 1000);
  }, [aodMode, autoAodSeconds, onEnterAod, screen, showExitConfirm]);

  useEffect(() => {
    resetAutoAodTimer();
    return () => {
      if (autoAodTimerRef.current) {
        window.clearTimeout(autoAodTimerRef.current);
        autoAodTimerRef.current = null;
      }
    };
  }, [resetAutoAodTimer]);

  // Always release native keep-awake flag & restore system brightness on unmount
  useEffect(() => {
    return () => {
      if (aodWakeTimerRef.current) window.clearTimeout(aodWakeTimerRef.current);
      if (autoAodTimerRef.current) window.clearTimeout(autoAodTimerRef.current);
      void setDeviceAodKeepAwake(false);
    };
  }, []);

  const captureScrollAnchor = useCallback((listKey: string, direction: 'next' | 'prev') => {
    const container = libraryScrollRef.current;
    if (!container) return;
    const rows = Array.from(container.querySelectorAll<HTMLElement>('[data-track-key]'));
    if (rows.length === 0) return;
    const viewTop = container.scrollTop;
    const viewBottom = viewTop + container.clientHeight;
    let chosen: HTMLElement | null = null;
    if (direction === 'next') {
      for (let i = rows.length - 1; i >= 0; i--) {
        const row = rows[i];
        if (row.offsetTop < viewBottom && row.offsetTop + row.offsetHeight > viewTop) {
          chosen = row;
          break;
        }
      }
      if (!chosen) chosen = rows[rows.length - 1];
    } else {
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        if (row.offsetTop + row.offsetHeight > viewTop) {
          chosen = row;
          break;
        }
      }
      if (!chosen) chosen = rows[0];
    }
    const trackKey = chosen?.getAttribute('data-track-key');
    const prevFirstKey = rows[0]?.getAttribute('data-track-key') || '';
    if (chosen && trackKey) {
      scrollAnchorRef.current = {
        listKey,
        trackKey,
        offsetFromTop: chosen.offsetTop - container.scrollTop,
        direction,
        prevFirstKey,
      };
    }
  }, []);

  // Keep visual scroll position anchored when the 2-page sliding window drops Page 1 or prepends a previous page
  useLayoutEffect(() => {
    if (screen !== 'queue') return;
    const anchor = scrollAnchorRef.current;
    if (!anchor || anchor.listKey !== activeLibraryScrollKey) return;
    const container = libraryScrollRef.current;
    if (!container) return;

    const isStillLoading =
      activeLibraryScrollKey === 'liked'
        ? likedLoadingMore || likedLoadingPrev
        : playlistTracksLoadingMore || playlistTracksLoadingPrev;
    if (isStillLoading) return;

    const rows = container.querySelectorAll<HTMLElement>('[data-track-key]');
    let match: HTMLElement | null = null;
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].getAttribute('data-track-key') === anchor.trackKey) {
        match = rows[i];
        break;
      }
    }
    const newFirstKey = rows[0]?.getAttribute('data-track-key') || '';
    scrollAnchorRef.current = null;
    if (match) {
      // On 'prev', nudge up slightly (~76px = 1 row) only if a new previous page actually prepended
      const prepended = anchor.direction === 'prev' && newFirstKey !== anchor.prevFirstKey;
      const nudge = prepended ? -76 : 0;
      const nextTop = Math.max(0, match.offsetTop - anchor.offsetFromTop + nudge);
      container.scrollTop = nextTop;
      savedScrollTopRef.current[activeLibraryScrollKey] = nextTop;
    }
  }, [
    activeLibraryScrollKey,
    likedLoadingMore,
    likedLoadingPrev,
    likedTracks,
    playlistTracks,
    playlistTracksLoadingMore,
    playlistTracksLoadingPrev,
    screen,
  ]);

  // Restore saved scroll position OR center the Now Playing track when jumping from Song Name
  useEffect(() => {
    if (screen === 'queue') {
      const rafId = window.requestAnimationFrame(() => {
        const container = libraryScrollRef.current;
        if (!container) return;

        const pending = pendingCenterTrackRef.current;
        if (pending && pending.listKey === activeLibraryScrollKey) {
          const activeRow = container.querySelector('[data-track-current="true"]') as HTMLElement | null;
          if (activeRow) {
            const targetTop = Math.max(
              0,
              activeRow.offsetTop - container.clientHeight / 2 + activeRow.clientHeight / 2
            );
            container.scrollTop = targetTop;
            savedScrollTopRef.current[activeLibraryScrollKey] = targetTop;
            pendingCenterTrackRef.current = null;
            return;
          }

          // If current track is outside the active 2-page window, scan forward OR backward cleanly
          if (activeLibraryScrollKey === 'liked') {
            if (likedLoading || likedLoadingMore || likedLoadingPrev) return;
            if (pending.direction === 'backward') {
              if (pending.targetOffset !== null && pending.targetOffset < 15 && likedHasPrev) {
                pending.direction = 'forward';
                pending.triedFlip = true;
                pending.stepsLeft = 1;
                onRefreshLiked(true);
                return;
              }
              if (likedHasPrev && pending.stepsLeft > 0) {
                pending.stepsLeft -= 1;
                onLoadPreviousLiked();
                return;
              }
              if (!pending.triedFlip && likedHasMore) {
                pending.direction = 'forward';
                pending.triedFlip = true;
                pending.stepsLeft = 4;
                onLoadMoreLiked();
                return;
              }
            } else {
              if (likedHasMore && pending.stepsLeft > 0) {
                pending.stepsLeft -= 1;
                onLoadMoreLiked();
                return;
              }
              if (!pending.triedFlip && likedHasPrev) {
                pending.direction = 'backward';
                pending.triedFlip = true;
                pending.stepsLeft = 4;
                onLoadPreviousLiked();
                return;
              }
            }
          } else if (
            activeLibraryScrollKey.startsWith('playlist:') &&
            activePlaylistView &&
            activePlaylistView !== 'liked'
          ) {
            if (playlistTracksLoading || playlistTracksLoadingMore || playlistTracksLoadingPrev) return;
            if (pending.direction === 'backward') {
              if (pending.targetOffset !== null && pending.targetOffset < 15 && playlistHasPrev) {
                pending.direction = 'forward';
                pending.triedFlip = true;
                pending.stepsLeft = 1;
                onOpenPlaylist(activePlaylistView.id, true);
                return;
              }
              if (playlistHasPrev && pending.stepsLeft > 0) {
                pending.stepsLeft -= 1;
                onLoadPreviousPlaylistTracks(activePlaylistView.id);
                return;
              }
              if (!pending.triedFlip && playlistHasMore) {
                pending.direction = 'forward';
                pending.triedFlip = true;
                pending.stepsLeft = 4;
                onLoadMorePlaylistTracks(activePlaylistView.id);
                return;
              }
            } else {
              if (playlistHasMore && pending.stepsLeft > 0) {
                pending.stepsLeft -= 1;
                onLoadMorePlaylistTracks(activePlaylistView.id);
                return;
              }
              if (!pending.triedFlip && playlistHasPrev) {
                pending.direction = 'backward';
                pending.triedFlip = true;
                pending.stepsLeft = 4;
                onLoadPreviousPlaylistTracks(activePlaylistView.id);
                return;
              }
            }
          }

          // Fallback to last remembered scroll position if track isn't in scanned range
          pendingCenterTrackRef.current = null;
        }

        if (scrollAnchorRef.current) return;
        const saved = savedScrollTopRef.current[activeLibraryScrollKey];
        container.scrollTop = typeof saved === 'number' ? saved : 0;
      });
      return () => window.cancelAnimationFrame(rafId);
    }

    if (screen === 'search' && !showWatchKeyboard) {
      const rafId = window.requestAnimationFrame(() => {
        const container = searchScrollRef.current;
        if (!container) return;
        const saved = savedScrollTopRef.current['search'];
        container.scrollTop = typeof saved === 'number' ? saved : 0;
      });
      return () => window.cancelAnimationFrame(rafId);
    }
  }, [
    activeLibraryScrollKey,
    activePlaylistView,
    likedHasMore,
    likedHasPrev,
    likedLoading,
    likedLoadingMore,
    likedLoadingPrev,
    likedTracks,
    onLoadMoreLiked,
    onLoadMorePlaylistTracks,
    onLoadPreviousLiked,
    onLoadPreviousPlaylistTracks,
    onOpenPlaylist,
    onRefreshLiked,
    playlistHasMore,
    playlistHasPrev,
    playlistTracks,
    playlistTracksLoading,
    playlistTracksLoadingMore,
    playlistTracksLoadingPrev,
    playlists.length,
    queue.length,
    screen,
    searchResults.length,
    showWatchKeyboard,
  ]);

  // Haptic-enhanced transport & AOD handlers
  const handleTogglePlay = useCallback(() => {
    triggerWatchHaptic(14);
    onTogglePlay();
  }, [onTogglePlay]);

  const handleNext = useCallback(() => {
    trackSlideDirRef.current = 'next';
    triggerWatchHaptic(12);
    onNext();
  }, [onNext]);

  const handlePrevious = useCallback(() => {
    trackSlideDirRef.current = 'prev';
    triggerWatchHaptic(12);
    onPrevious();
  }, [onPrevious]);

  const handleEnterAod = useCallback(() => {
    triggerWatchHaptic(12);
    onEnterAod();
  }, [onEnterAod]);

  const handleAodSurfaceClick = useCallback(() => {
    if (aodWakeArmed) {
      if (aodWakeTimerRef.current) {
        window.clearTimeout(aodWakeTimerRef.current);
        aodWakeTimerRef.current = null;
      }
      setAodWakeArmed(false);
      triggerWatchHaptic(14);
      onExitAod();
      return;
    }
    triggerWatchHaptic(8);
    setAodWakeArmed(true);
    if (aodWakeTimerRef.current) {
      window.clearTimeout(aodWakeTimerRef.current);
    }
    aodWakeTimerRef.current = window.setTimeout(() => {
      aodWakeTimerRef.current = null;
      setAodWakeArmed(false);
    }, 1600);
  }, [aodWakeArmed, onExitAod]);

  // Unified Back navigation handler (hardware back button, edge-swipe back, and middle-left button)
  const handleBack = useCallback(() => {
    if (showExitConfirm) {
      setShowExitConfirm(false);
      return;
    }
    if (aodMode) {
      triggerWatchHaptic(12);
      onExitAod();
      return;
    }
    if (screen === 'search' && showWatchKeyboard) {
      setShowWatchKeyboard(false);
      return;
    }
    if (screen === 'devices' && showClientIdEditor) {
      setShowClientIdEditor(false);
      return;
    }
    if (screen === 'devices' && showBtPicker) {
      setShowBtPicker(false);
      return;
    }
    if (screen === 'queue' && libraryTab === 'playlists' && activePlaylistView !== null) {
      pendingCenterTrackRef.current = null;
      libraryNavDirRef.current = 'back';
      setActivePlaylistView(null);
      return;
    }
    if (screen !== 'player') {
      pendingCenterTrackRef.current = null;
      libraryNavDirRef.current = null;
      setScreen('player');
      return;
    }
    setShowExitConfirm(true);
  }, [
    activePlaylistView,
    aodMode,
    libraryTab,
    onExitAod,
    screen,
    showBtPicker,
    showClientIdEditor,
    showExitConfirm,
    showWatchKeyboard,
  ]);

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

  const resetSwipeVisuals = useCallback((animateSpring: boolean) => {
    const trackEl = trackSwipeRef.current;
    if (trackEl) {
      if (animateSpring) {
        trackEl.style.transition = 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease-out';
        trackEl.style.transform = 'translate3d(0px, 0, 0)';
        trackEl.style.webkitTransform = 'translate3d(0px, 0, 0)';
        trackEl.style.opacity = '1';
        if (swipeResetTimerRef.current !== null) window.clearTimeout(swipeResetTimerRef.current);
        swipeResetTimerRef.current = window.setTimeout(() => {
          swipeResetTimerRef.current = null;
          if (trackSwipeRef.current) {
            trackSwipeRef.current.style.transition = '';
            trackSwipeRef.current.style.transform = '';
            trackSwipeRef.current.style.webkitTransform = '';
            trackSwipeRef.current.style.opacity = '';
          }
        }, 190);
      } else {
        trackEl.style.transition = '';
        trackEl.style.transform = '';
        trackEl.style.webkitTransform = '';
        trackEl.style.opacity = '';
      }
    }

    const edgeEl = edgeBackRef.current;
    if (edgeEl) {
      edgeEl.style.transition = animateSpring
        ? 'transform 160ms cubic-bezier(0.22, 1, 0.36, 1), opacity 150ms ease-out'
        : '';
      edgeEl.style.transform = 'translate3d(-38px, -50%, 0) scale(0.85)';
      edgeEl.style.webkitTransform = 'translate3d(-38px, -50%, 0) scale(0.85)';
      edgeEl.style.opacity = '0';
      edgeEl.style.borderColor = 'rgba(255,255,255,0.22)';
    }
  }, []);

  // Touch gestures: left-edge swipe-right = Back; center swipe left/right on Home = Next/Previous track
  // Live finger-following GPU transforms run directly on DOM refs (0 React re-renders during touchmove!)
  const handleContainerTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    resetAutoAodTimer();
    if (swipeResetTimerRef.current !== null) {
      window.clearTimeout(swipeResetTimerRef.current);
      swipeResetTimerRef.current = null;
    }
    if (trackSwipeRef.current) {
      trackSwipeRef.current.style.transition = '';
    }
    if (edgeBackRef.current) {
      edgeBackRef.current.style.transition = '';
    }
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
      mode: 'idle',
    };
  };

  const handleContainerTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    const start = swipeStartRef.current;
    if (!start || e.touches.length !== 1) return;
    const touch = e.touches[0];
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    const absDx = Math.abs(dx);
    const absDy = Math.abs(dy);

    if (start.mode === 'idle') {
      if (absDx < 8 && absDy < 8) return;
      if (absDy > absDx * 1.1) {
        start.mode = 'vertical';
        return;
      }
      if (start.fromEdge && dx > 0) {
        start.mode = 'edge';
      } else if (!aodMode && screen === 'player' && !showExitConfirm && !start.fromEdge) {
        start.mode = 'track';
      } else {
        start.mode = 'vertical';
        return;
      }
    }

    if (start.mode === 'edge') {
      const edgeEl = edgeBackRef.current;
      if (edgeEl) {
        const threshold = start.width * 0.16;
        const progress = Math.max(0, Math.min(1.25, dx / Math.max(1, threshold)));
        const translateX = -38 + Math.min(54, progress * 46);
        const scale = 0.85 + Math.min(0.2, progress * 0.18);
        const opacity = Math.max(0, Math.min(1, progress * 1.15));
        edgeEl.style.transform = `translate3d(${translateX.toFixed(1)}px, -50%, 0) scale(${scale.toFixed(3)})`;
        edgeEl.style.webkitTransform = `translate3d(${translateX.toFixed(1)}px, -50%, 0) scale(${scale.toFixed(3)})`;
        edgeEl.style.opacity = opacity.toFixed(3);
        edgeEl.style.borderColor = progress >= 1 ? 'rgba(29,185,84,0.9)' : 'rgba(255,255,255,0.22)';
      }
      return;
    }

    if (start.mode === 'track') {
      const trackEl = trackSwipeRef.current;
      if (trackEl) {
        const clampedDx = Math.sign(dx) * Math.min(36, absDx * 0.36);
        const opacity = Math.max(0.68, 1 - Math.abs(clampedDx) / 115);
        trackEl.style.transform = `translate3d(${clampedDx.toFixed(1)}px, 0, 0)`;
        trackEl.style.webkitTransform = `translate3d(${clampedDx.toFixed(1)}px, 0, 0)`;
        trackEl.style.opacity = opacity.toFixed(3);
      }
    }
  };

  const handleContainerTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    const start = swipeStartRef.current;
    swipeStartRef.current = null;
    if (!start || e.changedTouches.length !== 1) {
      resetSwipeVisuals(true);
      return;
    }
    const touch = e.changedTouches[0];
    const dx = touch.clientX - start.x;
    const absDx = Math.abs(dx);
    const dy = Math.abs(touch.clientY - start.y);

    // Left-edge swipe right -> Back
    if (start.fromEdge && dx >= start.width * 0.16 && dy < start.height * 0.18 && dx > dy * 1.4) {
      resetSwipeVisuals(false);
      handleBack();
      return;
    }

    // Now Playing horizontal swipe -> Next (left) / Previous (right)
    if (
      !aodMode &&
      screen === 'player' &&
      !showExitConfirm &&
      absDx >= start.width * 0.14 &&
      dy < start.height * 0.18 &&
      absDx > dy * 1.45
    ) {
      resetSwipeVisuals(false);
      if (dx < 0) {
        handleNext();
      } else if (!start.fromEdge) {
        handlePrevious();
      }
      return;
    }

    resetSwipeVisuals(true);
  };

  const handleContainerTouchCancel = () => {
    swipeStartRef.current = null;
    resetSwipeVisuals(true);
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

  const triggerVolumeHud = useCallback(() => {
    setShowVolumeHud(true);
    if (hudTimeoutRef.current) {
      window.clearTimeout(hudTimeoutRef.current);
    }
    hudTimeoutRef.current = window.setTimeout(() => {
      setShowVolumeHud(false);
    }, 1500);
  }, []);

  // Enable native rotary crown -> volume only on Player, Volume, or AOD (so crown still scrolls Lists/Search/Devices)
  useEffect(() => {
    if (!isNativeApp) return;
    setDeviceRotaryVolumeActive(!showExitConfirm && (aodMode || screen === 'player' || screen === 'volume'));
  }, [aodMode, isNativeApp, screen, showExitConfirm]);

  // Listen for Android watch hardware volume keys & rotary crown scroll events
  useEffect(() => {
    if (!isNativeApp) return;
    const handlePromise = btAddHardwareVolumeListener((delta) => {
      onAdjustVolume(delta);
      triggerWatchHaptic(8);
      triggerVolumeHud();
    });
    return () => {
      if (handlePromise) {
        void handlePromise.then((h) => h.remove());
      }
    };
  }, [isNativeApp, onAdjustVolume, triggerVolumeHud]);

  // Rotary bezel / mouse wheel adjusts volume from Now Playing or Volume view
  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (screen === 'queue' || screen === 'devices' || screen === 'search' || showExitConfirm) return;
    e.preventDefault();
    const step = e.deltaY < 0 ? 5 : -5;
    onAdjustVolume(step);
    triggerVolumeHud();
  };

  const effectiveProgressMs = draggingSeekMs !== null ? draggingSeekMs : playback.progressMs;
  const effectiveVolumePercent =
    draggingVolumePercent !== null ? draggingVolumePercent : playback.volumePercent;

  const progressRatio = useMemo(() => {
    if (!playback.track.durationMs) return 0;
    return Math.max(0, Math.min(1, effectiveProgressMs / playback.track.durationMs));
  }, [effectiveProgressMs, playback.track.durationMs]);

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

  // Cache Seek bar rect once per gesture & throttle state to vsync (60fps zero-layout-thrash drag)
  const cacheSeekBarRect = () => {
    const el = seekBarRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (!rect.width) return null;
    const cached = { left: rect.left, width: rect.width };
    seekBarRectRef.current = cached;
    return cached;
  };

  const computeSeekMsFromPointer = (clientX: number, useCachedRect = false): number | null => {
    if (!playback.track.durationMs) return null;
    const rect = (useCachedRect && seekBarRectRef.current) || cacheSeekBarRect();
    if (!rect || !rect.width) return null;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return Math.round(ratio * playback.track.durationMs);
  };

  const scheduleSeekVisualUpdate = (nextMs: number) => {
    draggingSeekMsRef.current = nextMs;
    if (seekRafRef.current !== null) return;
    seekRafRef.current = window.requestAnimationFrame(() => {
      seekRafRef.current = null;
      if (draggingSeekMsRef.current !== null) {
        setDraggingSeekMs(draggingSeekMsRef.current);
      }
    });
  };

  const commitSeekDrag = () => {
    if (seekRafRef.current !== null) {
      window.cancelAnimationFrame(seekRafRef.current);
      seekRafRef.current = null;
    }
    seekBarRectRef.current = null;
    const targetMs = draggingSeekMsRef.current;
    draggingSeekMsRef.current = null;
    setDraggingSeekMs(null);
    if (targetMs !== null) {
      onSeek(targetMs);
    }
  };

  const handleSeekMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    cacheSeekBarRect();
    const initial = computeSeekMsFromPointer(e.clientX, true);
    if (initial !== null) {
      draggingSeekMsRef.current = initial;
      setDraggingSeekMs(initial);
    }
    const onMove = (ev: MouseEvent) => {
      const next = computeSeekMsFromPointer(ev.clientX, true);
      if (next !== null) {
        scheduleSeekVisualUpdate(next);
      }
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      commitSeekDrag();
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const handleSeekTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    e.stopPropagation();
    cacheSeekBarRect();
    if (e.touches[0]) {
      const next = computeSeekMsFromPointer(e.touches[0].clientX, true);
      if (next !== null) {
        draggingSeekMsRef.current = next;
        setDraggingSeekMs(next);
      }
    }
  };

  const handleSeekTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (e.touches[0]) {
      const next = computeSeekMsFromPointer(e.touches[0].clientX, true);
      if (next !== null) {
        scheduleSeekVisualUpdate(next);
      }
    }
  };

  const handleSeekTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    e.stopPropagation();
    commitSeekDrag();
  };

  // Custom touch-accurate Volume slider with cached bounds & rAF throttling (60fps zero-layout-thrash drag)
  const cacheVolumeBarRect = () => {
    const el = volumeBarRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (!rect.width) return null;
    const cached = { left: rect.left, width: rect.width };
    volumeBarRectRef.current = cached;
    return cached;
  };

  const computeVolumeFromPointer = (clientX: number, useCachedRect = false): number | null => {
    const rect = (useCachedRect && volumeBarRectRef.current) || cacheVolumeBarRect();
    if (!rect || !rect.width) return null;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return Math.round(ratio * 100);
  };

  const updateVolumeDuringDrag = (nextPct: number, immediateSend = false) => {
    draggingVolumeRef.current = nextPct;
    if (volumeRafRef.current === null) {
      volumeRafRef.current = window.requestAnimationFrame(() => {
        volumeRafRef.current = null;
        if (draggingVolumeRef.current !== null) {
          setDraggingVolumePercent(draggingVolumeRef.current);
        }
      });
    }
    const now = Date.now();
    if (immediateSend || now - lastVolSendAtRef.current >= 70) {
      lastVolSendAtRef.current = now;
      onSetVolume(nextPct);
    }
  };

  const commitVolumeDrag = () => {
    if (volumeRafRef.current !== null) {
      window.cancelAnimationFrame(volumeRafRef.current);
      volumeRafRef.current = null;
    }
    volumeBarRectRef.current = null;
    const finalPct = draggingVolumeRef.current;
    draggingVolumeRef.current = null;
    setDraggingVolumePercent(null);
    if (finalPct !== null) {
      onSetVolume(finalPct);
    }
  };

  const handleVolumeMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    cacheVolumeBarRect();
    const initial = computeVolumeFromPointer(e.clientX, true);
    if (initial !== null) {
      draggingVolumeRef.current = initial;
      setDraggingVolumePercent(initial);
      lastVolSendAtRef.current = Date.now();
      onSetVolume(initial);
    }
    const onMove = (ev: MouseEvent) => {
      const next = computeVolumeFromPointer(ev.clientX, true);
      if (next !== null) updateVolumeDuringDrag(next);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      commitVolumeDrag();
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const handleVolumeTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    e.stopPropagation();
    cacheVolumeBarRect();
    if (e.touches[0]) {
      const next = computeVolumeFromPointer(e.touches[0].clientX, true);
      if (next !== null) {
        draggingVolumeRef.current = next;
        setDraggingVolumePercent(next);
        lastVolSendAtRef.current = Date.now();
        onSetVolume(next);
      }
    }
  };

  const handleVolumeTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (e.touches[0]) {
      const next = computeVolumeFromPointer(e.touches[0].clientX, true);
      if (next !== null) {
        updateVolumeDuringDrag(next);
      }
    }
  };

  const handleVolumeTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    e.stopPropagation();
    commitVolumeDrag();
  };

  const handleToggleMute = () => {
    triggerWatchHaptic(12);
    if (playback.volumePercent > 0) {
      preMuteVolumeRef.current = playback.volumePercent;
      onSetVolume(0);
    } else {
      onSetVolume(preMuteVolumeRef.current || 60);
    }
    triggerVolumeHud();
  };

  // Right-bezel volume arc path (track path is constant; only recompute fill path when HUD is visible)
  const volStartAngle = 90 - VOL_ARC_SWEEP / 2;
  const volEndAngle = 90 + VOL_ARC_SWEEP / 2;
  const volTrackPath = useMemo(
    () => describeArc(SIZE / 2, SIZE / 2, VOL_ARC_RADIUS, volStartAngle, volEndAngle),
    [volEndAngle, volStartAngle]
  );
  const volFillPath = useMemo(() => {
    if (!showVolumeHud || playback.volumePercent <= 0) return '';
    const volFillAngle = volEndAngle - (VOL_ARC_SWEEP * playback.volumePercent) / 100;
    return describeArc(SIZE / 2, SIZE / 2, VOL_ARC_RADIUS, volFillAngle, volEndAngle);
  }, [playback.volumePercent, showVolumeHud, volEndAngle]);

  // Preserve last activePlaylistView & scroll position when reopening Library
  const openLibrary = (tab?: 'playlists' | 'queue') => {
    libraryNavDirRef.current = null;
    const targetTab = tab ?? libraryTab;
    setLibraryTab(targetTab);
    if (targetTab === 'playlists') {
      onRefreshPlaylists();
      onRefreshLiked();
    } else {
      onRefreshQueue();
    }
    setScreen('queue');
  };

  // Clicking the Song Name on Home jumps directly to the Now Playing track's scrolling position in Liked Songs (or active playlist)
  const handleSongNameClick = () => {
    const inLoadedLiked = likedTracks.some((t) => isSameTrack(t, playback.track));
    const isLikedOrigin =
      Boolean(playingOrigin && typeof playingOrigin === 'object' && playingOrigin.type === 'liked');
    const isFromLiked =
      isLikedOrigin || (playingOrigin === null && (inLoadedLiked || playback.isLiked));

    if (isFromLiked) {
      triggerWatchHaptic(12);
      const targetOffset =
        playingOrigin &&
        typeof playingOrigin === 'object' &&
        playingOrigin.type === 'liked' &&
        typeof playingOrigin.offset === 'number'
          ? playingOrigin.offset
          : null;
      const direction: 'forward' | 'backward' =
        targetOffset !== null && targetOffset < likedStartOffset ? 'backward' : 'forward';
      pendingCenterTrackRef.current = {
        listKey: 'liked',
        direction,
        stepsLeft: 4,
        targetOffset,
        triedFlip: false,
      };
      setLibraryTab('playlists');
      setActivePlaylistView('liked');
      onRefreshLiked();
      setScreen('queue');
      return;
    }

    if (playingOrigin && typeof playingOrigin === 'object' && playingOrigin.type === 'playlist') {
      triggerWatchHaptic(12);
      const targetOffset = typeof playingOrigin.offset === 'number' ? playingOrigin.offset : null;
      const direction: 'forward' | 'backward' =
        targetOffset !== null && targetOffset < playlistStartOffset ? 'backward' : 'forward';
      pendingCenterTrackRef.current = {
        listKey: `playlist:${playingOrigin.playlist.id}`,
        direction,
        stepsLeft: 4,
        targetOffset,
        triedFlip: false,
      };
      setLibraryTab('playlists');
      setActivePlaylistView(playingOrigin.playlist);
      onOpenPlaylist(playingOrigin.playlist.id);
      setScreen('queue');
      return;
    }

    triggerWatchHaptic(10);
    openLibrary(libraryTab);
  };

  const openSearch = () => {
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
    setScreen('volume');
  };

  // Stable memoized callbacks for TrackListView so 1-second progressMs ticks never re-render track lists
  const handleSelectLikedItem = useCallback(
    (item: TrackItem, idx: number) => {
      trackSlideDirRef.current = null;
      triggerWatchHaptic(12);
      const absoluteOffset = item.listOffset ?? likedStartOffset + idx;
      setPlayingOrigin({ type: 'liked', offset: absoluteOffset });
      onSelectTrack(item, likedTracks.slice(idx + 1, idx + 51), undefined, {
        type: 'liked',
        absoluteOffset,
      });
      setScreen('player');
    },
    [likedStartOffset, likedTracks, onSelectTrack]
  );

  const handleLoadMoreLikedClick = useCallback(() => {
    triggerWatchHaptic(10);
    captureScrollAnchor('liked', 'next');
    onLoadMoreLiked();
  }, [captureScrollAnchor, onLoadMoreLiked]);

  const handleLoadPrevLikedClick = useCallback(() => {
    triggerWatchHaptic(10);
    captureScrollAnchor('liked', 'prev');
    onLoadPreviousLiked();
  }, [captureScrollAnchor, onLoadPreviousLiked]);

  const handleResetLikedToTop = useCallback(() => {
    triggerWatchHaptic(12);
    scrollAnchorRef.current = null;
    pendingCenterTrackRef.current = null;
    savedScrollTopRef.current['liked'] = 0;
    if (libraryScrollRef.current) {
      libraryScrollRef.current.scrollTop = 0;
    }
    onRefreshLiked(true);
  }, [onRefreshLiked]);

  const handleSelectPlaylistItem = useCallback(
    (item: TrackItem, idx: number) => {
      if (!activePlaylistView || activePlaylistView === 'liked') return;
      trackSlideDirRef.current = null;
      triggerWatchHaptic(12);
      const absoluteOffset = item.listOffset ?? playlistStartOffset + idx;
      setPlayingOrigin({ type: 'playlist', playlist: activePlaylistView, offset: absoluteOffset });
      onSelectTrack(item, playlistTracks.slice(idx + 1, idx + 51), activePlaylistView.uri, {
        type: 'playlist',
        playlistId: activePlaylistView.id,
        playlistUri: activePlaylistView.uri,
        absoluteOffset,
      });
      setScreen('player');
    },
    [activePlaylistView, onSelectTrack, playlistStartOffset, playlistTracks]
  );

  const handleLoadMorePlaylistClick = useCallback(() => {
    if (!activePlaylistView || activePlaylistView === 'liked') return;
    triggerWatchHaptic(10);
    captureScrollAnchor(`playlist:${activePlaylistView.id}`, 'next');
    onLoadMorePlaylistTracks(activePlaylistView.id);
  }, [activePlaylistView, captureScrollAnchor, onLoadMorePlaylistTracks]);

  const handleLoadPrevPlaylistClick = useCallback(() => {
    if (!activePlaylistView || activePlaylistView === 'liked') return;
    triggerWatchHaptic(10);
    captureScrollAnchor(`playlist:${activePlaylistView.id}`, 'prev');
    onLoadPreviousPlaylistTracks(activePlaylistView.id);
  }, [activePlaylistView, captureScrollAnchor, onLoadPreviousPlaylistTracks]);

  const handleResetPlaylistToTop = useCallback(() => {
    if (!activePlaylistView || activePlaylistView === 'liked') return;
    triggerWatchHaptic(12);
    const listKey = `playlist:${activePlaylistView.id}`;
    scrollAnchorRef.current = null;
    pendingCenterTrackRef.current = null;
    savedScrollTopRef.current[listKey] = 0;
    if (libraryScrollRef.current) {
      libraryScrollRef.current.scrollTop = 0;
    }
    onOpenPlaylist(activePlaylistView.id, true);
  }, [activePlaylistView, onOpenPlaylist]);

  const handleSelectQueueItem = useCallback(
    (item: TrackItem, idx: number) => {
      trackSlideDirRef.current = null;
      triggerWatchHaptic(12);
      setPlayingOrigin('queue');
      onSelectTrack(item, queue.slice(idx + 1, idx + 51), undefined, { type: 'queue' });
      setScreen('player');
    },
    [onSelectTrack, queue]
  );

  const handleSelectSearchItem = useCallback(
    (item: TrackItem) => {
      trackSlideDirRef.current = null;
      triggerWatchHaptic(12);
      setPlayingOrigin('search');
      setRecentSearches(saveRecentSearch(searchQuery));
      onSelectTrack(item, undefined, undefined, { type: 'search' });
      setScreen('player');
    },
    [onSelectTrack, searchQuery]
  );

  const handleOpenLikedRoot = useCallback(() => {
    libraryNavDirRef.current = 'forward';
    setActivePlaylistView('liked');
    onRefreshLiked();
  }, [onRefreshLiked]);

  const handleOpenPlaylistRoot = useCallback(
    (pl: PlaylistSummary) => {
      libraryNavDirRef.current = 'forward';
      setActivePlaylistView(pl);
      onOpenPlaylist(pl.id);
    },
    [onOpenPlaylist]
  );

  const activeTrackRangeLabel = useMemo(() => {
    if (libraryTab !== 'playlists' || activePlaylistView === null) return '';
    const isLiked = activePlaylistView === 'liked';
    const items = isLiked ? likedTracks : playlistTracks;
    const total = isLiked ? likedTotal : playlistTotal;
    const startOff = isLiked ? likedStartOffset : playlistStartOffset;
    if (items.length === 0) return `${total} tracks`;
    const firstNum = (items[0].listOffset ?? startOff) + 1;
    const lastNum = Math.min(
      total > 0 ? total : startOff + items.length,
      (items[items.length - 1].listOffset ?? startOff + items.length - 1) + 1
    );
    if (total > items.length || startOff > 0) {
      return `${firstNum}–${lastNum} of ${total}`;
    }
    return `${total} ${total === 1 ? 'track' : 'tracks'}`;
  }, [
    activePlaylistView,
    libraryTab,
    likedStartOffset,
    likedTotal,
    likedTracks,
    playlistStartOffset,
    playlistTotal,
    playlistTracks,
  ]);

  const shapeRadiusClass = shape === 'round' ? 'rounded-full' : 'rounded-[44px]';
  const showMiddleLeftBack = !aodMode && screen !== 'player' && !showExitConfirm && !(screen === 'search' && showWatchKeyboard);
  const activeKeyRows = keyboardNumbersMode ? KEYBOARD_NUM_ROWS : KEYBOARD_ALPHA_ROWS;

  return (
    <div
      onWheel={(e) => {
        resetAutoAodTimer();
        handleWheel(e);
      }}
      onMouseDown={resetAutoAodTimer}
      onTouchStart={handleContainerTouchStart}
      onTouchMove={handleContainerTouchMove}
      onTouchEnd={handleContainerTouchEnd}
      onTouchCancel={handleContainerTouchCancel}
      role="region"
      aria-label="466 by 466 Android Spotify Controller (376.58 PPI calibrated)"
      className={`relative w-[466px] h-[466px] bg-black text-[#F5F7FA] overflow-hidden select-none touch-manipulation ${shapeRadiusClass}`}
    >
      {/* Live Left-Edge Pull-Back Indicator (GPU-only direct DOM transform — 0 React re-renders) */}
      <div
        ref={edgeBackRef}
        aria-hidden="true"
        className="pointer-events-none absolute left-[10px] z-40 w-[40px] h-[40px] rounded-full bg-[#161A20]/95 border border-white/22 flex items-center justify-center text-white shadow-[0_4px_14px_rgba(0,0,0,0.85)]"
        style={{
          top: '50%',
          opacity: 0,
          transform: 'translate3d(-38px, -50%, 0) scale(0.85)',
          WebkitTransform: 'translate3d(-38px, -50%, 0) scale(0.85)',
        }}
      >
        <ChevronLeft className="w-5 h-5" />
      </div>
      {/* Pure AMOLED #000000 background (zero GPU blur/gradient overdraw, maximum watch battery savings) */}

      {/* Mandatory 3-Second First-Launch AMOLED Splash Screen (Background BT & Spotify boot runs underneath) */}
      <SplashOverlay />

      {/* Rotary Bezel Volume HUD Overlay */}
      {!aodMode && showVolumeHud && (
        <div className="watch-hud-enter pointer-events-none absolute inset-0 z-30" aria-live="polite">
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
          <div className="watch-hud-enter w-full max-w-[310px] rounded-3xl bg-[#15181E] border border-white/15 p-6 text-center shadow-[0_18px_44px_rgba(0,0,0,0.9)]">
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
                className="min-h-[52px] rounded-2xl bg-white/[0.11] hover:bg-white/[0.18] text-[15px] font-semibold text-white active:scale-95 transition-[transform,background-color] duration-150 ease-out"
              >
                Stay
              </button>
              <button
                type="button"
                onClick={handleConfirmExit}
                className="min-h-[52px] rounded-2xl bg-[#1DB954] hover:bg-[#1ED760] text-[15px] font-semibold text-black active:scale-95 transition-[transform,background-color] duration-150 ease-out"
              >
                Exit
              </button>
            </div>
          </div>
        </div>
      )}

      {/* AOD MODE — HIGH-CRAFT HOROLOGICAL PURE-AMOLED ALWAYS-ON WATCH FACE */}
      {aodMode ? (
        <div
          onClick={handleAodSurfaceClick}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              triggerWatchHaptic(12);
              onExitAod();
            }
          }}
          aria-label="Double-tap to exit AOD MODE and wake display"
          className="watch-aod-enter relative z-10 w-full h-full bg-black flex flex-col items-center justify-center px-[52px] text-center cursor-pointer"
        >
          <div
            className={`w-full flex flex-col items-center justify-center transition-[transform,opacity] duration-700 ease-in-out ${
              aodBrightness === 'dim' ? 'opacity-82' : 'opacity-100'
            }`}
            style={{
              transform: `translate3d(${AOD_PIXEL_SHIFT[aodShiftIndex].x}px, ${AOD_PIXEL_SHIFT[aodShiftIndex].y}px, 0)`,
            }}
          >
            {/* Unboxed Horological Date Header (narrow upper chord safe) */}
            <div className="text-[12px] font-medium tracking-[0.22em] text-white/55 uppercase">
              {clockInfo.dateLine}
            </div>

            {/* Hero Tabular Time Readout (sized cleanly inside 466px circular inner ring) */}
            <div className="mt-1.5 flex items-baseline justify-center leading-none">
              <span className="font-light tabular-nums text-[78px] tracking-[-0.04em] text-white/95 leading-none">
                {clockInfo.hours}
              </span>
              <span
                className="font-light text-[70px] leading-none text-[#1DB954]/85"
                style={{ marginLeft: '2px', marginRight: '2px' }}
                aria-hidden="true"
              >
                :
              </span>
              <span className="font-light tabular-nums text-[78px] tracking-[-0.04em] text-white/95 leading-none">
                {clockInfo.minutes}
              </span>
              <span
                className="font-medium text-[14px] tracking-[0.12em] text-white/45 uppercase"
                style={{ marginLeft: '6px' }}
              >
                {clockInfo.period}
              </span>
            </div>

            {/* Wide Equatorial Caption: AOD MODE · Link · Watch Battery */}
            <div className="mt-2.5 flex items-center justify-center space-x-2 text-[11px] font-medium tracking-[0.12em] uppercase">
              <span className="text-[#1DB954]/85">AOD MODE</span>
              <span className="text-white/28" aria-hidden="true">
                ·
              </span>
              <span className="text-white/50">
                {connectionMode === 'hybrid'
                  ? 'BT+'
                  : connectionMode === 'bluetooth'
                    ? 'BT'
                    : isLiveMode
                      ? 'Spotify'
                      : 'Standby'}
              </span>
              {batteryStatus && (
                <>
                  <span className="text-white/28" aria-hidden="true">
                    ·
                  </span>
                  <span
                    className={`inline-flex items-center space-x-1 font-mono tabular-nums tracking-[0.04em] ${
                      batteryStatus.charging
                        ? 'text-[#1DB954]/90'
                        : batteryStatus.level <= 20
                          ? 'text-[#FF6B6B]/90'
                          : 'text-white/70'
                    }`}
                    aria-label={`Battery ${batteryStatus.level} percent${batteryStatus.charging ? ', charging' : ''}`}
                  >
                    {batteryStatus.charging ? (
                      <BatteryCharging className="w-3.5 h-3.5" />
                    ) : (
                      <Battery className="w-3.5 h-3.5" />
                    )}
                    <span>{batteryStatus.level}%</span>
                  </span>
                </>
              )}
            </div>

            {/* Minimal Hairline Divider */}
            <div className="mt-4 mb-3.5 w-[108px] h-[1px] bg-white/14" aria-hidden="true" />

            {/* Compact Now Playing Metadata */}
            <p className="text-[17px] font-semibold text-white/85 truncate max-w-[272px] leading-snug">
              {playback.track.title}
            </p>
            <p className="mt-0.5 text-[13px] text-white/48 truncate max-w-[238px]">
              {playback.track.artist}
            </p>

            {/* Hollow Outline-Only Media Controls (Ultra-Low AMOLED Pixel Power) */}
            <div className="mt-5 flex items-center justify-center">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handlePrevious();
                }}
                aria-label="Previous track"
                className="w-[46px] h-[46px] rounded-full border border-white/18 hover:border-white/38 flex items-center justify-center text-white/75 hover:text-white active:scale-90 transition-transform"
              >
                <SkipBack className="w-[19px] h-[19px]" strokeWidth={1.8} />
              </button>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handleTogglePlay();
                }}
                aria-label={playback.isPlaying ? 'Pause' : 'Play'}
                style={{ marginLeft: '24px', marginRight: '24px' }}
                className="w-[60px] h-[60px] rounded-full border border-[#1DB954]/55 hover:border-[#1DB954] flex items-center justify-center text-white/92 active:scale-90 transition-transform duration-150 ease-out"
              >
                <span key={playback.isPlaying ? 'aod-pause' : 'aod-play'} className="watch-icon-pop flex items-center justify-center">
                  {playback.isPlaying ? (
                    <Pause className="w-[24px] h-[24px]" strokeWidth={1.9} />
                  ) : (
                    <Play className="w-[24px] h-[24px] translate-x-0.5" strokeWidth={1.9} />
                  )}
                </span>
              </button>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handleNext();
                }}
                aria-label="Next track"
                className="w-[46px] h-[46px] rounded-full border border-white/18 hover:border-white/38 flex items-center justify-center text-white/75 hover:text-white active:scale-90 transition-transform"
              >
                <SkipForward className="w-[19px] h-[19px]" strokeWidth={1.8} />
              </button>
            </div>

            {/* Bottom Quiet Brightness Toggle & Double-Tap Wake Guard */}
            <div className="mt-5 flex items-center justify-center space-x-2.5 text-[12px] text-white/40">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  triggerWatchHaptic(10);
                  setAodBrightness((prev) => (prev === 'dim' ? 'glow' : 'dim'));
                }}
                aria-label="Toggle AOD brightness"
                className="inline-flex items-center space-x-1 text-white/55 hover:text-white/85 py-1 px-1.5 transition-colors"
              >
                <Sun className="w-3.5 h-3.5" />
                <span>{aodBrightness === 'dim' ? 'Dim' : 'Bright'}</span>
              </button>
              <span className="text-white/24" aria-hidden="true">
                ·
              </span>
              <span className={aodWakeArmed ? 'text-[#1DB954] font-medium' : ''}>
                {aodWakeArmed ? 'Tap again to wake' : 'Double-tap to wake'}
              </span>
            </div>
          </div>
        </div>
      ) : (
        <div className="relative z-10 w-full h-full flex flex-col" style={{ isolation: 'isolate' }}>
          {/* SCREEN 1: NOW PLAYING (Recalibrated for 1.75" 466×466 @ 376.58 PPI) */}
          {screen === 'player' && (
            <div className="watch-screen-enter w-full h-full flex flex-col justify-between pt-[20px] pb-[20px]">
              {/* Two-Tier Circular-Safe Top Header: Narrow Apex Clock + Wider Second Line for Link & Battery */}
              <div className="flex flex-col items-center justify-center leading-none">
                <span className="font-mono tabular-nums text-[13px] font-semibold text-[#F5F7FA] tracking-[0.02em]">
                  {clockInfo.compact}
                </span>
                <div className="mt-1 flex items-center justify-center space-x-1.5 text-[11px] tracking-[0.02em]">
                  {connectionMode === 'hybrid' || connectionMode === 'bluetooth' ? (
                    <span
                      className="inline-flex items-center space-x-0.5 text-[#1DB954] font-semibold"
                      title={connectionMode === 'hybrid' ? 'BT + Spotify' : 'Bluetooth'}
                    >
                      <BluetoothConnected className="w-3 h-3" />
                      <span>{connectionMode === 'hybrid' ? 'BT + Spotify' : 'Bluetooth'}</span>
                    </span>
                  ) : (
                    <span className="text-[#A8B0BC] font-medium">
                      {isLiveMode ? 'Spotify' : 'Preview'}
                    </span>
                  )}
                  {batteryStatus && (
                    <>
                      <span className="text-white/30" aria-hidden="true">
                        ·
                      </span>
                      <span
                        className={`inline-flex items-center space-x-0.5 font-mono tabular-nums font-semibold ${
                          batteryStatus.charging
                            ? 'text-[#1DB954]'
                            : batteryStatus.level <= 20
                              ? 'text-[#FF6B6B]'
                              : 'text-[#D4DBE5]'
                        }`}
                        aria-label={`Battery ${batteryStatus.level} percent${batteryStatus.charging ? ', charging' : ''}`}
                      >
                        {batteryStatus.charging ? (
                          <BatteryCharging className="w-3 h-3" />
                        ) : (
                          <Battery className="w-3 h-3" />
                        )}
                        <span>{batteryStatus.level}%</span>
                      </span>
                    </>
                  )}
                </div>
              </div>

              {/* Centered Track Info Stack (Live finger-following swipe + GPU track-change slide/fade) */}
              <div className="px-[48px] flex flex-col items-center text-center">
                <div ref={trackSwipeRef} className="flex flex-col items-center text-center">
                  <div
                    key={playback.track.id || playback.track.title}
                    className={`flex flex-col items-center text-center ${
                      trackSlideDirRef.current === 'next'
                        ? 'watch-track-next'
                        : trackSlideDirRef.current === 'prev'
                          ? 'watch-track-prev'
                          : 'watch-track-fade'
                    }`}
                  >
                  <div className="w-[62px] h-[62px] rounded-2xl overflow-hidden shrink-0 ring-1 ring-white/15">
                    <AlbumArt
                      src={playback.track.artworkUrl}
                      alt={`${playback.track.title} cover art`}
                      btSize={160}
                      priority="high"
                      className="w-full h-full"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={handleSongNameClick}
                    title="Jump to playing track in list"
                    className="mt-2 max-w-[310px] rounded-lg px-2 py-0.5 active:scale-[0.97] transition-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1DB954]"
                  >
                    <h1 className="text-[19px] font-bold leading-snug text-white hover:text-[#1DB954] truncate tracking-[0.01em] transition-colors">
                      {playback.track.title}
                    </h1>
                  </button>
                  <p className="mt-0.5 text-[14px] font-medium text-[#B8C0CC] truncate max-w-[280px]">
                    {playback.track.artist}
                  </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowRemaining((prev) => !prev)}
                  className="mt-1 font-mono tabular-nums text-[12px] text-[#969FAE] hover:text-white transition-colors"
                  title="Toggle elapsed or remaining time"
                >
                  {formatTime(effectiveProgressMs)}
                  <span className="mx-1.5 text-white/35">/</span>
                  {showRemaining
                    ? `-${formatTime(Math.max(0, playback.track.durationMs - effectiveProgressMs))}`
                    : formatTime(playback.track.durationMs)}
                </button>
              </div>

              {/* Interactive Touch Seek Bar (GPU scaleX + translate3d — zero layout thrash on drag) */}
              <div className="px-[56px]" data-no-swipe="true">
                <div
                  ref={seekBarRef}
                  role="slider"
                  tabIndex={0}
                  aria-label="Track seek position"
                  aria-valuemin={0}
                  aria-valuemax={playback.track.durationMs}
                  aria-valuenow={effectiveProgressMs}
                  onMouseDown={handleSeekMouseDown}
                  onTouchStart={handleSeekTouchStart}
                  onTouchMove={handleSeekTouchMove}
                  onTouchEnd={handleSeekTouchEnd}
                  onTouchCancel={handleSeekTouchEnd}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowRight') onSeek(playback.progressMs + 10_000);
                    if (e.key === 'ArrowLeft') onSeek(playback.progressMs - 10_000);
                  }}
                  className="h-[24px] flex items-center cursor-pointer group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1DB954] rounded-full"
                >
                  <div className="relative w-full h-[6px] rounded-full bg-white/16 overflow-visible">
                    <div
                      className="w-full h-full rounded-full bg-[#1DB954]"
                      style={{
                        transform: `scaleX(${progressRatio})`,
                        transformOrigin: 'left center',
                        WebkitTransform: `scaleX(${progressRatio})`,
                        WebkitTransformOrigin: 'left center',
                      }}
                    />
                    <div
                      className="pointer-events-none absolute inset-0"
                      style={{
                        transform: `translate3d(${progressRatio * 100}%, 0, 0)`,
                        WebkitTransform: `translate3d(${progressRatio * 100}%, 0, 0)`,
                      }}
                    >
                      <div
                        className="w-[15px] h-[15px] rounded-full bg-white shadow-md"
                        style={{ marginLeft: '-7.5px', marginTop: '-4.5px' }}
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* Primary Ergonomic Thumb Transport Controls (62px / 80px / 62px with generous 32px separation) */}
              <div className="flex items-center justify-center px-[26px]">
                <button
                  type="button"
                  onClick={handlePrevious}
                  aria-label="Previous track"
                  className="w-[62px] h-[62px] rounded-full bg-white/[0.1] hover:bg-white/[0.16] active:scale-90 text-white flex items-center justify-center transition-[transform,background-color] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1DB954]"
                >
                  <SkipBack className="w-7 h-7 fill-current" />
                </button>

                <button
                  type="button"
                  onClick={handleTogglePlay}
                  aria-label={playback.isPlaying ? 'Pause' : 'Play'}
                  style={{ marginLeft: '32px', marginRight: '32px' }}
                  className="w-[80px] h-[80px] rounded-full bg-[#1DB954] hover:bg-[#1ED760] active:scale-92 text-black flex items-center justify-center shadow-[0_8px_24px_rgba(29,185,84,0.34)] transition-[transform,background-color] duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                >
                  <span key={playback.isPlaying ? 'now-pause' : 'now-play'} className="watch-icon-pop flex items-center justify-center">
                    {playback.isPlaying ? (
                      <Pause className="w-9 h-9 fill-current" />
                    ) : (
                      <Play className="w-9 h-9 fill-current translate-x-0.5" />
                    )}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={handleNext}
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
                  onClick={handleEnterAod}
                  aria-label="Start AOD MODE"
                  title="AOD MODE"
                  className="w-[50px] h-[50px] rounded-full bg-white/[0.08] hover:bg-[#1DB954]/20 text-[#C8CFD9] hover:text-[#1DB954] flex items-center justify-center active:scale-90 transition-[transform,background-color,color] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1DB954]"
                >
                  <Clock className="w-[22px] h-[22px]" />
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
                  onClick={() => openLibrary()}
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
            <div className="watch-screen-enter w-full h-full flex flex-col pt-[38px] pb-[24px]">
              {libraryTab === 'playlists' && activePlaylistView !== null ? (
                <div className="text-center px-[72px] pb-2.5">
                  <div className="flex items-center justify-center space-x-2">
                    <h2 className="text-[17px] font-bold text-white truncate max-w-[215px]">
                      {activePlaylistView === 'liked' ? 'Liked Songs' : activePlaylistView.name}
                    </h2>
                    <button
                      type="button"
                      disabled={
                        activePlaylistView === 'liked' ? likedLoading : playlistTracksLoading
                      }
                      onClick={
                        activePlaylistView === 'liked'
                          ? handleResetLikedToTop
                          : handleResetPlaylistToTop
                      }
                      aria-label="Refresh track list"
                      title="Refresh from top"
                      className="w-[30px] h-[30px] rounded-full bg-white/[0.09] hover:bg-white/[0.17] text-[#C8CFD9] hover:text-white flex items-center justify-center shrink-0 active:scale-90 transition-colors"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${
                          (activePlaylistView === 'liked' ? likedLoading : playlistTracksLoading)
                            ? 'animate-spin text-[#1DB954]'
                            : ''
                        }`}
                      />
                    </button>
                  </div>
                  <p className="mt-0.5 text-[12px] text-[#969FAE] truncate">
                    <span className="font-mono tabular-nums">{activeTrackRangeLabel}</span>
                    <span className="mx-1.5 text-white/30">·</span>
                    <span>{targetDeviceLabel}</span>
                  </p>
                </div>
              ) : (
                <>
                  <div className="flex items-center justify-center space-x-2 px-[76px] pb-1.5">
                    <div className="relative flex items-center p-1 rounded-xl bg-white/[0.09] w-[180px]">
                      <div
                        aria-hidden="true"
                        className="pointer-events-none absolute top-1 bottom-1 left-1 rounded-lg bg-[#1DB954] transition-transform duration-200 ease-out"
                        style={{
                          width: 'calc(50% - 4px)',
                          transform: libraryTab === 'queue' ? 'translate3d(100%, 0, 0)' : 'translate3d(0%, 0, 0)',
                          WebkitTransform: libraryTab === 'queue' ? 'translate3d(100%, 0, 0)' : 'translate3d(0%, 0, 0)',
                        }}
                      />
                      <button
                        type="button"
                        onClick={() => {
                          if (libraryTab !== 'playlists') libraryNavDirRef.current = 'tab';
                          setLibraryTab('playlists');
                          setActivePlaylistView(null);
                          onRefreshPlaylists();
                          onRefreshLiked();
                        }}
                        className={`relative z-10 flex-1 min-h-[38px] px-2.5 rounded-lg text-[14px] font-semibold transition-colors duration-150 whitespace-nowrap ${
                          libraryTab === 'playlists'
                            ? 'text-black'
                            : 'text-[#C2C9D4] hover:text-white'
                        }`}
                      >
                        Playlists
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (libraryTab !== 'queue') libraryNavDirRef.current = 'tab';
                          setLibraryTab('queue');
                          setActivePlaylistView(null);
                          onRefreshQueue();
                        }}
                        className={`relative z-10 flex-1 min-h-[38px] px-2.5 rounded-lg text-[14px] font-semibold transition-colors duration-150 whitespace-nowrap ${
                          libraryTab === 'queue'
                            ? 'text-black'
                            : 'text-[#C2C9D4] hover:text-white'
                        }`}
                      >
                        Queue
                      </button>
                    </div>

                    <button
                      type="button"
                      disabled={
                        libraryTab === 'playlists'
                          ? playlistsLoading || likedLoading
                          : queueLoading
                      }
                      onClick={() => {
                        triggerWatchHaptic(10);
                        if (libraryTab === 'playlists') {
                          onRefreshPlaylists(true);
                          onRefreshLiked(true);
                        } else {
                          onRefreshQueue(true);
                        }
                      }}
                      aria-label={libraryTab === 'playlists' ? 'Refresh playlists' : 'Refresh queue'}
                      title={libraryTab === 'playlists' ? 'Refresh playlists' : 'Refresh queue'}
                      className="w-[38px] h-[38px] rounded-xl bg-white/[0.09] hover:bg-white/[0.17] text-[#C8CFD9] hover:text-white flex items-center justify-center shrink-0 active:scale-90 transition-colors"
                    >
                      <RefreshCw
                        className={`w-4 h-4 ${
                          (libraryTab === 'playlists'
                            ? playlistsLoading || likedLoading
                            : queueLoading)
                            ? 'animate-spin text-[#1DB954]'
                            : ''
                        }`}
                      />
                    </button>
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

              {/* Scrollable List (pl-[68px] clears 48px Middle-Left Back button cleanly; preserves scrollTop per list) */}
              <div
                key={activeLibraryScrollKey}
                ref={libraryScrollRef}
                onScroll={(e) => {
                  savedScrollTopRef.current[activeLibraryScrollKey] = e.currentTarget.scrollTop;
                }}
                className={`relative watch-scroll flex-1 overflow-y-auto pl-[68px] pr-[40px] pb-[58px] space-y-2.5 ${
                  libraryTab === 'playlists' && activePlaylistView !== null
                    ? 'watch-drill-enter'
                    : libraryNavDirRef.current === 'back'
                      ? 'watch-drill-back'
                      : libraryNavDirRef.current === 'tab'
                        ? 'watch-screen-enter'
                        : ''
                }`}
              >
                {libraryTab === 'playlists' ? (
                  activePlaylistView === null ? (
                    <PlaylistsRootList
                      likedTotal={likedTotal}
                      playlists={playlists}
                      playlistsLoading={playlistsLoading}
                      playlistsNeedsReconnect={playlistsNeedsReconnect}
                      isLiveMode={isLiveMode}
                      onOpenLiked={handleOpenLikedRoot}
                      onOpenPlaylist={handleOpenPlaylistRoot}
                      onConnectSpotify={onConnectSpotify}
                    />
                  ) : activePlaylistView === 'liked' ? (
                    /* LIKED SONGS TRACK LIST (Memoized — zero re-renders on 1s progress ticks) */
                    <TrackListView
                      tracks={likedTracks}
                      currentTrackId={playback.track.id}
                      currentTrackTitle={playback.track.title}
                      currentTrackArtist={playback.track.artist}
                      loading={likedLoading}
                      loadingMore={likedLoadingMore}
                      loadingPrev={likedLoadingPrev}
                      hasMore={likedHasMore}
                      hasPrev={likedHasPrev}
                      loadingLabel="Loading Liked Songs..."
                      emptyMessage={
                        isLiveMode
                          ? 'No Liked Songs found in your Spotify library.'
                          : 'Tap the heart on a track or connect Spotify to browse your Liked Songs.'
                      }
                      loadMoreLabel="Load more Liked Songs"
                      onSelectItem={handleSelectLikedItem}
                      onLoadMore={handleLoadMoreLikedClick}
                      onLoadPrevious={handleLoadPrevLikedClick}
                      onBackToTop={handleResetLikedToTop}
                    />
                  ) : (
                    /* SELECTED PLAYLIST TRACK LIST (Memoized — zero re-renders on 1s progress ticks) */
                    <TrackListView
                      tracks={playlistTracks}
                      currentTrackId={playback.track.id}
                      currentTrackTitle={playback.track.title}
                      currentTrackArtist={playback.track.artist}
                      loading={playlistTracksLoading}
                      loadingMore={playlistTracksLoadingMore}
                      loadingPrev={playlistTracksLoadingPrev}
                      hasMore={playlistHasMore}
                      hasPrev={playlistHasPrev}
                      loadingLabel="Loading tracks..."
                      emptyMessage="No playable tracks in this playlist."
                      loadMoreLabel="Load more tracks"
                      onSelectItem={handleSelectPlaylistItem}
                      onLoadMore={handleLoadMorePlaylistClick}
                      onLoadPrevious={handleLoadPrevPlaylistClick}
                      onBackToTop={handleResetPlaylistToTop}
                    />
                  )
                ) : (
                  /* QUEUE TAB (Memoized — zero re-renders on 1s progress ticks) */
                  <TrackListView
                    tracks={queue}
                    currentTrackId={playback.track.id}
                    currentTrackTitle={playback.track.title}
                    currentTrackArtist={playback.track.artist}
                    loading={queueLoading}
                    loadingLabel="Loading Queue..."
                    emptyMessage={
                      isLiveMode
                        ? 'No upcoming tracks in queue.'
                        : btStatus.connected
                          ? 'Connect Spotify to browse Queue.'
                          : 'No upcoming tracks in queue.'
                    }
                    onSelectItem={handleSelectQueueItem}
                  />
                )}
              </div>
            </div>
          )}

          {/* SCREEN 3: SEARCH WITH CIRCULAR-SAFE IN-APP WATCH KEYBOARD (Avoids Android 8.0 Fullscreen IME) */}
          {screen === 'search' && (
            <div className="watch-screen-enter w-full h-full flex flex-col pt-[24px] pb-[20px]">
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
                  className="watch-keyboard-enter flex-1 flex flex-col items-center justify-between pt-1 pb-2"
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
                          className="w-[39px] h-[46px] rounded-xl bg-[#1C2028] active:bg-[#1DB954] active:text-black active:scale-90 transition-transform duration-100 text-[17px] font-semibold text-white flex items-center justify-center"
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
                          className="w-[42px] h-[46px] rounded-xl bg-[#1C2028] active:bg-[#1DB954] active:text-black active:scale-90 transition-transform duration-100 text-[17px] font-semibold text-white flex items-center justify-center"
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
                          className="w-[42px] h-[46px] rounded-xl bg-[#1C2028] active:bg-[#1DB954] active:text-black active:scale-90 transition-transform duration-100 text-[17px] font-semibold text-white flex items-center justify-center"
                        >
                          {key}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={handleWatchBackspace}
                        aria-label="Backspace"
                        className="w-[52px] h-[46px] rounded-xl bg-[#2A303C] active:bg-white/25 active:scale-90 transition-transform duration-100 text-white flex items-center justify-center"
                      >
                        <Delete className="w-5 h-5" />
                      </button>
                    </div>

                    {/* Row 4 (123 + Space + Go: 60 + 132 + 86 + 12 = 290px inside 355px chord) */}
                    <div className="flex items-center justify-center space-x-[6px]">
                      <button
                        type="button"
                        onClick={() => setKeyboardNumbersMode((prev) => !prev)}
                        className="w-[60px] h-[46px] rounded-xl bg-[#2A303C] active:bg-white/25 active:scale-92 transition-transform duration-100 text-[14px] font-semibold text-white flex items-center justify-center"
                      >
                        {keyboardNumbersMode ? 'ABC' : '123'}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleWatchKeyPress(' ')}
                        className="w-[132px] h-[46px] rounded-xl bg-[#1C2028] active:bg-white/20 active:scale-95 transition-transform duration-100 text-[14px] font-medium text-[#C8CFD9] flex items-center justify-center"
                      >
                        Space
                      </button>
                      <button
                        type="button"
                        onClick={() => submitSearchNow()}
                        className="w-[86px] h-[46px] rounded-xl bg-[#1DB954] active:bg-[#1ED760] active:scale-92 transition-transform duration-100 text-[15px] font-bold text-black flex items-center justify-center"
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
                /* Search Results & 1-Tap Recent Searches List (preserves scrollTop) */
                <div
                  ref={searchScrollRef}
                  onScroll={(e) => {
                    savedScrollTopRef.current['search'] = e.currentTarget.scrollTop;
                  }}
                  className="relative watch-scroll flex-1 overflow-y-auto pl-[68px] pr-[34px] pb-[58px] space-y-2.5"
                >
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
                    <TrackListView
                      tracks={searchResults}
                      currentTrackId={playback.track.id}
                      currentTrackTitle={playback.track.title}
                      currentTrackArtist={playback.track.artist}
                      actionStyle="play"
                      onSelectItem={handleSelectSearchItem}
                    />
                  )}
                </div>
              )}
            </div>
          )}

          {/* SCREEN 4: VOLUME DIAL (376.58 PPI recalibrated touch bar + big targets) */}
          {screen === 'volume' && (
            <div className="watch-screen-enter w-full h-full flex flex-col justify-between pt-[26px] pb-[30px] px-[70px]">
              <div className="text-center">
                <h2 className="text-[18px] font-bold text-white">Volume</h2>
              </div>

              <div className="flex flex-col items-center">
                <span className="font-mono tabular-nums text-[58px] font-semibold leading-none text-white">
                  {effectiveVolumePercent}
                  <span className="text-[24px] text-[#A4ACB8] ml-1">%</span>
                </span>
                <p className="mt-2.5 text-[14px] text-[#969FAE] truncate max-w-[240px]">
                  {targetDeviceLabel}
                </p>

                {/* Custom Touch-Accurate Volume Bar (60fps rAF drag + 150ms GPU glide on 5% button taps) */}
                <div className="w-full max-w-[260px] mt-5" data-no-swipe="true">
                  <div
                    ref={volumeBarRef}
                    role="slider"
                    tabIndex={0}
                    aria-label="Volume slider"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={effectiveVolumePercent}
                    onMouseDown={handleVolumeMouseDown}
                    onTouchStart={handleVolumeTouchStart}
                    onTouchMove={handleVolumeTouchMove}
                    onTouchEnd={handleVolumeTouchEnd}
                    onTouchCancel={handleVolumeTouchEnd}
                    onKeyDown={(e) => {
                      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') onAdjustVolume(5);
                      if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') onAdjustVolume(-5);
                    }}
                    className="h-[36px] flex items-center cursor-pointer rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1DB954]"
                  >
                    <div className="relative w-full h-[10px] rounded-full bg-white/16 overflow-visible">
                      <div
                        className={`w-full h-full rounded-full bg-[#1DB954] ${
                          draggingVolumePercent !== null ? '' : 'transition-transform duration-150 ease-out'
                        }`}
                        style={{
                          transform: `scaleX(${effectiveVolumePercent / 100})`,
                          transformOrigin: 'left center',
                          WebkitTransform: `scaleX(${effectiveVolumePercent / 100})`,
                          WebkitTransformOrigin: 'left center',
                        }}
                      />
                      <div
                        className={`pointer-events-none absolute inset-0 ${
                          draggingVolumePercent !== null ? '' : 'transition-transform duration-150 ease-out'
                        }`}
                        style={{
                          transform: `translate3d(${effectiveVolumePercent}%, 0, 0)`,
                          WebkitTransform: `translate3d(${effectiveVolumePercent}%, 0, 0)`,
                        }}
                      >
                        <div
                          className="w-[22px] h-[22px] rounded-full bg-white shadow-md ring-2 ring-[#1DB954]"
                          style={{ marginLeft: '-11px', marginTop: '-6px' }}
                        />
                      </div>
                    </div>
                  </div>
                </div>

                {/* Big wrist-friendly - / Mute / + buttons (68px / 60px / 68px for 376.58 PPI) */}
                <div className="flex items-center justify-center space-x-5 mt-5">
                  <button
                    type="button"
                    onClick={() => {
                      triggerWatchHaptic(10);
                      onAdjustVolume(-5);
                    }}
                    aria-label="Decrease volume by 5 percent"
                    className="w-[66px] h-[66px] rounded-full bg-white/[0.1] hover:bg-white/[0.17] active:scale-90 flex items-center justify-center text-white transition-[transform,background-color] duration-150 ease-out"
                  >
                    <Minus className="w-7 h-7" />
                  </button>

                  <button
                    type="button"
                    onClick={handleToggleMute}
                    aria-label={effectiveVolumePercent === 0 ? 'Unmute' : 'Mute'}
                    className={`w-[58px] h-[58px] rounded-full flex items-center justify-center active:scale-90 transition-[transform,background-color] duration-150 ease-out ${
                      effectiveVolumePercent === 0
                        ? 'bg-[#1DB954] text-black'
                        : 'bg-white/[0.09] text-white hover:bg-white/[0.16]'
                    }`}
                  >
                    {effectiveVolumePercent === 0 ? (
                      <VolumeX className="w-6 h-6" />
                    ) : (
                      <Volume2 className="w-6 h-6" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      triggerWatchHaptic(10);
                      onAdjustVolume(5);
                    }}
                    aria-label="Increase volume by 5 percent"
                    className="w-[66px] h-[66px] rounded-full bg-white/[0.1] hover:bg-white/[0.17] active:scale-90 flex items-center justify-center text-white transition-[transform,background-color] duration-150 ease-out"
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
            <div className="watch-screen-enter w-full h-full flex flex-col pt-[26px] pb-[26px]">
              <div className="text-center px-[76px] pb-3">
                <h2 className="text-[18px] font-bold text-white">Output & Modes</h2>
              </div>

              <div className="watch-scroll flex-1 overflow-y-auto pl-[68px] pr-[34px] pb-[52px] space-y-3">
                {/* Shuffle & Repeat Row */}
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      triggerWatchHaptic(12);
                      onToggleShuffle();
                    }}
                    aria-pressed={playback.shuffle}
                    className={`min-h-[54px] px-3 rounded-2xl flex items-center justify-center space-x-2 text-[14px] font-semibold transition-[transform,background-color] duration-150 ease-out active:scale-95 ${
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
                    onClick={() => {
                      triggerWatchHaptic(12);
                      onCycleRepeat();
                    }}
                    className={`min-h-[54px] px-3 rounded-2xl flex items-center justify-center space-x-2 text-[14px] font-semibold transition-[transform,background-color] duration-150 ease-out active:scale-95 ${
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

                {/* Auto-AOD MODE Inactivity Timer */}
                <div className="rounded-2xl bg-white/[0.07] border border-white/10 p-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center space-x-2 min-w-0">
                      <Clock className="w-4 h-4 text-[#1DB954] shrink-0" />
                      <span className="text-[13px] font-bold text-white truncate">Auto AOD MODE</span>
                    </div>
                    <span className="text-[11px] font-mono text-[#969FAE]">
                      {autoAodSeconds === 0 ? 'Off' : `${autoAodSeconds}s`}
                    </span>
                  </div>
                  <div className="mt-2.5 grid grid-cols-3 gap-1.5">
                    {([0, 30, 60] as AutoAodOption[]).map((sec) => (
                      <button
                        key={sec}
                        type="button"
                        onClick={() => {
                          triggerWatchHaptic(10);
                          setAutoAodSeconds(sec);
                        }}
                        className={`min-h-[38px] rounded-xl text-[12px] font-semibold transition-[transform,background-color] duration-150 ease-out active:scale-95 ${
                          autoAodSeconds === sec
                            ? 'bg-[#1DB954] text-black'
                            : 'bg-black/55 text-[#C8CFD9] hover:text-white'
                        }`}
                      >
                        {sec === 0 ? 'Off' : `${sec}s`}
                      </button>
                    ))}
                  </div>
                </div>

                {/* PHONE BLUETOOTH COMPANION (Offline Playback + Direct Android Phone Volume + Spotify Bridge) */}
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
                      Install both APKs (Watch + Phone Companion) to control your Android phone&apos;s volume &amp; music offline over Bluetooth.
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
                        className="w-full min-h-[46px] rounded-xl bg-[#1DB954] hover:bg-[#1ED760] disabled:opacity-60 text-black text-[13px] font-bold active:scale-95 transition-[transform,background-color] duration-150 ease-out"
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
                              No paired Bluetooth devices found. Pair your Android phone in Watch Bluetooth Settings first.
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

                {/* Optional Own Spotify Credentials (PKCE Client ID — syncs automatically from Spotty Companion too) */}
                <div className="rounded-2xl bg-white/[0.07] border border-white/10 p-3 space-y-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      triggerWatchHaptic(10);
                      setShowClientIdEditor((prev) => !prev);
                    }}
                    className="w-full flex items-center justify-between space-x-2 text-left"
                  >
                    <div className="flex items-center space-x-2 min-w-0">
                      <KeyRound className={`w-4 h-4 shrink-0 ${customClientId ? 'text-[#1DB954]' : 'text-[#969FAE]'}`} />
                      <div className="min-w-0">
                        <p className="text-[13px] font-bold text-white truncate">Spotify App ID</p>
                        <p className="text-[11px] text-[#969FAE] truncate font-mono">
                          {customClientId
                            ? `Custom (${customClientId.slice(0, 6)}…${customClientId.slice(-4)})`
                            : hasDefaultClientId
                              ? 'Default built-in credentials'
                              : 'Tap to add your Client ID'}
                        </p>
                      </div>
                    </div>
                    <span className="text-[11px] font-semibold text-[#1DB954] shrink-0">
                      {showClientIdEditor ? 'Hide' : 'Edit'}
                    </span>
                  </button>

                  {showClientIdEditor && (
                    <div className="space-y-2 pt-1" data-no-swipe="true">
                      <p className="text-[11px] text-[#969FAE] leading-snug">
                        Use your own Spotify Developer Client ID (PKCE, no secret). Set Redirect URI to{' '}
                        <span className="font-mono text-[#D5DBE3]">pulse466://callback</span>.
                      </p>
                      <input
                        type="text"
                        value={clientIdDraft}
                        onChange={(e) => setClientIdDraft(e.target.value)}
                        placeholder="Paste 32-char Client ID"
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                        aria-label="Custom Spotify Client ID"
                        className="w-full h-[42px] px-3 rounded-xl bg-black/70 border border-white/15 focus:border-[#1DB954] focus:outline-none text-[13px] font-mono text-white placeholder:text-[#6E7785]"
                      />
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            triggerWatchHaptic(12);
                            const ok = onSaveCustomClientId(clientIdDraft);
                            if (ok) setShowClientIdEditor(false);
                          }}
                          className="min-h-[40px] rounded-xl bg-[#1DB954] hover:bg-[#1ED760] text-[12px] font-bold text-black active:scale-95 transition-[transform,background-color] duration-150 ease-out"
                        >
                          Save ID
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            triggerWatchHaptic(10);
                            setClientIdDraft('');
                            onResetCustomClientId();
                            setShowClientIdEditor(false);
                          }}
                          className="min-h-[40px] rounded-xl bg-white/[0.1] hover:bg-white/[0.16] text-[12px] font-semibold text-white active:scale-95 transition-[transform,background-color] duration-150 ease-out"
                        >
                          Use Default
                        </button>
                      </div>
                      <p className="text-[11px] text-[#8E96A4] leading-snug">
                        Tip: You can also paste &amp; sync your Client ID from Spotty Companion on your phone.
                      </p>
                    </div>
                  )}
                </div>

                {/* Connect / Disconnect Spotify directly from watch */}
                <button
                  type="button"
                  disabled={isConnecting}
                  onClick={isLiveMode ? onDisconnectSpotify : onConnectSpotify}
                  className={`w-full min-h-[54px] rounded-2xl text-[15px] font-semibold transition-[transform,background-color] duration-150 ease-out active:scale-95 ${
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

      {/* Perimeter Progress Indicator (rendered AFTER screen content + GPU-promoted so cards always stay strictly underneath) */}
      {aodMode ? (
        <svg
          width={SIZE}
          height={SIZE}
          viewBox={`0 0 ${SIZE} ${SIZE}`}
          className="pointer-events-none absolute inset-0 z-20"
          style={{
            transform: 'translate3d(0, 0, 0)',
            WebkitTransform: 'translate3d(0, 0, 0)',
          }}
          aria-hidden="true"
        >
          {/* 60 Static Precision Horological Perimeter Ticks (memoized, no moving minute marker) */}
          <AodDialTicks />

          {/* Razor-Sharp Inner Song Progress Arc */}
          <circle
            cx={SIZE / 2}
            cy={SIZE / 2}
            r={AOD_PROGRESS_RADIUS}
            fill="none"
            stroke="rgba(255,255,255,0.06)"
            strokeWidth={2}
          />
          <circle
            cx={SIZE / 2}
            cy={SIZE / 2}
            r={AOD_PROGRESS_RADIUS}
            fill="none"
            stroke="rgba(29,185,84,0.82)"
            strokeWidth={2.5}
            strokeLinecap="round"
            strokeDasharray={AOD_PROGRESS_CIRCUMFERENCE}
            strokeDashoffset={AOD_PROGRESS_CIRCUMFERENCE * (1 - progressRatio)}
            transform={`rotate(-90 ${SIZE / 2} ${SIZE / 2})`}
            className="transition-[stroke-dashoffset] duration-300 ease-out"
          />
          {progressRatio > 0.005 && (
            (() => {
              const tip = polarToCartesian(SIZE / 2, SIZE / 2, AOD_PROGRESS_RADIUS, progressRatio * 360);
              return <circle cx={tip.x} cy={tip.y} r={3.2} fill="#1DB954" />;
            })()
          )}
        </svg>
      ) : shape === 'round' ? (
        <svg
          width={SIZE}
          height={SIZE}
          viewBox={`0 0 ${SIZE} ${SIZE}`}
          className="pointer-events-none absolute inset-0 z-20"
          style={{
            transform: 'rotate(-90deg) translate3d(0, 0, 0)',
            WebkitTransform: 'rotate(-90deg) translate3d(0, 0, 0)',
          }}
          aria-hidden="true"
        >
          {/* Solid pure-black outer bezel mask (r = 222.5..233.5) keeps scrolling cards cleanly beneath the ring */}
          <circle
            cx={SIZE / 2}
            cy={SIZE / 2}
            r={228}
            fill="none"
            stroke="#000000"
            strokeWidth={11}
          />
          <circle
            cx={SIZE / 2}
            cy={SIZE / 2}
            r={RING_RADIUS}
            fill="none"
            stroke="rgba(255,255,255,0.12)"
            strokeWidth={5}
          />
          <circle
            cx={SIZE / 2}
            cy={SIZE / 2}
            r={RING_RADIUS}
            fill="none"
            stroke="#1DB954"
            strokeWidth={5}
            strokeLinecap="round"
            strokeDasharray={RING_CIRCUMFERENCE}
            strokeDashoffset={progressDashOffset}
            className={draggingSeekMs !== null ? '' : 'transition-[stroke-dashoffset] duration-300 ease-out'}
          />
        </svg>
      ) : (
        <div
          className="pointer-events-none absolute top-0 left-0 right-0 h-[5px] bg-white/10 z-20"
          style={{
            transform: 'translate3d(0, 0, 0)',
            WebkitTransform: 'translate3d(0, 0, 0)',
          }}
          aria-hidden="true"
        >
          <div
            className={`h-full bg-[#1DB954] origin-left ${draggingSeekMs !== null ? '' : 'transition-transform duration-300'}`}
            style={{
              transform: `scaleX(${progressRatio})`,
              WebkitTransform: `scaleX(${progressRatio})`,
            }}
          />
        </div>
      )}
    </div>
  );
});
