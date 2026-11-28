import type { PlaybackDevice, TrackItem } from '../types';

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

export const PREVIEW_DEVICES: PlaybackDevice[] = [
  {
    id: 'dev-pixel-9',
    name: 'Pixel 9 Pro',
    type: 'Smartphone',
    isActive: true,
    volumePercent: 68,
  },
  {
    id: 'dev-buds',
    name: 'WF-1000XM5 Audio',
    type: 'Speaker',
    isActive: false,
    volumePercent: 55,
  },
  {
    id: 'dev-desktop',
    name: 'Studio Monitor DAC',
    type: 'Computer',
    isActive: false,
    volumePercent: 80,
  },
];
