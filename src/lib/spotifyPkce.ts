import { Capacitor } from '@capacitor/core';
import { Browser } from '@capacitor/browser';
import { btProxySpotifyFetch, canProxySpotifyOverBluetooth } from './pulseBluetooth';
import type {
  PlaybackDevice,
  PlaybackState,
  PlaylistSummary,
  RepeatMode,
  TrackItem,
} from '../types';

const SPOTIFY_FETCH_TIMEOUT_MS = 12_000;
const SPOTIFY_BT_FALLBACK_TIMEOUT_MS = 4_000;

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = SPOTIFY_FETCH_TIMEOUT_MS
): Promise<Response> {
  if (typeof AbortController === 'undefined') {
    return fetch(url, init);
  }
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    window.clearTimeout(timer);
  }
}

async function smartSpotifyFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const btReady = canProxySpotifyOverBluetooth();
  const watchOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
  if (watchOffline && btReady) {
    return btProxySpotifyFetch(url, init);
  }
  try {
    return await fetchWithTimeout(
      url,
      init,
      btReady ? SPOTIFY_BT_FALLBACK_TIMEOUT_MS : SPOTIFY_FETCH_TIMEOUT_MS
    );
  } catch (err) {
    if (canProxySpotifyOverBluetooth()) {
      return btProxySpotifyFetch(url, init);
    }
    throw err;
  }
}

const SPOTIFY_AUTH_URL = 'https://accounts.spotify.com/authorize';
const SPOTIFY_TOKEN_URL = 'https://accounts.spotify.com/api/token';
const SPOTIFY_API_BASE = 'https://api.spotify.com/v1';

export const NATIVE_REDIRECT_URI = 'pulse466://callback';

const SPOTIFY_SCOPES = [
  'user-read-playback-state',
  'user-modify-playback-state',
  'user-read-currently-playing',
  'user-library-read',
  'user-library-modify',
  'playlist-read-private',
  'playlist-read-collaborative',
  'user-read-private',
].join(' ');

const STORAGE_KEY_TOKENS = 'pulse466_native_pkce_v1';
const STORAGE_KEY_PENDING = 'pulse466_native_pkce_pending_v1';
const STORAGE_KEY_CUSTOM_CLIENT_ID = 'pulse466_custom_spotify_client_id_v1';

export interface NativePkceTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  displayName: string;
}

interface PendingPkce {
  verifier: string;
  state: string;
  createdAt: number;
}

export function isNativeAndroidApp(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export function sanitizeSpotifyClientId(raw: string): string {
  const cleaned = raw.trim().replace(/^["']|["']$/g, '').replace(/\s+/g, '');
  if (!cleaned) return '';
  // Spotify Client IDs are 32-char hex strings; allow 16–64 alphanumeric/hyphen chars for forward safety
  if (!/^[a-zA-Z0-9_-]{16,64}$/.test(cleaned)) {
    return '';
  }
  return cleaned;
}

export function getDefaultNativeClientId(): string {
  const id = (import.meta.env.VITE_SPOTIFY_CLIENT_ID as string | undefined) || '';
  return id.trim().replace(/^["']|["']$/g, '').trim();
}

export function getCustomNativeClientId(): string {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY_CUSTOM_CLIENT_ID) || '';
    return sanitizeSpotifyClientId(raw);
  } catch {
    return '';
  }
}

export function setCustomNativeClientId(rawId: string | null): string {
  const cleaned = rawId ? sanitizeSpotifyClientId(rawId) : '';
  try {
    if (cleaned) {
      window.localStorage.setItem(STORAGE_KEY_CUSTOM_CLIENT_ID, cleaned);
    } else {
      window.localStorage.removeItem(STORAGE_KEY_CUSTOM_CLIENT_ID);
    }
  } catch {
    // Ignore storage error
  }
  return cleaned;
}

export function getNativeClientId(): string {
  return getCustomNativeClientId() || getDefaultNativeClientId();
}

function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return bytes;
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// Pure-JS SHA-256 fallback in case an older Android 8.0 WebView lacks crypto.subtle
function sha256Fallback(ascii: string): Uint8Array {
  const rightRotate = (value: number, amount: number) =>
    (value >>> amount) | (value << (32 - amount));

  const maxWord = Math.pow(2, 32);
  const words: number[] = [];
  const asciiBitLength = ascii.length * 8;

  const hash: number[] = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ];
  const k: number[] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];

  const padded = ascii + '\x80';
  let full = padded;
  while ((full.length % 64) - 56) full += '\x00';

  for (let i = 0; i < full.length; i++) {
    const j = full.charCodeAt(i);
    words[i >> 2] |= j << (((3 - i) % 4) * 8);
  }
  words[words.length] = (asciiBitLength / maxWord) | 0;
  words[words.length] = asciiBitLength;

  for (let j = 0; j < words.length; ) {
    const w = words.slice(j, (j += 16));
    const oldHash = hash.slice(0);
    for (let i = 0; i < 64; i++) {
      const w15 = w[i - 15];
      const w2 = w[i - 2];
      const a = hash[0];
      const e = hash[4];
      const temp1 =
        hash[7] +
        (rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25)) +
        ((e & hash[5]) ^ (~e & hash[6])) +
        k[i] +
        (w[i] =
          i < 16
            ? w[i]
            : (w[i - 16] +
                (rightRotate(w15, 7) ^ rightRotate(w15, 18) ^ (w15 >>> 3)) +
                w[i - 7] +
                (rightRotate(w2, 17) ^ rightRotate(w2, 19) ^ (w2 >>> 10))) |
              0);
      const temp2 =
        (rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22)) +
        ((a & hash[1]) ^ (a & hash[2]) ^ (hash[1] & hash[2]));
      hash.unshift((temp1 + temp2) | 0);
      hash[4] = (hash[4] + temp1) | 0;
      hash.pop();
    }
    for (let i = 0; i < 8; i++) {
      hash[i] = (hash[i] + oldHash[i]) | 0;
    }
  }

  const out = new Uint8Array(32);
  for (let i = 0; i < 8; i++) {
    out[i * 4] = (hash[i] >>> 24) & 0xff;
    out[i * 4 + 1] = (hash[i] >>> 16) & 0xff;
    out[i * 4 + 2] = (hash[i] >>> 8) & 0xff;
    out[i * 4 + 3] = hash[i] & 0xff;
  }
  return out;
}

async function computeCodeChallenge(verifier: string): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    try {
      const data = new TextEncoder().encode(verifier);
      const digest = await crypto.subtle.digest('SHA-256', data);
      return base64UrlEncode(new Uint8Array(digest));
    } catch {
      // Fall back to pure JS SHA-256 on older Android 8.0 WebViews
    }
  }
  return base64UrlEncode(sha256Fallback(verifier));
}

export function loadNativeTokens(): NativePkceTokens | null {
  if (!isNativeAndroidApp()) return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY_TOKENS);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<NativePkceTokens>;
    if (!parsed.accessToken || !parsed.refreshToken) return null;
    return {
      accessToken: parsed.accessToken,
      refreshToken: parsed.refreshToken,
      expiresAt: Number(parsed.expiresAt || 0),
      displayName: parsed.displayName || 'Spotify User',
    };
  } catch {
    return null;
  }
}

let inFlightTokenRefresh: Promise<NativePkceTokens> | null = null;
let latestNativeTokens: NativePkceTokens | null = null;

export function saveNativeTokens(tokens: NativePkceTokens | null): void {
  latestNativeTokens = tokens;
  if (!isNativeAndroidApp()) return;
  try {
    if (!tokens) {
      window.localStorage.removeItem(STORAGE_KEY_TOKENS);
      window.localStorage.removeItem(STORAGE_KEY_PENDING);
    } else {
      window.localStorage.setItem(STORAGE_KEY_TOKENS, JSON.stringify(tokens));
    }
  } catch {
    // Ignore storage error
  }
}

export async function startNativePkceLogin(): Promise<void> {
  const clientId = getNativeClientId();
  if (!clientId) {
    throw new Error('Add your Spotify Client ID in Output & Modes or Spotty Companion first.');
  }

  const verifier = base64UrlEncode(randomBytes(48));
  const state = base64UrlEncode(randomBytes(24));
  const challenge = await computeCodeChallenge(verifier);

  const pending: PendingPkce = { verifier, state, createdAt: Date.now() };
  try {
    window.localStorage.setItem(STORAGE_KEY_PENDING, JSON.stringify(pending));
  } catch {
    // Ignore storage error
  }

  const pairs: Array<[string, string]> = [
    ['client_id', clientId],
    ['response_type', 'code'],
    ['redirect_uri', NATIVE_REDIRECT_URI],
    ['scope', SPOTIFY_SCOPES],
    ['state', state],
    ['code_challenge_method', 'S256'],
    ['code_challenge', challenge],
    ['show_dialog', 'true'],
  ];

  const query = pairs
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
  const authUrl = `${SPOTIFY_AUTH_URL}?${query}`;

  await Browser.open({ url: authUrl });
}

export async function handleNativePkceCallbackUrl(url: string): Promise<NativePkceTokens | null> {
  if (!url.startsWith(NATIVE_REDIRECT_URI)) return null;

  try {
    await Browser.close();
  } catch {
    // Browser may already be closed or Browser.close is unsupported on Android Custom Tabs
  }

  const queryIndex = url.indexOf('?');
  const hashIndex = url.indexOf('#');
  const rawQuery =
    queryIndex >= 0
      ? url.slice(queryIndex + 1, hashIndex > queryIndex ? hashIndex : undefined)
      : '';
  const searchParams = new URLSearchParams(rawQuery);

  const error = searchParams.get('error');
  if (error) {
    throw new Error(`Spotify sign-in cancelled (${error})`);
  }

  const code = (searchParams.get('code') || '').trim();
  const state = (searchParams.get('state') || '').trim();

  let pending: PendingPkce | null = null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY_PENDING);
    window.localStorage.removeItem(STORAGE_KEY_PENDING);
    if (raw) pending = JSON.parse(raw) as PendingPkce;
  } catch {
    pending = null;
  }

  if (!code || !state || !pending || pending.state !== state || Date.now() - pending.createdAt > 10 * 60 * 1000) {
    throw new Error('Sign-in state expired. Please tap Connect Spotify again.');
  }

  const clientId = getNativeClientId();
  const res = await smartSpotifyFetch(SPOTIFY_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      grant_type: 'authorization_code',
      code,
      redirect_uri: NATIVE_REDIRECT_URI,
      code_verifier: pending.verifier,
    }).toString(),
  });

  if (!res.ok) {
    let reason = `HTTP ${res.status}`;
    try {
      const errBody = (await res.json()) as { error_description?: string; error?: string };
      if (errBody.error_description || errBody.error) {
        reason = errBody.error_description || errBody.error || reason;
      }
    } catch {
      // Non-JSON error body
    }
    throw new Error(`Spotify sign-in failed (${reason})`);
  }

  const data = (await res.json()) as {
    access_token: string;
    refresh_token?: string;
    expires_in: number;
  };

  let displayName = 'Spotify User';
  try {
    const meRes = await smartSpotifyFetch(`${SPOTIFY_API_BASE}/me`, {
      headers: { Authorization: `Bearer ${data.access_token}` },
    });
    if (meRes.ok) {
      const me = (await meRes.json()) as { display_name?: string; id?: string };
      displayName = me.display_name || me.id || 'Spotify User';
    }
  } catch {
    // Non-fatal
  }

  const tokens: NativePkceTokens = {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || '',
    expiresAt: Date.now() + Math.max(60, data.expires_in - 60) * 1000,
    displayName,
  };
  saveNativeTokens(tokens);
  return tokens;
}

async function ensureFreshNativeTokens(
  tokens: NativePkceTokens,
  forceRefresh = false
): Promise<NativePkceTokens> {
  // Reuse already-rotated tokens if a concurrent request finished refreshing first
  if (
    !forceRefresh &&
    latestNativeTokens &&
    Date.now() < latestNativeTokens.expiresAt &&
    latestNativeTokens.accessToken
  ) {
    return latestNativeTokens;
  }

  if (!forceRefresh && Date.now() < tokens.expiresAt) {
    return tokens;
  }

  // Deduplicate concurrent token refreshes into a single in-flight promise (prevents PKCE token rotation races)
  if (inFlightTokenRefresh) {
    return inFlightTokenRefresh;
  }

  const refreshTask = (async (): Promise<NativePkceTokens> => {
    const activeRefreshToken = latestNativeTokens?.refreshToken || tokens.refreshToken;
    if (!activeRefreshToken) {
      saveNativeTokens(null);
      throw new Error('AUTH_EXPIRED');
    }

    const clientId = getNativeClientId();
    const res = await smartSpotifyFetch(SPOTIFY_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        grant_type: 'refresh_token',
        refresh_token: activeRefreshToken,
      }).toString(),
    });

    if (!res.ok) {
      // Only wipe tokens on definitive auth rejection (400/401); preserve session on transient 5xx/gateway blips
      if (res.status === 400 || res.status === 401) {
        saveNativeTokens(null);
        throw new Error('AUTH_EXPIRED');
      }
      throw new Error(`Spotify token refresh temporarily failed (HTTP ${res.status})`);
    }

    const data = (await res.json()) as {
      access_token: string;
      refresh_token?: string;
      expires_in: number;
    };

    const refreshed: NativePkceTokens = {
      ...(latestNativeTokens || tokens),
      accessToken: data.access_token,
      refreshToken: data.refresh_token || activeRefreshToken,
      expiresAt: Date.now() + Math.max(60, data.expires_in - 60) * 1000,
    };
    saveNativeTokens(refreshed);
    return refreshed;
  })().finally(() => {
    inFlightTokenRefresh = null;
  });

  inFlightTokenRefresh = refreshTask;
  return refreshTask;
}

export async function nativeSpotifyRequest(
  tokens: NativePkceTokens,
  endpointPath: string,
  options: RequestInit = {}
): Promise<{ response: Response; tokens: NativePkceTokens }> {
  let activeTokens = await ensureFreshNativeTokens(tokens);
  const execute = (tokenValue: string) => {
    const headers = new Headers(options.headers);
    headers.set('Authorization', `Bearer ${tokenValue}`);
    if (options.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    return smartSpotifyFetch(`${SPOTIFY_API_BASE}${endpointPath}`, {
      ...options,
      headers,
    });
  };

  let response = await execute(activeTokens.accessToken);

  // Auto-retry once with a forced refresh if Spotify returned 401 (e.g. watch clock drift or early revocation)
  if (response.status === 401) {
    activeTokens = await ensureFreshNativeTokens(activeTokens, true);
    response = await execute(activeTokens.accessToken);
  }

  return { response, tokens: activeTokens };
}

const LIKED_TRACK_CACHE = new Map<string, { liked: boolean; at: number }>();
const LIKED_CACHE_TTL_MS = 5 * 60 * 1000;

export function setCachedTrackLiked(trackId: string, liked: boolean): void {
  if (!trackId) return;
  if (LIKED_TRACK_CACHE.size >= 120) {
    const oldest = LIKED_TRACK_CACHE.keys().next().value;
    if (oldest) LIKED_TRACK_CACHE.delete(oldest);
  }
  LIKED_TRACK_CACHE.set(trackId, { liked, at: Date.now() });
}

export async function nativeFetchState(
  tokens: NativePkceTokens
): Promise<{ active: boolean; playback: PlaybackState | null; tokens: NativePkceTokens }> {
  const { response: playerRes, tokens: nextTokens } = await nativeSpotifyRequest(tokens, '/me/player');
  if (playerRes.status === 204) {
    return { active: false, playback: null, tokens: nextTokens };
  }
  if (playerRes.status === 401) {
    throw new Error('AUTH_EXPIRED');
  }
  if (!playerRes.ok) {
    return { active: false, playback: null, tokens: nextTokens };
  }

  const data = (await playerRes.json()) as {
    is_playing: boolean;
    progress_ms: number | null;
    shuffle_state: boolean;
    repeat_state: RepeatMode;
    device?: {
      id: string | null;
      name: string;
      type: string;
      volume_percent: number | null;
      is_active: boolean;
      supports_volume?: boolean;
    };
    item?: {
      id: string;
      uri: string;
      name: string;
      duration_ms: number;
      artists?: Array<{ name: string }>;
      album?: { name: string; images?: Array<{ url: string }> };
    } | null;
  };

  const item = data.item;
  let isLiked = false;
  if (item?.id) {
    const cached = LIKED_TRACK_CACHE.get(item.id);
    if (cached && Date.now() - cached.at < LIKED_CACHE_TTL_MS) {
      isLiked = cached.liked;
    }
  }

  return {
    active: Boolean(item),
    tokens: nextTokens,
    playback: item
      ? {
          isPlaying: Boolean(data.is_playing),
          progressMs: data.progress_ms ?? 0,
          shuffle: Boolean(data.shuffle_state),
          repeat: data.repeat_state || 'off',
          volumePercent: data.device?.volume_percent ?? 65,
          isLiked,
          device: data.device
            ? {
                id: data.device.id || 'active',
                name: data.device.name,
                type: data.device.type,
                isActive: Boolean(data.device.is_active),
                volumePercent: data.device.volume_percent ?? 65,
                supportsVolume: data.device.supports_volume !== false,
              }
            : null,
          track: {
            id: item.id,
            uri: item.uri,
            title: item.name,
            artist: item.artists?.map((a) => a.name).join(', ') || 'Unknown Artist',
            album: item.album?.name || '',
            durationMs: item.duration_ms || 0,
            artworkUrl: item.album?.images?.[0]?.url || '',
          },
        }
      : null,
  };
}

export async function nativeFetchDevices(
  tokens: NativePkceTokens
): Promise<{ devices: PlaybackDevice[]; tokens: NativePkceTokens }> {
  const { response, tokens: nextTokens } = await nativeSpotifyRequest(tokens, '/me/player/devices');
  if (!response.ok) return { devices: [], tokens: nextTokens };
  const data = (await response.json()) as {
    devices?: Array<{
      id: string | null;
      name: string;
      type: string;
      is_active: boolean;
      volume_percent: number | null;
      supports_volume?: boolean;
    }>;
  };
  return {
    tokens: nextTokens,
    devices: (data.devices || [])
      .filter((d) => Boolean(d.id))
      .map((d) => ({
        id: d.id!,
        name: d.name,
        type: d.type,
        isActive: Boolean(d.is_active),
        volumePercent: d.volume_percent ?? 65,
        supportsVolume: d.supports_volume !== false,
      })),
  };
}

export async function nativeFetchQueue(
  tokens: NativePkceTokens
): Promise<{ queue: TrackItem[]; tokens: NativePkceTokens }> {
  const { response, tokens: nextTokens } = await nativeSpotifyRequest(tokens, '/me/player/queue');
  if (!response.ok) return { queue: [], tokens: nextTokens };
  const data = (await response.json()) as {
    queue?: Array<{
      id: string;
      uri: string;
      name: string;
      duration_ms: number;
      artists?: Array<{ name: string }>;
      album?: { name: string; images?: Array<{ url: string }> };
    }>;
  };
  return {
    tokens: nextTokens,
    queue: (data.queue || []).slice(0, 50).map((item) => ({
      id: item.id,
      uri: item.uri,
      title: item.name,
      artist: item.artists?.map((a) => a.name).join(', ') || 'Unknown Artist',
      album: item.album?.name || '',
      durationMs: item.duration_ms || 0,
      artworkUrl:
        item.album?.images?.[item.album.images.length - 1]?.url ||
        item.album?.images?.[0]?.url ||
        '',
    })),
  };
}

export async function nativeFetchLiked(
  tokens: NativePkceTokens,
  offset: number,
  requestedLimit = 15
): Promise<{ tracks: TrackItem[]; total: number; nextOffset: number | null; tokens: NativePkceTokens }> {
  const limit = Math.max(1, Math.min(50, Math.round(requestedLimit)));
  const { response, tokens: nextTokens } = await nativeSpotifyRequest(
    tokens,
    `/me/tracks?limit=${limit}&offset=${offset}`
  );
  if (!response.ok) {
    throw new Error('Failed to load Liked Songs');
  }
  const data = (await response.json()) as {
    total?: number;
    next?: string | null;
    items?: Array<{
      track?: {
        id: string;
        uri: string;
        name: string;
        duration_ms: number;
        artists?: Array<{ name: string }>;
        album?: { name: string; images?: Array<{ url: string }> };
      } | null;
    }>;
  };
  const tracks: TrackItem[] = [];
  (data.items || []).forEach((entry, rawIdx) => {
    const item = entry?.track;
    if (!item || !item.id || !item.uri) return;
    tracks.push({
      id: item.id,
      uri: item.uri,
      title: item.name,
      artist: item.artists?.map((a) => a.name).join(', ') || 'Unknown Artist',
      album: item.album?.name || '',
      durationMs: item.duration_ms || 0,
      artworkUrl:
        item.album?.images?.[item.album.images.length - 1]?.url ||
        item.album?.images?.[0]?.url ||
        '',
      listOffset: offset + rawIdx,
    });
  });
  return {
    tokens: nextTokens,
    tracks,
    total: data.total ?? tracks.length,
    nextOffset: data.next ? offset + limit : null,
  };
}

export async function nativeSearchTracks(
  tokens: NativePkceTokens,
  query: string
): Promise<{ tracks: TrackItem[]; tokens: NativePkceTokens }> {
  // Spotify 2026 Web API caps /search limit at 10 in Development Mode
  const { response, tokens: nextTokens } = await nativeSpotifyRequest(
    tokens,
    `/search?q=${encodeURIComponent(query)}&type=track&limit=10`
  );
  if (response.status === 401) {
    throw new Error('AUTH_EXPIRED');
  }
  if (!response.ok) {
    let detail = `HTTP ${response.status}`;
    try {
      const errBody = (await response.json()) as { error?: { message?: string } };
      if (errBody.error?.message) detail = errBody.error.message;
    } catch {
      // Ignore parse error
    }
    throw new Error(`Spotify search failed (${detail})`);
  }
  const data = (await response.json()) as {
    tracks?: {
      items?: Array<{
        id: string;
        uri: string;
        name: string;
        duration_ms: number;
        artists?: Array<{ name: string }>;
        album?: { name: string; images?: Array<{ url: string }> };
      } | null>;
    };
  };
  return {
    tokens: nextTokens,
    tracks: (data.tracks?.items || [])
      .filter((item): item is NonNullable<typeof item> => Boolean(item && item.id && item.uri))
      .map((item) => ({
        id: item.id,
        uri: item.uri,
        title: item.name,
        artist: item.artists?.map((a) => a.name).join(', ') || 'Unknown Artist',
        album: item.album?.name || '',
        durationMs: item.duration_ms || 0,
        artworkUrl:
          item.album?.images?.[item.album.images.length - 1]?.url ||
          item.album?.images?.[0]?.url ||
          '',
      })),
  };
}

export async function nativeFetchPlaylists(
  tokens: NativePkceTokens
): Promise<{ playlists: PlaylistSummary[]; tokens: NativePkceTokens; needsReconnect?: boolean }> {
  const { response, tokens: nextTokens } = await nativeSpotifyRequest(tokens, '/me/playlists?limit=50');
  if (response.status === 401) {
    throw new Error('AUTH_EXPIRED');
  }
  if (response.status === 403) {
    return { playlists: [], tokens: nextTokens, needsReconnect: true };
  }
  if (!response.ok) {
    throw new Error('Could not load playlists');
  }
  const data = (await response.json()) as {
    items?: Array<{
      id: string;
      uri: string;
      name: string;
      images?: Array<{ url: string }>;
      tracks?: { total?: number };
      items?: { total?: number };
      owner?: { display_name?: string };
    } | null>;
  };
  return {
    tokens: nextTokens,
    playlists: (data.items || [])
      .filter((pl): pl is NonNullable<typeof pl> => Boolean(pl && pl.id && pl.uri))
      .map((pl) => ({
        id: pl.id,
        uri: pl.uri,
        name: pl.name || 'Untitled Playlist',
        trackCount: pl.items?.total ?? pl.tracks?.total ?? 0,
        artworkUrl: pl.images?.[pl.images.length - 1]?.url || pl.images?.[0]?.url || '',
        ownerName: pl.owner?.display_name || undefined,
      })),
  };
}

export async function nativeFetchPlaylistTracks(
  tokens: NativePkceTokens,
  playlistId: string,
  offset: number,
  requestedLimit = 15
): Promise<{ tracks: TrackItem[]; total: number; nextOffset: number | null; tokens: NativePkceTokens }> {
  const limit = Math.max(1, Math.min(50, Math.round(requestedLimit)));
  // Spotify 2026 Web API uses /playlists/{id}/items (fall back to /tracks if needed)
  let result = await nativeSpotifyRequest(
    tokens,
    `/playlists/${encodeURIComponent(playlistId)}/items?limit=${limit}&offset=${offset}`
  );
  if (result.response.status === 404) {
    result = await nativeSpotifyRequest(
      result.tokens,
      `/playlists/${encodeURIComponent(playlistId)}/tracks?limit=${limit}&offset=${offset}`
    );
  }
  const { response, tokens: nextTokens } = result;
  if (response.status === 401) {
    throw new Error('AUTH_EXPIRED');
  }
  if (!response.ok) {
    throw new Error('Could not load playlist tracks');
  }
  type RawTrack = {
    id: string;
    uri: string;
    name: string;
    type?: string;
    duration_ms: number;
    artists?: Array<{ name: string }>;
    album?: { name: string; images?: Array<{ url: string }> };
  };
  const data = (await response.json()) as {
    total?: number;
    next?: string | null;
    items?: Array<{ item?: RawTrack | null; track?: RawTrack | null } | null>;
  };
  const tracks: TrackItem[] = [];
  (data.items || []).forEach((entry, rawIdx) => {
    const item = entry?.item || entry?.track || null;
    if (!item || !item.id || !item.uri || !item.uri.startsWith('spotify:track:')) return;
    tracks.push({
      id: item.id,
      uri: item.uri,
      title: item.name,
      artist: item.artists?.map((a) => a.name).join(', ') || 'Unknown Artist',
      album: item.album?.name || '',
      durationMs: item.duration_ms || 0,
      artworkUrl:
        item.album?.images?.[item.album.images.length - 1]?.url ||
        item.album?.images?.[0]?.url ||
        '',
      listOffset: offset + rawIdx,
    });
  });
  return {
    tokens: nextTokens,
    tracks,
    total: data.total ?? tracks.length,
    nextOffset: data.next ? offset + limit : null,
  };
}

export async function nativeSetVolume(
  tokens: NativePkceTokens,
  volumePercent: number,
  deviceId?: string
): Promise<{ tokens: NativePkceTokens }> {
  const clamped = Math.max(0, Math.min(100, Math.round(volumePercent)));
  const runVolume = (t: NativePkceTokens, devId?: string) =>
    nativeSpotifyRequest(
      t,
      `/me/player/volume?volume_percent=${clamped}${devId ? `&device_id=${encodeURIComponent(devId)}` : ''}`,
      { method: 'PUT' }
    );

  let { response, tokens: nextTokens } = await runVolume(tokens, deviceId);

  if (response.status === 404 && !deviceId) {
    const devResult = await nativeFetchDevices(nextTokens);
    nextTokens = devResult.tokens;
    const preferred =
      devResult.devices.find((d) => d.isActive) ||
      devResult.devices.find((d) => d.supportsVolume !== false) ||
      devResult.devices[0];
    if (preferred) {
      const retry = await runVolume(nextTokens, preferred.id);
      response = retry.response;
      nextTokens = retry.tokens;
    }
  }

  if (response.status === 401) {
    throw new Error('AUTH_EXPIRED');
  }

  if (!response.ok && response.status !== 204) {
    let reason = '';
    try {
      const errBody = (await response.json()) as { error?: { reason?: string; message?: string } };
      reason = errBody.error?.reason || errBody.error?.message || '';
    } catch {
      // Ignore parse error
    }
    if (reason === 'VOLUME_CONTROL_DISALLOW' || response.status === 403) {
      throw new Error('This device blocks remote Spotify volume');
    }
    if (response.status === 404) {
      throw new Error('Open Spotify on your phone first');
    }
    throw new Error('Volume control failed');
  }

  return { tokens: nextTokens };
}

export async function nativePlayTracks(
  tokens: NativePkceTokens,
  uris?: string[],
  deviceId?: string,
  contextUri?: string,
  offsetUri?: string
): Promise<{ targetDeviceName: string | null; tokens: NativePkceTokens }> {
  let body: string | undefined;
  if (contextUri) {
    body = JSON.stringify(
      offsetUri ? { context_uri: contextUri, offset: { uri: offsetUri } } : { context_uri: contextUri }
    );
  } else if (uris && uris.length > 0) {
    body = JSON.stringify({ uris });
  }
  const runPlay = (t: NativePkceTokens, devId?: string) =>
    nativeSpotifyRequest(t, `/me/player/play${devId ? `?device_id=${encodeURIComponent(devId)}` : ''}`, {
      method: 'PUT',
      body,
    });

  let { response, tokens: nextTokens } = await runPlay(tokens, deviceId);
  let targetDeviceName: string | null = null;

  if (response.status === 404 && !deviceId) {
    const devResult = await nativeFetchDevices(nextTokens);
    nextTokens = devResult.tokens;
    const preferred =
      devResult.devices.find((d) => d.isActive) ||
      devResult.devices.find((d) => d.type.toLowerCase() === 'smartphone') ||
      devResult.devices[0];
    if (preferred) {
      targetDeviceName = preferred.name;
      const retry = await runPlay(nextTokens, preferred.id);
      response = retry.response;
      nextTokens = retry.tokens;
    }
  }

  if (!response.ok && response.status !== 204) {
    throw new Error(
      response.status === 404
        ? 'No active Spotify device found. Open Spotify on your phone first.'
        : 'Spotify play command failed (Premium required)'
    );
  }

  return { targetDeviceName, tokens: nextTokens };
}
