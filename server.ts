import 'dotenv/config';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);

const SPOTIFY_AUTH_URL = 'https://accounts.spotify.com/authorize';
const SPOTIFY_TOKEN_URL = 'https://accounts.spotify.com/api/token';
const SPOTIFY_API_BASE = 'https://api.spotify.com/v1';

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

interface SpotifySession {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  displayName: string;
}

interface PendingOAuthState {
  expiresAt: number;
  redirectUri: string;
}

interface CompletedOAuthClaim {
  sessionToken: string;
  displayName: string;
  expiresAt: number;
}

interface AuthedRequest extends Request {
  spotifySession?: SpotifySession;
  sessionToken?: string;
}

const oauthStates = new Map<string, PendingOAuthState>();
const completedClaims = new Map<string, CompletedOAuthClaim>();
const sessions = new Map<string, SpotifySession>();

function cleanSecret(val: string | undefined): string {
  if (!val) return '';
  return val.trim().replace(/^["']|["']$/g, '').trim();
}

function getDefaultBaseUrl(): string {
  return (process.env.APP_URL || `http://localhost:${PORT}`).replace(/\/+$/, '');
}

function resolveAllowedOrigin(requestedOrigin?: string): string {
  const defaultBase = getDefaultBaseUrl();
  if (!requestedOrigin) return defaultBase;

  try {
    const parsedReq = new URL(requestedOrigin);
    const cleanReq = `${parsedReq.protocol}//${parsedReq.host}`;
    if (cleanReq === defaultBase) return cleanReq;

    const parsedDefault = new URL(defaultBase);
    // Allow exact ais-dev / ais-pre twin on the same Cloud Run app suffix
    const stripPrefix = (host: string) => host.replace(/^ais-(dev|pre)-/, '');
    if (
      parsedReq.protocol === 'https:' &&
      parsedReq.hostname.endsWith('.run.app') &&
      parsedDefault.hostname.endsWith('.run.app') &&
      stripPrefix(parsedReq.hostname) === stripPrefix(parsedDefault.hostname)
    ) {
      return cleanReq;
    }
    if (
      parsedReq.hostname === 'localhost' &&
      (parsedReq.protocol === 'http:' || parsedReq.protocol === 'https:')
    ) {
      return cleanReq;
    }
  } catch {
    // Fall back to default
  }
  return defaultBase;
}

function getRedirectUri(requestedOrigin?: string): string {
  return `${resolveAllowedOrigin(requestedOrigin)}/auth/callback`;
}

function isSpotifyConfigured(): boolean {
  return Boolean(cleanSecret(process.env.SPOTIFY_CLIENT_ID) && cleanSecret(process.env.SPOTIFY_CLIENT_SECRET));
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function cleanupExpired(): void {
  const now = Date.now();
  for (const [key, entry] of oauthStates.entries()) {
    if (entry.expiresAt <= now) {
      oauthStates.delete(key);
    }
  }
  for (const [key, entry] of completedClaims.entries()) {
    if (entry.expiresAt <= now) {
      completedClaims.delete(key);
    }
  }
}

function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return null;
  }
  const token = authHeader.slice(7).trim();
  return token.length > 0 ? token : null;
}

async function refreshSpotifyToken(session: SpotifySession): Promise<void> {
  const clientId = cleanSecret(process.env.SPOTIFY_CLIENT_ID);
  const clientSecret = cleanSecret(process.env.SPOTIFY_CLIENT_SECRET);
  if (!clientId || !clientSecret || !session.refreshToken) {
    throw new Error('Missing credentials for token refresh');
  }

  const credentials = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: session.refreshToken,
  });

  const response = await fetch(SPOTIFY_TOKEN_URL, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${credentials}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: body.toString(),
  });

  if (!response.ok) {
    throw new Error(`Spotify token refresh failed (${response.status})`);
  }

  const data = (await response.json()) as {
    access_token: string;
    expires_in: number;
    refresh_token?: string;
  };

  session.accessToken = data.access_token;
  session.expiresAt = Date.now() + Math.max(60, data.expires_in - 60) * 1000;
  if (data.refresh_token) {
    session.refreshToken = data.refresh_token;
  }
}

async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): Promise<void> {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Not authenticated with Spotify' });
    return;
  }

  const session = sessions.get(token);
  if (!session) {
    res.status(401).json({ error: 'Session expired. Reconnect Spotify.' });
    return;
  }

  if (Date.now() >= session.expiresAt) {
    try {
      await refreshSpotifyToken(session);
    } catch {
      sessions.delete(token);
      res.status(401).json({ error: 'Spotify session expired. Please reconnect.' });
      return;
    }
  }

  req.spotifySession = session;
  req.sessionToken = token;
  next();
}

async function spotifyFetch(
  session: SpotifySession,
  endpointPath: string,
  options: RequestInit = {}
): Promise<globalThis.Response> {
  const headers = new Headers(options.headers);
  headers.set('Authorization', `Bearer ${session.accessToken}`);
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  return fetch(`${SPOTIFY_API_BASE}${endpointPath}`, {
    ...options,
    headers,
  });
}

async function startServer(): Promise<void> {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '32kb' }));

  // Auth status & configuration info
  app.get('/api/auth/status', (req: Request, res: Response) => {
    const token = extractBearerToken(req);
    const session = token ? sessions.get(token) : undefined;
    const requestedOrigin = typeof req.query.origin === 'string' ? req.query.origin : undefined;
    res.json({
      configured: isSpotifyConfigured(),
      authenticated: Boolean(session),
      displayName: session?.displayName ?? null,
      redirectUri: getRedirectUri(requestedOrigin),
    });
  });

  // Construct Spotify OAuth URL using RFC 6749 %20 scope encoding
  app.get('/api/auth/url', (req: Request, res: Response) => {
    const mode = req.query.mode === 'loopback' ? 'loopback' : 'auto';
    const requestedOrigin = typeof req.query.origin === 'string' ? req.query.origin : undefined;
    const redirectUri =
      mode === 'loopback'
        ? 'http://127.0.0.1:3000/auth/callback'
        : getRedirectUri(requestedOrigin);

    if (!isSpotifyConfigured()) {
      res.status(503).json({
        error: 'Spotify OAuth credentials are not configured on the server.',
        configured: false,
        redirectUri,
      });
      return;
    }

    cleanupExpired();
    const state = crypto.randomBytes(24).toString('hex');
    oauthStates.set(state, {
      expiresAt: Date.now() + 10 * 60 * 1000,
      redirectUri,
    });

    const queryPairs: Array<[string, string]> = [
      ['client_id', cleanSecret(process.env.SPOTIFY_CLIENT_ID)],
      ['response_type', 'code'],
      ['redirect_uri', redirectUri],
      ['scope', SPOTIFY_SCOPES],
      ['state', state],
      ['show_dialog', 'true'],
    ];

    const queryString = queryPairs
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join('&');

    res.json({
      url: `${SPOTIFY_AUTH_URL}?${queryString}`,
      state,
      redirectUri,
      mode,
    });
  });

  // Exchange pasted loopback callback URL (code + state) securely on the server
  app.post('/api/auth/exchange', async (req: Request, res: Response) => {
    if (!isSpotifyConfigured()) {
      res.status(503).json({ error: 'Spotify credentials are not configured on the server.' });
      return;
    }

    const rawInput = typeof req.body?.callbackUrl === 'string' ? req.body.callbackUrl.trim() : '';
    if (!rawInput || rawInput.length > 4096) {
      res.status(400).json({ error: 'Paste the full callback URL from the popup address bar.' });
      return;
    }

    let code = '';
    let state = '';
    try {
      const parsed = new URL(rawInput);
      code = parsed.searchParams.get('code')?.trim() || '';
      state = parsed.searchParams.get('state')?.trim() || '';
      const oauthError = parsed.searchParams.get('error');
      if (oauthError) {
        res.status(400).json({ error: `Spotify authorization error: ${oauthError}` });
        return;
      }
    } catch {
      res.status(400).json({ error: 'Please paste the complete URL starting with http://127.0.0.1:3000/auth/callback?code=...' });
      return;
    }

    cleanupExpired();
    const pendingState = state ? oauthStates.get(state) : undefined;
    if (!code || !state || !pendingState || pendingState.expiresAt <= Date.now()) {
      res.status(400).json({ error: 'Authorization state expired or invalid. Click Connect Spotify again.' });
      return;
    }
    oauthStates.delete(state);

    try {
      const clientId = cleanSecret(process.env.SPOTIFY_CLIENT_ID);
      const clientSecret = cleanSecret(process.env.SPOTIFY_CLIENT_SECRET);
      const credentials = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');

      const tokenRes = await fetch(SPOTIFY_TOKEN_URL, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${credentials}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: pendingState.redirectUri,
        }).toString(),
      });

      if (!tokenRes.ok) {
        res.status(502).json({ error: 'Spotify rejected the authorization code. Click Connect Spotify and try again.' });
        return;
      }

      const tokenData = (await tokenRes.json()) as {
        access_token: string;
        refresh_token?: string;
        expires_in: number;
      };

      let displayName = 'Spotify User';
      try {
        const meRes = await fetch(`${SPOTIFY_API_BASE}/me`, {
          headers: { Authorization: `Bearer ${tokenData.access_token}` },
        });
        if (meRes.ok) {
          const meData = (await meRes.json()) as { display_name?: string; id?: string };
          displayName = meData.display_name || meData.id || 'Spotify User';
        }
      } catch {
        // Non-fatal fallback
      }

      const sessionToken = crypto.randomBytes(32).toString('hex');
      sessions.set(sessionToken, {
        accessToken: tokenData.access_token,
        refreshToken: tokenData.refresh_token || '',
        expiresAt: Date.now() + Math.max(60, tokenData.expires_in - 60) * 1000,
        displayName,
      });

      res.json({ sessionToken, displayName });
    } catch {
      res.status(502).json({ error: 'Could not reach Spotify to finish sign-in.' });
    }
  });

  // Fallback atomic claim endpoint when browser isolates window.opener
  app.post('/api/auth/claim', (req: Request, res: Response) => {
    cleanupExpired();
    const state = typeof req.body?.state === 'string' ? req.body.state.trim() : '';
    if (!/^[a-f0-9]{48}$/.test(state)) {
      res.status(400).json({ ready: false });
      return;
    }
    const claim = completedClaims.get(state);
    if (!claim) {
      res.json({ ready: false });
      return;
    }
    completedClaims.delete(state);
    res.json({
      ready: true,
      sessionToken: claim.sessionToken,
      displayName: claim.displayName,
    });
  });

  // OAuth callback handler (handles trailing slash variations)
  const handleOAuthCallback = async (req: Request, res: Response): Promise<void> => {
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const oauthError = typeof req.query.error === 'string' ? req.query.error : '';

    const renderPopupPage = (payload: Record<string, unknown>, title: string, message: string): void => {
      const safeTitle = escapeHtml(title);
      const safeMessage = escapeHtml(message);
      const serialized = JSON.stringify(payload).replace(/</g, '\\u003c');
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <title>Pulse 466 — Spotify</title>
    <style>
      body { margin:0; min-height:100vh; display:grid; place-items:center; background:#000; color:#f5f7fa; font-family:system-ui,-apple-system,sans-serif; padding:24px; text-align:center; }
      h1 { font-size:18px; margin:0 0 8px; color:#1db954; }
      p { color:#9aa2ae; font-size:14px; max-width:340px; line-height:1.5; margin:0 auto; }
    </style>
  </head>
  <body>
    <div>
      <h1>${safeTitle}</h1>
      <p>${safeMessage}</p>
    </div>
    <script>
      (function () {
        var data = ${serialized};
        if (window.opener) {
          window.opener.postMessage(data, window.location.origin);
          window.close();
        } else if (data.type === 'OAUTH_AUTH_SUCCESS' && data.state) {
          window.location.replace('/#auth_claim=' + encodeURIComponent(data.state));
        }
      })();
    </script>
  </body>
</html>`);
    };

    if (oauthError) {
      renderPopupPage(
        { type: 'OAUTH_AUTH_ERROR', error: oauthError },
        'Authorization Cancelled',
        'Spotify sign-in was cancelled. You can close this window and return to Pulse 466.'
      );
      return;
    }

    cleanupExpired();
    const pendingState = state ? oauthStates.get(state) : undefined;
    if (!state || !pendingState || pendingState.expiresAt <= Date.now()) {
      res.status(400);
      renderPopupPage(
        { type: 'OAUTH_AUTH_ERROR', error: 'invalid_state' },
        'Session Expired',
        'Authorization state expired or invalid. Close this window and click Connect Spotify again.'
      );
      return;
    }
    oauthStates.delete(state);

    if (!code || !isSpotifyConfigured()) {
      res.status(400);
      renderPopupPage(
        { type: 'OAUTH_AUTH_ERROR', error: 'missing_code' },
        'Missing Code',
        'Missing authorization code or server configuration.'
      );
      return;
    }

    try {
      const clientId = cleanSecret(process.env.SPOTIFY_CLIENT_ID);
      const clientSecret = cleanSecret(process.env.SPOTIFY_CLIENT_SECRET);
      const credentials = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');

      const tokenRes = await fetch(SPOTIFY_TOKEN_URL, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${credentials}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: pendingState.redirectUri,
        }).toString(),
      });

      if (!tokenRes.ok) {
        throw new Error(`Token exchange failed (${tokenRes.status})`);
      }

      const tokenData = (await tokenRes.json()) as {
        access_token: string;
        refresh_token?: string;
        expires_in: number;
      };

      let displayName = 'Spotify User';
      try {
        const meRes = await fetch(`${SPOTIFY_API_BASE}/me`, {
          headers: { Authorization: `Bearer ${tokenData.access_token}` },
        });
        if (meRes.ok) {
          const meData = (await meRes.json()) as { display_name?: string; id?: string };
          displayName = meData.display_name || meData.id || 'Spotify User';
        }
      } catch {
        // Non-fatal fallback
      }

      const sessionToken = crypto.randomBytes(32).toString('hex');
      sessions.set(sessionToken, {
        accessToken: tokenData.access_token,
        refreshToken: tokenData.refresh_token || '',
        expiresAt: Date.now() + Math.max(60, tokenData.expires_in - 60) * 1000,
        displayName,
      });

      // Store brief single-use claim in case browser blocks window.opener
      completedClaims.set(state, {
        sessionToken,
        displayName,
        expiresAt: Date.now() + 60 * 1000,
      });

      renderPopupPage(
        { type: 'OAUTH_AUTH_SUCCESS', sessionToken, displayName, state },
        'Spotify Connected',
        'You can close this window and return to Pulse 466.'
      );
    } catch {
      res.status(502);
      renderPopupPage(
        { type: 'OAUTH_AUTH_ERROR', error: 'token_exchange_failed' },
        'Connection Failed',
        'Could not complete Spotify token exchange. Verify your Client Secret and Redirect URI.'
      );
    }
  };

  app.get(['/auth/callback', '/auth/callback/'], handleOAuthCallback);

  // Disconnect session
  app.post('/api/auth/disconnect', (req: Request, res: Response) => {
    const token = extractBearerToken(req);
    if (token) {
      sessions.delete(token);
    }
    res.json({ ok: true });
  });

  // Current playback state
  app.get('/api/spotify/state', requireAuth, async (req: AuthedRequest, res: Response) => {
    try {
      const session = req.spotifySession!;
      const playerRes = await spotifyFetch(session, '/me/player');

      if (playerRes.status === 204) {
        res.json({ active: false, playback: null });
        return;
      }

      if (!playerRes.ok) {
        res.status(playerRes.status).json({ error: 'Failed to read Spotify playback state' });
        return;
      }

      const data = (await playerRes.json()) as {
        is_playing: boolean;
        progress_ms: number | null;
        shuffle_state: boolean;
        repeat_state: 'off' | 'context' | 'track';
        device?: {
          id: string | null;
          name: string;
          type: string;
          volume_percent: number | null;
          is_active: boolean;
        };
        item?: {
          id: string;
          uri: string;
          name: string;
          duration_ms: number;
          artists?: Array<{ name: string }>;
          album?: {
            name: string;
            images?: Array<{ url: string; width?: number }>;
          };
        } | null;
      };

      const item = data.item;
      let isLiked = false;

      if (item?.id && /^[A-Za-z0-9]{1,64}$/.test(item.id)) {
        try {
          const likedRes = await spotifyFetch(
            session,
            `/me/tracks/contains?ids=${encodeURIComponent(item.id)}`
          );
          if (likedRes.ok) {
            const likedArr = (await likedRes.json()) as boolean[];
            isLiked = Boolean(likedArr[0]);
          }
        } catch {
          // Ignore non-fatal like lookup failure
        }
      }

      res.json({
        active: Boolean(item),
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
                    supportsVolume: (data.device as { supports_volume?: boolean }).supports_volume !== false,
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
      });
    } catch {
      res.status(502).json({ error: 'Unable to reach Spotify API' });
    }
  });

  // Available devices
  app.get('/api/spotify/devices', requireAuth, async (req: AuthedRequest, res: Response) => {
    try {
      const devicesRes = await spotifyFetch(req.spotifySession!, '/me/player/devices');
      if (!devicesRes.ok) {
        res.status(devicesRes.status).json({ error: 'Failed to load Spotify devices' });
        return;
      }
      const data = (await devicesRes.json()) as {
        devices: Array<{
          id: string | null;
          name: string;
          type: string;
          is_active: boolean;
          volume_percent: number | null;
          supports_volume?: boolean;
        }>;
      };
      res.json({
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
      });
    } catch {
      res.status(502).json({ error: 'Unable to load devices' });
    }
  });

  // Playback queue
  app.get('/api/spotify/queue', requireAuth, async (req: AuthedRequest, res: Response) => {
    try {
      const queueRes = await spotifyFetch(req.spotifySession!, '/me/player/queue');
      if (!queueRes.ok) {
        res.status(queueRes.status).json({ error: 'Failed to load playback queue' });
        return;
      }
      const data = (await queueRes.json()) as {
        queue?: Array<{
          id: string;
          uri: string;
          name: string;
          duration_ms: number;
          artists?: Array<{ name: string }>;
          album?: { name: string; images?: Array<{ url: string }> };
        }>;
      };
      const items = (data.queue || []).slice(0, 50).map((item) => ({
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
      }));
      res.json({ queue: items });
    } catch {
      res.status(502).json({ error: 'Unable to load queue' });
    }
  });

  // User's Liked Songs (Saved Tracks)
  app.get('/api/spotify/liked', requireAuth, async (req: AuthedRequest, res: Response) => {
    const rawLimit = Number(req.query.limit ?? 15);
    const rawOffset = Number(req.query.offset ?? 0);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(50, Math.round(rawLimit))) : 15;
    const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.min(10000, Math.round(rawOffset))) : 0;

    try {
      const likedRes = await spotifyFetch(
        req.spotifySession!,
        `/me/tracks?limit=${limit}&offset=${offset}`
      );
      if (!likedRes.ok) {
        res.status(likedRes.status).json({ error: 'Failed to load Liked Songs from Spotify' });
        return;
      }
      const data = (await likedRes.json()) as {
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

      const tracks: Array<{
        id: string;
        uri: string;
        title: string;
        artist: string;
        album: string;
        durationMs: number;
        artworkUrl: string;
        listOffset: number;
      }> = [];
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

      res.json({
        tracks,
        total: data.total ?? tracks.length,
        nextOffset: data.next ? offset + limit : null,
      });
    } catch {
      res.status(502).json({ error: 'Unable to reach Spotify API for Liked Songs' });
    }
  });

  // User's Playlists
  app.get('/api/spotify/playlists', requireAuth, async (req: AuthedRequest, res: Response) => {
    try {
      const plRes = await spotifyFetch(req.spotifySession!, '/me/playlists?limit=50');
      if (plRes.status === 403) {
        res.status(403).json({ error: 'Reconnect Spotify to grant playlist access', needsReconnect: true });
        return;
      }
      if (!plRes.ok) {
        res.status(plRes.status).json({ error: 'Failed to load playlists from Spotify' });
        return;
      }
      const data = (await plRes.json()) as {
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
      const playlists = (data.items || [])
        .filter((pl): pl is NonNullable<typeof pl> => Boolean(pl && pl.id && pl.uri))
        .map((pl) => ({
          id: pl.id,
          uri: pl.uri,
          name: pl.name || 'Untitled Playlist',
          trackCount: pl.items?.total ?? pl.tracks?.total ?? 0,
          artworkUrl: pl.images?.[pl.images.length - 1]?.url || pl.images?.[0]?.url || '',
          ownerName: pl.owner?.display_name || undefined,
        }));
      res.json({ playlists });
    } catch {
      res.status(502).json({ error: 'Unable to reach Spotify API for playlists' });
    }
  });

  // Tracks inside a specific Playlist (Spotify 2026 /items endpoint with /tracks fallback)
  app.get('/api/spotify/playlists/:playlistId/tracks', requireAuth, async (req: AuthedRequest, res: Response) => {
    const playlistId = typeof req.params.playlistId === 'string' ? req.params.playlistId : '';
    if (!/^[A-Za-z0-9]{1,64}$/.test(playlistId)) {
      res.status(400).json({ error: 'Invalid playlist ID' });
      return;
    }
    const rawLimit = Number(req.query.limit ?? 15);
    const rawOffset = Number(req.query.offset ?? 0);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(50, Math.round(rawLimit))) : 15;
    const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.min(10000, Math.round(rawOffset))) : 0;

    try {
      let plRes = await spotifyFetch(
        req.spotifySession!,
        `/playlists/${encodeURIComponent(playlistId)}/items?limit=${limit}&offset=${offset}`
      );
      if (plRes.status === 404) {
        plRes = await spotifyFetch(
          req.spotifySession!,
          `/playlists/${encodeURIComponent(playlistId)}/tracks?limit=${limit}&offset=${offset}`
        );
      }
      if (!plRes.ok) {
        res.status(plRes.status).json({ error: 'Failed to load playlist tracks' });
        return;
      }
      type RawTrack = {
        id: string;
        uri: string;
        name: string;
        duration_ms: number;
        artists?: Array<{ name: string }>;
        album?: { name: string; images?: Array<{ url: string }> };
      };
      const data = (await plRes.json()) as {
        total?: number;
        next?: string | null;
        items?: Array<{ item?: RawTrack | null; track?: RawTrack | null } | null>;
      };
      const tracks: Array<{
        id: string;
        uri: string;
        title: string;
        artist: string;
        album: string;
        durationMs: number;
        artworkUrl: string;
        listOffset: number;
      }> = [];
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
      res.json({
        tracks,
        total: data.total ?? tracks.length,
        nextOffset: data.next ? offset + limit : null,
      });
    } catch {
      res.status(502).json({ error: 'Unable to reach Spotify API for playlist tracks' });
    }
  });

  // Search Spotify tracks (Spotify 2026 Web API caps limit at 10 in Development Mode)
  app.get('/api/spotify/search', requireAuth, async (req: AuthedRequest, res: Response) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 120) : '';
    if (!q) {
      res.json({ tracks: [] });
      return;
    }

    try {
      const searchRes = await spotifyFetch(
        req.spotifySession!,
        `/search?q=${encodeURIComponent(q)}&type=track&limit=10`
      );
      if (!searchRes.ok) {
        res.status(searchRes.status).json({ error: 'Spotify search failed' });
        return;
      }

      const data = (await searchRes.json()) as {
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

      const tracks = (data.tracks?.items || [])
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
        }));

      res.json({ tracks });
    } catch {
      res.status(502).json({ error: 'Unable to reach Spotify search API' });
    }
  });

  // Play / resume or play specific track URI(s) or playlist context remotely
  app.put('/api/spotify/play', requireAuth, async (req: AuthedRequest, res: Response) => {
    try {
      const session = req.spotifySession!;
      const singleUri = typeof req.body?.uri === 'string' ? req.body.uri : undefined;
      const rawUris = Array.isArray(req.body?.uris) ? req.body.uris : undefined;
      const contextUri = typeof req.body?.contextUri === 'string' ? req.body.contextUri : undefined;
      const offsetUri = typeof req.body?.offsetUri === 'string' ? req.body.offsetUri : undefined;
      const requestedDeviceId =
        typeof req.body?.deviceId === 'string' && req.body.deviceId.trim()
          ? req.body.deviceId.trim()
          : undefined;

      const trackUriRegex = /^spotify:track:[A-Za-z0-9]{1,64}$/;
      const playlistUriRegex = /^spotify:playlist:[A-Za-z0-9]{1,64}$/;
      let validatedUris: string[] | undefined;
      let validatedContextUri: string | undefined;
      let validatedOffsetUri: string | undefined;

      if (contextUri) {
        if (!playlistUriRegex.test(contextUri)) {
          res.status(400).json({ error: 'Invalid playlist URI' });
          return;
        }
        validatedContextUri = contextUri;
        if (offsetUri) {
          if (!trackUriRegex.test(offsetUri)) {
            res.status(400).json({ error: 'Invalid offset track URI' });
            return;
          }
          validatedOffsetUri = offsetUri;
        }
      } else if (rawUris) {
        if (rawUris.length === 0 || rawUris.length > 60) {
          res.status(400).json({ error: 'Invalid track list length' });
          return;
        }
        if (!rawUris.every((u: unknown): u is string => typeof u === 'string' && trackUriRegex.test(u))) {
          res.status(400).json({ error: 'Invalid track URI in list' });
          return;
        }
        validatedUris = rawUris;
      } else if (singleUri) {
        if (!trackUriRegex.test(singleUri)) {
          res.status(400).json({ error: 'Invalid track URI' });
          return;
        }
        validatedUris = [singleUri];
      }

      if (requestedDeviceId && !/^[A-Za-z0-9_-]{1,128}$/.test(requestedDeviceId)) {
        res.status(400).json({ error: 'Invalid device ID' });
        return;
      }

      let payload: string | undefined;
      if (validatedContextUri) {
        payload = JSON.stringify(
          validatedOffsetUri
            ? { context_uri: validatedContextUri, offset: { uri: validatedOffsetUri } }
            : { context_uri: validatedContextUri }
        );
      } else if (validatedUris) {
        payload = JSON.stringify({ uris: validatedUris });
      }
      const runPlay = (devId?: string) => {
        const qs = devId ? `?device_id=${encodeURIComponent(devId)}` : '';
        return spotifyFetch(session, `/me/player/play${qs}`, {
          method: 'PUT',
          body: payload,
        });
      };

      let apiRes = await runPlay(requestedDeviceId);
      let resolvedDeviceName: string | null = null;

      // If no active device was found, discover available devices and prefer the user's Smartphone
      if (apiRes.status === 404 && !requestedDeviceId) {
        const devicesRes = await spotifyFetch(session, '/me/player/devices');
        if (devicesRes.ok) {
          const devData = (await devicesRes.json()) as {
            devices?: Array<{ id: string | null; name: string; type: string; is_active: boolean }>;
          };
          const available = (devData.devices || []).filter((d) => Boolean(d.id));
          const preferred =
            available.find((d) => d.is_active) ||
            available.find((d) => d.type.toLowerCase() === 'smartphone') ||
            available[0];

          if (preferred?.id) {
            resolvedDeviceName = preferred.name;
            apiRes = await runPlay(preferred.id);
          }
        }
      }

      if (!apiRes.ok && apiRes.status !== 204) {
        if (apiRes.status === 404) {
          res.status(404).json({
            error: 'No active Spotify device found. Open Spotify on your phone first.',
          });
          return;
        }
        const text = await apiRes.text().catch(() => '');
        res.status(apiRes.status).json({
          error: text || 'Play command rejected (Spotify Premium required)',
        });
        return;
      }

      res.json({ ok: true, targetDeviceName: resolvedDeviceName });
    } catch {
      res.status(502).json({ error: 'Unable to reach Spotify API' });
    }
  });

  // Pause
  app.put('/api/spotify/pause', requireAuth, async (req: AuthedRequest, res: Response) => {
    try {
      const apiRes = await spotifyFetch(req.spotifySession!, '/me/player/pause', { method: 'PUT' });
      if (!apiRes.ok && apiRes.status !== 204) {
        res.status(apiRes.status).json({ error: 'Pause command failed' });
        return;
      }
      res.json({ ok: true });
    } catch {
      res.status(502).json({ error: 'Unable to reach Spotify API' });
    }
  });

  // Next track
  app.post('/api/spotify/next', requireAuth, async (req: AuthedRequest, res: Response) => {
    try {
      const apiRes = await spotifyFetch(req.spotifySession!, '/me/player/next', { method: 'POST' });
      if (!apiRes.ok && apiRes.status !== 204) {
        res.status(apiRes.status).json({ error: 'Next track failed' });
        return;
      }
      res.json({ ok: true });
    } catch {
      res.status(502).json({ error: 'Unable to reach Spotify API' });
    }
  });

  // Previous track
  app.post('/api/spotify/previous', requireAuth, async (req: AuthedRequest, res: Response) => {
    try {
      const apiRes = await spotifyFetch(req.spotifySession!, '/me/player/previous', { method: 'POST' });
      if (!apiRes.ok && apiRes.status !== 204) {
        res.status(apiRes.status).json({ error: 'Previous track failed' });
        return;
      }
      res.json({ ok: true });
    } catch {
      res.status(502).json({ error: 'Unable to reach Spotify API' });
    }
  });

  // Seek
  app.put('/api/spotify/seek', requireAuth, async (req: AuthedRequest, res: Response) => {
    const positionMs = Number(req.body?.positionMs);
    if (!Number.isFinite(positionMs) || positionMs < 0 || positionMs > 86_400_000) {
      res.status(400).json({ error: 'Invalid seek position' });
      return;
    }
    try {
      const apiRes = await spotifyFetch(
        req.spotifySession!,
        `/me/player/seek?position_ms=${Math.round(positionMs)}`,
        { method: 'PUT' }
      );
      if (!apiRes.ok && apiRes.status !== 204) {
        res.status(apiRes.status).json({ error: 'Seek failed' });
        return;
      }
      res.json({ ok: true });
    } catch {
      res.status(502).json({ error: 'Unable to reach Spotify API' });
    }
  });

  // Volume (with optional deviceId + automatic device discovery on 404)
  app.put('/api/spotify/volume', requireAuth, async (req: AuthedRequest, res: Response) => {
    const volumePercent = Number(req.body?.volumePercent);
    if (!Number.isFinite(volumePercent) || volumePercent < 0 || volumePercent > 100) {
      res.status(400).json({ error: 'Volume must be 0–100' });
      return;
    }
    const requestedDeviceId =
      typeof req.body?.deviceId === 'string' && req.body.deviceId.trim()
        ? req.body.deviceId.trim()
        : undefined;
    if (requestedDeviceId && !/^[A-Za-z0-9_-]{1,128}$/.test(requestedDeviceId)) {
      res.status(400).json({ error: 'Invalid device ID' });
      return;
    }

    try {
      const session = req.spotifySession!;
      const rounded = Math.round(volumePercent);
      const runVol = (devId?: string) =>
        spotifyFetch(
          session,
          `/me/player/volume?volume_percent=${rounded}${devId ? `&device_id=${encodeURIComponent(devId)}` : ''}`,
          { method: 'PUT' }
        );

      let apiRes = await runVol(requestedDeviceId);
      if (apiRes.status === 404 && !requestedDeviceId) {
        const devRes = await spotifyFetch(session, '/me/player/devices');
        if (devRes.ok) {
          const devData = (await devRes.json()) as {
            devices?: Array<{ id: string | null; is_active: boolean; supports_volume?: boolean }>;
          };
          const available = (devData.devices || []).filter((d) => Boolean(d.id));
          const preferred =
            available.find((d) => d.is_active) ||
            available.find((d) => d.supports_volume !== false) ||
            available[0];
          if (preferred?.id) {
            apiRes = await runVol(preferred.id);
          }
        }
      }

      if (!apiRes.ok && apiRes.status !== 204) {
        let reason = '';
        try {
          const errBody = (await apiRes.json()) as { error?: { reason?: string; message?: string } };
          reason = errBody.error?.reason || errBody.error?.message || '';
        } catch {
          // Ignore non-JSON body
        }
        res.status(apiRes.status).json({
          error:
            reason === 'VOLUME_CONTROL_DISALLOW' || apiRes.status === 403
              ? 'This device blocks remote Spotify volume'
              : 'Volume control not supported on this device',
        });
        return;
      }
      res.json({ ok: true });
    } catch {
      res.status(502).json({ error: 'Unable to reach Spotify API' });
    }
  });

  // Shuffle
  app.put('/api/spotify/shuffle', requireAuth, async (req: AuthedRequest, res: Response) => {
    if (typeof req.body?.state !== 'boolean') {
      res.status(400).json({ error: 'Invalid shuffle state' });
      return;
    }
    try {
      const apiRes = await spotifyFetch(
        req.spotifySession!,
        `/me/player/shuffle?state=${req.body.state ? 'true' : 'false'}`,
        { method: 'PUT' }
      );
      if (!apiRes.ok && apiRes.status !== 204) {
        res.status(apiRes.status).json({ error: 'Shuffle toggle failed' });
        return;
      }
      res.json({ ok: true });
    } catch {
      res.status(502).json({ error: 'Unable to reach Spotify API' });
    }
  });

  // Repeat
  app.put('/api/spotify/repeat', requireAuth, async (req: AuthedRequest, res: Response) => {
    const state = req.body?.state;
    if (state !== 'off' && state !== 'context' && state !== 'track') {
      res.status(400).json({ error: 'Invalid repeat mode' });
      return;
    }
    try {
      const apiRes = await spotifyFetch(
        req.spotifySession!,
        `/me/player/repeat?state=${encodeURIComponent(state)}`,
        { method: 'PUT' }
      );
      if (!apiRes.ok && apiRes.status !== 204) {
        res.status(apiRes.status).json({ error: 'Repeat toggle failed' });
        return;
      }
      res.json({ ok: true });
    } catch {
      res.status(502).json({ error: 'Unable to reach Spotify API' });
    }
  });

  // Like / Save track
  app.put('/api/spotify/like', requireAuth, async (req: AuthedRequest, res: Response) => {
    const trackId = typeof req.body?.trackId === 'string' ? req.body.trackId : '';
    const liked = req.body?.liked;
    if (!/^[A-Za-z0-9]{1,64}$/.test(trackId) || typeof liked !== 'boolean') {
      res.status(400).json({ error: 'Invalid track ID or like state' });
      return;
    }
    try {
      const apiRes = await spotifyFetch(
        req.spotifySession!,
        `/me/tracks?ids=${encodeURIComponent(trackId)}`,
        { method: liked ? 'PUT' : 'DELETE' }
      );
      if (!apiRes.ok && apiRes.status !== 204) {
        res.status(apiRes.status).json({ error: 'Could not update saved library' });
        return;
      }
      res.json({ ok: true });
    } catch {
      res.status(502).json({ error: 'Unable to reach Spotify API' });
    }
  });

  // Transfer playback device
  app.put('/api/spotify/transfer', requireAuth, async (req: AuthedRequest, res: Response) => {
    const deviceId = typeof req.body?.deviceId === 'string' ? req.body.deviceId : '';
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(deviceId)) {
      res.status(400).json({ error: 'Invalid device ID' });
      return;
    }
    try {
      const apiRes = await spotifyFetch(req.spotifySession!, '/me/player', {
        method: 'PUT',
        body: JSON.stringify({ device_ids: [deviceId], play: true }),
      });
      if (!apiRes.ok && apiRes.status !== 204) {
        res.status(apiRes.status).json({ error: 'Could not transfer playback' });
        return;
      }
      res.json({ ok: true });
    } catch {
      res.status(502).json({ error: 'Unable to reach Spotify API' });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Pulse 466 server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
