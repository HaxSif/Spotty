import { useCallback, useEffect, useRef, useState } from 'react';
import { App as CapacitorApp } from '@capacitor/app';
import {
  PREVIEW_DEVICES,
  PREVIEW_PLAYLIST_TRACKS,
  PREVIEW_PLAYLISTS,
  PREVIEW_TRACKS,
} from '../data/previewTracks';
import {
  getCustomNativeClientId,
  getDefaultNativeClientId,
  getNativeClientId,
  handleNativePkceCallbackUrl,
  isNativeAndroidApp,
  loadNativeTokens,
  NATIVE_REDIRECT_URI,
  nativeFetchDevices,
  nativeFetchLiked,
  nativeFetchPlaylists,
  nativeFetchPlaylistTracks,
  nativeFetchQueue,
  nativeFetchState,
  nativePlayTracks,
  nativeSearchTracks,
  nativeSetVolume,
  nativeSpotifyRequest,
  sanitizeSpotifyClientId,
  saveNativeTokens,
  setCachedTrackLiked,
  setCustomNativeClientId,
  startNativePkceLogin,
  type NativePkceTokens,
} from '../lib/spotifyPkce';
import {
  btAddConfigListener,
  btAddStateListener,
  btAddStatusListener,
  btConnect,
  btDisconnect,
  btGetPairedDevices,
  btGetStatus,
  btSendCommand,
  clearBtImageCache,
  isBluetoothPluginAvailable,
} from '../lib/pulseBluetooth';
import type {
  AuthStatus,
  BluetoothDeviceItem,
  BluetoothPlaybackSnapshot,
  BluetoothStatus,
  ConnectionMode,
  PlaybackDevice,
  PlaybackState,
  PlaylistSummary,
  RepeatMode,
  TrackItem,
  TrackPlaySource,
} from '../types';

const INITIAL_PREVIEW_STATE: PlaybackState = {
  isPlaying: true,
  progressMs: 78_000,
  shuffle: false,
  repeat: 'off',
  volumePercent: 68,
  isLiked: true,
  device: PREVIEW_DEVICES[0],
  track: PREVIEW_TRACKS[0],
};

export const LOOPBACK_REDIRECT_URI = 'http://127.0.0.1:3000/auth/callback';

interface PreparedAuth {
  url: string;
  state: string;
  mode: 'auto' | 'loopback';
  fetchedAt: number;
}

const LIST_PAGE_SIZE = 15;
const MAX_QUEUE_SONGS = 50;

interface TrackPage {
  offset: number;
  tracks: TrackItem[];
}

interface PagingCacheSnapshot {
  tracks: TrackItem[];
  startOffset: number;
  total: number;
  nextOffset: number | null;
  fetchedAt: number;
}

interface ActiveQueueSource {
  type: 'liked' | 'playlist';
  playlistId?: string;
  playlistUri?: string;
  total: number;
  tracks: TrackItem[];
}

/**
 * Explicitly clears track array references on an evicted page so
 * the smartwatch WebView GC can reclaim track metadata immediately.
 */
function clearTrackPage(page: TrackPage | null): void {
  if (!page) return;
  page.tracks.length = 0;
}

/**
 * Custom 3-slot bounded paging cache (`previous`, `current`, `next`) for
 * low-memory smartwatch WebViews.
 *
 * - Strictly retains ONLY `previous`, `current`, and `next` pages at any instant.
 * - Exposes a 2-page visible window (`previous` + `current`, <= 50 tracks) to the UI.
 * - Explicitly zeroes (`tracks.length = 0`) and nulls every evicted slot on page
 *   shifts, playlist switches, resets, disconnects, and hook unmount.
 */
class BoundedPagingCache {
  private scopeKey: string | null = null;
  private previous: TrackPage | null = null;
  private current: TrackPage | null = null;
  private next: TrackPage | null = null;
  private total = 0;
  private tailApiNextOffset: number | null = null;
  private cachedNextApiNextOffset: number | null = null;
  private fetchedAt = 0;
  private readonly pageSize: number;

  constructor(pageSize = LIST_PAGE_SIZE) {
    this.pageSize = pageSize;
  }

  getScopeKey(): string | null {
    return this.scopeKey;
  }

  hasData(): boolean {
    return this.current !== null;
  }

  getStartOffset(): number {
    if (this.previous) return this.previous.offset;
    if (this.current) return this.current.offset;
    return 0;
  }

  getTotal(): number {
    return this.total;
  }

  setTotal(total: number): void {
    if (total > 0) this.total = total;
  }

  getFetchedAt(): number {
    return this.fetchedAt;
  }

  getPreviousLoadOffset(): number | null {
    const start = this.getStartOffset();
    return start > 0 ? Math.max(0, start - this.pageSize) : null;
  }

  getNextLoadOffset(): number | null {
    if (this.next) return this.next.offset;
    return this.tailApiNextOffset;
  }

  hasCachedNextPage(): boolean {
    return this.next !== null;
  }

  /**
   * Explicitly evicts and clears all 3 slots (`previous`, `current`, `next`).
   */
  clear(): void {
    clearTrackPage(this.previous);
    clearTrackPage(this.current);
    clearTrackPage(this.next);
    this.previous = null;
    this.current = null;
    this.next = null;
    this.scopeKey = null;
    this.total = 0;
    this.tailApiNextOffset = null;
    this.cachedNextApiNextOffset = null;
    this.fetchedAt = 0;
  }

  /**
   * Resets cache to page 0 for the given scope after explicitly releasing all old pages.
   */
  reset(
    scopeKey: string,
    tracks: TrackItem[],
    total: number,
    apiNextOffset: number | null
  ): PagingCacheSnapshot {
    this.clear();
    this.scopeKey = scopeKey;
    this.current = { offset: 0, tracks: tracks.slice() };
    this.total = total;
    this.tailApiNextOffset = apiNextOffset;
    this.cachedNextApiNextOffset = null;
    this.fetchedAt = Date.now();
    return this.getSnapshot();
  }

  /**
   * Promotes cached `next` page into `current` without a network round-trip,
   * explicitly clearing the evicted `previous` page reference.
   */
  stepForwardFromCache(): PagingCacheSnapshot | null {
    if (!this.next) return null;
    const evictedPrev = this.previous;
    this.previous = this.current;
    this.current = this.next;
    this.next = null;
    clearTrackPage(evictedPrev);
    this.tailApiNextOffset = this.cachedNextApiNextOffset;
    this.cachedNextApiNextOffset = null;
    this.fetchedAt = Date.now();
    return this.getSnapshot();
  }

  /**
   * Commits a newly fetched next page into `current`, sliding the old `current`
   * into `previous` and explicitly clearing any evicted `previous` or stale `next` slot.
   */
  commitNextPage(
    offset: number,
    tracks: TrackItem[],
    total: number,
    apiNextOffset: number | null
  ): PagingCacheSnapshot {
    const evictedPrev = this.previous;
    const staleNext = this.next;
    this.previous = this.current;
    this.current = { offset, tracks: tracks.slice() };
    this.next = null;
    clearTrackPage(evictedPrev);
    clearTrackPage(staleNext);
    this.total = total;
    this.tailApiNextOffset = apiNextOffset;
    this.cachedNextApiNextOffset = null;
    this.fetchedAt = Date.now();
    return this.getSnapshot();
  }

  /**
   * Commits a newly fetched previous page into `previous`, sliding the old `previous`
   * into `current` and the old `current` into `next`, while explicitly clearing any
   * evicted `next` page reference.
   */
  commitPreviousPage(offset: number, tracks: TrackItem[], total: number): PagingCacheSnapshot {
    const evictedNext = this.next;
    if (this.previous) {
      this.next = this.current;
      this.cachedNextApiNextOffset = this.tailApiNextOffset;
      this.current = this.previous;
      this.previous = { offset, tracks: tracks.slice() };
      this.tailApiNextOffset = this.next ? this.next.offset : null;
    } else {
      this.previous = { offset, tracks: tracks.slice() };
    }
    clearTrackPage(evictedNext);
    this.total = total;
    this.fetchedAt = Date.now();
    return this.getSnapshot();
  }

  getSnapshot(): PagingCacheSnapshot {
    const visible: TrackItem[] = [];
    if (this.previous) {
      for (const track of this.previous.tracks) visible.push(track);
    }
    if (this.current) {
      for (const track of this.current.tracks) visible.push(track);
    }
    return {
      tracks: visible,
      startOffset: this.getStartOffset(),
      total: this.total,
      nextOffset: this.getNextLoadOffset(),
      fetchedAt: this.fetchedAt,
    };
  }
}

function mergeUpcomingTracks(
  base: TrackItem[],
  additions: TrackItem[],
  excludeUri: string,
  maxCount: number
): TrackItem[] {
  const result: TrackItem[] = [];
  const seen = new Set<string>();
  if (excludeUri) seen.add(excludeUri);
  for (const item of [...base, ...additions]) {
    if (!item || !item.uri || seen.has(item.uri)) continue;
    seen.add(item.uri);
    result.push(item);
    if (result.length >= maxCount) break;
  }
  return result;
}

function sameTrackRef(a: TrackItem, b: TrackItem): boolean {
  if (a.uri && b.uri && a.uri === b.uri) return true;
  if (a.id && b.id && a.id === b.id) return true;
  const aTitle = a.title.trim().toLowerCase();
  const bTitle = b.title.trim().toLowerCase();
  return Boolean(aTitle) && aTitle === bTitle && a.artist.trim().toLowerCase() === b.artist.trim().toLowerCase();
}

export function useSpotifyController(options?: {
  aodMode?: boolean;
  pauseProgressTick?: boolean;
}) {
  const aodMode = Boolean(options?.aodMode);
  const pauseProgressTick = Boolean(options?.pauseProgressTick);
  const isNativeApp = isNativeAndroidApp();
  const isInIframe = !isNativeApp && typeof window !== 'undefined' && window.self !== window.top;

  // Web mode: opaque server session token in React memory only (never localStorage)
  const [sessionToken, setSessionToken] = useState<string | null>(null);

  // Native Android APK mode: PKCE tokens persisted inside Android's private app sandbox
  const [nativeTokens, setNativeTokens] = useState<NativePkceTokens | null>(() =>
    isNativeApp ? loadNativeTokens() : null
  );
  const nativeTokensRef = useRef<NativePkceTokens | null>(nativeTokens);
  useEffect(() => {
    nativeTokensRef.current = nativeTokens;
  }, [nativeTokens]);

  // Optional user-supplied Spotify PKCE Client ID (overrides built-in default on Watch)
  const hasDefaultClientId = Boolean(getDefaultNativeClientId());
  const [customClientId, setCustomClientIdState] = useState<string>(() => getCustomNativeClientId());
  const customClientIdRef = useRef<string>(customClientId);
  useEffect(() => {
    customClientIdRef.current = customClientId;
  }, [customClientId]);

  const [authStatus, setAuthStatus] = useState<AuthStatus>(() => {
    if (isNativeApp) {
      const initialNative = loadNativeTokens();
      return {
        configured: Boolean(getNativeClientId()),
        authenticated: Boolean(initialNative),
        displayName: initialNative?.displayName ?? null,
        redirectUri: NATIVE_REDIRECT_URI,
      };
    }
    return {
      configured: false,
      authenticated: false,
      displayName: null,
      redirectUri: isInIframe ? LOOPBACK_REDIRECT_URI : `${window.location.origin}/auth/callback`,
    };
  });

  const [isConnecting, setIsConnecting] = useState(false);
  const [awaitingCallbackPaste, setAwaitingCallbackPaste] = useState(false);
  const [isExchangingCode, setIsExchangingCode] = useState(false);
  const [preparedAuth, setPreparedAuth] = useState<PreparedAuth | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Local preview state
  const [previewTrackIndex, setPreviewTrackIndex] = useState(0);
  const [likedPreviewIds, setLikedPreviewIds] = useState<Record<string, boolean>>({
    'preview-1': true,
  });
  const [previewDevices, setPreviewDevices] = useState<PlaybackDevice[]>(PREVIEW_DEVICES);
  const [previewState, setPreviewState] = useState<PlaybackState>(INITIAL_PREVIEW_STATE);

  // Live Spotify state
  const [liveState, setLiveState] = useState<PlaybackState | null>(null);
  const [liveDevices, setLiveDevices] = useState<PlaybackDevice[]>([]);
  const [liveQueue, setLiveQueue] = useState<TrackItem[]>([]);
  const [queueLoading, setQueueLoading] = useState(false);
  const [liveLikedTracks, setLiveLikedTracks] = useState<TrackItem[]>([]);
  const [liveLikedStartOffset, setLiveLikedStartOffset] = useState(0);
  const [liveLikedTotal, setLiveLikedTotal] = useState(0);
  const [liveLikedNextOffset, setLiveLikedNextOffset] = useState<number | null>(null);
  const [likedLoading, setLikedLoading] = useState(false);
  const [likedLoadingMore, setLikedLoadingMore] = useState(false);
  const [likedLoadingPrev, setLikedLoadingPrev] = useState(false);
  const [livePlaylists, setLivePlaylists] = useState<PlaylistSummary[]>([]);
  const [playlistsLoading, setPlaylistsLoading] = useState(false);
  const [playlistsNeedsReconnect, setPlaylistsNeedsReconnect] = useState(false);
  const [playlistTracks, setPlaylistTracks] = useState<TrackItem[]>([]);
  const [playlistStartOffset, setPlaylistStartOffset] = useState(0);
  const [playlistTotal, setPlaylistTotal] = useState(0);
  const [playlistNextOffset, setPlaylistNextOffset] = useState<number | null>(null);
  const [playlistTracksLoading, setPlaylistTracksLoading] = useState(false);
  const [playlistTracksLoadingMore, setPlaylistTracksLoadingMore] = useState(false);
  const [playlistTracksLoadingPrev, setPlaylistTracksLoadingPrev] = useState(false);
  const [searchResults, setSearchResults] = useState<TrackItem[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [volumeError, setVolumeError] = useState<string | null>(null);
  const [noActiveDevice, setNoActiveDevice] = useState(false);

  // Native Bluetooth Companion state (offline Android phone media + real AudioManager volume)
  const [btStatus, setBtStatus] = useState<BluetoothStatus>({
    available: isNativeApp && isBluetoothPluginAvailable(),
    enabled: false,
    connected: false,
    connecting: false,
    deviceName: null,
    deviceAddress: null,
    lastError: null,
  });
  const [btState, setBtState] = useState<BluetoothPlaybackSnapshot | null>(null);
  const [btPairedDevices, setBtPairedDevices] = useState<BluetoothDeviceItem[]>([]);
  const [btLoadingDevices, setBtLoadingDevices] = useState(false);
  const btArtworkCacheRef = useRef<{ key: string; url: string }>({ key: '', url: '' });
  const prevBtConnectedRef = useRef<boolean>(false);

  const feedbackTimerRef = useRef<number | null>(null);
  const claimPollRef = useRef<number | null>(null);
  const popupWatchRef = useRef<number | null>(null);
  const liveStateRef = useRef<PlaybackState | null>(null);
  liveStateRef.current = liveState;
  const likedCacheRef = useRef<BoundedPagingCache>(new BoundedPagingCache(LIST_PAGE_SIZE));
  const likedFetchInFlightRef = useRef<boolean>(false);
  const playlistCacheRef = useRef<BoundedPagingCache>(new BoundedPagingCache(LIST_PAGE_SIZE));
  const playlistFetchInFlightRef = useRef<boolean>(false);
  const activePlaylistIdRef = useRef<string | null>(null);
  const activeQueueSourceRef = useRef<ActiveQueueSource | null>(null);
  const volumeLockUntilRef = useRef<number>(0);
  const volumeDebounceRef = useRef<number | null>(null);
  const btPendingDeltaRef = useRef<number>(0);
  const btDeltaDebounceRef = useRef<number | null>(null);
  const aodModeRef = useRef<boolean>(aodMode);
  aodModeRef.current = aodMode;
  const lastEndSyncTrackIdRef = useRef<string>('');
  const trackEndSyncTimerRef = useRef<number | null>(null);

  // TTL freshness caches to prevent redundant Spotify & Bluetooth RFCOMM requests on tab switches
  const lastDevicesFetchAtRef = useRef<number>(0);
  const lastQueueFetchAtRef = useRef<number>(0);
  const lastLikedFetchAtRef = useRef<number>(0);
  const lastPlaylistsFetchAtRef = useRef<number>(0);

  // Explicitly release all bounded paging cache & queue references on hook unmount
  useEffect(() => {
    const likedCache = likedCacheRef.current;
    const playlistCache = playlistCacheRef.current;
    return () => {
      likedCache.clear();
      playlistCache.clear();
      if (activeQueueSourceRef.current) {
        activeQueueSourceRef.current.tracks.length = 0;
        activeQueueSourceRef.current = null;
      }
      if (trackEndSyncTimerRef.current !== null) {
        window.clearTimeout(trackEndSyncTimerRef.current);
        trackEndSyncTimerRef.current = null;
      }
      if (btDeltaDebounceRef.current !== null) {
        window.clearTimeout(btDeltaDebounceRef.current);
        btDeltaDebounceRef.current = null;
      }
      btArtworkCacheRef.current = { key: '', url: '' };
    };
  }, []);

  // App foreground / screen-on awareness (pauses polling & 1s ticker when watch screen is off)
  const isAppActiveRef = useRef<boolean>(
    typeof document === 'undefined' ? true : document.visibilityState === 'visible'
  );
  const lastBtTrackTitleRef = useRef<string>('');
  const liveTrackTitleRef = useRef<string>('');
  const btTrackSyncTimerRef = useRef<number | null>(null);
  const fetchLiveStateInFlightRef = useRef<boolean>(false);
  const progressPausedAtRef = useRef<number | null>(null);

  const stopPendingAuthWatchers = useCallback(() => {
    if (claimPollRef.current) {
      window.clearInterval(claimPollRef.current);
      claimPollRef.current = null;
    }
    if (popupWatchRef.current) {
      window.clearInterval(popupWatchRef.current);
      popupWatchRef.current = null;
    }
  }, []);

  const showFeedback = useCallback((message: string) => {
    setFeedback(message);
    if (feedbackTimerRef.current) {
      window.clearTimeout(feedbackTimerRef.current);
    }
    feedbackTimerRef.current = window.setTimeout(() => {
      setFeedback(null);
    }, 4000);
  }, []);

  const applyCustomClientId = useCallback(
    (rawId: string | null, source: 'watch' | 'companion' = 'watch'): boolean => {
      const trimmed = (rawId || '').trim();
      if (trimmed) {
        const cleaned = sanitizeSpotifyClientId(trimmed);
        if (!cleaned) {
          if (source === 'watch') {
            showFeedback('Invalid Spotify Client ID (16–64 chars)');
          }
          return false;
        }
        const changed = cleaned !== customClientIdRef.current;
        setCustomNativeClientId(cleaned);
        customClientIdRef.current = cleaned;
        setCustomClientIdState(cleaned);
        if (isNativeApp) {
          if (changed && nativeTokensRef.current) {
            saveNativeTokens(null);
            nativeTokensRef.current = null;
            setNativeTokens(null);
            setLiveState(null);
            setLiveDevices([]);
            setLiveQueue([]);
            setLiveLikedTracks([]);
            setLivePlaylists([]);
            setPlaylistTracks([]);
            setAuthStatus({
              configured: true,
              authenticated: false,
              displayName: null,
              redirectUri: NATIVE_REDIRECT_URI,
            });
            showFeedback(
              source === 'companion'
                ? 'Synced custom App ID — tap Connect Spotify'
                : 'Custom App ID saved — tap Connect Spotify'
            );
          } else {
            setAuthStatus((prev) => ({ ...prev, configured: true }));
            if (changed) {
              showFeedback(
                source === 'companion' ? 'Synced custom App ID from phone' : 'Custom Spotify App ID saved'
              );
            }
          }
        } else if (changed) {
          showFeedback('Custom Spotify App ID saved');
        }
        return true;
      }

      // Reset to built-in default Client ID
      const hadCustom = Boolean(customClientIdRef.current);
      setCustomNativeClientId(null);
      customClientIdRef.current = '';
      setCustomClientIdState('');
      if (isNativeApp) {
        if (hadCustom && nativeTokensRef.current) {
          saveNativeTokens(null);
          nativeTokensRef.current = null;
          setNativeTokens(null);
          setLiveState(null);
          setLiveDevices([]);
          setLiveQueue([]);
          setLiveLikedTracks([]);
          setLivePlaylists([]);
          setPlaylistTracks([]);
          setAuthStatus({
            configured: Boolean(getNativeClientId()),
            authenticated: false,
            displayName: null,
            redirectUri: NATIVE_REDIRECT_URI,
          });
          showFeedback('Reset to default App ID — tap Connect Spotify');
        } else {
          setAuthStatus((prev) => ({ ...prev, configured: Boolean(getNativeClientId()) }));
          if (hadCustom) {
            showFeedback('Switched to default Spotify App ID');
          }
        }
      } else if (hadCustom) {
        showFeedback('Switched to default Spotify App ID');
      }
      return true;
    },
    [isNativeApp, showFeedback]
  );

  const saveCustomClientId = useCallback(
    (rawId: string): boolean => applyCustomClientId(rawId, 'watch'),
    [applyCustomClientId]
  );

  const resetCustomClientId = useCallback(() => {
    applyCustomClientId(null, 'watch');
  }, [applyCustomClientId]);

  const authHeaders = useCallback(
    (tokenOverride?: string | null): HeadersInit => {
      const token = tokenOverride ?? sessionToken;
      return token
        ? {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          }
        : { 'Content-Type': 'application/json' };
    },
    [sessionToken]
  );

  // Web-only: pre-fetch a fresh Spotify OAuth URL so window.open runs synchronously
  const prepareAuthUrl = useCallback(
    async (modeOverride?: 'auto' | 'loopback'): Promise<PreparedAuth | null> => {
      if (isNativeApp) return null;
      const mode = modeOverride ?? (isInIframe ? 'loopback' : 'auto');
      try {
        const origin = encodeURIComponent(window.location.origin);
        const res = await fetch(`/api/auth/url?mode=${mode}&origin=${origin}`);
        if (!res.ok) return null;
        const data = (await res.json()) as { url?: string; state?: string };
        if (data.url && data.state && data.url.startsWith('https://accounts.spotify.com/authorize?')) {
          const next: PreparedAuth = {
            url: data.url,
            state: data.state,
            mode,
            fetchedAt: Date.now(),
          };
          setPreparedAuth(next);
          return next;
        }
        return null;
      } catch {
        return null;
      }
    },
    [isInIframe, isNativeApp]
  );

  const refreshAuthStatus = useCallback(
    async (tokenOverride?: string | null) => {
      if (isNativeApp) return;
      try {
        const origin = encodeURIComponent(window.location.origin);
        const res = await fetch(`/api/auth/status?origin=${origin}`, {
          headers: authHeaders(tokenOverride),
        });
        if (res.ok) {
          const data = (await res.json()) as AuthStatus;
          setAuthStatus({
            ...data,
            redirectUri: isInIframe ? LOOPBACK_REDIRECT_URI : data.redirectUri,
          });
          if (data.configured && !data.authenticated) {
            void prepareAuthUrl();
          }
        }
      } catch {
        // Keep fallback status
      }
    },
    [authHeaders, isInIframe, isNativeApp, prepareAuthUrl]
  );

  useEffect(() => {
    void refreshAuthStatus();
    return () => stopPendingAuthWatchers();
  }, [refreshAuthStatus, stopPendingAuthWatchers]);

  // Native Android APK: listen for pulse466://callback deep link return (warm & cold-start)
  const handledCallbackUrlRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isNativeApp) return;

    let active = true;

    const processCallbackUrl = async (url: string) => {
      if (!active || !url.startsWith(NATIVE_REDIRECT_URI)) return;
      if (handledCallbackUrlRef.current === url) return;
      handledCallbackUrlRef.current = url;
      setIsConnecting(true);
      showFeedback('Linking Spotify...');
      try {
        const tokens = await handleNativePkceCallbackUrl(url);
        if (tokens && active) {
          nativeTokensRef.current = tokens;
          setNativeTokens(tokens);
          setIsConnecting(false);
          setAuthStatus({
            configured: true,
            authenticated: true,
            displayName: tokens.displayName,
            redirectUri: NATIVE_REDIRECT_URI,
          });
          showFeedback('Connected to Spotify');
        }
      } catch (err) {
        if (active) {
          setIsConnecting(false);
          showFeedback(err instanceof Error ? err.message : 'Spotify sign-in failed');
        }
      }
    };

    const urlListenerPromise = CapacitorApp.addListener('appUrlOpen', (event) => {
      void processCallbackUrl(event.url);
    });

    // Recover callback if Android 8.0 killed and relaunched the WebView while Chrome was open
    void CapacitorApp.getLaunchUrl()
      .then((launch) => {
        if (launch?.url) {
          void processCallbackUrl(launch.url);
        }
      })
      .catch(() => {
        // Ignore if getLaunchUrl is unavailable
      });

    // Reset stuck "Opening Spotify..." if user backed out of browser without approving
    let resumeResetTimer: number | null = null;
    const stateListenerPromise = CapacitorApp.addListener('appStateChange', ({ isActive }) => {
      if (!isActive || !active) return;
      if (resumeResetTimer) window.clearTimeout(resumeResetTimer);
      resumeResetTimer = window.setTimeout(() => {
        if (active && !nativeTokensRef.current) {
          setIsConnecting(false);
        }
      }, 2200);
    });

    return () => {
      active = false;
      if (resumeResetTimer) window.clearTimeout(resumeResetTimer);
      void urlListenerPromise.then((handle) => handle.remove());
      void stateListenerPromise.then((handle) => handle.remove());
    };
  }, [isNativeApp, showFeedback]);

  const handleNativeAuthExpired = useCallback(() => {
    saveNativeTokens(null);
    nativeTokensRef.current = null;
    setNativeTokens(null);
    setLiveState(null);
    setAuthStatus((prev) => ({ ...prev, authenticated: false, displayName: null }));
    showFeedback('Spotify session expired. Tap to reconnect.');
  }, [showFeedback]);

  // Fetch live Spotify playback state (both Native PKCE and Web Server modes)
  const fetchLiveState = useCallback(
    async (tokenOverride?: string | null) => {
      if (fetchLiveStateInFlightRef.current) return;
      if (isNativeApp) {
        const tokens = nativeTokensRef.current;
        if (!tokens) return;
        fetchLiveStateInFlightRef.current = true;
        try {
          const result = await nativeFetchState(tokens);
          if (result.tokens !== tokens) {
            nativeTokensRef.current = result.tokens;
            setNativeTokens(result.tokens);
          }
          if (result.active && result.playback) {
            liveTrackTitleRef.current = result.playback.track.title || '';
            if (progressPausedAtRef.current !== null) {
              progressPausedAtRef.current = Date.now();
            }
            setLiveState((prev) => {
              const keepLocalVolume = prev && Date.now() < volumeLockUntilRef.current;
              return keepLocalVolume
                ? { ...result.playback!, volumePercent: prev.volumePercent }
                : result.playback!;
            });
            setNoActiveDevice(false);
          } else {
            setNoActiveDevice(true);
          }
        } catch (err) {
          if (err instanceof Error && err.message === 'AUTH_EXPIRED') {
            handleNativeAuthExpired();
          }
        } finally {
          fetchLiveStateInFlightRef.current = false;
        }
        return;
      }

      const token = tokenOverride ?? sessionToken;
      if (!token) return;

      try {
        const res = await fetch('/api/spotify/state', {
          headers: authHeaders(token),
        });
        if (res.status === 401) {
          setSessionToken(null);
          setLiveState(null);
          setAuthStatus((prev) => ({ ...prev, authenticated: false, displayName: null }));
          showFeedback('Spotify session expired. Reconnect to resume.');
          return;
        }
        if (!res.ok) return;
        const data = (await res.json()) as { active: boolean; playback: PlaybackState | null };
        if (data.active && data.playback) {
          if (progressPausedAtRef.current !== null) {
            progressPausedAtRef.current = Date.now();
          }
          setLiveState((prev) => {
            const keepLocalVolume = prev && Date.now() < volumeLockUntilRef.current;
            return keepLocalVolume
              ? { ...data.playback!, volumePercent: prev.volumePercent }
              : data.playback!;
          });
          setNoActiveDevice(false);
        } else {
          setNoActiveDevice(true);
        }
      } catch {
        // Silent retry on next poll
      }
    },
    [authHeaders, handleNativeAuthExpired, isNativeApp, sessionToken, showFeedback]
  );

  const completeAuthentication = useCallback(
    (nextToken: string, displayName: string) => {
      stopPendingAuthWatchers();
      setSessionToken(nextToken);
      setIsConnecting(false);
      setAwaitingCallbackPaste(false);
      setIsExchangingCode(false);
      setAuthStatus((prev) => ({
        ...prev,
        authenticated: true,
        displayName: displayName || 'Spotify User',
      }));
      showFeedback('Connected to Spotify');
      void fetchLiveState(nextToken);
    },
    [fetchLiveState, showFeedback, stopPendingAuthWatchers]
  );

  // Web-only: handle same-tab OAuth return
  useEffect(() => {
    if (isNativeApp) return;
    const hash = window.location.hash;
    if (!hash.startsWith('#auth_claim=')) return;
    const state = decodeURIComponent(hash.slice('#auth_claim='.length));
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
    if (!/^[a-f0-9]{48}$/.test(state)) return;

    void (async () => {
      try {
        const res = await fetch('/api/auth/claim', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ state }),
        });
        if (!res.ok) return;
        const data = (await res.json()) as {
          ready?: boolean;
          sessionToken?: string;
          displayName?: string;
        };
        if (data.ready && data.sessionToken) {
          completeAuthentication(data.sessionToken, data.displayName || 'Spotify User');
        }
      } catch {
        // Ignore transient claim error
      }
    })();
  }, [completeAuthentication, isNativeApp]);

  const refreshDevices = useCallback(
    async (force = false) => {
      if (!force && Date.now() - lastDevicesFetchAtRef.current < 30_000) return;
      if (isNativeApp) {
        const tokens = nativeTokensRef.current;
        if (!tokens) return;
        try {
          const res = await nativeFetchDevices(tokens);
          if (res.tokens !== tokens) {
            nativeTokensRef.current = res.tokens;
            setNativeTokens(res.tokens);
          }
          lastDevicesFetchAtRef.current = Date.now();
          setLiveDevices(res.devices);
        } catch {
          // Ignore transient error
        }
        return;
      }

      if (!sessionToken) return;
      try {
        const res = await fetch('/api/spotify/devices', { headers: authHeaders() });
        if (res.ok) {
          const data = (await res.json()) as { devices: PlaybackDevice[] };
          lastDevicesFetchAtRef.current = Date.now();
          setLiveDevices(data.devices || []);
        }
      } catch {
        // Ignore transient error
      }
    },
    [authHeaders, isNativeApp, sessionToken]
  );

  const fetchTrackBatchFromSource = useCallback(
    async (
      sourceType: 'liked' | 'playlist',
      offset: number,
      limit: number,
      playlistId?: string
    ): Promise<{ tracks: TrackItem[]; total: number; nextOffset: number | null } | null> => {
      const clampedLimit = Math.max(1, Math.min(MAX_QUEUE_SONGS, Math.round(limit)));
      if (isNativeApp) {
        const tokens = nativeTokensRef.current;
        if (!tokens) return null;
        const data =
          sourceType === 'liked'
            ? await nativeFetchLiked(tokens, offset, clampedLimit)
            : await nativeFetchPlaylistTracks(tokens, playlistId || '', offset, clampedLimit);
        if (data.tokens !== tokens) {
          nativeTokensRef.current = data.tokens;
          setNativeTokens(data.tokens);
        }
        return { tracks: data.tracks, total: data.total, nextOffset: data.nextOffset };
      }

      if (!sessionToken) return null;
      const endpoint =
        sourceType === 'liked'
          ? `/api/spotify/liked?limit=${clampedLimit}&offset=${offset}`
          : `/api/spotify/playlists/${encodeURIComponent(playlistId || '')}/tracks?limit=${clampedLimit}&offset=${offset}`;
      const res = await fetch(endpoint, { headers: authHeaders() });
      if (!res.ok) return null;
      const data = (await res.json()) as {
        tracks?: TrackItem[];
        total?: number;
        nextOffset?: number | null;
      };
      return {
        tracks: data.tracks || [],
        total: data.total ?? 0,
        nextOffset: data.nextOffset ?? null,
      };
    },
    [authHeaders, isNativeApp, sessionToken]
  );

  const expandQueueToMax = useCallback(
    async (spotifyQueue: TrackItem[]): Promise<TrackItem[]> => {
      const currentPlayback = liveStateRef.current;
      const currentTrack = currentPlayback?.track;
      const source = activeQueueSourceRef.current;

      // Respect Spotify's randomized order when Shuffle is enabled
      if (!source || currentPlayback?.shuffle || spotifyQueue.length >= MAX_QUEUE_SONGS) {
        return spotifyQueue.slice(0, MAX_QUEUE_SONGS);
      }

      let sourceUpcoming: TrackItem[] = [];
      let curIdx = -1;
      if (currentTrack) {
        curIdx = source.tracks.findIndex((t) => sameTrackRef(t, currentTrack));
      }

      if (curIdx >= 0) {
        sourceUpcoming = source.tracks.slice(curIdx + 1);
      } else if (spotifyQueue.length > 0) {
        const firstQueueIdx = source.tracks.findIndex((t) => sameTrackRef(t, spotifyQueue[0]));
        if (firstQueueIdx >= 0) {
          sourceUpcoming = source.tracks.slice(firstQueueIdx);
        } else {
          // User switched playback externally to a different album/playlist; stop augmenting
          activeQueueSourceRef.current = null;
          return spotifyQueue.slice(0, MAX_QUEUE_SONGS);
        }
      } else {
        return spotifyQueue.slice(0, MAX_QUEUE_SONGS);
      }

      // If our cached source tail now has fewer than 50 upcoming songs (e.g. user skipped ahead), fetch more from Spotify
      if (sourceUpcoming.length < MAX_QUEUE_SONGS) {
        const lastKnown = sourceUpcoming[sourceUpcoming.length - 1] ?? (curIdx >= 0 ? source.tracks[curIdx] : null);
        const nextFetchOffset =
          lastKnown && typeof lastKnown.listOffset === 'number' ? lastKnown.listOffset + 1 : null;
        if (nextFetchOffset !== null && nextFetchOffset < source.total) {
          const needed = MAX_QUEUE_SONGS - sourceUpcoming.length;
          try {
            const batch = await fetchTrackBatchFromSource(
              source.type,
              nextFetchOffset,
              needed,
              source.playlistId
            );
            if (batch && batch.tracks.length > 0) {
              const appended = mergeUpcomingTracks(
                sourceUpcoming,
                batch.tracks,
                currentTrack?.uri || '',
                MAX_QUEUE_SONGS
              );
              sourceUpcoming = appended;
              source.total = batch.total || source.total;
              source.tracks = currentTrack ? [currentTrack, ...appended] : appended;
            }
          } catch {
            // Keep available tracks if backfill fails
          }
        }
      }

      return mergeUpcomingTracks(
        spotifyQueue,
        sourceUpcoming,
        currentTrack?.uri || '',
        MAX_QUEUE_SONGS
      );
    },
    [fetchTrackBatchFromSource]
  );

  const refreshQueue = useCallback(
    async (force = false) => {
      if (!force && Date.now() - lastQueueFetchAtRef.current < 20_000) return;
      if (isNativeApp) {
        const tokens = nativeTokensRef.current;
        if (!tokens) return;
        setQueueLoading(true);
        try {
          const res = await nativeFetchQueue(tokens);
          if (res.tokens !== tokens) {
            nativeTokensRef.current = res.tokens;
            setNativeTokens(res.tokens);
          }
          const enriched = await expandQueueToMax(res.queue);
          lastQueueFetchAtRef.current = Date.now();
          setLiveQueue(enriched);
        } catch {
          // Ignore transient error
        } finally {
          setQueueLoading(false);
        }
        return;
      }

      if (!sessionToken) return;
      setQueueLoading(true);
      try {
        const res = await fetch('/api/spotify/queue', { headers: authHeaders() });
        if (res.ok) {
          const data = (await res.json()) as { queue: TrackItem[] };
          const enriched = await expandQueueToMax(data.queue || []);
          lastQueueFetchAtRef.current = Date.now();
          setLiveQueue(enriched);
        }
      } catch {
        // Ignore transient error
      } finally {
        setQueueLoading(false);
      }
    },
    [authHeaders, expandQueueToMax, isNativeApp, sessionToken]
  );

  const syncLikedSnapshot = useCallback((snapshot: PagingCacheSnapshot) => {
    setLiveLikedTracks(snapshot.tracks);
    setLiveLikedStartOffset(snapshot.startOffset);
    setLiveLikedTotal(snapshot.total);
    setLiveLikedNextOffset(snapshot.nextOffset);
    lastLikedFetchAtRef.current = snapshot.fetchedAt;
  }, []);

  const fetchLikedTracks = useCallback(
    async (mode: 'reset' | 'next' | 'prev' = 'reset', force = false) => {
      if (likedFetchInFlightRef.current) return;
      const cache = likedCacheRef.current;

      if (mode === 'reset') {
        if (!force && cache.hasData()) {
          // Preserve user's scrolled 2-page window when returning to Liked Songs
          if (cache.getStartOffset() > 0) return;
          if (Date.now() - lastLikedFetchAtRef.current < 90_000) return;
        }
      }

      // Fast-path: if the `next` slot is already cached (after stepping backward), promote it without a network call
      if (mode === 'next' && cache.hasCachedNextPage()) {
        const promoted = cache.stepForwardFromCache();
        if (promoted) {
          syncLikedSnapshot(promoted);
          return;
        }
      }

      let offset = 0;
      if (mode === 'next') {
        const nextOff = cache.getNextLoadOffset();
        if (nextOff === null) return;
        offset = nextOff;
      } else if (mode === 'prev') {
        const prevOff = cache.getPreviousLoadOffset();
        if (prevOff === null) return;
        offset = prevOff;
      }

      const applyLikedWindow = (
        fetchedTracks: TrackItem[],
        total: number,
        apiNextOffset: number | null
      ) => {
        const snapshot =
          mode === 'reset'
            ? cache.reset('liked', fetchedTracks, total, apiNextOffset)
            : mode === 'next'
              ? cache.commitNextPage(offset, fetchedTracks, total, apiNextOffset)
              : cache.commitPreviousPage(offset, fetchedTracks, total);
        syncLikedSnapshot(snapshot);
      };

      if (isNativeApp) {
        const tokens = nativeTokensRef.current;
        if (!tokens) return;
        likedFetchInFlightRef.current = true;
        if (mode === 'next') setLikedLoadingMore(true);
        else if (mode === 'prev') setLikedLoadingPrev(true);
        else setLikedLoading(true);
        try {
          const data = await nativeFetchLiked(tokens, offset, LIST_PAGE_SIZE);
          if (data.tokens !== tokens) {
            nativeTokensRef.current = data.tokens;
            setNativeTokens(data.tokens);
          }
          applyLikedWindow(data.tracks, data.total, data.nextOffset);
        } catch {
          showFeedback('Could not load Liked Songs');
        } finally {
          likedFetchInFlightRef.current = false;
          setLikedLoading(false);
          setLikedLoadingMore(false);
          setLikedLoadingPrev(false);
        }
        return;
      }

      if (!sessionToken) return;
      likedFetchInFlightRef.current = true;
      if (mode === 'next') setLikedLoadingMore(true);
      else if (mode === 'prev') setLikedLoadingPrev(true);
      else setLikedLoading(true);
      try {
        const res = await fetch(
          `/api/spotify/liked?limit=${LIST_PAGE_SIZE}&offset=${offset}`,
          { headers: authHeaders() }
        );
        if (!res.ok) {
          showFeedback('Could not load Liked Songs');
          return;
        }
        const data = (await res.json()) as {
          tracks: TrackItem[];
          total: number;
          nextOffset: number | null;
        };
        applyLikedWindow(data.tracks || [], data.total ?? 0, data.nextOffset ?? null);
      } catch {
        showFeedback('Network error loading Liked Songs');
      } finally {
        likedFetchInFlightRef.current = false;
        setLikedLoading(false);
        setLikedLoadingMore(false);
        setLikedLoadingPrev(false);
      }
    },
    [authHeaders, isNativeApp, sessionToken, showFeedback, syncLikedSnapshot]
  );

  const refreshPlaylists = useCallback(
    async (force = false) => {
      if (!force && Date.now() - lastPlaylistsFetchAtRef.current < 120_000) return;
      if (isNativeApp) {
        const tokens = nativeTokensRef.current;
        if (!tokens) return;
        setPlaylistsLoading(true);
        try {
          const data = await nativeFetchPlaylists(tokens);
          if (data.tokens !== tokens) {
            nativeTokensRef.current = data.tokens;
            setNativeTokens(data.tokens);
          }
          setPlaylistsNeedsReconnect(Boolean(data.needsReconnect));
          setLivePlaylists(data.playlists);
          lastPlaylistsFetchAtRef.current = Date.now();
        } catch (err) {
          if (err instanceof Error && err.message === 'AUTH_EXPIRED') {
            handleNativeAuthExpired();
          } else {
            showFeedback('Could not load playlists');
          }
        } finally {
          setPlaylistsLoading(false);
        }
        return;
      }

      if (!sessionToken) return;
      setPlaylistsLoading(true);
      try {
        const res = await fetch('/api/spotify/playlists', { headers: authHeaders() });
        if (res.status === 403) {
          setPlaylistsNeedsReconnect(true);
          setLivePlaylists([]);
          return;
        }
        if (!res.ok) {
          showFeedback('Could not load playlists');
          return;
        }
        const data = (await res.json()) as { playlists: PlaylistSummary[] };
        setPlaylistsNeedsReconnect(false);
        setLivePlaylists(data.playlists || []);
        lastPlaylistsFetchAtRef.current = Date.now();
      } catch {
        showFeedback('Network error loading playlists');
      } finally {
        setPlaylistsLoading(false);
      }
    },
    [authHeaders, handleNativeAuthExpired, isNativeApp, sessionToken, showFeedback]
  );

  const syncPlaylistSnapshot = useCallback((snapshot: PagingCacheSnapshot) => {
    setPlaylistTracks(snapshot.tracks);
    setPlaylistStartOffset(snapshot.startOffset);
    setPlaylistTotal(snapshot.total);
    setPlaylistNextOffset(snapshot.nextOffset);
  }, []);

  const fetchPlaylistTracks = useCallback(
    async (playlistId: string, mode: 'reset' | 'next' | 'prev' = 'reset', force = false) => {
      if (playlistFetchInFlightRef.current && activePlaylistIdRef.current === playlistId) return;
      activePlaylistIdRef.current = playlistId;
      const cache = playlistCacheRef.current;

      if (mode === 'reset') {
        if (
          !force &&
          cache.getScopeKey() === playlistId &&
          cache.hasData() &&
          (cache.getStartOffset() > 0 || Date.now() - cache.getFetchedAt() < 90_000)
        ) {
          syncPlaylistSnapshot(cache.getSnapshot());
          setPlaylistTracksLoading(false);
          return;
        }
        // Explicitly evict previous playlist's pages when switching playlists or forcing a refresh
        const isSwitchingPlaylist = cache.getScopeKey() !== playlistId;
        if (force || isSwitchingPlaylist) {
          cache.clear();
          if (isSwitchingPlaylist) {
            setPlaylistTracks([]);
            setPlaylistStartOffset(0);
            setPlaylistTotal(0);
            setPlaylistNextOffset(null);
          }
        }
      }

      // Fast-path: promote cached `next` page for the active playlist without a network call
      if (mode === 'next' && cache.getScopeKey() === playlistId && cache.hasCachedNextPage()) {
        const promoted = cache.stepForwardFromCache();
        if (promoted) {
          syncPlaylistSnapshot(promoted);
          return;
        }
      }

      let offset = 0;
      if (mode === 'next') {
        const nextOff = cache.getScopeKey() === playlistId ? cache.getNextLoadOffset() : null;
        if (nextOff === null) return;
        offset = nextOff;
      } else if (mode === 'prev') {
        const prevOff = cache.getScopeKey() === playlistId ? cache.getPreviousLoadOffset() : null;
        if (prevOff === null) return;
        offset = prevOff;
      }

      const applyPlaylistWindow = (
        fetchedTracks: TrackItem[],
        total: number,
        apiNextOffset: number | null
      ) => {
        const snapshot =
          mode === 'reset' || cache.getScopeKey() !== playlistId
            ? cache.reset(playlistId, fetchedTracks, total, apiNextOffset)
            : mode === 'next'
              ? cache.commitNextPage(offset, fetchedTracks, total, apiNextOffset)
              : cache.commitPreviousPage(offset, fetchedTracks, total);
        syncPlaylistSnapshot(snapshot);
      };

      if (isNativeApp) {
        const tokens = nativeTokensRef.current;
        if (!tokens) {
          const previewList = PREVIEW_PLAYLIST_TRACKS[playlistId] || PREVIEW_TRACKS;
          syncPlaylistSnapshot(cache.reset(playlistId, previewList, previewList.length, null));
          return;
        }
        playlistFetchInFlightRef.current = true;
        if (mode === 'next') setPlaylistTracksLoadingMore(true);
        else if (mode === 'prev') setPlaylistTracksLoadingPrev(true);
        else setPlaylistTracksLoading(true);
        try {
          const data = await nativeFetchPlaylistTracks(tokens, playlistId, offset, LIST_PAGE_SIZE);
          if (data.tokens !== tokens) {
            nativeTokensRef.current = data.tokens;
            setNativeTokens(data.tokens);
          }
          if (activePlaylistIdRef.current !== playlistId) return;
          applyPlaylistWindow(data.tracks, data.total, data.nextOffset);
        } catch (err) {
          if (err instanceof Error && err.message === 'AUTH_EXPIRED') {
            handleNativeAuthExpired();
          } else {
            showFeedback('Could not load playlist tracks');
          }
        } finally {
          playlistFetchInFlightRef.current = false;
          setPlaylistTracksLoading(false);
          setPlaylistTracksLoadingMore(false);
          setPlaylistTracksLoadingPrev(false);
        }
        return;
      }

      if (!sessionToken) {
        const previewList = PREVIEW_PLAYLIST_TRACKS[playlistId] || PREVIEW_TRACKS;
        syncPlaylistSnapshot(cache.reset(playlistId, previewList, previewList.length, null));
        return;
      }

      playlistFetchInFlightRef.current = true;
      if (mode === 'next') setPlaylistTracksLoadingMore(true);
      else if (mode === 'prev') setPlaylistTracksLoadingPrev(true);
      else setPlaylistTracksLoading(true);
      try {
        const res = await fetch(
          `/api/spotify/playlists/${encodeURIComponent(playlistId)}/tracks?limit=${LIST_PAGE_SIZE}&offset=${offset}`,
          { headers: authHeaders() }
        );
        if (!res.ok) {
          showFeedback('Could not load playlist tracks');
          return;
        }
        const data = (await res.json()) as {
          tracks: TrackItem[];
          total: number;
          nextOffset: number | null;
        };
        if (activePlaylistIdRef.current !== playlistId) return;
        applyPlaylistWindow(data.tracks || [], data.total ?? 0, data.nextOffset ?? null);
      } catch {
        showFeedback('Network error loading playlist');
      } finally {
        playlistFetchInFlightRef.current = false;
        setPlaylistTracksLoading(false);
        setPlaylistTracksLoadingMore(false);
        setPlaylistTracksLoadingPrev(false);
      }
    },
    [authHeaders, handleNativeAuthExpired, isNativeApp, sessionToken, showFeedback, syncPlaylistSnapshot]
  );

  const searchTracks = useCallback(
    async (query: string) => {
      const trimmed = query.trim();
      if (!trimmed) {
        setSearchResults([]);
        setSearchError(null);
        setSearchLoading(false);
        return;
      }

      setSearchError(null);

      if (isNativeApp) {
        const tokens = nativeTokensRef.current;
        if (!tokens) {
          const needle = trimmed.toLowerCase();
          setSearchResults(
            PREVIEW_TRACKS.filter(
              (t) =>
                t.title.toLowerCase().includes(needle) ||
                t.artist.toLowerCase().includes(needle) ||
                t.album.toLowerCase().includes(needle)
            )
          );
          return;
        }
        setSearchLoading(true);
        try {
          const res = await nativeSearchTracks(tokens, trimmed);
          if (res.tokens !== tokens) {
            nativeTokensRef.current = res.tokens;
            setNativeTokens(res.tokens);
          }
          setSearchResults(res.tracks);
        } catch (err) {
          if (err instanceof Error && err.message === 'AUTH_EXPIRED') {
            handleNativeAuthExpired();
          } else {
            const msg = err instanceof Error ? err.message : 'Spotify search failed';
            setSearchError(msg);
            showFeedback(msg);
          }
        } finally {
          setSearchLoading(false);
        }
        return;
      }

      if (!sessionToken) {
        const needle = trimmed.toLowerCase();
        setSearchResults(
          PREVIEW_TRACKS.filter(
            (t) =>
              t.title.toLowerCase().includes(needle) ||
              t.artist.toLowerCase().includes(needle) ||
              t.album.toLowerCase().includes(needle)
          )
        );
        return;
      }

      setSearchLoading(true);
      try {
        const res = await fetch(`/api/spotify/search?q=${encodeURIComponent(trimmed)}`, {
          headers: authHeaders(),
        });
        if (!res.ok) {
          const errData = (await res.json().catch(() => ({}))) as { error?: string };
          const msg = errData.error || 'Spotify search failed';
          setSearchError(msg);
          showFeedback(msg);
          return;
        }
        const data = (await res.json()) as { tracks: TrackItem[] };
        setSearchResults(data.tracks || []);
      } catch {
        setSearchError('Network error searching Spotify');
        showFeedback('Network error searching Spotify');
      } finally {
        setSearchLoading(false);
      }
    },
    [authHeaders, handleNativeAuthExpired, isNativeApp, sessionToken, showFeedback]
  );

  const clearSearch = useCallback(() => {
    setSearchResults([]);
    setSearchError(null);
    setSearchLoading(false);
  }, []);

  // Web-only: listen for OAuth popup postMessage
  useEffect(() => {
    if (isNativeApp) return;
    const handleMessage = (event: MessageEvent) => {
      const origin = event.origin;
      const isTrustedOrigin =
        origin === window.location.origin ||
        origin.endsWith('.run.app') ||
        origin.includes('localhost');
      if (!isTrustedOrigin) return;

      if (event.data?.type === 'OAUTH_AUTH_SUCCESS' && typeof event.data.sessionToken === 'string') {
        completeAuthentication(
          event.data.sessionToken,
          typeof event.data.displayName === 'string' ? event.data.displayName : 'Spotify User'
        );
      } else if (event.data?.type === 'OAUTH_AUTH_ERROR') {
        stopPendingAuthWatchers();
        setIsConnecting(false);
        showFeedback('Spotify sign-in was cancelled or failed.');
        void prepareAuthUrl();
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [completeAuthentication, isNativeApp, prepareAuthUrl, showFeedback, stopPendingAuthWatchers]);

  const isAuthenticated = isNativeApp ? Boolean(nativeTokens) : Boolean(sessionToken);
  const isBtConnected = btStatus.connected;

  // Pause polling & ticker when watch screen turns off or app goes to background; refresh on wake
  useEffect(() => {
    const onVisibility = () => {
      const visible = document.visibilityState === 'visible';
      const wasActive = isAppActiveRef.current;
      isAppActiveRef.current = visible;
      if (visible && !wasActive && isAuthenticated) {
        void fetchLiveState();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    let capHandle: Promise<{ remove: () => Promise<void> }> | null = null;
    if (isNativeApp) {
      capHandle = CapacitorApp.addListener('appStateChange', ({ isActive }) => {
        const wasActive = isAppActiveRef.current;
        isAppActiveRef.current = isActive;
        if (isActive && !wasActive && isAuthenticated) {
          void fetchLiveState();
        }
      });
    }

    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      if (capHandle) void capHandle.then((h) => h.remove());
    };
  }, [fetchLiveState, isAuthenticated, isNativeApp]);

  // Adaptive visibility & AOD-aware Spotify polling
  // Skip Spotify Web API polling completely in AOD Mode while Bluetooth Companion is connected (phone pushes live state!)
  useEffect(() => {
    if (!isAuthenticated) return;
    if (aodMode && isBtConnected) return;
    void fetchLiveState();

    const pollIntervalMs = aodMode ? 25_000 : isBtConnected ? 9000 : 4000;
    const interval = window.setInterval(() => {
      if (!isAppActiveRef.current) return;
      void fetchLiveState();
    }, pollIntervalMs);

    return () => window.clearInterval(interval);
  }, [aodMode, fetchLiveState, isAuthenticated, isBtConnected]);

  // Subscribe to native Android PulseBluetooth plugin status + live Android phone media/volume updates
  useEffect(() => {
    if (!isNativeApp || !isBluetoothPluginAvailable()) return;

    let active = true;
    void btGetStatus().then((status) => {
      if (!active) return;
      setBtStatus(status);
      prevBtConnectedRef.current = status.connected;
    });

    const statusHandle = btAddStatusListener((status) => {
      if (!active) return;
      const wasConnected = prevBtConnectedRef.current;
      prevBtConnectedRef.current = status.connected;
      setBtStatus(status);

      if (status.connected) {
        setVolumeError(null);
        if (!wasConnected) {
          showFeedback(`Bluetooth: ${status.deviceName || 'Phone'} connected`);
          // Only fetch current playback state immediately — lists load lazily on demand to keep BT snappy
          if (nativeTokensRef.current) {
            void fetchLiveState();
          }
        }
      } else if (wasConnected && !status.connected) {
        setBtState(null);
        showFeedback('Phone Bluetooth disconnected');
      }
    });

    const stateHandle = btAddStateListener((incoming) => {
      if (!active) return;
      if (incoming.customClientId && incoming.customClientId.trim()) {
        const synced = sanitizeSpotifyClientId(incoming.customClientId);
        if (synced && synced !== customClientIdRef.current) {
          applyCustomClientId(synced, 'companion');
        }
      }

      const trackKey = `${incoming.title || ''}|${incoming.artist || ''}`;
      if (incoming.artworkBase64) {
        btArtworkCacheRef.current = {
          key: trackKey,
          url: `data:image/jpeg;base64,${incoming.artworkBase64}`,
        };
      } else if (btArtworkCacheRef.current.key !== trackKey) {
        btArtworkCacheRef.current = { key: trackKey, url: '' };
      }

      // If phone changed track while in BT+Spotify hybrid mode, sync full Spotify state right away
      // (skip extra Spotify API call while in AOD Mode since BT already carries live track/artwork/state)
      const incomingTitle = (incoming.title || '').trim();
      if (
        incomingTitle &&
        incomingTitle !== lastBtTrackTitleRef.current &&
        nativeTokensRef.current &&
        incoming.hasInternet &&
        !aodModeRef.current
      ) {
        lastBtTrackTitleRef.current = incomingTitle;
        if (incomingTitle.toLowerCase() !== liveTrackTitleRef.current.toLowerCase()) {
          if (btTrackSyncTimerRef.current) {
            window.clearTimeout(btTrackSyncTimerRef.current);
          }
          btTrackSyncTimerRef.current = window.setTimeout(() => {
            btTrackSyncTimerRef.current = null;
            if (isAppActiveRef.current && !aodModeRef.current) {
              void fetchLiveState();
            }
          }, 450);
        }
      } else if (incomingTitle && incomingTitle !== lastBtTrackTitleRef.current) {
        lastBtTrackTitleRef.current = incomingTitle;
      }

      setVolumeError(null);
      if (progressPausedAtRef.current !== null) {
        progressPausedAtRef.current = Date.now();
      }
      setBtState((prev) => {
        const keepOptimisticVol = prev && Date.now() < volumeLockUntilRef.current;
        return {
          ...incoming,
          volumePercent: keepOptimisticVol ? prev.volumePercent : incoming.volumePercent,
        };
      });
    });

    const configHandle = btAddConfigListener((cfg) => {
      if (!active) return;
      const incomingId = (cfg.customClientId || '').trim();
      if (incomingId) {
        applyCustomClientId(incomingId, 'companion');
      } else if (cfg.explicit) {
        applyCustomClientId(null, 'companion');
      }
    });

    return () => {
      active = false;
      if (btTrackSyncTimerRef.current) {
        window.clearTimeout(btTrackSyncTimerRef.current);
        btTrackSyncTimerRef.current = null;
      }
      if (statusHandle) void statusHandle.then((h) => h.remove());
      if (stateHandle) void stateHandle.then((h) => h.remove());
      if (configHandle) void configHandle.then((h) => h.remove());
    };
  }, [applyCustomClientId, fetchLiveState, isNativeApp, showFeedback]);

  const refreshBtDevices = useCallback(async () => {
    if (!isNativeApp || !isBluetoothPluginAvailable()) return;
    setBtLoadingDevices(true);
    try {
      const [status, paired] = await Promise.all([btGetStatus(), btGetPairedDevices()]);
      setBtStatus({ ...status, enabled: paired.enabled });
      setBtPairedDevices(paired.devices);
    } catch (err) {
      showFeedback(err instanceof Error ? err.message : 'Could not read paired Bluetooth devices');
    } finally {
      setBtLoadingDevices(false);
    }
  }, [isNativeApp, showFeedback]);

  const connectBtDevice = useCallback(
    async (address?: string) => {
      if (!isNativeApp || !isBluetoothPluginAvailable()) {
        showFeedback('Bluetooth companion works in the Android Watch APK');
        return;
      }
      setBtStatus((prev) => ({ ...prev, connecting: true, lastError: null }));
      try {
        const status = await btConnect(address);
        setBtStatus(status);
        setVolumeError(null);
        showFeedback(`Connected to ${status.deviceName || 'Phone'}`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Open Spotty Companion on your phone first';
        setBtStatus((prev) => ({ ...prev, connecting: false, lastError: msg }));
        showFeedback(msg);
      }
    },
    [isNativeApp, showFeedback]
  );

  const disconnectBt = useCallback(async () => {
    if (!isNativeApp || !isBluetoothPluginAvailable()) return;
    try {
      const status = await btDisconnect();
      setBtStatus(status);
      setBtState(null);
      showFeedback('Bluetooth disconnected');
    } catch {
      // Ignore disconnect error
    }
  }, [isNativeApp, showFeedback]);

  // Refs for stable 1-second progress ticker (never tears down/recreates timer every second!)
  const isAuthenticatedRef = useRef(isAuthenticated);
  const isBtConnectedRef = useRef(isBtConnected);
  const hasLiveStateRef = useRef(Boolean(liveState));
  const isLivePlayingRef = useRef(Boolean(liveState?.isPlaying));
  const hasBtStateRef = useRef(Boolean(btState));
  const isBtPlayingRef = useRef(Boolean(btState?.isPlaying && btState?.durationMs));
  const likedPreviewIdsRef = useRef(likedPreviewIds);
  const previewTrackIndexRef = useRef(previewTrackIndex);

  useEffect(() => {
    isAuthenticatedRef.current = isAuthenticated;
    isBtConnectedRef.current = isBtConnected;
    hasLiveStateRef.current = Boolean(liveState);
    isLivePlayingRef.current = Boolean(liveState?.isPlaying);
    hasBtStateRef.current = Boolean(btState);
    isBtPlayingRef.current = Boolean(btState?.isPlaying && btState?.durationMs);
    likedPreviewIdsRef.current = likedPreviewIds;
    previewTrackIndexRef.current = previewTrackIndex;
  }, [btState, isAuthenticated, isBtConnected, likedPreviewIds, liveState, previewTrackIndex]);

  // Stable local progress ticker (1s on Player, 15s in AOD, 0Hz while browsing Lists/Search/Volume/Devices)
  useEffect(() => {
    if (pauseProgressTick) {
      progressPausedAtRef.current = Date.now();
      return;
    }

    // Catch up elapsed playback time immediately upon returning to Player or entering AOD
    if (progressPausedAtRef.current !== null) {
      const elapsedMs = Math.max(0, Date.now() - progressPausedAtRef.current);
      progressPausedAtRef.current = null;
      if (elapsedMs >= 500) {
        if (aodModeRef.current && isBtConnectedRef.current && hasBtStateRef.current) {
          if (isBtPlayingRef.current) {
            setBtState((prev) => {
              if (!prev || !prev.isPlaying || !prev.durationMs) return prev;
              return {
                ...prev,
                progressMs: Math.min(prev.durationMs, prev.progressMs + elapsedMs),
              };
            });
          }
        } else if (isAuthenticatedRef.current && hasLiveStateRef.current) {
          if (isLivePlayingRef.current) {
            setLiveState((prev) => {
              if (!prev || !prev.isPlaying) return prev;
              return {
                ...prev,
                progressMs: Math.min(prev.track.durationMs, prev.progressMs + elapsedMs),
              };
            });
          }
        } else if (isBtConnectedRef.current && hasBtStateRef.current) {
          if (isBtPlayingRef.current) {
            setBtState((prev) => {
              if (!prev || !prev.isPlaying || !prev.durationMs) return prev;
              return {
                ...prev,
                progressMs: Math.min(prev.durationMs, prev.progressMs + elapsedMs),
              };
            });
          }
        } else {
          setPreviewState((prev) => {
            if (!prev.isPlaying || !prev.track.durationMs) return prev;
            return {
              ...prev,
              progressMs: Math.min(prev.track.durationMs, prev.progressMs + elapsedMs),
            };
          });
        }
      }
    }

    const tickMs = aodMode ? 15_000 : 1000;
    const timer = window.setInterval(() => {
      if (!isAppActiveRef.current) return;

      if (aodModeRef.current && isBtConnectedRef.current && hasBtStateRef.current) {
        if (!isBtPlayingRef.current) return;
        setBtState((prev) => {
          if (!prev || !prev.isPlaying || !prev.durationMs) return prev;
          return {
            ...prev,
            progressMs: Math.min(prev.durationMs, prev.progressMs + tickMs),
          };
        });
        return;
      }

      if (isAuthenticatedRef.current && hasLiveStateRef.current) {
        if (!isLivePlayingRef.current) return;
        setLiveState((prev) => {
          if (!prev || !prev.isPlaying) return prev;
          const duration = prev.track.durationMs;
          const nextMs = Math.min(duration, prev.progressMs + tickMs);
          if (
            duration > 0 &&
            nextMs >= duration &&
            prev.track.id &&
            lastEndSyncTrackIdRef.current !== prev.track.id &&
            !(aodModeRef.current && isBtConnectedRef.current)
          ) {
            lastEndSyncTrackIdRef.current = prev.track.id;
            if (trackEndSyncTimerRef.current !== null) {
              window.clearTimeout(trackEndSyncTimerRef.current);
            }
            trackEndSyncTimerRef.current = window.setTimeout(() => {
              trackEndSyncTimerRef.current = null;
              if (isAppActiveRef.current) {
                void fetchLiveState();
              }
            }, 700);
          }
          return {
            ...prev,
            progressMs: nextMs,
          };
        });
        return;
      }

      if (isBtConnectedRef.current && hasBtStateRef.current) {
        if (!isBtPlayingRef.current) return;
        setBtState((prev) => {
          if (!prev || !prev.isPlaying || !prev.durationMs) return prev;
          return {
            ...prev,
            progressMs: Math.min(prev.durationMs, prev.progressMs + tickMs),
          };
        });
        return;
      }

      setPreviewState((prev) => {
        if (!prev.isPlaying) return prev;
        const nextMs = prev.progressMs + tickMs;
        if (nextMs >= prev.track.durationMs) {
          if (prev.repeat === 'track') {
            return { ...prev, progressMs: 0 };
          }
          const nextIdx = prev.shuffle
            ? Math.floor(Math.random() * PREVIEW_TRACKS.length)
            : (previewTrackIndexRef.current + 1) % PREVIEW_TRACKS.length;
          setPreviewTrackIndex(nextIdx);
          const nextTrack = PREVIEW_TRACKS[nextIdx];
          return {
            ...prev,
            track: nextTrack,
            progressMs: 0,
            isLiked: Boolean(likedPreviewIdsRef.current[nextTrack.id]),
          };
        }
        return { ...prev, progressMs: nextMs };
      });
    }, tickMs);

    return () => window.clearInterval(timer);
  }, [aodMode, fetchLiveState, pauseProgressTick]);

  const isLiveMode = isAuthenticated && authStatus.authenticated;

  const activeLiveDevice =
    liveState?.device ||
    liveDevices.find((d) => d.isActive) ||
    liveDevices.find((d) => d.type.toLowerCase() === 'smartphone') ||
    liveDevices[0] ||
    null;

  // Route volume over Bluetooth whenever paired to Phone Companion and controlling a phone or blocked device
  const useBluetoothForVolume =
    isBtConnected &&
    (!isLiveMode ||
      !activeLiveDevice ||
      activeLiveDevice.type.toLowerCase() === 'smartphone' ||
      activeLiveDevice.supportsVolume === false);

  const btFallbackPlayback: PlaybackState | null = isBtConnected
    ? {
        isPlaying: btState?.isPlaying ?? false,
        progressMs: btState?.progressMs ?? 0,
        shuffle: false,
        repeat: 'off',
        volumePercent: btState?.volumePercent ?? previewState.volumePercent,
        isLiked: false,
        device: {
          id: 'bluetooth-phone',
          name: btState?.deviceName || btStatus.deviceName || 'Phone (Bluetooth)',
          type: 'Smartphone',
          isActive: true,
          volumePercent: btState?.volumePercent ?? previewState.volumePercent,
          supportsVolume: true,
        },
        track: {
          id: `bt-${btState?.title || 'ready'}`,
          uri: '',
          title:
            btState?.hasMediaSession && btState.title
              ? btState.title
              : `Connected to ${btState?.deviceName || btStatus.deviceName || 'Phone'}`,
          artist:
            btState?.hasMediaSession && btState.artist
              ? btState.artist
              : 'Play music on phone or tap Play',
          album: btState?.album || '',
          durationMs: btState?.durationMs || 0,
          artworkUrl: btArtworkCacheRef.current.url || '',
        },
      }
    : null;

  const btCachedArtForLive =
    isBtConnected &&
    liveState &&
    btArtworkCacheRef.current.url &&
    btState?.title &&
    btState.title.toLowerCase() === liveState.track.title.toLowerCase()
      ? btArtworkCacheRef.current.url
      : '';

  const watchIsOfflineNow = typeof navigator !== 'undefined' && navigator.onLine === false;

  // In AOD Mode while BT is connected, prefer instant BT Companion media metadata/playing state so track switches update with 0 Spotify polls
  const preferBtTrackInAod = Boolean(aodMode && isBtConnected && btState?.hasMediaSession && btState.title);

  const mergedLivePlayback: PlaybackState | null =
    isLiveMode && liveState
      ? {
          ...liveState,
          isPlaying: preferBtTrackInAod && btState ? btState.isPlaying : liveState.isPlaying,
          progressMs:
            preferBtTrackInAod && btState && btState.durationMs > 0
              ? btState.progressMs
              : liveState.progressMs,
          volumePercent:
            useBluetoothForVolume && btState ? btState.volumePercent : liveState.volumePercent,
          track: preferBtTrackInAod && btState
            ? {
                ...liveState.track,
                title: btState.title,
                artist: btState.artist || liveState.track.artist,
                album: btState.album || liveState.track.album,
                durationMs: btState.durationMs || liveState.track.durationMs,
                artworkUrl: btArtworkCacheRef.current.url || liveState.track.artworkUrl,
              }
            : btCachedArtForLive && (watchIsOfflineNow || !liveState.track.artworkUrl)
              ? { ...liveState.track, artworkUrl: btCachedArtForLive }
              : liveState.track,
          device:
            useBluetoothForVolume && btState
              ? liveState.device
                ? {
                    ...liveState.device,
                    volumePercent: btState.volumePercent,
                    supportsVolume: true,
                  }
                : {
                    id: 'bluetooth-phone',
                    name: btState.deviceName || btStatus.deviceName || 'Phone (Bluetooth)',
                    type: 'Smartphone',
                    isActive: true,
                    volumePercent: btState.volumePercent,
                    supportsVolume: true,
                  }
              : liveState.device,
        }
      : null;

  const playback: PlaybackState =
    mergedLivePlayback || btFallbackPlayback || previewState;

  const playbackRef = useRef<PlaybackState>(playback);
  playbackRef.current = playback;
  const liveDevicesRef = useRef<PlaybackDevice[]>(liveDevices);
  liveDevicesRef.current = liveDevices;
  const previewStateRef = useRef<PlaybackState>(previewState);
  previewStateRef.current = previewState;

  const connectionMode: ConnectionMode =
    isBtConnected && isLiveMode
      ? 'hybrid'
      : isBtConnected
        ? 'bluetooth'
        : isLiveMode
          ? 'spotify'
          : 'preview';

  const devices: PlaybackDevice[] = isLiveMode
    ? liveDevices
    : isBtConnected && btFallbackPlayback?.device
      ? [btFallbackPlayback.device]
      : previewDevices;
  const queue: TrackItem[] = isLiveMode
    ? liveQueue
    : isBtConnected
      ? []
      : PREVIEW_TRACKS;
  const previewLikedList = PREVIEW_TRACKS.filter((t) => Boolean(likedPreviewIds[t.id]));
  const likedTracks: TrackItem[] = isLiveMode ? liveLikedTracks : previewLikedList;
  const likedTotal = isLiveMode ? liveLikedTotal : previewLikedList.length;
  const likedHasMore = isLiveMode && liveLikedNextOffset !== null;
  const likedHasPrev = isLiveMode && liveLikedStartOffset > 0;
  const playlists: PlaylistSummary[] = isLiveMode ? livePlaylists : PREVIEW_PLAYLISTS;
  const playlistHasMore = isLiveMode && playlistNextOffset !== null;
  const playlistHasPrev = isLiveMode && playlistStartOffset > 0;

  const startClaimPolling = useCallback(
    (state: string, popup: Window | null) => {
      stopPendingAuthWatchers();
      const startedAt = Date.now();

      claimPollRef.current = window.setInterval(async () => {
        if (Date.now() - startedAt > 120_000) {
          stopPendingAuthWatchers();
          setIsConnecting(false);
          return;
        }
        try {
          const res = await fetch('/api/auth/claim', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ state }),
          });
          if (!res.ok) return;
          const data = (await res.json()) as {
            ready?: boolean;
            sessionToken?: string;
            displayName?: string;
          };
          if (data.ready && data.sessionToken) {
            completeAuthentication(data.sessionToken, data.displayName || 'Spotify User');
          }
        } catch {
          // Retry next tick
        }
      }, 1500);

      if (popup) {
        popupWatchRef.current = window.setInterval(() => {
          if (popup.closed) {
            if (popupWatchRef.current) {
              window.clearInterval(popupWatchRef.current);
              popupWatchRef.current = null;
            }
            window.setTimeout(() => {
              setIsConnecting((current) => {
                if (current) {
                  void prepareAuthUrl();
                }
                return false;
              });
            }, 2000);
          }
        }, 500);
      }
    },
    [completeAuthentication, prepareAuthUrl, stopPendingAuthWatchers]
  );

  const connectSpotify = useCallback(async () => {
    if (isNativeApp) {
      setIsConnecting(true);
      try {
        await startNativePkceLogin();
      } catch (err) {
        setIsConnecting(false);
        showFeedback(err instanceof Error ? err.message : 'Could not open Spotify sign-in');
      }
      return;
    }

    const mode: 'auto' | 'loopback' = isInIframe ? 'loopback' : 'auto';
    setIsConnecting(true);

    const isPreparedFresh =
      preparedAuth &&
      preparedAuth.mode === mode &&
      Date.now() - preparedAuth.fetchedAt < 8 * 60 * 1000;
    let activeAuth = isPreparedFresh ? preparedAuth : null;

    if (!activeAuth) {
      activeAuth = await prepareAuthUrl(mode);
    }

    if (!activeAuth) {
      setIsConnecting(false);
      showFeedback('Add SPOTIFY_CLIENT_ID & SPOTIFY_CLIENT_SECRET in Secrets.');
      return;
    }

    const popup = window.open(
      activeAuth.url,
      'spotify_oauth_popup',
      'width=520,height=680,menubar=no,toolbar=no,status=no'
    );

    if (!popup) {
      setIsConnecting(false);
      showFeedback('Allow popups to open Spotify sign-in.');
      return;
    }

    if (mode === 'loopback') {
      setIsConnecting(false);
      setAwaitingCallbackPaste(true);
      showFeedback('Click Agree in Spotify, then paste the popup URL below.');
    } else {
      startClaimPolling(activeAuth.state, popup);
    }

    setPreparedAuth(null);
  }, [isInIframe, isNativeApp, prepareAuthUrl, preparedAuth, showFeedback, startClaimPolling]);

  const completeManualExchange = useCallback(
    async (callbackUrl: string): Promise<boolean> => {
      const trimmed = callbackUrl.trim();
      if (!trimmed) {
        showFeedback('Paste the URL from the Spotify popup address bar.');
        return false;
      }
      setIsExchangingCode(true);
      try {
        const res = await fetch('/api/auth/exchange', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ callbackUrl: trimmed }),
        });
        const data = (await res.json()) as {
          sessionToken?: string;
          displayName?: string;
          error?: string;
        };
        if (!res.ok || !data.sessionToken) {
          setIsExchangingCode(false);
          showFeedback(data.error || 'Could not verify Spotify callback URL.');
          void prepareAuthUrl();
          return false;
        }
        completeAuthentication(data.sessionToken, data.displayName || 'Spotify User');
        return true;
      } catch {
        setIsExchangingCode(false);
        showFeedback('Network error completing Spotify sign-in.');
        return false;
      }
    },
    [completeAuthentication, prepareAuthUrl, showFeedback]
  );

  const disconnectSpotify = useCallback(async () => {
    stopPendingAuthWatchers();
    if (isNativeApp) {
      saveNativeTokens(null);
      nativeTokensRef.current = null;
      setNativeTokens(null);
    } else if (sessionToken) {
      await fetch('/api/auth/disconnect', {
        method: 'POST',
        headers: authHeaders(),
      }).catch(() => undefined);
    }
    setSessionToken(null);
    setLiveState(null);
    setLiveDevices([]);
    setLiveQueue([]);
    if (activeQueueSourceRef.current) {
      activeQueueSourceRef.current.tracks.length = 0;
      activeQueueSourceRef.current = null;
    }
    likedCacheRef.current.clear();
    setLiveLikedTracks([]);
    setLiveLikedStartOffset(0);
    setLiveLikedTotal(0);
    setLiveLikedNextOffset(null);
    setLivePlaylists([]);
    setPlaylistsNeedsReconnect(false);
    playlistCacheRef.current.clear();
    activePlaylistIdRef.current = null;
    setPlaylistTracks([]);
    setPlaylistStartOffset(0);
    setPlaylistTotal(0);
    setPlaylistNextOffset(null);
    lastDevicesFetchAtRef.current = 0;
    lastQueueFetchAtRef.current = 0;
    lastLikedFetchAtRef.current = 0;
    lastPlaylistsFetchAtRef.current = 0;
    clearBtImageCache();
    setSearchResults([]);
    setSearchError(null);
    setVolumeError(null);
    setNoActiveDevice(false);
    setAwaitingCallbackPaste(false);
    setAuthStatus((prev) => ({ ...prev, authenticated: false, displayName: null }));
    showFeedback('Disconnected from Spotify');
    if (!isNativeApp) {
      void prepareAuthUrl();
    }
  }, [authHeaders, isNativeApp, prepareAuthUrl, sessionToken, showFeedback, stopPendingAuthWatchers]);

  const sendWebCommand = useCallback(
    async (path: string, method: 'PUT' | 'POST', body?: Record<string, unknown>) => {
      if (!sessionToken) return false;
      try {
        const res = await fetch(path, {
          method,
          headers: authHeaders(),
          body: body ? JSON.stringify(body) : undefined,
        });
        if (!res.ok) {
          const err = (await res.json().catch(() => ({}))) as { error?: string };
          showFeedback(err.error || 'Spotify command failed');
          return false;
        }
        window.setTimeout(() => void fetchLiveState(), 350);
        return true;
      } catch {
        showFeedback('Network error reaching Spotify');
        return false;
      }
    },
    [authHeaders, fetchLiveState, sessionToken, showFeedback]
  );

  const sendNativeCommand = useCallback(
    async (endpoint: string, method: 'PUT' | 'POST' | 'DELETE', body?: Record<string, unknown>) => {
      const tokens = nativeTokensRef.current;
      if (!tokens) return false;
      try {
        const { response, tokens: nextTokens } = await nativeSpotifyRequest(tokens, endpoint, {
          method,
          body: body ? JSON.stringify(body) : undefined,
        });
        if (nextTokens !== tokens) {
          nativeTokensRef.current = nextTokens;
          setNativeTokens(nextTokens);
        }
        if (response.status === 401) {
          handleNativeAuthExpired();
          return false;
        }
        if (!response.ok && response.status !== 204) {
          showFeedback(
            response.status === 404
              ? 'Open Spotify on your phone first'
              : 'Spotify command failed'
          );
          return false;
        }
        window.setTimeout(() => void fetchLiveState(), 350);
        return true;
      } catch {
        showFeedback('Network error reaching Spotify');
        return false;
      }
    },
    [fetchLiveState, handleNativeAuthExpired, showFeedback]
  );

  const isCompletelyOfflineBt =
    isBtConnected &&
    ((typeof navigator !== 'undefined' && navigator.onLine === false && btState?.hasInternet === false) ||
      !isLiveMode ||
      !liveState);

  const isCompletelyOfflineBtRef = useRef<boolean>(isCompletelyOfflineBt);
  isCompletelyOfflineBtRef.current = isCompletelyOfflineBt;

  const togglePlay = useCallback(() => {
    if (isCompletelyOfflineBtRef.current) {
      setBtState((prev) => (prev ? { ...prev, isPlaying: !prev.isPlaying } : prev));
      setLiveState((prev) => (prev ? { ...prev, isPlaying: !prev.isPlaying } : prev));
      void btSendCommand({ type: 'toggle' });
      return;
    }
    if (isLiveMode) {
      const nextPlaying = !(liveStateRef.current?.isPlaying ?? false);
      setLiveState((prev) => (prev ? { ...prev, isPlaying: nextPlaying } : prev));
      if (isNativeApp) {
        if (nextPlaying) {
          const tokens = nativeTokensRef.current;
          if (tokens) {
            void nativePlayTracks(tokens)
              .then((res) => {
                if (res.tokens !== tokens) {
                  nativeTokensRef.current = res.tokens;
                  setNativeTokens(res.tokens);
                }
                window.setTimeout(() => void fetchLiveState(), 350);
              })
              .catch((err) => {
                if (isBtConnectedRef.current) {
                  void btSendCommand({ type: 'play' });
                } else {
                  showFeedback(err instanceof Error ? err.message : 'Open Spotify on your phone');
                }
              });
          }
        } else {
          void sendNativeCommand('/me/player/pause', 'PUT').then((ok) => {
            if (!ok && isBtConnectedRef.current) {
              void btSendCommand({ type: 'pause' });
            }
          });
        }
      } else {
        void sendWebCommand(nextPlaying ? '/api/spotify/play' : '/api/spotify/pause', 'PUT');
      }
      return;
    }
    setPreviewState((prev) => ({ ...prev, isPlaying: !prev.isPlaying }));
  }, [
    fetchLiveState,
    isLiveMode,
    isNativeApp,
    sendNativeCommand,
    sendWebCommand,
    showFeedback,
  ]);

  const nextTrack = useCallback(() => {
    if (isCompletelyOfflineBtRef.current) {
      void btSendCommand({ type: 'next' });
      return;
    }
    if (isLiveMode) {
      if (isNativeApp) {
        void sendNativeCommand('/me/player/next', 'POST').then((ok) => {
          if (!ok && isBtConnectedRef.current) {
            void btSendCommand({ type: 'next' });
          }
        });
      } else {
        void sendWebCommand('/api/spotify/next', 'POST');
      }
      return;
    }
    const curPreview = previewStateRef.current;
    const curIdx = previewTrackIndexRef.current;
    const nextIdx = curPreview.shuffle
      ? (curIdx + 1 + Math.floor(Math.random() * (PREVIEW_TRACKS.length - 1))) %
        PREVIEW_TRACKS.length
      : (curIdx + 1) % PREVIEW_TRACKS.length;
    setPreviewTrackIndex(nextIdx);
    const next = PREVIEW_TRACKS[nextIdx];
    setPreviewState((prev) => ({
      ...prev,
      track: next,
      progressMs: 0,
      isPlaying: true,
      isLiked: Boolean(likedPreviewIdsRef.current[next.id]),
    }));
  }, [
    isLiveMode,
    isNativeApp,
    sendNativeCommand,
    sendWebCommand,
  ]);

  const previousTrack = useCallback(() => {
    if (isCompletelyOfflineBtRef.current) {
      void btSendCommand({ type: 'previous' });
      return;
    }
    if (isLiveMode) {
      if (isNativeApp) {
        void sendNativeCommand('/me/player/previous', 'POST').then((ok) => {
          if (!ok && isBtConnectedRef.current) {
            void btSendCommand({ type: 'previous' });
          }
        });
      } else {
        void sendWebCommand('/api/spotify/previous', 'POST');
      }
      return;
    }
    if (previewStateRef.current.progressMs > 3000) {
      setPreviewState((prev) => ({ ...prev, progressMs: 0 }));
      return;
    }
    const prevIdx = (previewTrackIndexRef.current - 1 + PREVIEW_TRACKS.length) % PREVIEW_TRACKS.length;
    setPreviewTrackIndex(prevIdx);
    const prevTrack = PREVIEW_TRACKS[prevIdx];
    setPreviewState((prev) => ({
      ...prev,
      track: prevTrack,
      progressMs: 0,
      isPlaying: true,
      isLiked: Boolean(likedPreviewIdsRef.current[prevTrack.id]),
    }));
  }, [
    isLiveMode,
    isNativeApp,
    sendNativeCommand,
    sendWebCommand,
  ]);

  const seekTo = useCallback(
    (positionMs: number) => {
      const clamped = Math.max(0, Math.min(playbackRef.current.track.durationMs, Math.round(positionMs)));
      if (progressPausedAtRef.current !== null) {
        progressPausedAtRef.current = Date.now();
      }
      if (isCompletelyOfflineBtRef.current) {
        setBtState((prev) => (prev ? { ...prev, progressMs: clamped } : prev));
        void btSendCommand({ type: 'seek', positionMs: clamped });
        return;
      }
      if (isLiveMode) {
        setLiveState((prev) => (prev ? { ...prev, progressMs: clamped } : prev));
        if (isNativeApp) {
          void sendNativeCommand(`/me/player/seek?position_ms=${clamped}`, 'PUT').then((ok) => {
            if (!ok && isBtConnectedRef.current) {
              void btSendCommand({ type: 'seek', positionMs: clamped });
            }
          });
        } else {
          void sendWebCommand('/api/spotify/seek', 'PUT', { positionMs: clamped });
        }
        return;
      }
      setPreviewState((prev) => ({ ...prev, progressMs: clamped }));
    },
    [
      isLiveMode,
      isNativeApp,
      sendNativeCommand,
      sendWebCommand,
    ]
  );

  const setVolume = useCallback(
    (volumePercent: number) => {
      const clamped = Math.max(0, Math.min(100, Math.round(volumePercent)));

      // Bluetooth Hybrid Volume: directly controls Android phone AudioManager (100% offline & never blocked!)
      if (useBluetoothForVolume) {
        volumeLockUntilRef.current = Date.now() + 1800;
        setVolumeError(null);
        setBtState((prev) => (prev ? { ...prev, volumePercent: clamped } : prev));
        setLiveState((prev) => (prev ? { ...prev, volumePercent: clamped } : prev));
        setPreviewState((prev) => ({ ...prev, volumePercent: clamped }));
        if (volumeDebounceRef.current) {
          window.clearTimeout(volumeDebounceRef.current);
        }
        volumeDebounceRef.current = window.setTimeout(() => {
          volumeDebounceRef.current = null;
          void btSendCommand({ type: 'set_volume', percent: clamped });
        }, 60);
        return;
      }

      if (isLiveMode) {
        volumeLockUntilRef.current = Date.now() + 2500;
        setVolumeError(null);
        setLiveState((prev) => (prev ? { ...prev, volumePercent: clamped } : prev));
        setPreviewState((prev) => ({ ...prev, volumePercent: clamped }));

        if (volumeDebounceRef.current) {
          window.clearTimeout(volumeDebounceRef.current);
        }

        const curLive = liveStateRef.current;
        const curDevices = liveDevicesRef.current;
        const preferredDevice =
          curLive?.device?.id && curLive.device.id !== 'active'
            ? curLive.device
            : curDevices.find((d) => d.isActive) ||
              curDevices.find((d) => d.supportsVolume !== false) ||
              curDevices[0];

        volumeDebounceRef.current = window.setTimeout(() => {
          volumeDebounceRef.current = null;
          if (isNativeApp) {
            const tokens = nativeTokensRef.current;
            if (!tokens) return;
            void nativeSetVolume(tokens, clamped, preferredDevice?.id)
              .then((res) => {
                if (res.tokens !== tokens) {
                  nativeTokensRef.current = res.tokens;
                  setNativeTokens(res.tokens);
                }
                setVolumeError(null);
              })
              .catch((err) => {
                if (err instanceof Error && err.message === 'AUTH_EXPIRED') {
                  handleNativeAuthExpired();
                  return;
                }
                // Automatic Bluetooth fallback if Spotify rejects remote volume on phone
                if (isBtConnectedRef.current) {
                  setVolumeError(null);
                  void btSendCommand({ type: 'set_volume', percent: clamped });
                  return;
                }
                const msg = err instanceof Error ? err.message : 'Volume control failed';
                setVolumeError(msg);
                showFeedback(msg);
              });
          } else {
            void fetch('/api/spotify/volume', {
              method: 'PUT',
              headers: authHeaders(),
              body: JSON.stringify({ volumePercent: clamped, deviceId: preferredDevice?.id }),
            })
              .then(async (res) => {
                if (!res.ok) {
                  const err = (await res.json().catch(() => ({}))) as { error?: string };
                  const msg = err.error || 'Volume control failed';
                  setVolumeError(msg);
                  showFeedback(msg);
                } else {
                  setVolumeError(null);
                }
              })
              .catch(() => {
                setVolumeError('Network error setting volume');
                showFeedback('Network error setting volume');
              });
          }
        }, 140);
        return;
      }
      setPreviewState((prev) => ({ ...prev, volumePercent: clamped }));
      setPreviewDevices((prev) =>
        prev.map((d) => (d.isActive ? { ...d, volumePercent: clamped } : d))
      );
    },
    [
      authHeaders,
      handleNativeAuthExpired,
      isLiveMode,
      isNativeApp,
      showFeedback,
      useBluetoothForVolume,
    ]
  );

  const adjustVolume = useCallback(
    (delta: number) => {
      if (delta === 0) return;
      // When controlling phone volume over Bluetooth, use adjust_volume so 10-15 step phones always move at least ±1 hardware step
      if (useBluetoothForVolume) {
        const clamped = Math.max(0, Math.min(100, Math.round(playbackRef.current.volumePercent + delta)));
        volumeLockUntilRef.current = Date.now() + 900;
        setVolumeError(null);
        setBtState((prev) => (prev ? { ...prev, volumePercent: clamped } : prev));
        setLiveState((prev) => (prev ? { ...prev, volumePercent: clamped } : prev));
        setPreviewState((prev) => ({ ...prev, volumePercent: clamped }));
        btPendingDeltaRef.current += delta;
        if (btDeltaDebounceRef.current !== null) {
          window.clearTimeout(btDeltaDebounceRef.current);
        }
        btDeltaDebounceRef.current = window.setTimeout(() => {
          btDeltaDebounceRef.current = null;
          const totalDelta = btPendingDeltaRef.current;
          btPendingDeltaRef.current = 0;
          if (totalDelta !== 0) {
            void btSendCommand({ type: 'adjust_volume', delta: totalDelta });
          }
        }, 55);
        return;
      }
      setVolume(playbackRef.current.volumePercent + delta);
    },
    [setVolume, useBluetoothForVolume]
  );

  const toggleLike = useCallback(() => {
    const nextLiked = !playbackRef.current.isLiked;
    const curLive = liveStateRef.current;
    if (isLiveMode && curLive) {
      setCachedTrackLiked(curLive.track.id, nextLiked);
      lastLikedFetchAtRef.current = 0;
      setLiveState((prev) => (prev ? { ...prev, isLiked: nextLiked } : prev));
      if (isNativeApp) {
        void sendNativeCommand(
          `/me/tracks?ids=${encodeURIComponent(curLive.track.id)}`,
          nextLiked ? 'PUT' : 'DELETE'
        );
      } else {
        void sendWebCommand('/api/spotify/like', 'PUT', {
          trackId: curLive.track.id,
          liked: nextLiked,
        });
      }
      return;
    }
    const previewTrackId = previewStateRef.current.track.id;
    setLikedPreviewIds((prev) => ({ ...prev, [previewTrackId]: nextLiked }));
    setPreviewState((prev) => ({ ...prev, isLiked: nextLiked }));
  }, [isLiveMode, isNativeApp, sendNativeCommand, sendWebCommand]);

  const toggleShuffle = useCallback(() => {
    const nextShuffle = !playbackRef.current.shuffle;
    if (isLiveMode) {
      setLiveState((prev) => (prev ? { ...prev, shuffle: nextShuffle } : prev));
      if (isNativeApp) {
        void sendNativeCommand(`/me/player/shuffle?state=${nextShuffle ? 'true' : 'false'}`, 'PUT');
      } else {
        void sendWebCommand('/api/spotify/shuffle', 'PUT', { state: nextShuffle });
      }
      return;
    }
    setPreviewState((prev) => ({ ...prev, shuffle: nextShuffle }));
  }, [isLiveMode, isNativeApp, sendNativeCommand, sendWebCommand]);

  const cycleRepeat = useCallback(() => {
    const order: RepeatMode[] = ['off', 'context', 'track'];
    const nextRepeat = order[(order.indexOf(playbackRef.current.repeat) + 1) % order.length];
    if (isLiveMode) {
      setLiveState((prev) => (prev ? { ...prev, repeat: nextRepeat } : prev));
      if (isNativeApp) {
        void sendNativeCommand(`/me/player/repeat?state=${encodeURIComponent(nextRepeat)}`, 'PUT');
      } else {
        void sendWebCommand('/api/spotify/repeat', 'PUT', { state: nextRepeat });
      }
      return;
    }
    setPreviewState((prev) => ({ ...prev, repeat: nextRepeat }));
  }, [isLiveMode, isNativeApp, sendNativeCommand, sendWebCommand]);

  const selectTrack = useCallback(
    async (
      track: TrackItem,
      upcomingTracks?: TrackItem[],
      contextUri?: string,
      source?: TrackPlaySource
    ) => {
      if (isLiveMode) {
        let effectiveContextUri = contextUri;
        let effectiveSource = source;

        const preferredDevice =
          liveDevices.find((d) => d.isActive) ||
          liveDevices.find((d) => d.type.toLowerCase() === 'smartphone') ||
          liveDevices[0];

        // If tapping a song inside the Queue tab while playing from Liked Songs or a Playlist, keep source continuity
        if (source?.type === 'queue' && activeQueueSourceRef.current) {
          const activeSrc = activeQueueSourceRef.current;
          if (
            activeSrc.type === 'playlist' &&
            activeSrc.playlistId &&
            activeSrc.playlistUri &&
            activeSrc.tracks.some((t) => sameTrackRef(t, track))
          ) {
            effectiveContextUri = activeSrc.playlistUri;
            effectiveSource = {
              type: 'playlist',
              playlistId: activeSrc.playlistId,
              playlistUri: activeSrc.playlistUri,
              absoluteOffset:
                typeof track.listOffset === 'number'
                  ? track.listOffset
                  : activeSrc.tracks.findIndex((t) => sameTrackRef(t, track)),
            };
          } else if (activeSrc.type === 'liked' && typeof track.listOffset === 'number') {
            effectiveSource = { type: 'liked', absoluteOffset: track.listOffset };
          }
        }

        // Optimistically update Now Playing immediately so the watch face switches without 1-2s lag
        liveTrackTitleRef.current = track.title || '';
        setNoActiveDevice(false);
        setLiveState((prev) =>
          prev
            ? {
                ...prev,
                track,
                progressMs: 0,
                isPlaying: true,
                isLiked: effectiveSource?.type === 'liked' ? true : prev.isLiked,
              }
            : {
                isPlaying: true,
                progressMs: 0,
                shuffle: false,
                repeat: 'off',
                volumePercent: preferredDevice?.volumePercent ?? 65,
                isLiked: effectiveSource?.type === 'liked',
                device: preferredDevice ?? null,
                track,
              }
        );

        let collectedUpcoming = mergeUpcomingTracks(
          upcomingTracks || [],
          [],
          track.uri,
          MAX_QUEUE_SONGS
        );

        // Cross-page auto-queue for Liked Songs: reuse cached source tail first, then top up to 50 with a bounded timeout
        if (effectiveSource?.type === 'liked') {
          const prevSource = activeQueueSourceRef.current;
          if (prevSource?.type === 'liked' && prevSource.tracks.length > 0 && collectedUpcoming.length < MAX_QUEUE_SONGS) {
            const cachedIdx = prevSource.tracks.findIndex((t) => sameTrackRef(t, track));
            if (cachedIdx >= 0 && cachedIdx + 1 < prevSource.tracks.length) {
              collectedUpcoming = mergeUpcomingTracks(
                collectedUpcoming,
                prevSource.tracks.slice(cachedIdx + 1),
                track.uri,
                MAX_QUEUE_SONGS
              );
            }
          }

          const totalLiked = likedCacheRef.current.getTotal();
          const lastKnown = collectedUpcoming[collectedUpcoming.length - 1];
          const nextFetchOffset =
            lastKnown && typeof lastKnown.listOffset === 'number'
              ? lastKnown.listOffset + 1
              : effectiveSource.absoluteOffset + 1 + collectedUpcoming.length;

          if (
            collectedUpcoming.length < MAX_QUEUE_SONGS &&
            (totalLiked === 0 || nextFetchOffset < totalLiked)
          ) {
            const needed = MAX_QUEUE_SONGS - collectedUpcoming.length;
            const initialUpcoming = collectedUpcoming;
            const batchPromise = fetchTrackBatchFromSource('liked', nextFetchOffset, needed).catch(
              () => null
            );

            // Wait up to 1.5s so normal links queue all 50 tracks into play(), while slow BT links never stall playback
            let timedOut = false;
            const batch = await Promise.race([
              batchPromise,
              new Promise<null>((resolve) => {
                window.setTimeout(() => {
                  timedOut = true;
                  resolve(null);
                }, 1500);
              }),
            ]);

            if (batch && batch.tracks.length > 0) {
              if (batch.total > 0) {
                likedCacheRef.current.setTotal(batch.total);
              }
              collectedUpcoming = mergeUpcomingTracks(
                collectedUpcoming,
                batch.tracks,
                track.uri,
                MAX_QUEUE_SONGS
              );
            } else if (timedOut) {
              // Keep the late batch result to populate the Queue tab once it arrives
              void batchPromise.then((lateBatch) => {
                if (!lateBatch || lateBatch.tracks.length === 0) return;
                if (lateBatch.total > 0) {
                  likedCacheRef.current.setTotal(lateBatch.total);
                }
                const fullUpcoming = mergeUpcomingTracks(
                  initialUpcoming,
                  lateBatch.tracks,
                  track.uri,
                  MAX_QUEUE_SONGS
                );
                if (
                  activeQueueSourceRef.current?.type === 'liked' &&
                  activeQueueSourceRef.current.tracks[0] &&
                  sameTrackRef(activeQueueSourceRef.current.tracks[0], track)
                ) {
                  activeQueueSourceRef.current.tracks.length = 0;
                  activeQueueSourceRef.current = {
                    type: 'liked',
                    total: lateBatch.total || likedCacheRef.current.getTotal(),
                    tracks: [track, ...fullUpcoming],
                  };
                  setLiveQueue(fullUpcoming);
                }
              });
            }
          }

          if (activeQueueSourceRef.current) {
            activeQueueSourceRef.current.tracks.length = 0;
          }
          activeQueueSourceRef.current = {
            type: 'liked',
            total: likedCacheRef.current.getTotal(),
            tracks: [track, ...collectedUpcoming],
          };
          setLiveQueue(collectedUpcoming);
          lastQueueFetchAtRef.current = 0;
        } else if (effectiveSource?.type === 'playlist') {
          // Immediately warm queue with loaded window tracks, then backfill up to 50 in background without delaying playback
          const playlistSourceTotal =
            playlistCacheRef.current.getScopeKey() === effectiveSource.playlistId
              ? playlistCacheRef.current.getTotal()
              : 0;
          if (activeQueueSourceRef.current) {
            activeQueueSourceRef.current.tracks.length = 0;
          }
          activeQueueSourceRef.current = {
            type: 'playlist',
            playlistId: effectiveSource.playlistId,
            playlistUri: effectiveSource.playlistUri,
            total: playlistSourceTotal,
            tracks: [track, ...collectedUpcoming],
          };
          setLiveQueue(collectedUpcoming);
          lastQueueFetchAtRef.current = 0;

          const lastKnown = collectedUpcoming[collectedUpcoming.length - 1];
          const nextFetchOffset =
            lastKnown && typeof lastKnown.listOffset === 'number'
              ? lastKnown.listOffset + 1
              : effectiveSource.absoluteOffset + 1 + collectedUpcoming.length;

          if (
            collectedUpcoming.length < MAX_QUEUE_SONGS &&
            (playlistSourceTotal === 0 || nextFetchOffset < playlistSourceTotal)
          ) {
            const needed = MAX_QUEUE_SONGS - collectedUpcoming.length;
            const targetPlaylistId = effectiveSource.playlistId;
            const targetPlaylistUri = effectiveSource.playlistUri;
            const initialUpcoming = collectedUpcoming;
            void fetchTrackBatchFromSource('playlist', nextFetchOffset, needed, targetPlaylistId)
              .then((batch) => {
                if (!batch || batch.tracks.length === 0) return;
                const fullUpcoming = mergeUpcomingTracks(
                  initialUpcoming,
                  batch.tracks,
                  track.uri,
                  MAX_QUEUE_SONGS
                );
                if (
                  activeQueueSourceRef.current?.type === 'playlist' &&
                  activeQueueSourceRef.current.playlistId === targetPlaylistId
                ) {
                  activeQueueSourceRef.current.tracks.length = 0;
                  activeQueueSourceRef.current = {
                    type: 'playlist',
                    playlistId: targetPlaylistId,
                    playlistUri: targetPlaylistUri,
                    total: batch.total || playlistSourceTotal,
                    tracks: [track, ...fullUpcoming],
                  };
                  setLiveQueue(fullUpcoming);
                }
              })
              .catch(() => undefined);
          }
        } else if (effectiveSource?.type === 'search') {
          if (activeQueueSourceRef.current) {
            activeQueueSourceRef.current.tracks.length = 0;
            activeQueueSourceRef.current = null;
          }
          lastQueueFetchAtRef.current = 0;
        } else if (collectedUpcoming.length > 0) {
          setLiveQueue(collectedUpcoming);
          lastQueueFetchAtRef.current = 0;
        }

        const uris = [track.uri, ...collectedUpcoming.slice(0, MAX_QUEUE_SONGS).map((t) => t.uri)];

        if (isNativeApp) {
          const tokens = nativeTokensRef.current;
          if (!tokens) return;
          try {
            const res = await nativePlayTracks(
              tokens,
              effectiveContextUri ? undefined : uris,
              preferredDevice?.id,
              effectiveContextUri,
              effectiveContextUri ? track.uri : undefined
            );
            if (res.tokens !== tokens) {
              nativeTokensRef.current = res.tokens;
              setNativeTokens(res.tokens);
            }
            const deviceLabel = res.targetDeviceName || preferredDevice?.name || 'Spotify';
            showFeedback(`Playing on ${deviceLabel}`);
            window.setTimeout(() => void fetchLiveState(), 350);
          } catch (err) {
            showFeedback(
              err instanceof Error ? err.message : 'Open Spotify on your phone to start playback'
            );
          }
          return;
        }

        try {
          const res = await fetch('/api/spotify/play', {
            method: 'PUT',
            headers: authHeaders(),
            body: JSON.stringify(
              effectiveContextUri
                ? { contextUri: effectiveContextUri, offsetUri: track.uri, deviceId: preferredDevice?.id }
                : { uris, deviceId: preferredDevice?.id }
            ),
          });
          const data = (await res.json().catch(() => ({}))) as {
            ok?: boolean;
            targetDeviceName?: string | null;
            error?: string;
          };
          if (!res.ok) {
            showFeedback(data.error || 'Open Spotify on your phone to start playback');
            return;
          }
          const deviceLabel = data.targetDeviceName || preferredDevice?.name || 'Spotify';
          showFeedback(`Playing on ${deviceLabel}`);
          window.setTimeout(() => void fetchLiveState(), 350);
        } catch {
          showFeedback('Network error reaching Spotify');
        }
        return;
      }

      const idx = PREVIEW_TRACKS.findIndex((t) => t.id === track.id);
      if (idx >= 0) {
        setPreviewTrackIndex(idx);
      }
      setPreviewState((prev) => ({
        ...prev,
        track,
        progressMs: 0,
        isPlaying: true,
        isLiked: Boolean(likedPreviewIds[track.id]),
      }));
    },
    [
      authHeaders,
      fetchLiveState,
      fetchTrackBatchFromSource,
      isLiveMode,
      isNativeApp,
      likedPreviewIds,
      liveDevices,
      showFeedback,
    ]
  );

  const transferDevice = useCallback(
    (deviceId: string) => {
      if (isLiveMode) {
        setLiveDevices((prev) => prev.map((d) => ({ ...d, isActive: d.id === deviceId })));
        if (isNativeApp) {
          void sendNativeCommand('/me/player', 'PUT', { device_ids: [deviceId], play: true });
        } else {
          void sendWebCommand('/api/spotify/transfer', 'PUT', { deviceId });
        }
        return;
      }
      const selected = previewDevices.find((d) => d.id === deviceId) || null;
      setPreviewDevices((prev) => prev.map((d) => ({ ...d, isActive: d.id === deviceId })));
      if (selected) {
        setPreviewState((prev) => ({
          ...prev,
          device: { ...selected, isActive: true },
          volumePercent: selected.volumePercent,
        }));
      }
    },
    [isLiveMode, isNativeApp, previewDevices, sendNativeCommand, sendWebCommand]
  );

  const refreshLikedTracks = useCallback(
    (force = false) => {
      void fetchLikedTracks('reset', force);
    },
    [fetchLikedTracks]
  );

  const loadMoreLikedTracks = useCallback(() => {
    void fetchLikedTracks('next');
  }, [fetchLikedTracks]);

  const loadPreviousLikedTracks = useCallback(() => {
    void fetchLikedTracks('prev');
  }, [fetchLikedTracks]);

  const openPlaylist = useCallback(
    (playlistId: string, force = false) => {
      void fetchPlaylistTracks(playlistId, 'reset', force);
    },
    [fetchPlaylistTracks]
  );

  const loadMorePlaylistTracks = useCallback(
    (playlistId: string) => {
      void fetchPlaylistTracks(playlistId, 'next');
    },
    [fetchPlaylistTracks]
  );

  const loadPreviousPlaylistTracks = useCallback(
    (playlistId: string) => {
      void fetchPlaylistTracks(playlistId, 'prev');
    },
    [fetchPlaylistTracks]
  );

  return {
    isNativeApp,
    isInIframe,
    authStatus,
    isLiveMode,
    isConnecting,
    awaitingCallbackPaste,
    isExchangingCode,
    noActiveDevice,
    feedback,
    playback,
    devices,
    queue,
    queueLoading,
    likedTracks,
    likedStartOffset: isLiveMode ? liveLikedStartOffset : 0,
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
    playlistStartOffset: isLiveMode ? playlistStartOffset : 0,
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
    customClientId,
    hasDefaultClientId,
    saveCustomClientId,
    resetCustomClientId,
    connectSpotify,
    completeManualExchange,
    disconnectSpotify,
    refreshBtDevices,
    connectBtDevice,
    disconnectBt,
    togglePlay,
    nextTrack,
    previousTrack,
    seekTo,
    setVolume,
    adjustVolume,
    toggleLike,
    toggleShuffle,
    cycleRepeat,
    selectTrack,
    transferDevice,
    refreshDevices,
    refreshQueue,
    refreshLikedTracks,
    loadMoreLikedTracks,
    loadPreviousLikedTracks,
    refreshPlaylists,
    openPlaylist,
    loadMorePlaylistTracks,
    loadPreviousPlaylistTracks,
    searchTracks,
    clearSearch,
  };
}
