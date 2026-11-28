import { useCallback, useEffect, useRef, useState } from 'react';
import { App as CapacitorApp } from '@capacitor/app';
import {
  PREVIEW_DEVICES,
  PREVIEW_PLAYLIST_TRACKS,
  PREVIEW_PLAYLISTS,
  PREVIEW_TRACKS,
} from '../data/previewTracks';
import {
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
  saveNativeTokens,
  setCachedTrackLiked,
  startNativePkceLogin,
  type NativePkceTokens,
} from '../lib/spotifyPkce';
import {
  btAddStateListener,
  btAddStatusListener,
  btConnect,
  btDisconnect,
  btGetPairedDevices,
  btGetStatus,
  btSendCommand,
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

export function useSpotifyController(options?: { aodMode?: boolean }) {
  const aodMode = Boolean(options?.aodMode);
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
  const [liveLikedTracks, setLiveLikedTracks] = useState<TrackItem[]>([]);
  const [liveLikedTotal, setLiveLikedTotal] = useState(0);
  const [liveLikedNextOffset, setLiveLikedNextOffset] = useState<number | null>(null);
  const [likedLoading, setLikedLoading] = useState(false);
  const [likedLoadingMore, setLikedLoadingMore] = useState(false);
  const [livePlaylists, setLivePlaylists] = useState<PlaylistSummary[]>([]);
  const [playlistsLoading, setPlaylistsLoading] = useState(false);
  const [playlistsNeedsReconnect, setPlaylistsNeedsReconnect] = useState(false);
  const [playlistTracks, setPlaylistTracks] = useState<TrackItem[]>([]);
  const [playlistTotal, setPlaylistTotal] = useState(0);
  const [playlistNextOffset, setPlaylistNextOffset] = useState<number | null>(null);
  const [playlistTracksLoading, setPlaylistTracksLoading] = useState(false);
  const [playlistTracksLoadingMore, setPlaylistTracksLoadingMore] = useState(false);
  const [searchResults, setSearchResults] = useState<TrackItem[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [volumeError, setVolumeError] = useState<string | null>(null);
  const [noActiveDevice, setNoActiveDevice] = useState(false);

  // Native Bluetooth Companion state (offline Galaxy S25 media + real AudioManager volume)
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
  const likedNextOffsetRef = useRef<number | null>(null);
  const playlistNextOffsetRef = useRef<number | null>(null);
  const activePlaylistIdRef = useRef<string | null>(null);
  const volumeLockUntilRef = useRef<number>(0);
  const volumeDebounceRef = useRef<number | null>(null);

  // TTL freshness caches to prevent redundant Spotify & Bluetooth RFCOMM requests on tab switches
  const lastDevicesFetchAtRef = useRef<number>(0);
  const lastQueueFetchAtRef = useRef<number>(0);
  const lastLikedFetchAtRef = useRef<number>(0);
  const lastPlaylistsFetchAtRef = useRef<number>(0);
  const playlistTracksCacheRef = useRef<
    Map<string, { tracks: TrackItem[]; total: number; nextOffset: number | null; fetchedAt: number }>
  >(new Map());

  // App foreground / screen-on awareness (pauses polling & 1s ticker when watch screen is off)
  const isAppActiveRef = useRef<boolean>(
    typeof document === 'undefined' ? true : document.visibilityState === 'visible'
  );
  const lastBtTrackTitleRef = useRef<string>('');
  const liveTrackTitleRef = useRef<string>('');
  const btTrackSyncTimerRef = useRef<number | null>(null);
  const fetchLiveStateInFlightRef = useRef<boolean>(false);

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

  const refreshQueue = useCallback(
    async (force = false) => {
      if (!force && Date.now() - lastQueueFetchAtRef.current < 20_000) return;
      if (isNativeApp) {
        const tokens = nativeTokensRef.current;
        if (!tokens) return;
        try {
          const res = await nativeFetchQueue(tokens);
          if (res.tokens !== tokens) {
            nativeTokensRef.current = res.tokens;
            setNativeTokens(res.tokens);
          }
          lastQueueFetchAtRef.current = Date.now();
          setLiveQueue(res.queue);
        } catch {
          // Ignore transient error
        }
        return;
      }

      if (!sessionToken) return;
      try {
        const res = await fetch('/api/spotify/queue', { headers: authHeaders() });
        if (res.ok) {
          const data = (await res.json()) as { queue: TrackItem[] };
          lastQueueFetchAtRef.current = Date.now();
          setLiveQueue(data.queue || []);
        }
      } catch {
        // Ignore transient error
      }
    },
    [authHeaders, isNativeApp, sessionToken]
  );

  const fetchLikedTracks = useCallback(
    async (append = false, force = false) => {
      if (!append && !force && Date.now() - lastLikedFetchAtRef.current < 90_000) return;
      const offset = append && likedNextOffsetRef.current !== null ? likedNextOffsetRef.current : 0;

      if (isNativeApp) {
        const tokens = nativeTokensRef.current;
        if (!tokens) return;
        if (append) setLikedLoadingMore(true);
        else setLikedLoading(true);
        try {
          const data = await nativeFetchLiked(tokens, offset);
          if (data.tokens !== tokens) {
            nativeTokensRef.current = data.tokens;
            setNativeTokens(data.tokens);
          }
          setLiveLikedTracks((prev) => {
            if (!append) return data.tracks;
            const seen = new Set(prev.map((t) => t.id));
            const merged = [...prev];
            for (const track of data.tracks) {
              if (!seen.has(track.id)) {
                seen.add(track.id);
                merged.push(track);
              }
            }
            return merged;
          });
          setLiveLikedTotal(data.total);
          likedNextOffsetRef.current = data.nextOffset;
          setLiveLikedNextOffset(data.nextOffset);
          lastLikedFetchAtRef.current = Date.now();
        } catch {
          showFeedback('Could not load Liked Songs');
        } finally {
          setLikedLoading(false);
          setLikedLoadingMore(false);
        }
        return;
      }

      if (!sessionToken) return;
      if (append) setLikedLoadingMore(true);
      else setLikedLoading(true);
      try {
        const res = await fetch(`/api/spotify/liked?limit=25&offset=${offset}`, {
          headers: authHeaders(),
        });
        if (!res.ok) {
          showFeedback('Could not load Liked Songs');
          return;
        }
        const data = (await res.json()) as {
          tracks: TrackItem[];
          total: number;
          nextOffset: number | null;
        };
        setLiveLikedTracks((prev) => {
          if (!append) return data.tracks || [];
          const seen = new Set(prev.map((t) => t.id));
          const merged = [...prev];
          for (const track of data.tracks || []) {
            if (!seen.has(track.id)) {
              seen.add(track.id);
              merged.push(track);
            }
          }
          return merged;
        });
        setLiveLikedTotal(data.total ?? 0);
        const nextOff = data.nextOffset ?? null;
        likedNextOffsetRef.current = nextOff;
        setLiveLikedNextOffset(nextOff);
        lastLikedFetchAtRef.current = Date.now();
      } catch {
        showFeedback('Network error loading Liked Songs');
      } finally {
        setLikedLoading(false);
        setLikedLoadingMore(false);
      }
    },
    [authHeaders, isNativeApp, sessionToken, showFeedback]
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

  const fetchPlaylistTracks = useCallback(
    async (playlistId: string, append = false) => {
      activePlaylistIdRef.current = playlistId;
      if (!append) {
        const cached = playlistTracksCacheRef.current.get(playlistId);
        if (cached && Date.now() - cached.fetchedAt < 90_000) {
          setPlaylistTracks(cached.tracks);
          setPlaylistTotal(cached.total);
          playlistNextOffsetRef.current = cached.nextOffset;
          setPlaylistNextOffset(cached.nextOffset);
          setPlaylistTracksLoading(false);
          return;
        }
      }
      const offset = append && playlistNextOffsetRef.current !== null ? playlistNextOffsetRef.current : 0;

      if (isNativeApp) {
        const tokens = nativeTokensRef.current;
        if (!tokens) {
          const previewList = PREVIEW_PLAYLIST_TRACKS[playlistId] || PREVIEW_TRACKS;
          setPlaylistTracks(previewList);
          setPlaylistTotal(previewList.length);
          playlistNextOffsetRef.current = null;
          setPlaylistNextOffset(null);
          return;
        }
        if (append) setPlaylistTracksLoadingMore(true);
        else setPlaylistTracksLoading(true);
        try {
          const data = await nativeFetchPlaylistTracks(tokens, playlistId, offset);
          if (data.tokens !== tokens) {
            nativeTokensRef.current = data.tokens;
            setNativeTokens(data.tokens);
          }
          if (activePlaylistIdRef.current !== playlistId) return;
          setPlaylistTracks((prev) => {
            const nextList = !append
              ? data.tracks
              : (() => {
                  const seen = new Set(prev.map((t) => t.id));
                  const merged = [...prev];
                  for (const track of data.tracks) {
                    if (!seen.has(track.id)) {
                      seen.add(track.id);
                      merged.push(track);
                    }
                  }
                  return merged;
                })();
            playlistTracksCacheRef.current.set(playlistId, {
              tracks: nextList,
              total: data.total,
              nextOffset: data.nextOffset,
              fetchedAt: Date.now(),
            });
            return nextList;
          });
          setPlaylistTotal(data.total);
          playlistNextOffsetRef.current = data.nextOffset;
          setPlaylistNextOffset(data.nextOffset);
        } catch (err) {
          if (err instanceof Error && err.message === 'AUTH_EXPIRED') {
            handleNativeAuthExpired();
          } else {
            showFeedback('Could not load playlist tracks');
          }
        } finally {
          setPlaylistTracksLoading(false);
          setPlaylistTracksLoadingMore(false);
        }
        return;
      }

      if (!sessionToken) {
        const previewList = PREVIEW_PLAYLIST_TRACKS[playlistId] || PREVIEW_TRACKS;
        setPlaylistTracks(previewList);
        setPlaylistTotal(previewList.length);
        playlistNextOffsetRef.current = null;
        setPlaylistNextOffset(null);
        return;
      }

      if (append) setPlaylistTracksLoadingMore(true);
      else setPlaylistTracksLoading(true);
      try {
        const res = await fetch(
          `/api/spotify/playlists/${encodeURIComponent(playlistId)}/tracks?limit=25&offset=${offset}`,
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
        const nextOff = data.nextOffset ?? null;
        setPlaylistTracks((prev) => {
          const nextList = !append
            ? data.tracks || []
            : (() => {
                const seen = new Set(prev.map((t) => t.id));
                const merged = [...prev];
                for (const track of data.tracks || []) {
                  if (!seen.has(track.id)) {
                    seen.add(track.id);
                    merged.push(track);
                  }
                }
                return merged;
              })();
          playlistTracksCacheRef.current.set(playlistId, {
            tracks: nextList,
            total: data.total ?? 0,
            nextOffset: nextOff,
            fetchedAt: Date.now(),
          });
          return nextList;
        });
        setPlaylistTotal(data.total ?? 0);
        playlistNextOffsetRef.current = nextOff;
        setPlaylistNextOffset(nextOff);
      } catch {
        showFeedback('Network error loading playlist');
      } finally {
        setPlaylistTracksLoading(false);
        setPlaylistTracksLoadingMore(false);
      }
    },
    [authHeaders, handleNativeAuthExpired, isNativeApp, sessionToken, showFeedback]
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

  // Adaptive visibility & AOD-aware Spotify polling (25s in AOD MODE, 9s in BT+Spotify hybrid, 4s over Wi-Fi)
  useEffect(() => {
    if (!isAuthenticated) return;
    void fetchLiveState();

    const pollIntervalMs = aodMode ? 25_000 : isBtConnected ? 9000 : 4000;
    const interval = window.setInterval(() => {
      if (!isAppActiveRef.current) return;
      void fetchLiveState();
    }, pollIntervalMs);

    return () => window.clearInterval(interval);
  }, [aodMode, fetchLiveState, isAuthenticated, isBtConnected]);

  // Subscribe to native Android PulseBluetooth plugin status + live Galaxy S25 media/volume updates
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
      const incomingTitle = (incoming.title || '').trim();
      if (
        incomingTitle &&
        incomingTitle !== lastBtTrackTitleRef.current &&
        nativeTokensRef.current &&
        incoming.hasInternet
      ) {
        lastBtTrackTitleRef.current = incomingTitle;
        if (incomingTitle.toLowerCase() !== liveTrackTitleRef.current.toLowerCase()) {
          if (btTrackSyncTimerRef.current) {
            window.clearTimeout(btTrackSyncTimerRef.current);
          }
          btTrackSyncTimerRef.current = window.setTimeout(() => {
            btTrackSyncTimerRef.current = null;
            if (isAppActiveRef.current) {
              void fetchLiveState();
            }
          }, 450);
        }
      }

      setVolumeError(null);
      setBtState((prev) => {
        const keepOptimisticVol = prev && Date.now() < volumeLockUntilRef.current;
        return {
          ...incoming,
          volumePercent: keepOptimisticVol ? prev.volumePercent : incoming.volumePercent,
        };
      });
    });

    return () => {
      active = false;
      if (btTrackSyncTimerRef.current) {
        window.clearTimeout(btTrackSyncTimerRef.current);
        btTrackSyncTimerRef.current = null;
      }
      if (statusHandle) void statusHandle.then((h) => h.remove());
      if (stateHandle) void stateHandle.then((h) => h.remove());
    };
  }, [fetchLiveState, isNativeApp, showFeedback]);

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

  // Stable local progress ticker (1s active, 5s low-power in AOD MODE; pauses when screen is off or paused)
  useEffect(() => {
    const tickMs = aodMode ? 5000 : 1000;
    const timer = window.setInterval(() => {
      if (!isAppActiveRef.current) return;

      if (isAuthenticatedRef.current && hasLiveStateRef.current) {
        if (!isLivePlayingRef.current) return;
        setLiveState((prev) => {
          if (!prev || !prev.isPlaying) return prev;
          return {
            ...prev,
            progressMs: Math.min(prev.track.durationMs, prev.progressMs + tickMs),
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
  }, [aodMode]);

  const isLiveMode = isAuthenticated && authStatus.authenticated;

  const activeLiveDevice =
    liveState?.device ||
    liveDevices.find((d) => d.isActive) ||
    liveDevices.find((d) => d.type.toLowerCase() === 'smartphone') ||
    liveDevices[0] ||
    null;

  // Route volume over Bluetooth whenever paired to Galaxy S25 Companion and controlling a phone or blocked device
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

  const mergedLivePlayback: PlaybackState | null =
    isLiveMode && liveState
      ? {
          ...liveState,
          volumePercent:
            useBluetoothForVolume && btState ? btState.volumePercent : liveState.volumePercent,
          track:
            btCachedArtForLive && (watchIsOfflineNow || !liveState.track.artworkUrl)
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
  const queue: TrackItem[] = isLiveMode && liveQueue.length > 0 ? liveQueue : PREVIEW_TRACKS;
  const previewLikedList = PREVIEW_TRACKS.filter((t) => Boolean(likedPreviewIds[t.id]));
  const likedTracks: TrackItem[] = isLiveMode ? liveLikedTracks : previewLikedList;
  const likedTotal = isLiveMode ? liveLikedTotal : previewLikedList.length;
  const likedHasMore = isLiveMode && liveLikedNextOffset !== null;
  const playlists: PlaylistSummary[] = isLiveMode ? livePlaylists : PREVIEW_PLAYLISTS;
  const playlistHasMore = isLiveMode && playlistNextOffset !== null;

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
    setLiveLikedTracks([]);
    setLiveLikedTotal(0);
    likedNextOffsetRef.current = null;
    setLiveLikedNextOffset(null);
    setLivePlaylists([]);
    setPlaylistsNeedsReconnect(false);
    setPlaylistTracks([]);
    setPlaylistTotal(0);
    playlistNextOffsetRef.current = null;
    setPlaylistNextOffset(null);
    lastDevicesFetchAtRef.current = 0;
    lastQueueFetchAtRef.current = 0;
    lastLikedFetchAtRef.current = 0;
    lastPlaylistsFetchAtRef.current = 0;
    playlistTracksCacheRef.current.clear();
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

  const togglePlay = useCallback(() => {
    if (isCompletelyOfflineBt) {
      setBtState((prev) => (prev ? { ...prev, isPlaying: !prev.isPlaying } : prev));
      setLiveState((prev) => (prev ? { ...prev, isPlaying: !prev.isPlaying } : prev));
      void btSendCommand({ type: 'toggle' });
      return;
    }
    if (isLiveMode) {
      const nextPlaying = !(liveState?.isPlaying ?? false);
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
                if (isBtConnected) {
                  void btSendCommand({ type: 'play' });
                } else {
                  showFeedback(err instanceof Error ? err.message : 'Open Spotify on your phone');
                }
              });
          }
        } else {
          void sendNativeCommand('/me/player/pause', 'PUT').then((ok) => {
            if (!ok && isBtConnected) {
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
    isBtConnected,
    isCompletelyOfflineBt,
    isLiveMode,
    isNativeApp,
    liveState?.isPlaying,
    sendNativeCommand,
    sendWebCommand,
    showFeedback,
  ]);

  const nextTrack = useCallback(() => {
    if (isCompletelyOfflineBt) {
      void btSendCommand({ type: 'next' });
      return;
    }
    if (isLiveMode) {
      if (isNativeApp) {
        void sendNativeCommand('/me/player/next', 'POST').then((ok) => {
          if (!ok && isBtConnected) {
            void btSendCommand({ type: 'next' });
          }
        });
      } else {
        void sendWebCommand('/api/spotify/next', 'POST');
      }
      return;
    }
    const nextIdx = previewState.shuffle
      ? (previewTrackIndex + 1 + Math.floor(Math.random() * (PREVIEW_TRACKS.length - 1))) %
        PREVIEW_TRACKS.length
      : (previewTrackIndex + 1) % PREVIEW_TRACKS.length;
    setPreviewTrackIndex(nextIdx);
    const next = PREVIEW_TRACKS[nextIdx];
    setPreviewState((prev) => ({
      ...prev,
      track: next,
      progressMs: 0,
      isPlaying: true,
      isLiked: Boolean(likedPreviewIds[next.id]),
    }));
  }, [
    isBtConnected,
    isCompletelyOfflineBt,
    isLiveMode,
    isNativeApp,
    likedPreviewIds,
    previewState.shuffle,
    previewTrackIndex,
    sendNativeCommand,
    sendWebCommand,
  ]);

  const previousTrack = useCallback(() => {
    if (isCompletelyOfflineBt) {
      void btSendCommand({ type: 'previous' });
      return;
    }
    if (isLiveMode) {
      if (isNativeApp) {
        void sendNativeCommand('/me/player/previous', 'POST').then((ok) => {
          if (!ok && isBtConnected) {
            void btSendCommand({ type: 'previous' });
          }
        });
      } else {
        void sendWebCommand('/api/spotify/previous', 'POST');
      }
      return;
    }
    if (previewState.progressMs > 3000) {
      setPreviewState((prev) => ({ ...prev, progressMs: 0 }));
      return;
    }
    const prevIdx = (previewTrackIndex - 1 + PREVIEW_TRACKS.length) % PREVIEW_TRACKS.length;
    setPreviewTrackIndex(prevIdx);
    const prevTrack = PREVIEW_TRACKS[prevIdx];
    setPreviewState((prev) => ({
      ...prev,
      track: prevTrack,
      progressMs: 0,
      isPlaying: true,
      isLiked: Boolean(likedPreviewIds[prevTrack.id]),
    }));
  }, [
    isBtConnected,
    isCompletelyOfflineBt,
    isLiveMode,
    isNativeApp,
    likedPreviewIds,
    previewState.progressMs,
    previewTrackIndex,
    sendNativeCommand,
    sendWebCommand,
  ]);

  const seekTo = useCallback(
    (positionMs: number) => {
      const clamped = Math.max(0, Math.min(playback.track.durationMs, Math.round(positionMs)));
      if (isCompletelyOfflineBt) {
        setBtState((prev) => (prev ? { ...prev, progressMs: clamped } : prev));
        void btSendCommand({ type: 'seek', positionMs: clamped });
        return;
      }
      if (isLiveMode) {
        setLiveState((prev) => (prev ? { ...prev, progressMs: clamped } : prev));
        if (isNativeApp) {
          void sendNativeCommand(`/me/player/seek?position_ms=${clamped}`, 'PUT').then((ok) => {
            if (!ok && isBtConnected) {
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
      isBtConnected,
      isCompletelyOfflineBt,
      isLiveMode,
      isNativeApp,
      playback.track.durationMs,
      sendNativeCommand,
      sendWebCommand,
    ]
  );

  const setVolume = useCallback(
    (volumePercent: number) => {
      const clamped = Math.max(0, Math.min(100, Math.round(volumePercent)));

      // Bluetooth Hybrid Volume: directly controls Galaxy S25 AudioManager (100% offline & never blocked!)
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

        const preferredDevice =
          liveState?.device?.id && liveState.device.id !== 'active'
            ? liveState.device
            : liveDevices.find((d) => d.isActive) ||
              liveDevices.find((d) => d.supportsVolume !== false) ||
              liveDevices[0];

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
                if (isBtConnected) {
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
      isBtConnected,
      isLiveMode,
      isNativeApp,
      liveDevices,
      liveState?.device,
      showFeedback,
      useBluetoothForVolume,
    ]
  );

  const adjustVolume = useCallback(
    (delta: number) => {
      setVolume(playback.volumePercent + delta);
    },
    [playback.volumePercent, setVolume]
  );

  const toggleLike = useCallback(() => {
    const nextLiked = !playback.isLiked;
    if (isLiveMode && liveState) {
      setCachedTrackLiked(liveState.track.id, nextLiked);
      lastLikedFetchAtRef.current = 0;
      setLiveState((prev) => (prev ? { ...prev, isLiked: nextLiked } : prev));
      if (isNativeApp) {
        void sendNativeCommand(
          `/me/tracks?ids=${encodeURIComponent(liveState.track.id)}`,
          nextLiked ? 'PUT' : 'DELETE'
        );
      } else {
        void sendWebCommand('/api/spotify/like', 'PUT', {
          trackId: liveState.track.id,
          liked: nextLiked,
        });
      }
      return;
    }
    setLikedPreviewIds((prev) => ({ ...prev, [previewState.track.id]: nextLiked }));
    setPreviewState((prev) => ({ ...prev, isLiked: nextLiked }));
  }, [isLiveMode, isNativeApp, liveState, playback.isLiked, previewState.track.id, sendNativeCommand, sendWebCommand]);

  const toggleShuffle = useCallback(() => {
    const nextShuffle = !playback.shuffle;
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
  }, [isLiveMode, isNativeApp, playback.shuffle, sendNativeCommand, sendWebCommand]);

  const cycleRepeat = useCallback(() => {
    const order: RepeatMode[] = ['off', 'context', 'track'];
    const nextRepeat = order[(order.indexOf(playback.repeat) + 1) % order.length];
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
  }, [isLiveMode, isNativeApp, playback.repeat, sendNativeCommand, sendWebCommand]);

  const selectTrack = useCallback(
    async (track: TrackItem, upcomingTracks?: TrackItem[], contextUri?: string) => {
      if (isLiveMode) {
        const uris = [track.uri];
        if (!contextUri && upcomingTracks && upcomingTracks.length > 0) {
          for (const next of upcomingTracks) {
            if (next.uri !== track.uri && uris.length < 25) {
              uris.push(next.uri);
            }
          }
        }

        const preferredDevice =
          liveDevices.find((d) => d.isActive) ||
          liveDevices.find((d) => d.type.toLowerCase() === 'smartphone') ||
          liveDevices[0];

        if (isNativeApp) {
          const tokens = nativeTokensRef.current;
          if (!tokens) return;
          try {
            const res = await nativePlayTracks(
              tokens,
              contextUri ? undefined : uris,
              preferredDevice?.id,
              contextUri,
              contextUri ? track.uri : undefined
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
              contextUri
                ? { contextUri, offsetUri: track.uri, deviceId: preferredDevice?.id }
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
    [authHeaders, fetchLiveState, isLiveMode, isNativeApp, likedPreviewIds, liveDevices, showFeedback]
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

  const refreshLikedTracks = useCallback(() => {
    void fetchLikedTracks(false);
  }, [fetchLikedTracks]);

  const loadMoreLikedTracks = useCallback(() => {
    void fetchLikedTracks(true);
  }, [fetchLikedTracks]);

  const openPlaylist = useCallback(
    (playlistId: string) => {
      void fetchPlaylistTracks(playlistId, false);
    },
    [fetchPlaylistTracks]
  );

  const loadMorePlaylistTracks = useCallback(
    (playlistId: string) => {
      void fetchPlaylistTracks(playlistId, true);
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
    refreshPlaylists,
    openPlaylist,
    loadMorePlaylistTracks,
    searchTracks,
    clearSearch,
  };
}
