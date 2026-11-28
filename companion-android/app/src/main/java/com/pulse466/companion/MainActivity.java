package com.pulse466.companion;

import android.Manifest;
import android.app.Activity;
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
import android.os.PowerManager;
import android.provider.Settings;
import android.view.Gravity;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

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
        header.setText("Pulse 466 Companion");
        header.setTextColor(Color.WHITE);
        header.setTextSize(24);
        header.setTypeface(Typeface.DEFAULT_BOLD);
        root.addView(header);

        TextView subtitle = new TextView(this);
        subtitle.setText("Offline Bluetooth media, Galaxy S25 volume & Spotify bridge for your 466×466 watch.");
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

        TextView stepsTitle = new TextView(this);
        stepsTitle.setText("One-Time Galaxy S25 Setup");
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

        TextView hint = new TextView(this);
        hint.setText("How to connect:\n1. Pair your smartwatch with this phone in Android Bluetooth settings.\n2. Complete the 3 steps above and leave the bridge running.\n3. On Pulse 466 Watch, open Output & Modes → Phone Bluetooth → tap your Galaxy S25.");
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
            statusTitle.setText("Listening for Pulse 466...");
            statusTitle.setTextColor(Color.parseColor("#1DB954"));
            statusSub.setText("Open Pulse 466 on your watch → Output & Modes → Phone Bluetooth.");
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
        batteryBtn.setText((batOk ? "✓ " : "3. ") + "Samsung Background Battery" + (batOk ? " (Unrestricted)" : " — Tap to Allow"));
        batteryBtn.setTextColor(batOk ? Color.parseColor("#1DB954") : Color.WHITE);
    }
}
