package com.pulse466.companion;

import android.Manifest;
import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.Process;
import android.provider.Settings;
import android.text.InputType;
import android.view.Gravity;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import java.util.ArrayList;
import java.util.List;

public class MainActivity extends Activity {
    private static final int REQ_PERMISSIONS = 4660;

    private TextView statusTitle;
    private TextView statusSub;
    private TextView liveTrackText;
    private TextView liveVolumeText;
    private Button btPermBtn;
    private Button mediaPermBtn;
    private Button batteryBtn;
    private Button toggleBridgeBtn;
    private EditText clientIdInput;
    private TextView clientIdStatusText;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        buildUi();
        BluetoothBridgeService.setStatusListener(() -> runOnUiThread(this::refreshUi));
        refreshUi();

        // Auto-start bridge if Bluetooth permission is already granted
        if (hasBluetoothPermission() && !BluetoothBridgeService.isRunning()) {
            startBridgeService();
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        refreshUi();
    }

    @Override
    protected void onDestroy() {
        BluetoothBridgeService.setStatusListener(null);
        super.onDestroy();
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        refreshUi();
        if (hasBluetoothPermission() && !BluetoothBridgeService.isRunning()) {
            startBridgeService();
        }
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private GradientDrawable roundedBox(int fillColor, int strokeColor, int radiusDp) {
        GradientDrawable gd = new GradientDrawable();
        gd.setColor(fillColor);
        gd.setCornerRadius(dp(radiusDp));
        if (strokeColor != 0) {
            gd.setStroke(dp(1), strokeColor);
        }
        return gd;
    }

    private void buildUi() {
        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(Color.parseColor("#0A0B0D"));

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(dp(20), dp(44), dp(20), dp(32));
        scroll.addView(root);

        TextView header = new TextView(this);
        header.setText("Spotty Companion");
        header.setTextColor(Color.WHITE);
        header.setTextSize(24);
        header.setTypeface(Typeface.DEFAULT_BOLD);
        root.addView(header);

        TextView subtitle = new TextView(this);
        subtitle.setText("Offline Bluetooth media, phone volume & Spotify bridge for your 466×466 watch.");
        subtitle.setTextColor(Color.parseColor("#9AA2AE"));
        subtitle.setTextSize(14);
        subtitle.setPadding(0, dp(6), 0, dp(20));
        root.addView(subtitle);

        // Status Card
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackground(roundedBox(Color.parseColor("#14171D"), Color.parseColor("#262B35"), 18));
        card.setPadding(dp(18), dp(18), dp(18), dp(18));
        root.addView(card);

        statusTitle = new TextView(this);
        statusTitle.setTextColor(Color.parseColor("#1DB954"));
        statusTitle.setTextSize(18);
        statusTitle.setTypeface(Typeface.DEFAULT_BOLD);
        card.addView(statusTitle);

        statusSub = new TextView(this);
        statusSub.setTextColor(Color.parseColor("#B8C0CC"));
        statusSub.setTextSize(13);
        statusSub.setPadding(0, dp(6), 0, dp(12));
        card.addView(statusSub);

        liveTrackText = new TextView(this);
        liveTrackText.setTextColor(Color.WHITE);
        liveTrackText.setTextSize(14);
        liveTrackText.setPadding(0, dp(4), 0, dp(4));
        card.addView(liveTrackText);

        liveVolumeText = new TextView(this);
        liveVolumeText.setTextColor(Color.parseColor("#9AA2AE"));
        liveVolumeText.setTextSize(13);
        card.addView(liveVolumeText);

        // Start / Stop Bridge Button
        toggleBridgeBtn = createActionButton("Start Bluetooth Bridge", Color.parseColor("#1DB954"), Color.BLACK);
        LinearLayout.LayoutParams toggleParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, dp(54));
        toggleParams.topMargin = dp(18);
        toggleBridgeBtn.setLayoutParams(toggleParams);
        toggleBridgeBtn.setOnClickListener(v -> {
            if (BluetoothBridgeService.isRunning()) {
                stopService(new Intent(this, BluetoothBridgeService.class));
                refreshUi();
            } else {
                if (!hasBluetoothPermission()) {
                    requestRuntimePermissions();
                } else {
                    startBridgeService();
                }
            }
        });
        root.addView(toggleBridgeBtn);

        // Kill App Completely Button (stops bridge, removes from Recents, terminates process)
        Button killAppBtn = createActionButton("Kill App Completely (Save Battery)", Color.parseColor("#2A1418"), Color.parseColor("#FCA5A5"));
        killAppBtn.setBackground(roundedBox(Color.parseColor("#2A1418"), Color.parseColor("#7F1D1D"), 14));
        LinearLayout.LayoutParams killParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, dp(48));
        killParams.topMargin = dp(10);
        killAppBtn.setLayoutParams(killParams);
        killAppBtn.setOnClickListener(v -> killCompanionCompletely());
        root.addView(killAppBtn);

        TextView stepsTitle = new TextView(this);
        stepsTitle.setText("One-Time Android Setup");
        stepsTitle.setTextColor(Color.WHITE);
        stepsTitle.setTextSize(16);
        stepsTitle.setTypeface(Typeface.DEFAULT_BOLD);
        stepsTitle.setPadding(0, dp(26), 0, dp(12));
        root.addView(stepsTitle);

        btPermBtn = createStepButton();
        btPermBtn.setOnClickListener(v -> requestRuntimePermissions());
        root.addView(btPermBtn);

        mediaPermBtn = createStepButton();
        mediaPermBtn.setOnClickListener(v -> {
            startActivity(new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS));
        });
        root.addView(mediaPermBtn);

        batteryBtn = createStepButton();
        batteryBtn.setOnClickListener(v -> openBatteryOptimizationSettings());
        root.addView(batteryBtn);

        // Optional Own Spotify Credentials Card (syncs PKCE Client ID to Watch over Bluetooth)
        TextView credTitle = new TextView(this);
        credTitle.setText("Spotify Credentials (Optional)");
        credTitle.setTextColor(Color.WHITE);
        credTitle.setTextSize(16);
        credTitle.setTypeface(Typeface.DEFAULT_BOLD);
        credTitle.setPadding(0, dp(22), 0, dp(10));
        root.addView(credTitle);

        LinearLayout credCard = new LinearLayout(this);
        credCard.setOrientation(LinearLayout.VERTICAL);
        credCard.setBackground(roundedBox(Color.parseColor("#14171D"), Color.parseColor("#262B35"), 18));
        credCard.setPadding(dp(16), dp(16), dp(16), dp(16));
        root.addView(credCard);

        TextView credDesc = new TextView(this);
        credDesc.setText("Use your own Spotify Developer Client ID instead of the built-in default (PKCE — no client secret needed). Add this Redirect URI in your Spotify Dashboard:");
        credDesc.setTextColor(Color.parseColor("#9AA2AE"));
        credDesc.setTextSize(13);
        credDesc.setPadding(0, 0, 0, dp(10));
        credCard.addView(credDesc);

        Button copyRedirectBtn = new Button(this);
        copyRedirectBtn.setAllCaps(false);
        copyRedirectBtn.setText("Redirect URI: pulse466://callback  (Tap to Copy)");
        copyRedirectBtn.setTextSize(12);
        copyRedirectBtn.setTypeface(Typeface.MONOSPACE);
        copyRedirectBtn.setTextColor(Color.parseColor("#1DB954"));
        copyRedirectBtn.setGravity(Gravity.START | Gravity.CENTER_VERTICAL);
        copyRedirectBtn.setPadding(dp(12), dp(10), dp(12), dp(10));
        copyRedirectBtn.setBackground(roundedBox(Color.parseColor("#0D1210"), Color.parseColor("#1DB954"), 12));
        copyRedirectBtn.setOnClickListener(v -> {
            ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm != null) {
                cm.setPrimaryClip(ClipData.newPlainText("Spotify Redirect URI", "pulse466://callback"));
                Toast.makeText(this, "Copied pulse466://callback", Toast.LENGTH_SHORT).show();
            }
        });
        LinearLayout.LayoutParams copyParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        copyParams.bottomMargin = dp(12);
        copyRedirectBtn.setLayoutParams(copyParams);
        credCard.addView(copyRedirectBtn);

        clientIdInput = new EditText(this);
        clientIdInput.setHint("Paste your 32-char Spotify Client ID");
        clientIdInput.setHintTextColor(Color.parseColor("#6E7785"));
        clientIdInput.setTextColor(Color.WHITE);
        clientIdInput.setTextSize(14);
        clientIdInput.setTypeface(Typeface.MONOSPACE);
        clientIdInput.setSingleLine(true);
        clientIdInput.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        clientIdInput.setPadding(dp(14), dp(12), dp(14), dp(12));
        clientIdInput.setBackground(roundedBox(Color.parseColor("#0D1015"), Color.parseColor("#2A303C"), 12));
        clientIdInput.setText(BluetoothBridgeService.getSavedCustomClientId(this));
        LinearLayout.LayoutParams inputParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        inputParams.bottomMargin = dp(10);
        clientIdInput.setLayoutParams(inputParams);
        credCard.addView(clientIdInput);

        clientIdStatusText = new TextView(this);
        clientIdStatusText.setTextSize(12);
        clientIdStatusText.setPadding(0, 0, 0, dp(12));
        credCard.addView(clientIdStatusText);

        LinearLayout credBtnRow = new LinearLayout(this);
        credBtnRow.setOrientation(LinearLayout.HORIZONTAL);
        credCard.addView(credBtnRow);

        Button saveClientBtn = createActionButton("Save & Sync", Color.parseColor("#1DB954"), Color.BLACK);
        LinearLayout.LayoutParams saveLp = new LinearLayout.LayoutParams(0, dp(46), 1f);
        saveLp.rightMargin = dp(8);
        saveClientBtn.setLayoutParams(saveLp);
        saveClientBtn.setOnClickListener(v -> {
            String raw = clientIdInput.getText() != null ? clientIdInput.getText().toString().trim() : "";
            String cleaned = raw.replaceAll("\\s+", "");
            if (cleaned.isEmpty()) {
                BluetoothBridgeService.saveCustomClientId(this, "");
                refreshUi();
                Toast.makeText(this, "Reset to default Spotify credentials", Toast.LENGTH_SHORT).show();
                return;
            }
            if (!cleaned.matches("^[a-zA-Z0-9_-]{16,64}$")) {
                Toast.makeText(this, "Enter a valid Spotify Client ID (16–64 letters/numbers)", Toast.LENGTH_LONG).show();
                return;
            }
            clientIdInput.setText(cleaned);
            BluetoothBridgeService.saveCustomClientId(this, cleaned);
            refreshUi();
            boolean watchLinked = BluetoothBridgeService.getConnectedWatchName() != null;
            Toast.makeText(
                    this,
                    watchLinked ? "Saved & synced to Spotty Watch!" : "Saved! Will sync when Watch connects.",
                    Toast.LENGTH_SHORT
            ).show();
        });
        credBtnRow.addView(saveClientBtn);

        Button resetClientBtn = createActionButton("Use Default", Color.parseColor("#232833"), Color.WHITE);
        resetClientBtn.setBackground(roundedBox(Color.parseColor("#232833"), Color.parseColor("#38404F"), 14));
        LinearLayout.LayoutParams resetLp = new LinearLayout.LayoutParams(0, dp(46), 1f);
        resetClientBtn.setLayoutParams(resetLp);
        resetClientBtn.setOnClickListener(v -> {
            clientIdInput.setText("");
            BluetoothBridgeService.saveCustomClientId(this, "");
            refreshUi();
            Toast.makeText(this, "Switched back to default app credentials", Toast.LENGTH_SHORT).show();
        });
        credBtnRow.addView(resetClientBtn);

        TextView hint = new TextView(this);
        hint.setText("How to connect:\n1. Pair your smartwatch with this phone in Android Bluetooth settings.\n2. Complete the 3 steps above and leave the bridge running.\n3. On Spotty Watch, open Output & Modes → Phone Bluetooth → tap your Android phone.");
        hint.setTextColor(Color.parseColor("#8E96A4"));
        hint.setTextSize(13);
        hint.setPadding(0, dp(22), 0, dp(12));
        root.addView(hint);

        setContentView(scroll);
    }

    private Button createActionButton(String label, int bgColor, int textColor) {
        Button btn = new Button(this);
        btn.setText(label);
        btn.setAllCaps(false);
        btn.setTextSize(15);
        btn.setTypeface(Typeface.DEFAULT_BOLD);
        btn.setTextColor(textColor);
        btn.setBackground(roundedBox(bgColor, 0, 14));
        return btn;
    }

    private Button createStepButton() {
        Button btn = new Button(this);
        btn.setAllCaps(false);
        btn.setTextSize(14);
        btn.setGravity(Gravity.START | Gravity.CENTER_VERTICAL);
        btn.setPadding(dp(16), dp(14), dp(16), dp(14));
        btn.setTextColor(Color.WHITE);
        btn.setBackground(roundedBox(Color.parseColor("#181C24"), Color.parseColor("#2A303C"), 14));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.bottomMargin = dp(10);
        btn.setLayoutParams(lp);
        return btn;
    }

    private boolean hasBluetoothPermission() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            return checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED;
        }
        return true;
    }

    private boolean hasNotificationListenerAccess() {
        String flat = Settings.Secure.getString(getContentResolver(), "enabled_notification_listeners");
        if (flat == null) return false;
        ComponentName cn = new ComponentName(this, PulseMediaListenerService.class);
        return flat.contains(cn.flattenToString()) || flat.contains(getPackageName());
    }

    private boolean isBatteryUnrestricted() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            return pm != null && pm.isIgnoringBatteryOptimizations(getPackageName());
        }
        return true;
    }

    private void requestRuntimePermissions() {
        List<String> needed = new ArrayList<>();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
                && checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED) {
            needed.add(Manifest.permission.BLUETOOTH_CONNECT);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            needed.add(Manifest.permission.POST_NOTIFICATIONS);
        }
        if (!needed.isEmpty()) {
            requestPermissions(needed.toArray(new String[0]), REQ_PERMISSIONS);
        }
    }

    private void openBatteryOptimizationSettings() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            try {
                Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                intent.setData(Uri.parse("package:" + getPackageName()));
                startActivity(intent);
            } catch (Exception ex) {
                startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
            }
        }
    }

    private void startBridgeService() {
        Intent svc = new Intent(this, BluetoothBridgeService.class);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            startForegroundService(svc);
        } else {
            startService(svc);
        }
        refreshUi();
    }

    private void killCompanionCompletely() {
        BluetoothBridgeService.setStatusListener(null);
        try {
            stopService(new Intent(this, BluetoothBridgeService.class));
        } catch (Exception ignored) {
        }
        Toast.makeText(this, "Spotty Companion stopped", Toast.LENGTH_SHORT).show();
        finishAndRemoveTask();
        new Handler(Looper.getMainLooper()).postDelayed(() -> {
            Process.killProcess(Process.myPid());
            System.exit(0);
        }, 160);
    }

    private void refreshUi() {
        boolean running = BluetoothBridgeService.isRunning();
        String watchName = BluetoothBridgeService.getConnectedWatchName();

        if (!running) {
            statusTitle.setText("Bridge Stopped");
            statusTitle.setTextColor(Color.parseColor("#F59E0B"));
            statusSub.setText("Tap Start Bluetooth Bridge so your watch can connect.");
            toggleBridgeBtn.setText("Start Bluetooth Bridge");
            toggleBridgeBtn.setBackground(roundedBox(Color.parseColor("#1DB954"), 0, 14));
            toggleBridgeBtn.setTextColor(Color.BLACK);
        } else if (watchName != null) {
            statusTitle.setText("Connected: " + watchName);
            statusTitle.setTextColor(Color.parseColor("#1DB954"));
            statusSub.setText("Volume, offline playback & Spotify Bluetooth bridge active.");
            toggleBridgeBtn.setText("Stop Bridge");
            toggleBridgeBtn.setBackground(roundedBox(Color.parseColor("#232833"), Color.parseColor("#38404F"), 14));
            toggleBridgeBtn.setTextColor(Color.WHITE);
        } else {
            statusTitle.setText("Listening for Spotty Watch...");
            statusTitle.setTextColor(Color.parseColor("#1DB954"));
            statusSub.setText("Open Spotty Watch on your watch → Output & Modes → Phone Bluetooth.");
            toggleBridgeBtn.setText("Stop Bridge");
            toggleBridgeBtn.setBackground(roundedBox(Color.parseColor("#232833"), Color.parseColor("#38404F"), 14));
            toggleBridgeBtn.setTextColor(Color.WHITE);
        }

        liveTrackText.setText("Media: " + BluetoothBridgeService.getLastTrackLabel());
        liveVolumeText.setText("Phone Media Volume: " + BluetoothBridgeService.getLastVolumePercent()
                + "%  ·  Spotify Bridge Requests: " + BluetoothBridgeService.getProxiedCount());

        boolean btOk = hasBluetoothPermission();
        btPermBtn.setText((btOk ? "✓ " : "1. ") + "Bluetooth Permission" + (btOk ? " (Granted)" : " — Tap to Allow"));
        btPermBtn.setTextColor(btOk ? Color.parseColor("#1DB954") : Color.WHITE);

        boolean mediaOk = hasNotificationListenerAccess();
        mediaPermBtn.setText((mediaOk ? "✓ " : "2. ") + "Media Access (Track Info & Controls)" + (mediaOk ? " (Granted)" : " — Tap to Enable"));
        mediaPermBtn.setTextColor(mediaOk ? Color.parseColor("#1DB954") : Color.WHITE);

        boolean batOk = isBatteryUnrestricted();
        batteryBtn.setText((batOk ? "✓ " : "3. ") + "Unrestricted Background Battery" + (batOk ? " (Unrestricted)" : " — Tap to Allow"));
        batteryBtn.setTextColor(batOk ? Color.parseColor("#1DB954") : Color.WHITE);

        if (clientIdStatusText != null) {
            String savedId = BluetoothBridgeService.getSavedCustomClientId(this);
            if (savedId.isEmpty()) {
                clientIdStatusText.setText("Active mode: Default built-in Spotify app");
                clientIdStatusText.setTextColor(Color.parseColor("#9AA2AE"));
            } else {
                String preview = savedId.length() > 10
                        ? savedId.substring(0, 6) + "…" + savedId.substring(savedId.length() - 4)
                        : savedId;
                clientIdStatusText.setText("Active mode: Custom Client ID (" + preview + ")");
                clientIdStatusText.setTextColor(Color.parseColor("#1DB954"));
            }
        }
    }
}
