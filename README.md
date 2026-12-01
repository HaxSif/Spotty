# Spotty Watch & Spotty Companion

![Android 8.0+](https://img.shields.io/badge/Android-8.0%2B%20(API%2026)-1DB954?style=flat-square&logo=android&logoColor=white)
![Display](https://img.shields.io/badge/Display-466×466%20AMOLED-000000?style=flat-square)
![Bridge](https://img.shields.io/badge/Bridge-Offline%20Bluetooth%20%2B%20Spotify%20PKCE-1F2937?style=flat-square)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue?style=flat-square)](LICENSE)
[![Contact on Facebook](https://img.shields.io/badge/Contact-Facebook-1877F2?style=flat-square&logo=facebook&logoColor=white)](https://www.facebook.com/HaxSif)

**Spotty** is an ultra-lightweight, circular **466×466 AMOLED** Spotify and media controller built specifically for **standalone full-Android 8.0+ (API 26) circular smartwatches**, paired with **Spotty Companion** for any Android smartphone (Android 8.0+).

Unlike Wear OS apps, Spotty runs natively on full-Android watches over Wi-Fi **or 100% offline over Bluetooth**, bridging your phone's real hardware media volume, active playback controls, album art, and Spotify Web API right to your wrist.

👉 **[Download Latest Release APKs (Watch + Phone Companion)](../../releases/latest)**

---

## Screenshots

| Now Playing | Always-On Display (AOD) | Library & Queue | Spotty Companion (Phone) |
| :---: | :---: | :---: | :---: |
| <img src="docs/screenshots/watch-player.png" width="180" alt="Spotty Watch Now Playing" /> | <img src="docs/screenshots/watch-aod.png" width="180" alt="Spotty Watch AOD Mode" /> | <img src="docs/screenshots/watch-library.png" width="180" alt="Spotty Watch Library and Queue" /> | <img src="docs/screenshots/phone-companion.png" width="180" alt="Spotty Companion Phone App" /> |

---

## Features in Detail

### True Circular 466×466 AMOLED Design
- **Pure `#000000` OLED Black**: True black backgrounds across every screen, splash screen, and Android window theme so unlit AMOLED pixels draw zero power.
- **Circular Safe-Zone Layout**: Every button, slider, list row, and circular in-app keyboard key is positioned inside the round screen geometry with zero clipped corners or awkward square chrome.
- **Clean Android 8.0 WebView Rendering**: Custom build pipeline ensures pixel-accurate layout, crisp typography, smooth transitions, and zero yellow Android WebView focus outlines.

### Ultra-Lightweight & Built for Low-RAM Smartwatches
- **Bounded 3-Slot Sliding Paging Cache**: Liked Songs and large playlists only keep `previous`, `current`, and `next` pages in memory, explicitly evicting old track arrays so low-RAM Android 8.0 watches stay fast even with huge libraries.
- **60 FPS GPU-Only Animations**: Screen transitions, drill-in navigation, swipe-to-skip, sliders, and HUD overlays animate strictly on GPU-composited `transform` and `opacity` properties with zero layout thrashing.
- **Smart CPU & Battery Throttling**: Progress ticking drops to `0 Hz` while browsing lists/search/settings, thumbnails load lazily through a single shared observer, and list rows use CSS layout/paint containment for smooth scrolling.

### Hybrid Bluetooth + Spotify PKCE Connectivity
- **100% Offline Bluetooth Control**: Control play/pause, skip, seek, live track info, album art, and **real Android phone media volume** (`AudioManager`) with zero internet on your watch.
- **Bluetooth Internet Proxy for Spotify**: Keep your watch's Wi-Fi off to save battery — Spotty Watch automatically tunnels Spotify Web API and compressed album artwork requests through your paired phone over Bluetooth RFCOMM.
- **Fast Wi-Fi Fallback & Smart Auto-Reconnect**: Stalled watch Wi-Fi fails over to Bluetooth in 4 seconds, and dropped Bluetooth links automatically recover with exponential backoff (`4s → 8s → 16s → 30s`) plus instant reconnect on watch wake.
- **Event-Driven Instant Sync**: Spotty Companion hooks directly into Android's `MediaController.Callback` for near-instant (<100 ms) phone → watch updates without heavy background polling.

### Horological AMOLED Always-On Display (AOD Mode)
- **60-Tick Perimeter Dial**: High-contrast horological watch face with digital time, date, battery status, live track title, and progress arc.
- **AMOLED Burn-In Protection**: Automatically shifts pixels subtly every 60 seconds, dims display brightness (`Dim` or `Glow`), supports optional `30s` / `60s` Auto-AOD inactivity timers, and wakes cleanly with a double-tap.
- **Zero Spotify Polling in AOD (Hybrid Mode)**: When Bluetooth is connected, AOD receives live track updates directly from the phone companion with zero Spotify Web API polling.

### Precision Watch Controls & Battery-Friendly Phone Companion
- **5% Volume Steps + Guaranteed Hardware Movement**: Fine 5% volume steps that always guarantee at least ±1 real hardware step even on phones with coarser 10–15 step volume scales.
- **Hardware & Gesture Controls**: Supports watch rotary crowns, hardware volume buttons, swipe left/right on Now Playing to skip tracks, left-edge swipe to go Back, and a circular-safe in-app keyboard for Search.
- **Zero Unwanted Phone Battery Drain**: Spotty Companion does **not** auto-start after phone reboots and includes both a 1-tap **Stop Bridge** button in the notification shade and a **Kill App Completely (Save Battery)** button inside the app.

---

## Requirements

- **Watch**: Standalone full-Android smartwatch running **Android 8.0 (API 26) or higher** (optimized for 466×466 round screens).
- **Phone**: Any **Android 8.0+ smartphone** paired to your watch via Bluetooth.
- **Spotify Account**: Spotify Premium is required by Spotify's Web API for remote Spotify playback & library control (offline Bluetooth media & volume control works with any media player even without signing in to Spotify).

---

## Installation

1. Open the [**Latest Release**](../../releases/latest) page and download both APKs:
   - `Spotty-Watch-<version>.apk` → Install on your **smartwatch** (via ADB or file transfer).
   - `Spotty-Companion-<version>.apk` → Install on your **Android phone**.
2. Pair your smartwatch and phone in Android's Bluetooth settings.

### Phone Setup (Spotty Companion)
Open **Spotty Companion** on your phone and complete the 3 one-time steps:
1. **Bluetooth Permission** — Allow Bluetooth / Nearby Devices access.
2. **Media Access** — Grant Notification Access so Spotty Companion can read live track info, artwork, and playback state instantly.
3. **Unrestricted Background Battery** — Prevents Android from putting the Bluetooth bridge to sleep while your phone screen is off.

When you're not using your watch, tap **Stop Bridge** in the notification or **Kill App Completely (Save Battery)** inside Spotty Companion.

### Watch Setup (Spotty Watch)
1. Open **Spotty Watch** → tap **Output & Modes** → **Phone Bluetooth** → select your paired Android phone.
2. *(Optional for Playlists, Liked Songs, Queue & Search)* Add your own free Spotify Developer Client ID below, then tap **Connect Spotify**.

---

## How to Connect Your Own Spotify Credentials (Free, 2 Minutes)

Public releases do not bundle a shared Spotify Client ID so you never hit Spotify Development Mode's 25-user limit. Spotty uses **OAuth 2.0 PKCE**, so **no Client Secret is ever needed**.

1. Go to the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard) and sign in with your Spotify account.
2. Click **Create app** and enter any app name and description (for example, `My Spotty Watch`).
3. Under **Redirect URIs**, add this exact URI and click **Add**:
   ```text
   pulse466://callback
   ```
4. Under **Which API/SDKs are you planning to use?**, check **Web API**, agree to the terms, and click **Save**.
5. Open your app's **Settings** and copy the **Client ID** (32 characters).
6. Enter your Client ID into Spotty using whichever method is easiest:
   - **Recommended (via Phone Companion)**: Open **Spotty Companion** → scroll to **Spotify Credentials (Optional)** → paste your Client ID → tap **Save & Sync**. It automatically syncs to your watch over Bluetooth.
   - **Directly on Watch**: Open **Spotty Watch** → **Output & Modes** → **Spotify App ID** → enter and save your Client ID.
7. On **Spotty Watch**, tap **Connect Spotify** and approve access. Your session stays signed in automatically.

---

## Contact & Support

Have a question, bug report, feature suggestion, or need help setting up Spotty on your watch or phone? Feel free to reach out anytime:

- **Facebook Page**: [facebook.com/HaxSif](https://www.facebook.com/HaxSif)
- **GitHub Issues**: [Open an Issue](../../issues) (include your watch model, Android version, and phone model if reporting a bug)

---

## Building from Source & Automated Releases

This repository includes a GitHub Actions workflow (`.github/workflows/build-android-apk.yml`) that compiles and signs both APKs using Android SDK `zipalign` + `apksigner` and publishes a GitHub Release automatically on version tags (e.g. `1.0.1`).

### Local Development
```bash
npm install --legacy-peer-deps
npm run dev       # Desktop circular watch workbench on http://localhost:3000
npm run build     # Build Android 8.0 compatible production web bundle
npm run lint      # TypeScript type-check
```

### Signed GitHub Releases (Optional Secrets)
Add these repository secrets in **Settings → Secrets and variables → Actions** (`SIGNING_KEY`, `KEY_STORE_PASSWORD`, `ALIAS`, `KEY_PASSWORD`), then push a tag:
```bash
git tag 1.0.1
git push origin 1.0.1
```

---

## Disclaimer & License

Spotty is an independent open-source project and is **not affiliated with, endorsed by, or sponsored by Spotify AB**. Spotify is a registered trademark of Spotify AB.

Licensed under the [MIT License](LICENSE).