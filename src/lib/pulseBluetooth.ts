import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import type {
  BluetoothCompanionConfig,
  BluetoothDeviceItem,
  BluetoothPlaybackSnapshot,
  BluetoothStatus,
} from '../types';

export interface DeviceBatteryStatus {
  level: number;
  charging: boolean;
}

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
  proxyImage(options: { url: string; size?: number }): Promise<{ dataUrl: string }>;
  setAodMode(options: { enabled: boolean; brightness?: number }): Promise<{ ok: boolean; enabled: boolean }>;
  getBatteryStatus(): Promise<DeviceBatteryStatus>;
  vibrate(options: { durationMs?: number }): Promise<{ ok: boolean }>;
  setRotaryVolumeActive(options: { active: boolean }): Promise<{ ok: boolean }>;
  addListener(
    eventName: 'btStatus',
    listenerFunc: (status: BluetoothStatus) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'btState',
    listenerFunc: (state: BluetoothPlaybackSnapshot) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'btConfig',
    listenerFunc: (config: BluetoothCompanionConfig) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'batteryStatus',
    listenerFunc: (battery: DeviceBatteryStatus) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'hardwareVolume',
    listenerFunc: (event: { delta: number }) => void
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
  clearPendingNormalImageQueue();
  clearBtImageCache();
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

const BT_HTTP_TIMEOUT_MS = 12_000;
const BT_IMAGE_TIMEOUT_MS = 10_000;

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new Error(`${label} timed out`));
    }, timeoutMs);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        window.clearTimeout(timer);
        reject(err);
      }
    );
  });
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
  const res = await withTimeout(
    PulseBluetoothNative.proxyHttp({
      url,
      method,
      headers: headersRecord,
      body,
    }),
    BT_HTTP_TIMEOUT_MS,
    'Bluetooth HTTP proxy'
  );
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
const MAX_CONCURRENT_BT_IMAGES = 2;

interface QueuedImageJob {
  cacheKey: string;
  url: string;
  size: number;
  priority: 'high' | 'normal';
  resolve: (value: string | null) => void;
}

let activeImageJobs = 0;
const imageJobQueue: QueuedImageJob[] = [];

function pumpImageQueue(): void {
  while (activeImageJobs < MAX_CONCURRENT_BT_IMAGES && imageJobQueue.length > 0) {
    const job = imageJobQueue.shift();
    if (!job) break;
    activeImageJobs++;
    withTimeout(
      PulseBluetoothNative.proxyImage({ url: job.url, size: job.size }),
      BT_IMAGE_TIMEOUT_MS,
      'Bluetooth image proxy'
    )
      .then((res) => {
        const dataUrl =
          typeof res?.dataUrl === 'string' && res.dataUrl.startsWith('data:image/')
            ? res.dataUrl
            : null;
        if (dataUrl) {
          if (BT_IMAGE_CACHE.size >= MAX_BT_IMAGE_CACHE) {
            const oldestKey = BT_IMAGE_CACHE.keys().next().value;
            if (oldestKey) BT_IMAGE_CACHE.delete(oldestKey);
          }
          BT_IMAGE_CACHE.set(job.cacheKey, dataUrl);
        }
        job.resolve(dataUrl);
      })
      .catch(() => {
        job.resolve(null);
      })
      .finally(() => {
        activeImageJobs--;
        BT_IMAGE_INFLIGHT.delete(job.cacheKey);
        pumpImageQueue();
      });
  }
}

export function clearPendingNormalImageQueue(): void {
  for (let i = imageJobQueue.length - 1; i >= 0; i--) {
    const job = imageJobQueue[i];
    if (job.priority === 'normal') {
      imageJobQueue.splice(i, 1);
      BT_IMAGE_INFLIGHT.delete(job.cacheKey);
      job.resolve(null);
    }
  }
}

export function clearBtImageCache(): void {
  BT_IMAGE_CACHE.clear();
}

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

export function getCachedBtImageDataUrl(url: string, size = 160): string | null {
  if (!url) return null;
  const clamped = Math.max(64, Math.min(200, Math.round(size)));
  const cacheKey = `${clamped}|${url}`;
  const cached = BT_IMAGE_CACHE.get(cacheKey);
  if (!cached) return null;
  // Refresh recency for true LRU eviction
  BT_IMAGE_CACHE.delete(cacheKey);
  BT_IMAGE_CACHE.set(cacheKey, cached);
  return cached;
}

export function btProxyImageDataUrl(
  url: string,
  size = 160,
  priority: 'high' | 'normal' = 'normal'
): Promise<string | null> {
  if (!url || !isAllowedSpotifyImageUrl(url)) return Promise.resolve(null);
  const clamped = Math.max(64, Math.min(200, Math.round(size)));
  const cacheKey = `${clamped}|${url}`;
  const cached = BT_IMAGE_CACHE.get(cacheKey);
  if (cached) {
    BT_IMAGE_CACHE.delete(cacheKey);
    BT_IMAGE_CACHE.set(cacheKey, cached);
    return Promise.resolve(cached);
  }
  if (!canProxySpotifyOverBluetooth()) return Promise.resolve(null);

  const inflight = BT_IMAGE_INFLIGHT.get(cacheKey);
  if (inflight) return inflight;

  const task = new Promise<string | null>((resolve) => {
    const job: QueuedImageJob = { cacheKey, url, size: clamped, priority, resolve };
    if (priority === 'high') {
      imageJobQueue.unshift(job);
    } else {
      imageJobQueue.push(job);
    }
    pumpImageQueue();
  });

  BT_IMAGE_INFLIGHT.set(cacheKey, task);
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

export function btAddConfigListener(
  cb: (config: BluetoothCompanionConfig) => void
): Promise<PluginListenerHandle> | null {
  if (!isBluetoothPluginAvailable()) return null;
  return PulseBluetoothNative.addListener('btConfig', (config) => {
    cb(config);
  });
}

export function btAddHardwareVolumeListener(
  cb: (delta: number) => void
): Promise<PluginListenerHandle> | null {
  if (!isBluetoothPluginAvailable()) return null;
  return PulseBluetoothNative.addListener('hardwareVolume', (ev) => {
    if (ev && typeof ev.delta === 'number' && ev.delta !== 0) {
      cb(ev.delta);
    }
  });
}

export function setDeviceRotaryVolumeActive(active: boolean): void {
  if (!isBluetoothPluginAvailable()) return;
  PulseBluetoothNative.setRotaryVolumeActive({ active }).catch(() => {
    // Ignore if native plugin build does not yet expose setRotaryVolumeActive
  });
}

interface WebWakeLockSentinel {
  released?: boolean;
  release: () => Promise<void>;
}

let activeWebWakeLock: WebWakeLockSentinel | null = null;

export async function setDeviceAodKeepAwake(enabled: boolean, brightness = 0.1): Promise<void> {
  if (isBluetoothPluginAvailable()) {
    try {
      await PulseBluetoothNative.setAodMode({ enabled, brightness });
    } catch {
      // Ignore if native plugin method is unavailable on an older build
    }
    return;
  }

  // Mobile browser / PWA Screen Wake Lock fallback
  try {
    const nav = navigator as Navigator & {
      wakeLock?: { request: (type: 'screen') => Promise<WebWakeLockSentinel> };
    };
    if (enabled) {
      if (nav.wakeLock && (!activeWebWakeLock || activeWebWakeLock.released)) {
        activeWebWakeLock = await nav.wakeLock.request('screen');
      }
    } else if (activeWebWakeLock) {
      const sentinel = activeWebWakeLock;
      activeWebWakeLock = null;
      await sentinel.release();
    }
  } catch {
    // Wake Lock API unsupported or blocked by browser policy
  }
}

interface WebBatteryManager extends EventTarget {
  level: number;
  charging: boolean;
}

export function subscribeDeviceBattery(
  onUpdate: (status: DeviceBatteryStatus) => void
): () => void {
  let cancelled = false;
  const emitValid = (level: number, charging: boolean) => {
    if (cancelled) return;
    if (typeof level !== 'number' || Number.isNaN(level) || level < 0) return;
    const clamped = Math.max(0, Math.min(100, Math.round(level)));
    onUpdate({ level: clamped, charging: Boolean(charging) });
  };

  if (isBluetoothPluginAvailable()) {
    let listenerHandle: PluginListenerHandle | null = null;
    PulseBluetoothNative.getBatteryStatus()
      .then((res) => {
        if (res && typeof res.level === 'number' && res.level >= 0) {
          emitValid(res.level, Boolean(res.charging));
        }
      })
      .catch(() => {
        // Older native plugin build without getBatteryStatus
      });

    PulseBluetoothNative.addListener('batteryStatus', (res) => {
      if (res && typeof res.level === 'number' && res.level >= 0) {
        emitValid(res.level, Boolean(res.charging));
      }
    })
      .then((handle) => {
        if (cancelled) {
          void handle.remove();
        } else {
          listenerHandle = handle;
        }
      })
      .catch(() => {
        // Ignore listener errors
      });

    return () => {
      cancelled = true;
      if (listenerHandle) {
        void listenerHandle.remove();
      }
    };
  }

  // Web / Desktop Chrome Battery Status API fallback
  let webBattery: WebBatteryManager | null = null;
  const syncWebBattery = () => {
    if (!webBattery) return;
    emitValid(webBattery.level * 100, webBattery.charging);
  };

  const nav = navigator as Navigator & {
    getBattery?: () => Promise<WebBatteryManager>;
  };
  if (typeof nav.getBattery === 'function') {
    nav
      .getBattery()
      .then((mgr) => {
        if (cancelled) return;
        webBattery = mgr;
        syncWebBattery();
        mgr.addEventListener('levelchange', syncWebBattery);
        mgr.addEventListener('chargingchange', syncWebBattery);
      })
      .catch(() => {
        // Battery API unavailable
      });
  }

  return () => {
    cancelled = true;
    if (webBattery) {
      webBattery.removeEventListener('levelchange', syncWebBattery);
      webBattery.removeEventListener('chargingchange', syncWebBattery);
    }
  };
}

export function triggerWatchHaptic(durationMs = 12): void {
  if (isBluetoothPluginAvailable()) {
    PulseBluetoothNative.vibrate({ durationMs }).catch(() => {
      // Ignore if native plugin build does not yet expose vibrate
    });
    return;
  }
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(durationMs);
    }
  } catch {
    // Ignore unsupported vibration API
  }
}
