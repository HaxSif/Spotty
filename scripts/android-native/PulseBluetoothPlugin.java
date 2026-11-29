package com.pulse466.spotify;

import android.app.Activity;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothClass;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothSocket;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.os.BatteryManager;
import android.os.Build;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.util.Log;
import android.view.Window;
import android.view.WindowManager;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

@CapacitorPlugin(name = "PulseBluetooth")
public class PulseBluetoothPlugin extends Plugin {
    private static final String TAG = "PulseBluetooth";
    private static final UUID SERVICE_UUID = UUID.fromString("7c5d3a10-4660-4b8e-9a12-8b9f12340466");
    private static final String PREFS_NAME = "pulse466_bt_prefs";
    private static final String KEY_LAST_ADDRESS = "last_device_address";
    private static final String KEY_LAST_NAME = "last_device_name";
    private static final String KEY_AUTO_CONNECT = "auto_connect";

    private static final long[] RECONNECT_BACKOFF_SECONDS = {4L, 8L, 16L, 30L};
    private static final int MAX_BACKGROUND_RETRIES = 12;

    private static volatile PulseBluetoothPlugin activeInstance = null;

    private final ExecutorService ioExecutor = Executors.newCachedThreadPool();
    private final ScheduledExecutorService heartbeatExecutor = Executors.newSingleThreadScheduledExecutor();
    private final Object writeLock = new Object();
    private final ConcurrentHashMap<String, CompletableFuture<JSObject>> pendingProxyCalls = new ConcurrentHashMap<>();
    private final AtomicInteger proxyCounter = new AtomicInteger(1);

    private volatile ScheduledFuture<?> heartbeatTask = null;
    private volatile ScheduledFuture<?> reconnectTask = null;
    private volatile BluetoothSocket activeSocket = null;
    private volatile OutputStream activeOutput = null;
    private volatile boolean isConnected = false;
    private volatile boolean isConnecting = false;
    private volatile boolean manualDisconnect = false;
    private volatile boolean appInForeground = true;
    private volatile boolean rotaryVolumeActive = true;
    private volatile int reconnectAttempt = 0;
    private volatile String connectedName = null;
    private volatile String connectedAddress = null;
    private volatile String lastError = null;
    private volatile int connectGeneration = 0;
    private volatile boolean aodEnabled = false;
    private volatile float aodBrightness = 0.10f;
    private volatile int lastBatteryLevel = -1;
    private volatile boolean lastBatteryCharging = false;
    private BroadcastReceiver batteryReceiver = null;
    private BroadcastReceiver btAdapterReceiver = null;

    public static boolean isRotaryVolumeActive() {
        PulseBluetoothPlugin inst = activeInstance;
        return inst != null && inst.rotaryVolumeActive;
    }

    public static boolean dispatchHardwareVolumeDelta(int delta) {
        PulseBluetoothPlugin inst = activeInstance;
        if (inst == null || delta == 0) return false;
        JSObject obj = new JSObject();
        obj.put("delta", delta);
        inst.notifyListeners("hardwareVolume", obj, true);
        return true;
    }

    @Override
    public void load() {
        super.load();
        activeInstance = this;
        appInForeground = true;
        registerBatteryReceiver();
        registerBtAdapterReceiver();
        SharedPreferences prefs = getPrefs();
        boolean autoConnect = prefs.getBoolean(KEY_AUTO_CONNECT, false);
        String savedAddress = prefs.getString(KEY_LAST_ADDRESS, null);
        if (autoConnect && savedAddress != null && !savedAddress.isEmpty()) {
            connectInternal(savedAddress, null, true);
        }
    }

    @Override
    protected void handleOnPause() {
        appInForeground = false;
        super.handleOnPause();
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        appInForeground = true;
        if (aodEnabled) {
            applyAodWindowState(true, aodBrightness);
        }
        // Instantly retry Bluetooth bridge on watch wake if link dropped while sleeping or out of range
        if (!isConnected && !isConnecting && !manualDisconnect) {
            SharedPreferences prefs = getPrefs();
            boolean autoConnect = prefs.getBoolean(KEY_AUTO_CONNECT, false);
            String savedAddress = prefs.getString(KEY_LAST_ADDRESS, null);
            if (autoConnect && savedAddress != null && !savedAddress.isEmpty()) {
                reconnectAttempt = 0;
                cancelReconnect();
                connectInternal(savedAddress, null, true);
            }
        }
    }

    @Override
    protected void handleOnDestroy() {
        if (activeInstance == this) {
            activeInstance = null;
        }
        appInForeground = false;
        unregisterBatteryReceiver();
        unregisterBtAdapterReceiver();
        cancelReconnect();
        stopHeartbeat();
        aodEnabled = false;
        applyAodWindowState(false, WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE);
        manualDisconnect = true;
        closeSocketQuietly();
        failAllPendingProxies("Bluetooth disconnected");
        heartbeatExecutor.shutdownNow();
        ioExecutor.shutdownNow();
        super.handleOnDestroy();
    }

    private void registerBtAdapterReceiver() {
        if (btAdapterReceiver != null) return;
        final Context ctx = getContext();
        if (ctx == null) return;
        btAdapterReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                if (intent == null) return;
                if (BluetoothAdapter.ACTION_STATE_CHANGED.equals(intent.getAction())) {
                    int state = intent.getIntExtra(BluetoothAdapter.EXTRA_STATE, BluetoothAdapter.ERROR);
                    if (state == BluetoothAdapter.STATE_ON && !isConnected && !isConnecting && !manualDisconnect) {
                        SharedPreferences prefs = getPrefs();
                        String savedAddress = prefs.getString(KEY_LAST_ADDRESS, null);
                        if (prefs.getBoolean(KEY_AUTO_CONNECT, false) && savedAddress != null && !savedAddress.isEmpty()) {
                            reconnectAttempt = 0;
                            scheduleReconnect(savedAddress, connectGeneration, 2L);
                        }
                    } else if (state == BluetoothAdapter.STATE_OFF) {
                        cancelReconnect();
                        emitStatus();
                    }
                }
            }
        };
        try {
            ctx.registerReceiver(btAdapterReceiver, new IntentFilter(BluetoothAdapter.ACTION_STATE_CHANGED));
        } catch (Exception ex) {
            Log.w(TAG, "Unable to register Bluetooth adapter receiver", ex);
        }
    }

    private void unregisterBtAdapterReceiver() {
        if (btAdapterReceiver == null) return;
        try {
            Context ctx = getContext();
            if (ctx != null) {
                ctx.unregisterReceiver(btAdapterReceiver);
            }
        } catch (Exception ignored) {
        } finally {
            btAdapterReceiver = null;
        }
    }

    private void cancelReconnect() {
        ScheduledFuture<?> task = reconnectTask;
        reconnectTask = null;
        if (task != null) {
            task.cancel(false);
        }
    }

    private void scheduleReconnect(final String address, final int expectedGen, final Long delayOverrideSec) {
        if (manualDisconnect || !getPrefs().getBoolean(KEY_AUTO_CONNECT, false)) {
            return;
        }
        if (address == null || address.isEmpty()) return;
        if (!appInForeground && reconnectAttempt >= 2) {
            // Pause retries while watch is sleeping; handleOnResume() will reconnect immediately on wake
            return;
        }
        if (reconnectAttempt >= MAX_BACKGROUND_RETRIES) {
            return;
        }
        cancelReconnect();
        int idx = Math.min(reconnectAttempt, RECONNECT_BACKOFF_SECONDS.length - 1);
        long delaySec = delayOverrideSec != null ? delayOverrideSec : RECONNECT_BACKOFF_SECONDS[idx];
        reconnectAttempt++;
        try {
            reconnectTask = heartbeatExecutor.schedule(() -> {
                if (!manualDisconnect && !isConnected && !isConnecting && expectedGen == connectGeneration) {
                    connectInternal(address, null, true);
                }
            }, delaySec, TimeUnit.SECONDS);
        } catch (Exception ignored) {
        }
    }

    private JSObject buildBatteryObject(Intent intent) {
        JSObject obj = new JSObject();
        if (intent == null) {
            obj.put("level", lastBatteryLevel >= 0 ? lastBatteryLevel : -1);
            obj.put("charging", lastBatteryCharging);
            return obj;
        }
        int level = intent.getIntExtra(BatteryManager.EXTRA_LEVEL, -1);
        int scale = intent.getIntExtra(BatteryManager.EXTRA_SCALE, 100);
        int status = intent.getIntExtra(BatteryManager.EXTRA_STATUS, -1);
        boolean charging = status == BatteryManager.BATTERY_STATUS_CHARGING
                || status == BatteryManager.BATTERY_STATUS_FULL;
        int percent = (level >= 0 && scale > 0)
                ? Math.max(0, Math.min(100, Math.round((level * 100f) / scale)))
                : -1;
        obj.put("level", percent);
        obj.put("charging", charging);
        return obj;
    }

    private void registerBatteryReceiver() {
        if (batteryReceiver != null) return;
        final Context ctx = getContext();
        if (ctx == null) return;
        batteryReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                if (intent == null) return;
                JSObject obj = buildBatteryObject(intent);
                int pct = obj.optInt("level", -1);
                boolean chg = obj.optBoolean("charging", false);
                if (pct >= 0 && (pct != lastBatteryLevel || chg != lastBatteryCharging)) {
                    lastBatteryLevel = pct;
                    lastBatteryCharging = chg;
                    notifyListeners("batteryStatus", obj, true);
                }
            }
        };
        try {
            Intent sticky = ctx.registerReceiver(batteryReceiver, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
            if (sticky != null) {
                JSObject obj = buildBatteryObject(sticky);
                int pct = obj.optInt("level", -1);
                if (pct >= 0) {
                    lastBatteryLevel = pct;
                    lastBatteryCharging = obj.optBoolean("charging", false);
                }
            }
        } catch (Exception ex) {
            Log.w(TAG, "Unable to register battery receiver", ex);
        }
    }

    private void unregisterBatteryReceiver() {
        if (batteryReceiver == null) return;
        try {
            Context ctx = getContext();
            if (ctx != null) {
                ctx.unregisterReceiver(batteryReceiver);
            }
        } catch (Exception ignored) {
        } finally {
            batteryReceiver = null;
        }
    }

    @PluginMethod
    public void getBatteryStatus(PluginCall call) {
        Context ctx = getContext();
        Intent sticky = null;
        if (ctx != null) {
            try {
                sticky = ctx.registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
            } catch (Exception ignored) {
            }
        }
        JSObject obj = buildBatteryObject(sticky);
        int pct = obj.optInt("level", -1);
        if (pct >= 0) {
            lastBatteryLevel = pct;
            lastBatteryCharging = obj.optBoolean("charging", false);
        }
        call.resolve(obj);
    }

    private void applyAodWindowState(final boolean enabled, final float brightness) {
        final Activity activity = getActivity();
        if (activity == null) return;
        activity.runOnUiThread(() -> {
            Window window = activity.getWindow();
            if (window == null) return;
            WindowManager.LayoutParams lp = window.getAttributes();
            if (enabled) {
                window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                lp.screenBrightness = brightness;
            } else {
                window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                lp.screenBrightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE;
            }
            window.setAttributes(lp);
        });
    }

    @PluginMethod
    public void setAodMode(PluginCall call) {
        final boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        Float rawBrightness = call.getFloat("brightness", 0.10f);
        final float clampedBrightness = rawBrightness != null
                ? Math.max(0.02f, Math.min(1.0f, rawBrightness))
                : 0.10f;

        aodEnabled = enabled;
        aodBrightness = clampedBrightness;
        applyAodWindowState(enabled, clampedBrightness);

        JSObject res = new JSObject();
        res.put("ok", true);
        res.put("enabled", enabled);
        call.resolve(res);
    }

    @SuppressWarnings("deprecation")
    @PluginMethod
    public void vibrate(PluginCall call) {
        int rawMs = call.getInt("durationMs", 12);
        final long durationMs = Math.max(5L, Math.min(80L, rawMs));
        try {
            Context ctx = getContext();
            if (ctx != null) {
                Vibrator vibrator = (Vibrator) ctx.getSystemService(Context.VIBRATOR_SERVICE);
                if (vibrator != null && vibrator.hasVibrator()) {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        vibrator.vibrate(VibrationEffect.createOneShot(durationMs, VibrationEffect.DEFAULT_AMPLITUDE));
                    } else {
                        vibrator.vibrate(durationMs);
                    }
                }
            }
        } catch (Exception ignored) {
        }
        JSObject res = new JSObject();
        res.put("ok", true);
        call.resolve(res);
    }

    @PluginMethod
    public void setRotaryVolumeActive(PluginCall call) {
        rotaryVolumeActive = Boolean.TRUE.equals(call.getBoolean("active", true));
        JSObject res = new JSObject();
        res.put("ok", true);
        call.resolve(res);
    }

    private void startHeartbeat(final int expectedGen) {
        stopHeartbeat();
        heartbeatTask = heartbeatExecutor.scheduleWithFixedDelay(() -> {
            if (!isConnected || expectedGen != connectGeneration || manualDisconnect) {
                return;
            }
            try {
                JSONObject ping = new JSONObject();
                ping.put("type", "ping");
                writeJsonLine(ping);
            } catch (Exception ex) {
                Log.w(TAG, "Bluetooth heartbeat failed, closing stale socket", ex);
                closeSocketQuietly();
            }
        }, 25, 25, TimeUnit.SECONDS);
    }

    private void stopHeartbeat() {
        ScheduledFuture<?> task = heartbeatTask;
        heartbeatTask = null;
        if (task != null) {
            task.cancel(false);
        }
    }

    private SharedPreferences getPrefs() {
        return getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    private JSObject buildStatusObject() {
        BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();
        JSObject obj = new JSObject();
        obj.put("available", adapter != null);
        boolean enabled = false;
        try {
            enabled = adapter != null && adapter.isEnabled();
        } catch (SecurityException ignored) {
            enabled = false;
        }
        obj.put("enabled", enabled);
        obj.put("connected", isConnected);
        obj.put("connecting", isConnecting);
        obj.put("deviceName", connectedName != null ? connectedName : JSONObject.NULL);
        obj.put("deviceAddress", connectedAddress != null ? connectedAddress : JSONObject.NULL);
        obj.put("lastError", lastError != null ? lastError : JSONObject.NULL);
        return obj;
    }

    private void emitStatus() {
        notifyListeners("btStatus", buildStatusObject(), true);
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        call.resolve(buildStatusObject());
    }

    @PluginMethod
    public void getPairedDevices(PluginCall call) {
        BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();
        JSObject result = new JSObject();
        JSArray list = new JSArray();

        if (adapter == null) {
            result.put("devices", list);
            result.put("enabled", false);
            call.resolve(result);
            return;
        }

        try {
            result.put("enabled", adapter.isEnabled());
            Set<BluetoothDevice> bonded = adapter.getBondedDevices();
            if (bonded != null) {
                for (BluetoothDevice device : bonded) {
                    JSObject item = new JSObject();
                    String name = device.getName();
                    item.put("name", (name != null && !name.trim().isEmpty()) ? name : device.getAddress());
                    item.put("address", device.getAddress());
                    boolean isPhone = false;
                    BluetoothClass btClass = device.getBluetoothClass();
                    if (btClass != null) {
                        isPhone = btClass.getMajorDeviceClass() == BluetoothClass.Device.Major.PHONE;
                    }
                    item.put("isPhone", isPhone);
                    list.put(item);
                }
            }
            result.put("devices", list);
            call.resolve(result);
        } catch (SecurityException ex) {
            call.reject("Bluetooth permission denied: " + ex.getMessage());
        }
    }

    @PluginMethod
    public void connect(PluginCall call) {
        String address = call.getString("address");
        if (address == null || address.trim().isEmpty()) {
            address = getPrefs().getString(KEY_LAST_ADDRESS, null);
        }
        if (address == null || address.trim().isEmpty()) {
            call.reject("Select your paired phone first");
            return;
        }
        manualDisconnect = false;
        connectInternal(address.trim(), call, false);
    }

    @PluginMethod
    public void disconnect(PluginCall call) {
        manualDisconnect = true;
        connectGeneration++;
        reconnectAttempt = 0;
        cancelReconnect();
        getPrefs().edit().putBoolean(KEY_AUTO_CONNECT, false).apply();
        closeSocketQuietly();
        isConnected = false;
        isConnecting = false;
        lastError = null;
        failAllPendingProxies("Bluetooth disconnected");
        emitStatus();
        call.resolve(buildStatusObject());
    }

    @PluginMethod
    public void sendCommand(PluginCall call) {
        String type = call.getString("type");
        if (type == null || type.trim().isEmpty()) {
            call.reject("Missing command type");
            return;
        }
        if (!isConnected || activeOutput == null) {
            call.reject("Phone Bluetooth not connected");
            return;
        }

        try {
            JSONObject payload = new JSONObject();
            payload.put("type", type);
            if (call.hasOption("percent")) {
                payload.put("percent", call.getInt("percent", 50));
            }
            if (call.hasOption("delta")) {
                payload.put("delta", call.getInt("delta", 0));
            }
            if (call.hasOption("positionMs")) {
                payload.put("positionMs", call.getInt("positionMs", 0));
            }
            writeJsonLine(payload);
            JSObject ok = new JSObject();
            ok.put("ok", true);
            call.resolve(ok);
        } catch (Exception ex) {
            call.reject("Failed to send Bluetooth command: " + ex.getMessage());
        }
    }

    @PluginMethod
    public void proxyHttp(PluginCall call) {
        String url = call.getString("url");
        String method = call.getString("method", "GET");
        JSObject headersObj = call.getObject("headers", new JSObject());
        String body = call.getString("body", null);

        if (url == null || (!url.startsWith("https://api.spotify.com/v1/") && !url.startsWith("https://accounts.spotify.com/api/token"))) {
            call.reject("URL blocked by Spotify Bluetooth bridge");
            return;
        }
        if (!isConnected || activeOutput == null) {
            call.reject("Phone Bluetooth not connected");
            return;
        }

        final String reqId = "req-" + proxyCounter.getAndIncrement() + "-" + System.currentTimeMillis();
        final CompletableFuture<JSObject> future = new CompletableFuture<>();
        pendingProxyCalls.put(reqId, future);

        ioExecutor.execute(() -> {
            try {
                JSONObject payload = new JSONObject();
                payload.put("type", "http_proxy");
                payload.put("id", reqId);
                payload.put("url", url);
                payload.put("method", method != null ? method : "GET");
                JSONObject headersJson = new JSONObject();
                if (headersObj != null) {
                    Iterator<String> keys = headersObj.keys();
                    while (keys.hasNext()) {
                        String k = keys.next();
                        Object v = headersObj.opt(k);
                        if (v != null) {
                            headersJson.put(k, String.valueOf(v));
                        }
                    }
                }
                payload.put("headers", headersJson);
                if (body != null) {
                    payload.put("body", body);
                }
                writeJsonLine(payload);

                JSObject response = future.get(15, TimeUnit.SECONDS);
                call.resolve(response);
            } catch (Exception ex) {
                pendingProxyCalls.remove(reqId);
                call.reject("Bluetooth Spotify bridge failed: " + ex.getMessage());
            }
        });
    }

    private boolean isAllowedSpotifyImageUrl(String url) {
        if (url == null) return false;
        return url.startsWith("https://i.scdn.co/")
                || url.startsWith("https://mosaic.scdn.co/")
                || url.startsWith("https://lineup-images.scdn.co/")
                || url.startsWith("https://seeded-session-images.scdn.co/")
                || url.startsWith("https://image-cdn-ak.spotifycdn.com/")
                || url.startsWith("https://image-cdn-fa.spotifycdn.com/")
                || url.startsWith("https://thisis-images.spotifycdn.com/");
    }

    @PluginMethod
    public void proxyImage(PluginCall call) {
        String url = call.getString("url");
        if (!isAllowedSpotifyImageUrl(url)) {
            call.reject("Image URL blocked by Spotty Bluetooth bridge");
            return;
        }
        if (!isConnected || activeOutput == null) {
            call.reject("Phone Bluetooth not connected");
            return;
        }

        int rawSize = call.getInt("size", 160);
        final int targetSize = Math.max(64, Math.min(200, rawSize));
        final String reqId = "img-" + proxyCounter.getAndIncrement() + "-" + System.currentTimeMillis();
        final CompletableFuture<JSObject> future = new CompletableFuture<>();
        pendingProxyCalls.put(reqId, future);

        ioExecutor.execute(() -> {
            try {
                JSONObject payload = new JSONObject();
                payload.put("type", "image_proxy");
                payload.put("id", reqId);
                payload.put("url", url);
                payload.put("size", targetSize);
                writeJsonLine(payload);

                JSObject response = future.get(12, TimeUnit.SECONDS);
                call.resolve(response);
            } catch (Exception ex) {
                pendingProxyCalls.remove(reqId);
                call.reject("Bluetooth image fetch failed: " + ex.getMessage());
            }
        });
    }

    private void connectInternal(final String address, final PluginCall call, final boolean silentAuto) {
        final int myGen = ++connectGeneration;
        cancelReconnect();
        if (!silentAuto) {
            reconnectAttempt = 0;
        }
        ioExecutor.execute(() -> {
            BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();
            if (adapter == null) {
                lastError = "Bluetooth not available on this watch";
                isConnecting = false;
                emitStatus();
                if (call != null) call.reject(lastError);
                return;
            }

            try {
                if (!adapter.isEnabled()) {
                    lastError = "Turn on Bluetooth on your watch";
                    isConnecting = false;
                    emitStatus();
                    if (call != null) call.reject(lastError);
                    return;
                }
            } catch (SecurityException ex) {
                lastError = "Bluetooth permission required";
                isConnecting = false;
                emitStatus();
                if (call != null) call.reject(lastError);
                return;
            }

            closeSocketQuietly();
            isConnected = false;
            isConnecting = true;
            lastError = null;
            emitStatus();

            BluetoothDevice device;
            try {
                device = adapter.getRemoteDevice(address);
            } catch (IllegalArgumentException ex) {
                lastError = "Invalid Bluetooth address";
                isConnecting = false;
                emitStatus();
                if (call != null) call.reject(lastError);
                return;
            }

            String devName = address;
            try {
                if (device.getName() != null && !device.getName().trim().isEmpty()) {
                    devName = device.getName();
                }
            } catch (SecurityException ignored) {
            }

            BluetoothSocket socket = null;
            try {
                try {
                    adapter.cancelDiscovery();
                } catch (SecurityException ignored) {
                }

                // Try secure RFCOMM first, then insecure RFCOMM (best Android 8.0 <-> Android phone compatibility)
                try {
                    socket = device.createRfcommSocketToServiceRecord(SERVICE_UUID);
                    socket.connect();
                } catch (IOException secureEx) {
                    Log.w(TAG, "Secure RFCOMM connect failed, trying insecure RFCOMM", secureEx);
                    if (socket != null) {
                        try { socket.close(); } catch (IOException ignored) {}
                    }
                    socket = device.createInsecureRfcommSocketToServiceRecord(SERVICE_UUID);
                    socket.connect();
                }

                if (myGen != connectGeneration || manualDisconnect) {
                    try { socket.close(); } catch (IOException ignored) {}
                    return;
                }

                activeSocket = socket;
                activeOutput = socket.getOutputStream();
                isConnected = true;
                isConnecting = false;
                reconnectAttempt = 0;
                connectedName = devName;
                connectedAddress = address;
                lastError = null;

                getPrefs().edit()
                        .putString(KEY_LAST_ADDRESS, address)
                        .putString(KEY_LAST_NAME, devName)
                        .putBoolean(KEY_AUTO_CONNECT, true)
                        .apply();

                emitStatus();
                if (call != null) {
                    call.resolve(buildStatusObject());
                }

                // Ask phone companion to immediately send current playback + volume state
                try {
                    JSONObject hello = new JSONObject();
                    hello.put("type", "hello");
                    writeJsonLine(hello);
                } catch (Exception ignored) {
                }

                startHeartbeat(myGen);
                readLoop(socket, address, myGen);
            } catch (Exception ex) {
                if (socket != null) {
                    try { socket.close(); } catch (IOException ignored) {}
                }
                isConnected = false;
                isConnecting = false;
                if (!silentAuto) {
                    lastError = "Open Spotty Companion on " + devName + " first";
                }
                emitStatus();
                if (call != null) {
                    call.reject(lastError != null ? lastError : "Bluetooth connection failed");
                }
                if (silentAuto && myGen == connectGeneration) {
                    scheduleReconnect(address, myGen, null);
                }
            }
        });
    }

    private void readLoop(BluetoothSocket socket, String address, int myGen) {
        try (BufferedReader reader = new BufferedReader(
                new InputStreamReader(socket.getInputStream(), StandardCharsets.UTF_8), 65536)) {
            String line;
            while (myGen == connectGeneration && !manualDisconnect && (line = reader.readLine()) != null) {
                if (line.trim().isEmpty()) continue;
                handleIncomingLine(line);
            }
        } catch (IOException ex) {
            Log.d(TAG, "Bluetooth read loop ended: " + ex.getMessage());
        } finally {
            if (myGen == connectGeneration) {
                stopHeartbeat();
                closeSocketQuietly();
                isConnected = false;
                isConnecting = false;
                failAllPendingProxies("Bluetooth connection lost");
                emitStatus();

                // Bounded exponential-backoff auto-reconnect (4s -> 8s -> 16s -> 30s) unless manually disconnected
                if (!manualDisconnect && getPrefs().getBoolean(KEY_AUTO_CONNECT, false)) {
                    scheduleReconnect(address, myGen, null);
                }
            }
        }
    }

    private void handleIncomingLine(String line) {
        try {
            JSONObject msg = new JSONObject(line);
            String type = msg.optString("type", "");
            if ("state".equals(type)) {
                JSObject stateObj = JSObject.fromJSONObject(msg);
                notifyListeners("btState", stateObj, true);
            } else if ("config".equals(type)) {
                JSObject cfgObj = JSObject.fromJSONObject(msg);
                notifyListeners("btConfig", cfgObj, true);
            } else if ("http_response".equals(type)) {
                String id = msg.optString("id", "");
                CompletableFuture<JSObject> future = pendingProxyCalls.remove(id);
                if (future != null) {
                    JSObject resp = new JSObject();
                    resp.put("status", msg.optInt("status", 502));
                    resp.put("body", msg.optString("body", ""));
                    future.complete(resp);
                }
            } else if ("image_response".equals(type)) {
                String id = msg.optString("id", "");
                CompletableFuture<JSObject> future = pendingProxyCalls.remove(id);
                if (future != null) {
                    JSObject resp = new JSObject();
                    resp.put("dataUrl", msg.optString("dataUrl", ""));
                    future.complete(resp);
                }
            }
        } catch (Exception ex) {
            Log.w(TAG, "Malformed Bluetooth message ignored", ex);
        }
    }

    private void writeJsonLine(JSONObject payload) throws IOException {
        byte[] data = (payload.toString() + "\n").getBytes(StandardCharsets.UTF_8);
        synchronized (writeLock) {
            OutputStream out = activeOutput;
            if (out == null) {
                throw new IOException("Bluetooth stream closed");
            }
            out.write(data);
            out.flush();
        }
    }

    private void closeSocketQuietly() {
        synchronized (writeLock) {
            if (activeOutput != null) {
                try { activeOutput.close(); } catch (IOException ignored) {}
                activeOutput = null;
            }
            if (activeSocket != null) {
                try { activeSocket.close(); } catch (IOException ignored) {}
                activeSocket = null;
            }
        }
    }

    private void failAllPendingProxies(String reason) {
        for (String key : pendingProxyCalls.keySet()) {
            CompletableFuture<JSObject> f = pendingProxyCalls.remove(key);
            if (f != null) {
                f.completeExceptionally(new IOException(reason));
            }
        }
    }
}
