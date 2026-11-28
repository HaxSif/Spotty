package com.pulse466.companion;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothServerSocket;
import android.bluetooth.BluetoothSocket;
import android.content.BroadcastReceiver;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.AudioManager;
import android.media.MediaMetadata;
import android.media.session.MediaController;
import android.media.session.MediaSessionManager;
import android.media.session.PlaybackState;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.Build;
import android.os.IBinder;
import android.os.SystemClock;
import android.provider.Settings;
import android.util.Base64;
import android.util.Log;
import android.view.KeyEvent;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

public class BluetoothBridgeService extends Service {
    private static final String TAG = "PulseBridgeService";
    public static final UUID SERVICE_UUID = UUID.fromString("7c5d3a10-4660-4b8e-9a12-8b9f12340466");
    private static final String SERVICE_NAME = "Pulse466Bridge";
    private static final String CHANNEL_ID = "pulse466_bridge_channel";
    private static final int NOTIF_ID = 4661;
    private static final int MAX_HTTP_BODY_BYTES = 262144; // 256 KB cap

    public interface StatusListener {
        void onStatusUpdated();
    }

    private static volatile BluetoothBridgeService instance = null;
    private static volatile StatusListener statusListener = null;

    private static volatile boolean running = false;
    private static volatile String connectedWatchName = null;
    private static volatile String lastTrackLabel = "Waiting for music...";
    private static volatile int lastVolumePercent = 0;
    private static final AtomicInteger proxiedCount = new AtomicInteger(0);

    private final ExecutorService acceptExecutor = Executors.newSingleThreadExecutor();
    private final ExecutorService proxyExecutor = Executors.newCachedThreadPool();
    private final ScheduledExecutorService syncScheduler = Executors.newSingleThreadScheduledExecutor();
    private final Object writeLock = new Object();

    private volatile BluetoothServerSocket serverSocket = null;
    private volatile BluetoothSocket clientSocket = null;
    private volatile OutputStream clientOutput = null;
    private volatile String lastSentArtworkKey = "";

    private AudioManager audioManager;
    private BroadcastReceiver volumeReceiver;

    public static void setStatusListener(StatusListener listener) {
        statusListener = listener;
    }

    public static boolean isRunning() {
        return running;
    }

    public static String getConnectedWatchName() {
        return connectedWatchName;
    }

    public static String getLastTrackLabel() {
        return lastTrackLabel;
    }

    public static int getLastVolumePercent() {
        return lastVolumePercent;
    }

    public static int getProxiedCount() {
        return proxiedCount.get();
    }

    public static void notifyMediaSessionChanged() {
        BluetoothBridgeService svc = instance;
        if (svc != null) {
            svc.pushStateNow(false);
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        audioManager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        lastVolumePercent = readMediaVolumePercent();
        createNotificationChannel();
        registerVolumeReceiver();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        Notification notification = buildNotification("Listening for Spotty Watch...");
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIF_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE);
        } else {
            startForeground(NOTIF_ID, notification);
        }

        if (!running) {
            running = true;
            notifyUi();
            startServerLoop();
            syncScheduler.scheduleWithFixedDelay(() -> {
                if (clientOutput != null) {
                    pushStateNow(false);
                }
            }, 2, 2, TimeUnit.SECONDS);
        }
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        running = false;
        connectedWatchName = null;
        instance = null;
        if (volumeReceiver != null) {
            try {
                unregisterReceiver(volumeReceiver);
            } catch (IllegalArgumentException ignored) {
            }
            volumeReceiver = null;
        }
        closeClientQuietly();
        closeServerQuietly();
        syncScheduler.shutdownNow();
        acceptExecutor.shutdownNow();
        proxyExecutor.shutdownNow();
        notifyUi();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID,
                    "Spotty Companion Bridge",
                    NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("Keeps Bluetooth media & volume bridge active for your Spotty Watch");
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm != null) {
                nm.createNotificationChannel(channel);
            }
        }
    }

    private Notification buildNotification(String subtitle) {
        Intent openIntent = new Intent(this, MainActivity.class);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            piFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent contentIntent = PendingIntent.getActivity(this, 0, openIntent, piFlags);

        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);

        return builder
                .setContentTitle("Spotty Companion")
                .setContentText(subtitle)
                .setSmallIcon(R.drawable.ic_pulse_companion)
                .setOngoing(true)
                .setContentIntent(contentIntent)
                .build();
    }

    private void updateNotification(String subtitle) {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.notify(NOTIF_ID, buildNotification(subtitle));
        }
    }

    private void registerVolumeReceiver() {
        volumeReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                lastVolumePercent = readMediaVolumePercent();
                notifyUi();
                if (clientOutput != null) {
                    pushStateNow(false);
                }
            }
        };
        IntentFilter filter = new IntentFilter("android.media.VOLUME_CHANGED_ACTION");
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(volumeReceiver, filter, Context.RECEIVER_EXPORTED);
        } else {
            registerReceiver(volumeReceiver, filter);
        }
    }

    private void startServerLoop() {
        acceptExecutor.execute(() -> {
            while (running) {
                BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();
                if (adapter == null || !adapter.isEnabled()) {
                    sleepQuietly(3000);
                    continue;
                }

                try {
                    try {
                        serverSocket = adapter.listenUsingRfcommWithServiceRecord(SERVICE_NAME, SERVICE_UUID);
                    } catch (IOException secureErr) {
                        Log.w(TAG, "Secure server socket failed, falling back to insecure RFCOMM", secureErr);
                        serverSocket = adapter.listenUsingInsecureRfcommWithServiceRecord(SERVICE_NAME, SERVICE_UUID);
                    }

                    updateNotification("Waiting for Spotty Watch...");
                    BluetoothSocket accepted = serverSocket.accept();
                    closeServerQuietly();

                    if (accepted != null && running) {
                        handleConnectedWatch(accepted);
                    }
                } catch (SecurityException secEx) {
                    Log.e(TAG, "Missing BLUETOOTH_CONNECT permission", secEx);
                    updateNotification("Grant Bluetooth permission in Spotty Companion");
                    sleepQuietly(4000);
                } catch (IOException ioEx) {
                    Log.d(TAG, "Accept loop restarting: " + ioEx.getMessage());
                    closeServerQuietly();
                    sleepQuietly(1500);
                }
            }
        });
    }

    private void handleConnectedWatch(BluetoothSocket socket) {
        closeClientQuietly();
        clientSocket = socket;
        lastSentArtworkKey = "";

        String watchName = "Spotty Watch";
        try {
            if (socket.getRemoteDevice() != null && socket.getRemoteDevice().getName() != null) {
                watchName = socket.getRemoteDevice().getName();
            }
        } catch (SecurityException ignored) {
        }
        connectedWatchName = watchName;
        updateNotification("Connected to " + watchName);
        notifyUi();

        try {
            clientOutput = socket.getOutputStream();
            pushStateNow(true);

            try (BufferedReader reader = new BufferedReader(
                    new InputStreamReader(socket.getInputStream(), StandardCharsets.UTF_8), 65536)) {
                String line;
                while (running && (line = reader.readLine()) != null) {
                    if (line.trim().isEmpty()) continue;
                    handleWatchCommand(line);
                }
            }
        } catch (IOException ex) {
            Log.d(TAG, "Watch disconnected: " + ex.getMessage());
        } finally {
            closeClientQuietly();
            connectedWatchName = null;
            lastSentArtworkKey = "";
            updateNotification("Listening for Spotty Watch...");
            notifyUi();
        }
    }

    private void handleWatchCommand(String line) {
        try {
            JSONObject msg = new JSONObject(line);
            String type = msg.optString("type", "");
            switch (type) {
                case "hello":
                    lastSentArtworkKey = "";
                    pushStateNow(true);
                    break;
                case "set_volume":
                    setMediaVolumePercent(msg.optInt("percent", 50));
                    pushStateNow(false);
                    break;
                case "adjust_volume":
                    adjustMediaVolumePercent(msg.optInt("delta", 0));
                    pushStateNow(false);
                    break;
                case "play":
                    controlMedia("play", 0);
                    break;
                case "pause":
                    controlMedia("pause", 0);
                    break;
                case "toggle":
                    controlMedia("toggle", 0);
                    break;
                case "next":
                    controlMedia("next", 0);
                    break;
                case "previous":
                    controlMedia("previous", 0);
                    break;
                case "seek":
                    controlMedia("seek", msg.optLong("positionMs", 0));
                    break;
                case "http_proxy":
                    proxyExecutor.execute(() -> handleHttpProxy(msg));
                    break;
                case "image_proxy":
                    proxyExecutor.execute(() -> handleImageProxy(msg));
                    break;
                default:
                    break;
            }
        } catch (Exception ex) {
            Log.w(TAG, "Invalid command JSON from watch", ex);
        }
    }

    private void handleHttpProxy(JSONObject req) {
        String id = req.optString("id", "");
        String urlStr = req.optString("url", "");
        String method = req.optString("method", "GET").toUpperCase();
        String body = req.has("body") && !req.isNull("body") ? req.optString("body", null) : null;
        JSONObject headers = req.optJSONObject("headers");

        // Strict allowlist: ONLY Spotify Web API & OAuth token endpoints may be proxied
        boolean allowed = urlStr.startsWith("https://api.spotify.com/v1/")
                || urlStr.startsWith("https://accounts.spotify.com/api/token");
        if (!allowed) {
            sendHttpResponse(id, 403, "{\"error\":{\"message\":\"URL blocked by companion allowlist\"}}");
            return;
        }

        HttpURLConnection conn = null;
        try {
            URL url = new URL(urlStr);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod(method);
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(12000);

            if (headers != null) {
                Iterator<String> keys = headers.keys();
                while (keys.hasNext()) {
                    String k = keys.next();
                    String v = headers.optString(k, "");
                    if (!k.isEmpty() && !v.isEmpty()) {
                        conn.setRequestProperty(k, v);
                    }
                }
            }

            if ("POST".equals(method) || "PUT".equals(method) || "DELETE".equals(method)) {
                byte[] outBytes = body != null ? body.getBytes(StandardCharsets.UTF_8) : new byte[0];
                if (body != null || "PUT".equals(method) || "POST".equals(method)) {
                    conn.setDoOutput(true);
                    conn.setFixedLengthStreamingMode(outBytes.length);
                    try (OutputStream os = conn.getOutputStream()) {
                        if (outBytes.length > 0) {
                            os.write(outBytes);
                        }
                    }
                }
            }

            int status = conn.getResponseCode();
            InputStream stream = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
            String respBody = "";
            if (stream != null) {
                ByteArrayOutputStream baos = new ByteArrayOutputStream();
                byte[] buf = new byte[4096];
                int n;
                int total = 0;
                while ((n = stream.read(buf)) != -1 && total < MAX_HTTP_BODY_BYTES) {
                    int take = Math.min(n, MAX_HTTP_BODY_BYTES - total);
                    baos.write(buf, 0, take);
                    total += take;
                }
                stream.close();
                respBody = new String(baos.toByteArray(), StandardCharsets.UTF_8);
            }

            proxiedCount.incrementAndGet();
            notifyUi();
            sendHttpResponse(id, status, respBody);
        } catch (Exception ex) {
            sendHttpResponse(id, 503, "{\"error\":{\"message\":\"Phone offline or Spotify unreachable\"}}");
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
    }

    private void sendHttpResponse(String id, int status, String body) {
        try {
            JSONObject resp = new JSONObject();
            resp.put("type", "http_response");
            resp.put("id", id);
            resp.put("status", status);
            resp.put("body", body != null ? body : "");
            writeJsonLine(resp);
        } catch (Exception ignored) {
        }
    }

    private boolean isAllowedSpotifyImageUrl(String urlStr) {
        if (urlStr == null) return false;
        return urlStr.startsWith("https://i.scdn.co/")
                || urlStr.startsWith("https://mosaic.scdn.co/")
                || urlStr.startsWith("https://lineup-images.scdn.co/")
                || urlStr.startsWith("https://seeded-session-images.scdn.co/")
                || urlStr.startsWith("https://image-cdn-ak.spotifycdn.com/")
                || urlStr.startsWith("https://image-cdn-fa.spotifycdn.com/")
                || urlStr.startsWith("https://thisis-images.spotifycdn.com/");
    }

    private String fetchAndEncodeSpotifyImage(String urlStr) {
        if (!isAllowedSpotifyImageUrl(urlStr)) return "";
        HttpURLConnection conn = null;
        try {
            URL url = new URL(urlStr);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(8000);
            conn.setReadTimeout(8000);
            int status = conn.getResponseCode();
            if (status < 200 || status >= 300) return "";
            try (InputStream is = conn.getInputStream()) {
                Bitmap bmp = BitmapFactory.decodeStream(is);
                if (bmp == null) return "";
                String b64 = encodeArtworkThumbnail(bmp);
                bmp.recycle();
                return b64 != null ? ("data:image/jpeg;base64," + b64) : "";
            }
        } catch (Exception ex) {
            return "";
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private void handleImageProxy(JSONObject req) {
        String id = req.optString("id", "");
        String urlStr = req.optString("url", "");
        String dataUrl = fetchAndEncodeSpotifyImage(urlStr);
        try {
            JSONObject resp = new JSONObject();
            resp.put("type", "image_response");
            resp.put("id", id);
            resp.put("dataUrl", dataUrl);
            writeJsonLine(resp);
        } catch (Exception ignored) {
        }
    }

    private MediaController getActiveMediaController() {
        try {
            MediaSessionManager msm = (MediaSessionManager) getSystemService(Context.MEDIA_SESSION_SERVICE);
            if (msm == null) return null;
            ComponentName listener = new ComponentName(this, PulseMediaListenerService.class);
            List<MediaController> controllers = msm.getActiveSessions(listener);
            if (controllers == null || controllers.isEmpty()) return null;

            MediaController spotify = null;
            MediaController playing = null;
            for (MediaController mc : controllers) {
                String pkg = mc.getPackageName();
                PlaybackState ps = mc.getPlaybackState();
                boolean isPlayingNow = ps != null && ps.getState() == PlaybackState.STATE_PLAYING;
                if ("com.spotify.music".equals(pkg)) {
                    spotify = mc;
                    if (isPlayingNow) return mc;
                }
                if (isPlayingNow && playing == null) {
                    playing = mc;
                }
            }
            if (spotify != null) return spotify;
            if (playing != null) return playing;
            return controllers.get(0);
        } catch (SecurityException ex) {
            return null;
        }
    }

    private void controlMedia(String action, long positionMs) {
        MediaController mc = getActiveMediaController();
        if (mc != null) {
            MediaController.TransportControls controls = mc.getTransportControls();
            PlaybackState ps = mc.getPlaybackState();
            boolean isPlayingNow = ps != null && ps.getState() == PlaybackState.STATE_PLAYING;
            switch (action) {
                case "play":
                    controls.play();
                    break;
                case "pause":
                    controls.pause();
                    break;
                case "toggle":
                    if (isPlayingNow) controls.pause();
                    else controls.play();
                    break;
                case "next":
                    controls.skipToNext();
                    break;
                case "previous":
                    controls.skipToPrevious();
                    break;
                case "seek":
                    controls.seekTo(Math.max(0, positionMs));
                    break;
                default:
                    break;
            }
        } else {
            // Fallback when Notification Access is not granted yet: standard Android media key events
            int keyCode = -1;
            if ("play".equals(action)) keyCode = KeyEvent.KEYCODE_MEDIA_PLAY;
            else if ("pause".equals(action)) keyCode = KeyEvent.KEYCODE_MEDIA_PAUSE;
            else if ("toggle".equals(action)) keyCode = KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE;
            else if ("next".equals(action)) keyCode = KeyEvent.KEYCODE_MEDIA_NEXT;
            else if ("previous".equals(action)) keyCode = KeyEvent.KEYCODE_MEDIA_PREVIOUS;
            if (keyCode != -1 && audioManager != null) {
                long now = SystemClock.uptimeMillis();
                audioManager.dispatchMediaKeyEvent(new KeyEvent(now, now, KeyEvent.ACTION_DOWN, keyCode, 0));
                audioManager.dispatchMediaKeyEvent(new KeyEvent(now, now, KeyEvent.ACTION_UP, keyCode, 0));
            }
        }
        syncScheduler.schedule(() -> pushStateNow(false), 300, TimeUnit.MILLISECONDS);
    }

    private int readMediaVolumePercent() {
        if (audioManager == null) return 50;
        int max = audioManager.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
        int cur = audioManager.getStreamVolume(AudioManager.STREAM_MUSIC);
        if (max <= 0) return 0;
        return Math.max(0, Math.min(100, Math.round((cur * 100f) / max)));
    }

    private void setMediaVolumePercent(int percent) {
        if (audioManager == null) return;
        int clamped = Math.max(0, Math.min(100, percent));
        int max = audioManager.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
        if (max <= 0) return;
        int targetIndex = Math.round((clamped / 100f) * max);
        audioManager.setStreamVolume(AudioManager.STREAM_MUSIC, targetIndex, 0);
        lastVolumePercent = readMediaVolumePercent();
        notifyUi();
    }

    private void adjustMediaVolumePercent(int delta) {
        setMediaVolumePercent(readMediaVolumePercent() + delta);
    }

    private boolean isPhoneOnline() {
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return false;
            Network active = cm.getActiveNetwork();
            if (active == null) return false;
            NetworkCapabilities caps = cm.getNetworkCapabilities(active);
            return caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
        } catch (Exception ex) {
            return false;
        }
    }

    private String getFriendlyPhoneName() {
        try {
            String custom = Settings.Global.getString(getContentResolver(), "device_name");
            if (custom != null && !custom.trim().isEmpty()) {
                return custom.trim();
            }
        } catch (Exception ignored) {
        }
        return Build.MODEL != null && !Build.MODEL.trim().isEmpty() ? Build.MODEL : "Galaxy Phone";
    }

    private void pushStateNow(boolean forceArtwork) {
        if (clientOutput == null) return;
        try {
            JSONObject state = new JSONObject();
            state.put("type", "state");
            state.put("connected", true);
            state.put("deviceName", getFriendlyPhoneName());

            int vol = readMediaVolumePercent();
            lastVolumePercent = vol;
            state.put("volumePercent", vol);
            state.put("hasInternet", isPhoneOnline());

            MediaController mc = getActiveMediaController();
            if (mc != null) {
                MediaMetadata meta = mc.getMetadata();
                PlaybackState ps = mc.getPlaybackState();
                boolean isPlayingNow = ps != null && ps.getState() == PlaybackState.STATE_PLAYING;
                String title = meta != null ? meta.getString(MediaMetadata.METADATA_KEY_TITLE) : null;
                String artist = meta != null ? meta.getString(MediaMetadata.METADATA_KEY_ARTIST) : null;
                String album = meta != null ? meta.getString(MediaMetadata.METADATA_KEY_ALBUM) : null;
                long durationMs = meta != null ? meta.getLong(MediaMetadata.METADATA_KEY_DURATION) : 0L;
                long progressMs = 0L;
                if (ps != null) {
                    progressMs = ps.getPosition();
                    if (isPlayingNow && ps.getLastPositionUpdateTime() > 0) {
                        long elapsed = SystemClock.elapsedRealtime() - ps.getLastPositionUpdateTime();
                        progressMs = Math.max(0, progressMs + (long) (elapsed * ps.getPlaybackSpeed()));
                    }
                    if (durationMs > 0) {
                        progressMs = Math.min(durationMs, progressMs);
                    }
                }

                state.put("hasMediaSession", true);
                state.put("isPlaying", isPlayingNow);
                state.put("title", title != null && !title.isEmpty() ? title : "Playing on " + getFriendlyPhoneName());
                state.put("artist", artist != null ? artist : "");
                state.put("album", album != null ? album : "");
                state.put("durationMs", Math.max(0, durationMs));
                state.put("progressMs", Math.max(0, progressMs));

                lastTrackLabel = (title != null && !title.isEmpty())
                        ? (artist != null && !artist.isEmpty() ? title + " · " + artist : title)
                        : "Active media session";

                String trackKey = (title != null ? title : "") + "|" + (artist != null ? artist : "");
                if ((forceArtwork || !trackKey.equals(lastSentArtworkKey)) && meta != null) {
                    Bitmap art = meta.getBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART);
                    if (art == null) {
                        art = meta.getBitmap(MediaMetadata.METADATA_KEY_ART);
                    }
                    if (art == null) {
                        art = meta.getBitmap(MediaMetadata.METADATA_KEY_DISPLAY_ICON);
                    }
                    if (art != null) {
                        String encoded = encodeArtworkThumbnail(art);
                        if (encoded != null) {
                            state.put("artworkBase64", encoded);
                            lastSentArtworkKey = trackKey;
                        }
                    } else {
                        String artUri = meta.getString(MediaMetadata.METADATA_KEY_ALBUM_ART_URI);
                        if (artUri == null || artUri.isEmpty()) {
                            artUri = meta.getString(MediaMetadata.METADATA_KEY_ART_URI);
                        }
                        if (artUri != null && isAllowedSpotifyImageUrl(artUri)) {
                            final String uriToFetch = artUri;
                            final String keySnapshot = trackKey;
                            final long progressSnapshot = Math.max(0, progressMs);
                            final long durationSnapshot = Math.max(0, durationMs);
                            final boolean playingSnapshot = isPlayingNow;
                            final String titleSnapshot = title != null ? title : "";
                            final String artistSnapshot = artist != null ? artist : "";
                            final String albumSnapshot = album != null ? album : "";
                            lastSentArtworkKey = keySnapshot;
                            proxyExecutor.execute(() -> {
                                String dataUrl = fetchAndEncodeSpotifyImage(uriToFetch);
                                if (!dataUrl.isEmpty() && dataUrl.startsWith("data:image/jpeg;base64,")) {
                                    try {
                                        JSONObject artState = new JSONObject();
                                        artState.put("type", "state");
                                        artState.put("connected", true);
                                        artState.put("deviceName", getFriendlyPhoneName());
                                        artState.put("volumePercent", readMediaVolumePercent());
                                        artState.put("hasInternet", isPhoneOnline());
                                        artState.put("hasMediaSession", true);
                                        artState.put("isPlaying", playingSnapshot);
                                        artState.put("title", titleSnapshot);
                                        artState.put("artist", artistSnapshot);
                                        artState.put("album", albumSnapshot);
                                        artState.put("durationMs", durationSnapshot);
                                        artState.put("progressMs", progressSnapshot);
                                        artState.put("artworkBase64", dataUrl.substring("data:image/jpeg;base64,".length()));
                                        writeJsonLine(artState);
                                    } catch (Exception ignored) {
                                    }
                                }
                            });
                        } else {
                            lastSentArtworkKey = trackKey;
                        }
                    }
                }
            } else {
                state.put("hasMediaSession", false);
                state.put("isPlaying", audioManager != null && audioManager.isMusicActive());
                state.put("title", "");
                state.put("artist", "");
                state.put("album", "");
                state.put("durationMs", 0);
                state.put("progressMs", 0);
            }

            writeJsonLine(state);
            notifyUi();
        } catch (Exception ex) {
            Log.d(TAG, "Error pushing state to watch: " + ex.getMessage());
        }
    }

    private String encodeArtworkThumbnail(Bitmap bitmap) {
        try {
            Bitmap scaled = Bitmap.createScaledBitmap(bitmap, 180, 180, true);
            ByteArrayOutputStream baos = new ByteArrayOutputStream();
            scaled.compress(Bitmap.CompressFormat.JPEG, 72, baos);
            if (scaled != bitmap) {
                scaled.recycle();
            }
            return Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP);
        } catch (Exception ex) {
            return null;
        }
    }

    private void writeJsonLine(JSONObject payload) throws IOException {
        byte[] bytes = (payload.toString() + "\n").getBytes(StandardCharsets.UTF_8);
        synchronized (writeLock) {
            OutputStream out = clientOutput;
            if (out == null) throw new IOException("No watch connected");
            out.write(bytes);
            out.flush();
        }
    }

    private void closeClientQuietly() {
        synchronized (writeLock) {
            if (clientOutput != null) {
                try { clientOutput.close(); } catch (IOException ignored) {}
                clientOutput = null;
            }
            if (clientSocket != null) {
                try { clientSocket.close(); } catch (IOException ignored) {}
                clientSocket = null;
            }
        }
    }

    private void closeServerQuietly() {
        if (serverSocket != null) {
            try { serverSocket.close(); } catch (IOException ignored) {}
            serverSocket = null;
        }
    }

    private void sleepQuietly(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException ignored) {
        }
    }

    private void notifyUi() {
        StatusListener listener = statusListener;
        if (listener != null) {
            listener.onStatusUpdated();
        }
    }
}
