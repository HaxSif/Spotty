import fs from 'node:fs';
import path from 'node:path';

const androidDir = path.resolve(process.cwd(), 'android');

if (!fs.existsSync(androidDir)) {
  console.error('android/ directory not found. Run "npx cap add android" first.');
  process.exit(1);
}

// 1. Set Android 8.0 (API 26) minimum SDK in android/variables.gradle
const variablesPath = path.join(androidDir, 'variables.gradle');
if (fs.existsSync(variablesPath)) {
  let vars = fs.readFileSync(variablesPath, 'utf8');
  vars = vars.replace(/minSdkVersion\s*=\s*\d+/, 'minSdkVersion = 26');
  fs.writeFileSync(variablesPath, vars, 'utf8');
  console.log('Configured minSdkVersion = 26 (Android 8.0) in android/variables.gradle');
}

// 2. Patch AndroidManifest.xml with security hardening, singleTask launchMode, and pulse466://callback deep link
const manifestPath = path.join(androidDir, 'app/src/main/AndroidManifest.xml');
if (fs.existsSync(manifestPath)) {
  let manifest = fs.readFileSync(manifestPath, 'utf8');

  // Harden Android 8.0 (API 26) application attributes: HTTPS-only and no ADB token backup
  manifest = manifest.replace(/android:allowBackup="true"/, 'android:allowBackup="false"');
  if (!manifest.includes('android:usesCleartextTraffic=')) {
    manifest = manifest.replace(
      '<application',
      '<application\n        android:usesCleartextTraffic="false"'
    );
  }

  // Ensure singleTask so OAuth deep link resumes the active controller cleanly
  if (manifest.includes('android:launchMode=')) {
    manifest = manifest.replace(/android:launchMode="[^"]*"/, 'android:launchMode="singleTask"');
  } else {
    manifest = manifest.replace(
      '<activity',
      '<activity\n            android:launchMode="singleTask"'
    );
  }

  // Prevent Android 8.0 soft keyboard from squishing or shifting the circular 466x466 watch viewport
  if (manifest.includes('android:windowSoftInputMode=')) {
    manifest = manifest.replace(
      /android:windowSoftInputMode="[^"]*"/,
      'android:windowSoftInputMode="adjustNothing"'
    );
  } else {
    manifest = manifest.replace(
      '<activity',
      '<activity\n            android:windowSoftInputMode="adjustNothing"'
    );
  }

  // Add Bluetooth permissions for offline Galaxy S25 Companion volume & media control (Android 8.0+)
  const btPermissions = [
    '<uses-permission android:name="android.permission.BLUETOOTH" />',
    '<uses-permission android:name="android.permission.BLUETOOTH_ADMIN" />',
    '<uses-permission android:name="android.permission.BLUETOOTH_CONNECT" />',
  ];
  for (const perm of btPermissions) {
    if (!manifest.includes(perm)) {
      manifest = manifest.replace('<application', `${perm}\n    <application`);
    }
  }

  // Add pulse466://callback intent-filter for Spotify OAuth PKCE return
  if (!manifest.includes('android:scheme="pulse466"')) {
    const deepLinkFilter = `
            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="pulse466" android:host="callback" />
            </intent-filter>
        </activity>`;
    manifest = manifest.replace('</activity>', deepLinkFilter);
  }

  fs.writeFileSync(manifestPath, manifest, 'utf8');
  console.log('Configured pulse466://callback deep link and Bluetooth permissions in AndroidManifest.xml');
}

// 3. Configure pure OLED black window background and fullscreen no-action-bar style
const stylesPath = path.join(androidDir, 'app/src/main/res/values/styles.xml');
if (fs.existsSync(stylesPath)) {
  const oledStyles = `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <style name="AppTheme" parent="Theme.AppCompat.NoActionBar">
        <item name="colorPrimary">#000000</item>
        <item name="colorPrimaryDark">#000000</item>
        <item name="colorAccent">#1DB954</item>
        <item name="android:windowBackground">#000000</item>
        <item name="android:statusBarColor">#000000</item>
        <item name="android:navigationBarColor">#000000</item>
    </style>

    <style name="AppTheme.NoActionBar" parent="AppTheme">
        <item name="windowActionBar">false</item>
        <item name="windowNoTitle">true</item>
        <item name="android:windowFullscreen">true</item>
        <item name="android:windowBackground">#000000</item>
    </style>

    <style name="AppTheme.NoActionBarLaunch" parent="AppTheme.NoActionBar">
        <item name="android:background">#000000</item>
        <item name="android:windowBackground">#000000</item>
    </style>
</resources>
`;
  fs.writeFileSync(stylesPath, oledStyles, 'utf8');
  console.log('Configured OLED black fullscreen theme in styles.xml');
}

// 4. Inject native PulseBluetoothPlugin.java and register it in MainActivity.java
const javaPkgDir = path.join(androidDir, 'app/src/main/java/com/pulse466/spotify');
const pluginSource = path.resolve(process.cwd(), 'scripts/android-native/PulseBluetoothPlugin.java');
if (fs.existsSync(javaPkgDir) && fs.existsSync(pluginSource)) {
  fs.copyFileSync(pluginSource, path.join(javaPkgDir, 'PulseBluetoothPlugin.java'));
  const mainActivityJava = `package com.pulse466.spotify;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(PulseBluetoothPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
`;
  fs.writeFileSync(path.join(javaPkgDir, 'MainActivity.java'), mainActivityJava, 'utf8');
  console.log('Injected PulseBluetoothPlugin.java and registered plugin in MainActivity.java');
}

