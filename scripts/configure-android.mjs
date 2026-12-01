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

// 1b. Stamp Watch APK versionCode / versionName (1.0.1 default, overridden by CI tags via APP_VERSION_*)
const appBuildGradlePath = path.join(androidDir, 'app/build.gradle');
if (fs.existsSync(appBuildGradlePath)) {
  let appGradle = fs.readFileSync(appBuildGradlePath, 'utf8');
  appGradle = appGradle
    .replace(
      /versionCode\s+\d+/,
      'versionCode(System.getenv("APP_VERSION_CODE")?.isInteger() ? Math.max(2, System.getenv("APP_VERSION_CODE").toInteger()) : 2)'
    )
    .replace(
      /versionName\s+"[^"]*"/,
      'versionName(System.getenv("APP_VERSION_NAME") ?: "1.0.1")'
    );
  fs.writeFileSync(appBuildGradlePath, appGradle, 'utf8');
  console.log('Configured versionCode/versionName (1.0.1 + CI env override) in android/app/build.gradle');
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

  // Add Bluetooth & subtle haptic vibration permissions for Watch (Android 8.0+)
  const btPermissions = [
    '<uses-permission android:name="android.permission.BLUETOOTH" />',
    '<uses-permission android:name="android.permission.BLUETOOTH_ADMIN" />',
    '<uses-permission android:name="android.permission.BLUETOOTH_CONNECT" />',
    '<uses-permission android:name="android.permission.VIBRATE" />',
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

// 3. Configure pure OLED black window background, native AMOLED cold-launch splash drawable, and fullscreen no-action-bar style
const drawableDir = path.join(androidDir, 'app/src/main/res/drawable');
const drawableNodpiDir = path.join(androidDir, 'app/src/main/res/drawable-nodpi');
fs.mkdirSync(drawableDir, { recursive: true });
fs.mkdirSync(drawableNodpiDir, { recursive: true });

const emblemSourcePng = path.resolve(
  process.cwd(),
  'scripts/android-native/res/mipmap-xxxhdpi/ic_launcher_round.png'
);
const hasSplashEmblem = fs.existsSync(emblemSourcePng);
if (hasSplashEmblem) {
  fs.copyFileSync(emblemSourcePng, path.join(drawableNodpiDir, 'spotty_splash_emblem.png'));
}

const launchSplashXml = hasSplashEmblem
  ? `<?xml version="1.0" encoding="utf-8"?>
<layer-list xmlns:android="http://schemas.android.com/apk/res/android">
    <item android:drawable="@android:color/black" />
    <item
        android:width="112dp"
        android:height="112dp"
        android:gravity="center">
        <bitmap
            android:gravity="fill"
            android:src="@drawable/spotty_splash_emblem" />
    </item>
</layer-list>
`
  : `<?xml version="1.0" encoding="utf-8"?>
<layer-list xmlns:android="http://schemas.android.com/apk/res/android">
    <item android:drawable="@android:color/black" />
</layer-list>
`;
fs.writeFileSync(path.join(drawableDir, 'launch_splash.xml'), launchSplashXml, 'utf8');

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
        <item name="android:defaultFocusHighlightEnabled">false</item>
    </style>

    <style name="AppTheme.NoActionBar" parent="AppTheme">
        <item name="windowActionBar">false</item>
        <item name="windowNoTitle">true</item>
        <item name="android:windowFullscreen">true</item>
        <item name="android:windowBackground">#000000</item>
    </style>

    <style name="AppTheme.NoActionBarLaunch" parent="AppTheme.NoActionBar">
        <item name="android:windowBackground">@drawable/launch_splash</item>
    </style>
</resources>
`;
  fs.writeFileSync(stylesPath, oledStyles, 'utf8');
  console.log('Configured OLED black fullscreen theme + native launch_splash.xml in styles.xml');
}

// 4. Inject native PulseBluetoothPlugin.java and register it in MainActivity.java
const javaPkgDir = path.join(androidDir, 'app/src/main/java/com/pulse466/spotify');
const pluginSource = path.resolve(process.cwd(), 'scripts/android-native/PulseBluetoothPlugin.java');
if (fs.existsSync(javaPkgDir) && fs.existsSync(pluginSource)) {
  fs.copyFileSync(pluginSource, path.join(javaPkgDir, 'PulseBluetoothPlugin.java'));
  const mainActivityJava = `package com.pulse466.spotify;

import android.os.Build;
import android.os.Bundle;
import android.view.InputDevice;
import android.view.KeyEvent;
import android.view.MotionEvent;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(PulseBluetoothPlugin.class);
        super.onCreate(savedInstanceState);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && this.bridge != null && this.bridge.getWebView() != null) {
            this.bridge.getWebView().setDefaultFocusHighlightEnabled(false);
        }
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        int keyCode = event.getKeyCode();
        if (keyCode == KeyEvent.KEYCODE_VOLUME_UP || keyCode == KeyEvent.KEYCODE_VOLUME_DOWN) {
            if (event.getAction() == KeyEvent.ACTION_DOWN) {
                PulseBluetoothPlugin.dispatchHardwareVolumeDelta(keyCode == KeyEvent.KEYCODE_VOLUME_UP ? 5 : -5);
            }
            return true;
        }
        return super.dispatchKeyEvent(event);
    }

    @Override
    public boolean dispatchGenericMotionEvent(MotionEvent event) {
        if (event.getAction() == MotionEvent.ACTION_SCROLL
                && (event.getSource() & InputDevice.SOURCE_ROTARY_ENCODER) == InputDevice.SOURCE_ROTARY_ENCODER
                && PulseBluetoothPlugin.isRotaryVolumeActive()) {
            float scroll = event.getAxisValue(MotionEvent.AXIS_SCROLL);
            if (scroll == 0f) {
                scroll = event.getAxisValue(MotionEvent.AXIS_VSCROLL);
            }
            if (scroll != 0f) {
                PulseBluetoothPlugin.dispatchHardwareVolumeDelta(scroll > 0f ? 5 : -5);
                return true;
            }
        }
        return super.dispatchGenericMotionEvent(event);
    }
}
`;
  fs.writeFileSync(path.join(javaPkgDir, 'MainActivity.java'), mainActivityJava, 'utf8');
  console.log('Injected PulseBluetoothPlugin.java and registered plugin in MainActivity.java');
}

// 5. Ensure Watch launcher name is set to "Spotty Watch" in res/values/strings.xml
const stringsPath = path.join(androidDir, 'app/src/main/res/values/strings.xml');
if (fs.existsSync(stringsPath)) {
  let stringsXml = fs.readFileSync(stringsPath, 'utf8');
  stringsXml = stringsXml
    .replace(/<string name="app_name">[^<]*<\/string>/, '<string name="app_name">Spotty Watch</string>')
    .replace(/<string name="title_activity_main">[^<]*<\/string>/, '<string name="title_activity_main">Spotty Watch</string>');
  fs.writeFileSync(stringsPath, stringsXml, 'utf8');
  console.log('Configured app_name = "Spotty Watch" in res/values/strings.xml');
}

// 6. Install custom Spotty Watch launcher icons (legacy + round + Android 8.0 adaptive icon)
const customResSrc = path.resolve(process.cwd(), 'scripts/android-native/res');
const androidResDst = path.join(androidDir, 'app/src/main/res');
if (fs.existsSync(customResSrc) && fs.existsSync(androidResDst)) {
  const densities = ['mipmap-mdpi', 'mipmap-hdpi', 'mipmap-xhdpi', 'mipmap-xxhdpi', 'mipmap-xxxhdpi'];
  for (const density of densities) {
    const srcDir = path.join(customResSrc, density);
    const dstDir = path.join(androidResDst, density);
    if (!fs.existsSync(srcDir)) continue;
    fs.mkdirSync(dstDir, { recursive: true });
    for (const existing of fs.readdirSync(dstDir)) {
      if (existing.startsWith('ic_launcher')) {
        fs.unlinkSync(path.join(dstDir, existing));
      }
    }
    for (const file of fs.readdirSync(srcDir)) {
      if (file.endsWith('.png')) {
        fs.copyFileSync(path.join(srcDir, file), path.join(dstDir, file));
      }
    }
  }

  const valuesDir = path.join(androidResDst, 'values');
  fs.mkdirSync(valuesDir, { recursive: true });
  fs.writeFileSync(
    path.join(valuesDir, 'spotty_launcher_background.xml'),
    `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="spotty_launcher_background">#0B0C0E</color>\n</resources>\n`,
    'utf8'
  );

  const anydpiDir = path.join(androidResDst, 'mipmap-anydpi-v26');
  fs.mkdirSync(anydpiDir, { recursive: true });
  const adaptiveXml = `<?xml version="1.0" encoding="utf-8"?>\n<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n    <background android:drawable="@color/spotty_launcher_background" />\n    <foreground android:drawable="@mipmap/ic_launcher_foreground" />\n</adaptive-icon>\n`;
  fs.writeFileSync(path.join(anydpiDir, 'ic_launcher.xml'), adaptiveXml, 'utf8');
  fs.writeFileSync(path.join(anydpiDir, 'ic_launcher_round.xml'), adaptiveXml, 'utf8');
  console.log('Installed custom Spotty Watch launcher icons & Android 8.0 adaptive icon XML');
}
