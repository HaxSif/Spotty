export type RepeatMode = 'off' | 'context' | 'track';

export type DisplayShape = 'round' | 'square';

export type WatchScreen = 'player' | 'queue' | 'search' | 'devices' | 'volume';

export interface TrackItem {
  id: string;
  uri: string;
  title: string;
  artist: string;
  album: string;
  durationMs: number;
  artworkUrl: string;
  accentTint?: string;
  listOffset?: number;
}

export type TrackPlaySource =
  | { type: 'liked'; absoluteOffset: number }
  | { type: 'playlist'; playlistId: string; playlistUri: string; absoluteOffset: number }
  | { type: 'queue' }
  | { type: 'search' };

export interface PlaylistSummary {
  id: string;
  uri: string;
  name: string;
  trackCount: number;
  artworkUrl: string;
  ownerName?: string;
}

export interface PlaybackDevice {
  id: string;
  name: string;
  type: string;
  isActive: boolean;
  volumePercent: number;
  supportsVolume?: boolean;
}

export interface PlaybackState {
  isPlaying: boolean;
  progressMs: number;
  shuffle: boolean;
  repeat: RepeatMode;
  volumePercent: number;
  isLiked: boolean;
  device: PlaybackDevice | null;
  track: TrackItem;
}

export interface AuthStatus {
  configured: boolean;
  authenticated: boolean;
  displayName: string | null;
  redirectUri: string;
}

export interface BluetoothDeviceItem {
  name: string;
  address: string;
  isPhone: boolean;
}

export interface BluetoothStatus {
  available: boolean;
  enabled: boolean;
  connected: boolean;
  connecting: boolean;
  deviceName: string | null;
  deviceAddress: string | null;
  lastError: string | null;
}

export interface BluetoothPlaybackSnapshot {
  connected: boolean;
  deviceName: string;
  hasMediaSession: boolean;
  isPlaying: boolean;
  title: string;
  artist: string;
  album: string;
  durationMs: number;
  progressMs: number;
  volumePercent: number;
  hasInternet: boolean;
  artworkBase64?: string;
  customClientId?: string;
}

export interface BluetoothCompanionConfig {
  customClientId: string;
  explicit?: boolean;
}

export type ConnectionMode = 'hybrid' | 'bluetooth' | 'spotify' | 'preview';

