import type { PlaybackDevice, PlaylistSummary, TrackItem } from '../types';

export const PREVIEW_TRACKS: TrackItem[] = [
  {
    id: 'preview-1',
    uri: 'spotify:track:preview1',
    title: 'Midnight Express',
    artist: 'Kiasmos, Ólafur Arnalds',
    album: 'Nocturne Lines',
    durationMs: 244000,
    artworkUrl: '/src/assets/images/album_midnight_drive_1795865207925.jpg',
    accentTint: '#1DB954',
  },
  {
    id: 'preview-2',
    uri: 'spotify:track:preview2',
    title: 'Brutalist Sun',
    artist: 'Nils Frahm',
    album: 'Concrete Warmth',
    durationMs: 218000,
    artworkUrl: '/src/assets/images/album_solar_echo_1795865207146.jpg',
    accentTint: '#E5A952',
  },
  {
    id: 'preview-3',
    uri: 'spotify:track:preview3',
    title: 'Abyssal Drift',
    artist: 'Rival Consoles',
    album: 'Deep Current',
    durationMs: 271000,
    artworkUrl: '/src/assets/images/album_deep_current_1795865209060.jpg',
    accentTint: '#38B2AC',
  },
  {
    id: 'preview-4',
    uri: 'spotify:track:preview4',
    title: 'Warm Valve Nocturne',
    artist: 'GoGo Penguin',
    album: 'Velvet Static',
    durationMs: 196000,
    artworkUrl: '/src/assets/images/album_velvet_static_1795865208707.jpg',
    accentTint: '#D98245',
  },
];

export const PREVIEW_PLAYLISTS: PlaylistSummary[] = [
  {
    id: 'preview-pl-1',
    uri: 'spotify:playlist:previewpl1',
    name: 'Late Night Drive',
    trackCount: 3,
    artworkUrl: '/src/assets/images/album_midnight_drive_1795865207925.jpg',
    ownerName: 'Preview',
  },
  {
    id: 'preview-pl-2',
    uri: 'spotify:playlist:previewpl2',
    name: 'Deep Focus Sessions',
    trackCount: 2,
    artworkUrl: '/src/assets/images/album_deep_current_1795865209060.jpg',
    ownerName: 'Preview',
  },
];

export const PREVIEW_PLAYLIST_TRACKS: Record<string, TrackItem[]> = {
  'preview-pl-1': [PREVIEW_TRACKS[0], PREVIEW_TRACKS[1], PREVIEW_TRACKS[3]],
  'preview-pl-2': [PREVIEW_TRACKS[2], PREVIEW_TRACKS[1]],
};

export const PREVIEW_DEVICES: PlaybackDevice[] = [
  {
    id: 'dev-pixel-9',
    name: 'Pixel 9 Pro',
    type: 'Smartphone',
    isActive: true,
    volumePercent: 68,
    supportsVolume: true,
  },
  {
    id: 'dev-buds',
    name: 'WF-1000XM5 Audio',
    type: 'Speaker',
    isActive: false,
    volumePercent: 55,
    supportsVolume: true,
  },
  {
    id: 'dev-desktop',
    name: 'Studio Monitor DAC',
    type: 'Computer',
    isActive: false,
    volumePercent: 80,
    supportsVolume: true,
  },
];
