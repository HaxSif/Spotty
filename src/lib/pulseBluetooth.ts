import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import type {
  BluetoothDeviceItem,
  BluetoothPlaybackSnapshot,
  BluetoothStatus,
} from '../types';

export interface PulseBluetoothPlugin {
  getStatus(): Promise<BluetoothStatus>;
  getPairedDevices(): Promise<{ enabled: boolean; devices: BluetoothDeviceItem[] }>;
  connect(options: { address?: string }): Promise<BluetoothStatus>;
  disconnect(): Promise<BluetoothStatus>;
  sendCommand(options: {
    type: 'hello' | 'play' | 'pause' | 'toggle' | 'next' | 'previous' | 'seek' | 'set_volume' | 'adjust_volume';
    percent?: number;
    delta?: number;
    positionMs?: number;
  }): Promise<{ ok: boolean }>;
  proxyHttp(options: {
    url: string;
    method: string;
    headers?: Record<string, string>;
    body?: string | null;
  }): Promise<{ status: number; body: string }>;
  proxyImage(options: { url: string }): Promise<{ dataUrl: string }>;
  addListener(
    eventName: 'btStatus',
    listenerFunc: (status: BluetoothStatus) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'btState',
    listenerFunc: (state: BluetoothPlaybackSnapshot) => void
  ): Promise<PluginListenerHandle>;
}

const PulseBluetoothNative = registerPlugin<PulseBluetoothPlugin>('PulseBluetooth');

const DEFAULT_STATUS: BluetoothStatus = {
  available: false,
  enabled: false,
  connected: false,
  connecting: false,
  deviceName: null,
  deviceAddress: null,
  lastError: null,
};

let btConnectedFlag = false;
let btPhoneHasInternetFlag = true;

export function isBluetoothPluginAvailable(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('PulseBluetooth');
  } catch {
    return false;
  }
}

export function setBluetoothBridgeFlags(connected: boolean, phoneHasInternet?: boolean): void {
  btConnectedFlag = connected;
  if (typeof phoneHasInternet === 'boolean') {
    btPhoneHasInternetFlag = phoneHasInternet;
  } else if (!connected) {
    btPhoneHasInternetFlag = false;
  }
}

export function isBluetoothBridgeConnected(): boolean {
  return btConnectedFlag && isBluetoothPluginAvailable();
}

export function canProxySpotifyOverBluetooth(): boolean {
  return btConnectedFlag && btPhoneHasInternetFlag && isBluetoothPluginAvailable();
}

export async function btGetStatus(): Promise<BluetoothStatus> {
  if (!isBluetoothPluginAvailable()) return DEFAULT_STATUS;
  try {
    const status = await PulseBluetoothNative.getStatus();
    setBluetoothBridgeFlags(Boolean(status.connected));
    return status;
  } catch {
    return DEFAULT_STATUS;
  }
}

export async function btGetPairedDevices(): Promise<{ enabled: boolean; devices: BluetoothDeviceItem[] }> {
  if (!isBluetoothPluginAvailable()) return { enabled: false, devices: [] };
  const result = await PulseBluetoothNative.getPairedDevices();
  const sorted = [...(result.devices || [])].sort((a, b) => {
    if (a.isPhone !== b.isPhone) return a.isPhone ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  return { enabled: Boolean(result.enabled), devices: sorted };
}

export async function btConnect(address?: string): Promise<BluetoothStatus> {
  if (!isBluetoothPluginAvailable()) {
    throw new Error('Bluetooth requires the Android Watch APK');
  }
  const status = await PulseBluetoothNative.connect({ address });
  setBluetoothBridgeFlags(Boolean(status.connected));
  return status;
}

export async function btDisconnect(): Promise<BluetoothStatus> {
  if (!isBluetoothPluginAvailable()) return DEFAULT_STATUS;
  const status = await PulseBluetoothNative.disconnect();
  setBluetoothBridgeFlags(false, false);
  return status;
}

export async function btSendCommand(options: {
  type: 'hello' | 'play' | 'pause' | 'toggle' | 'next' | 'previous' | 'seek' | 'set_volume' | 'adjust_volume';
  percent?: number;
  delta?: number;
  positionMs?: number;
}): Promise<boolean> {
  if (!isBluetoothBridgeConnected()) return false;
  try {
    await PulseBluetoothNative.sendCommand(options);
    return true;
  } catch {
    return false;
  }
}

export async function btProxySpotifyFetch(
  url: string,
  init: RequestInit = {}
): Promise<Response> {
  const method = (init.method || 'GET').toUpperCase();
  const headersRecord: Record<string, string> = {};
  if (init.headers) {
    const h = new Headers(init.headers);
    h.forEach((value, key) => {
      headersRecord[key] = value;
    });
  }
  const body = typeof init.body === 'string' ? init.body : null;
  const res = await PulseBluetoothNative.proxyHttp({
    url,
    method,
    headers: headersRecord,
    body,
  });
  const status = typeof res.status === 'number' && res.status >= 100 && res.status <= 599 ? res.status : 502;
  const bodyText = status === 204 ? null : (res.body ?? '');
  return new Response(bodyText, {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const BT_IMAGE_CACHE = new Map<string, string>();
const BT_IMAGE_INFLIGHT = new Map<string, Promise<string | null>>();
const MAX_BT_IMAGE_CACHE = 48;

export function isAllowedSpotifyImageUrl(url: string): boolean {
  return (
    url.startsWith('https://i.scdn.co/') ||
    url.startsWith('https://mosaic.scdn.co/') ||
    url.startsWith('https://lineup-images.scdn.co/') ||
    url.startsWith('https://seeded-session-images.scdn.co/') ||
    url.startsWith('https://image-cdn-ak.spotifycdn.com/') ||
    url.startsWith('https://image-cdn-fa.spotifycdn.com/') ||
    url.startsWith('https://thisis-images.spotifycdn.com/')
  );
}

export async function btProxyImageDataUrl(url: string): Promise<string | null> {
  if (!url || !isAllowedSpotifyImageUrl(url)) return null;
  const cached = BT_IMAGE_CACHE.get(url);
  if (cached) return cached;
  if (!canProxySpotifyOverBluetooth()) return null;

  const inflight = BT_IMAGE_INFLIGHT.get(url);
  if (inflight) return inflight;

  const task = PulseBluetoothNative.proxyImage({ url })
    .then((res) => {
      const dataUrl = typeof res?.dataUrl === 'string' && res.dataUrl.startsWith('data:image/')
        ? res.dataUrl
        : null;
      if (dataUrl) {
        if (BT_IMAGE_CACHE.size >= MAX_BT_IMAGE_CACHE) {
          const oldestKey = BT_IMAGE_CACHE.keys().next().value;
          if (oldestKey) BT_IMAGE_CACHE.delete(oldestKey);
        }
        BT_IMAGE_CACHE.set(url, dataUrl);
      }
      return dataUrl;
    })
    .catch(() => null)
    .finally(() => {
      BT_IMAGE_INFLIGHT.delete(url);
    });

  BT_IMAGE_INFLIGHT.set(url, task);
  return task;
}

export function btAddStatusListener(
  cb: (status: BluetoothStatus) => void
): Promise<PluginListenerHandle> | null {
  if (!isBluetoothPluginAvailable()) return null;
  return PulseBluetoothNative.addListener('btStatus', (status) => {
    setBluetoothBridgeFlags(Boolean(status.connected));
    cb(status);
  });
}

export function btAddStateListener(
  cb: (state: BluetoothPlaybackSnapshot) => void
): Promise<PluginListenerHandle> | null {
  if (!isBluetoothPluginAvailable()) return null;
  return PulseBluetoothNative.addListener('btState', (state) => {
    setBluetoothBridgeFlags(Boolean(state.connected), Boolean(state.hasInternet));
    cb(state);
  });
}
