import { useEffect, useState } from 'react';
import { Check, Copy, Maximize2, Minimize2, Minus, Plus } from 'lucide-react';
import { WatchController } from './components/WatchController';
import { useSpotifyController } from './hooks/useSpotifyController';
import type { DisplayShape } from './types';

function useViewportMetrics() {
  const [metrics, setMetrics] = useState(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1440,
    height: typeof window !== 'undefined' ? window.innerHeight : 900,
  }));

  useEffect(() => {
    const onResize = () => {
      setMetrics({ width: window.innerWidth, height: window.innerHeight });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  return metrics;
}

export default function App() {
  const controller = useSpotifyController();
  const { width, height } = useViewportMetrics();

  const [shape, setShape] = useState<DisplayShape>('round');
  const [aodMode, setAodMode] = useState(false);
  const [showSafeZone, setShowSafeZone] = useState(false);
  const [manualStandalone, setManualStandalone] = useState(() => {
    if (typeof window === 'undefined') return false;
    return new URLSearchParams(window.location.search).get('standalone') === '1';
  });
  const [copiedField, setCopiedField] = useState<'redirect' | 'standalone' | null>(null);
  const [callbackInput, setCallbackInput] = useState('');

  const isNativeCompactViewport = width <= 540 || height <= 540;
  const isStandalone = controller.isNativeApp || isNativeCompactViewport || manualStandalone;

  // On native Android smartwatch/device, scale 466x466 edge-to-edge to match exact display diameter
  // regardless of Android 8.0 DPI (e.g. 233px @ 2x, 311px @ 1.5x, 400px, or 466px @ 1x)
  const minViewportSide = Math.max(120, Math.min(width, height));
  const watchScale = controller.isNativeApp
    ? minViewportSide / 466
    : minViewportSide < 466
      ? minViewportSide / 466
      : 1;
  const scaledWatchPx = Math.round(466 * watchScale);

  // Global keyboard shortcuts for fast desktop & hardware-key testing
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;

      if (e.code === 'Space') {
        e.preventDefault();
        controller.togglePlay();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        controller.nextTrack();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        controller.previousTrack();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        controller.adjustVolume(5);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        controller.adjustVolume(-5);
      } else if (e.key.toLowerCase() === 'l') {
        controller.toggleLike();
      } else if (e.key.toLowerCase() === 'a') {
        setAodMode((prev) => !prev);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [controller]);

  const copyText = async (value: string, field: 'redirect' | 'standalone') => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      window.setTimeout(() => setCopiedField(null), 1800);
    } catch {
      // Clipboard unavailable in restricted context
    }
  };

  const standaloneUrl =
    typeof window !== 'undefined' ? `${window.location.origin}/?standalone=1` : '/?standalone=1';

  // NATIVE 466×466 OR STANDALONE DIRECT MODE (Zero outer chrome, zero page scroll, pure OLED #000000)
  if (isStandalone) {
    return (
      <main
        className="fixed inset-0 w-screen h-screen bg-black flex items-center justify-center overflow-hidden"
        style={{
          position: 'fixed',
          top: 0,
          right: 0,
          bottom: 0,
          left: 0,
          width: '100vw',
          height: '100vh',
          backgroundColor: '#000000',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            width: `${scaledWatchPx}px`,
            height: `${scaledWatchPx}px`,
            position: 'relative',
            overflow: 'hidden',
            flexShrink: 0,
          }}
        >
          <div
            style={{
              width: '466px',
              height: '466px',
              transform: watchScale !== 1 ? `scale(${watchScale})` : undefined,
              transformOrigin: 'top left',
              WebkitTransform: watchScale !== 1 ? `scale(${watchScale})` : undefined,
              WebkitTransformOrigin: 'top left',
            }}
          >
            <WatchController
            playback={controller.playback}
            devices={controller.devices}
            queue={controller.queue}
            likedTracks={controller.likedTracks}
            likedTotal={controller.likedTotal}
            likedLoading={controller.likedLoading}
            likedLoadingMore={controller.likedLoadingMore}
            likedHasMore={controller.likedHasMore}
            playlists={controller.playlists}
            playlistsLoading={controller.playlistsLoading}
            playlistsNeedsReconnect={controller.playlistsNeedsReconnect}
            playlistTracks={controller.playlistTracks}
            playlistTotal={controller.playlistTotal}
            playlistTracksLoading={controller.playlistTracksLoading}
            playlistTracksLoadingMore={controller.playlistTracksLoadingMore}
            playlistHasMore={controller.playlistHasMore}
            searchResults={controller.searchResults}
            searchLoading={controller.searchLoading}
            searchError={controller.searchError}
            volumeError={controller.volumeError}
            btStatus={controller.btStatus}
            btPairedDevices={controller.btPairedDevices}
            btLoadingDevices={controller.btLoadingDevices}
            connectionMode={controller.connectionMode}
            useBluetoothForVolume={controller.useBluetoothForVolume}
            isNativeApp={controller.isNativeApp}
            isLiveMode={controller.isLiveMode}
            isConnecting={controller.isConnecting}
            noActiveDevice={controller.noActiveDevice}
            feedback={controller.feedback}
            shape={shape}
            aodMode={aodMode}
            showSafeZone={showSafeZone}
            onExitAod={() => setAodMode(false)}
            onTogglePlay={controller.togglePlay}
            onNext={controller.nextTrack}
            onPrevious={controller.previousTrack}
            onSeek={controller.seekTo}
            onSetVolume={controller.setVolume}
            onAdjustVolume={controller.adjustVolume}
            onToggleLike={controller.toggleLike}
            onToggleShuffle={controller.toggleShuffle}
            onCycleRepeat={controller.cycleRepeat}
            onSelectTrack={controller.selectTrack}
            onTransferDevice={controller.transferDevice}
            onConnectSpotify={controller.connectSpotify}
            onDisconnectSpotify={controller.disconnectSpotify}
            onRefreshBtDevices={controller.refreshBtDevices}
            onConnectBtDevice={controller.connectBtDevice}
            onDisconnectBt={controller.disconnectBt}
            onRefreshDevices={controller.refreshDevices}
            onRefreshQueue={controller.refreshQueue}
            onRefreshLiked={controller.refreshLikedTracks}
            onLoadMoreLiked={controller.loadMoreLikedTracks}
            onRefreshPlaylists={controller.refreshPlaylists}
            onOpenPlaylist={controller.openPlaylist}
            onLoadMorePlaylistTracks={controller.loadMorePlaylistTracks}
            onSearchTracks={controller.searchTracks}
            onClearSearch={controller.clearSearch}
            />
          </div>
        </div>

        {!isNativeCompactViewport && !controller.isNativeApp && (
          <button
            type="button"
            onClick={() => setManualStandalone(false)}
            className="fixed bottom-5 right-5 min-h-[44px] px-4 py-2 rounded-xl bg-[#141619] border border-white/10 text-xs font-medium text-[#B8C0CC] hover:text-white flex items-center gap-2 transition-colors whitespace-nowrap"
          >
            <Minimize2 className="w-4 h-4" />
            <span>Exit 466px View</span>
          </button>
        )}
      </main>
    );
  }

  // DESKTOP STUDIO WORKBENCH (1:1 466x466 interactive target + Spotify & Android companion panel)
  return (
    <div className="min-h-screen bg-[#0B0C0E] text-[#F5F7FA] flex flex-col">
      {/* Top Bar Contract: 3 exact zones */}
      <header className="w-full border-b border-white/[0.07]">
        <div className="max-w-[1180px] mx-auto px-6 h-16 flex items-center justify-between gap-8">
          {/* Zone 1: Brand wordmark */}
          <span className="text-[17px] font-bold tracking-tight text-white whitespace-nowrap shrink-0">
            Spotty Watch
          </span>

          {/* Zone 2: Concise single-line navigation controls */}
          <nav
            aria-label="Display controls"
            className="hidden md:flex items-center gap-7 text-sm font-medium text-[#9AA2AE]"
          >
            <button
              type="button"
              onClick={() => setShape('round')}
              className={`py-1 transition-colors whitespace-nowrap shrink-0 border-b-2 ${
                shape === 'round'
                  ? 'text-white border-[#1DB954]'
                  : 'border-transparent hover:text-white'
              }`}
            >
              Round Watch
            </button>
            <button
              type="button"
              onClick={() => setShape('square')}
              className={`py-1 transition-colors whitespace-nowrap shrink-0 border-b-2 ${
                shape === 'square'
                  ? 'text-white border-[#1DB954]'
                  : 'border-transparent hover:text-white'
              }`}
            >
              Square Display
            </button>
            <button
              type="button"
              onClick={() => setAodMode((prev) => !prev)}
              className={`py-1 transition-colors whitespace-nowrap shrink-0 border-b-2 ${
                aodMode ? 'text-white border-[#1DB954]' : 'border-transparent hover:text-white'
              }`}
            >
              Always-On
            </button>
            <button
              type="button"
              onClick={() => setManualStandalone(true)}
              className="py-1 border-b-2 border-transparent hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Standalone
            </button>
          </nav>

          {/* Zone 3: Single primary action */}
          <div className="shrink-0">
            <button
              type="button"
              disabled={controller.isConnecting}
              onClick={
                controller.isLiveMode ? controller.disconnectSpotify : controller.connectSpotify
              }
              className={`min-h-[40px] px-4 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                controller.isLiveMode
                  ? 'bg-[#1A1D22] text-[#E5E9F0] border border-white/10 hover:bg-[#242830]'
                  : 'bg-[#1DB954] text-black hover:bg-[#1ED760]'
              }`}
            >
              {controller.isConnecting
                ? 'Connecting...'
                : controller.isLiveMode
                  ? 'Disconnect Spotify'
                  : 'Connect Spotify'}
            </button>
          </div>
        </div>
      </header>

      {/* Main Studio Surface */}
      <main className="flex-1 max-w-[1180px] w-full mx-auto px-6 py-10 grid grid-cols-1 lg:grid-cols-[540px_1fr] gap-12 items-center">
        {/* Left Focal Anchor: Exact 1:1 466 × 466 px Interactive Display */}
        <section aria-label="Live 466 by 466 controller surface" className="flex flex-col items-center">
          <div className="relative flex items-center justify-center">
            {/* Tactile Anodized Titanium Bezel Silhouette */}
            <div
              className={`p-[14px] bg-gradient-to-b from-[#23272E] to-[#121418] ring-1 ring-white/[0.11] shadow-[0_28px_70px_rgba(0,0,0,0.72)] ${
                shape === 'round' ? 'rounded-full' : 'rounded-[58px]'
              }`}
            >
              <div
                className={`ring-1 ring-black overflow-hidden ${
                  shape === 'round' ? 'rounded-full' : 'rounded-[44px]'
                }`}
              >
                <WatchController
                  playback={controller.playback}
                  devices={controller.devices}
                  queue={controller.queue}
                  likedTracks={controller.likedTracks}
                  likedTotal={controller.likedTotal}
                  likedLoading={controller.likedLoading}
                  likedLoadingMore={controller.likedLoadingMore}
                  likedHasMore={controller.likedHasMore}
                  playlists={controller.playlists}
                  playlistsLoading={controller.playlistsLoading}
                  playlistsNeedsReconnect={controller.playlistsNeedsReconnect}
                  playlistTracks={controller.playlistTracks}
                  playlistTotal={controller.playlistTotal}
                  playlistTracksLoading={controller.playlistTracksLoading}
                  playlistTracksLoadingMore={controller.playlistTracksLoadingMore}
                  playlistHasMore={controller.playlistHasMore}
                  searchResults={controller.searchResults}
                  searchLoading={controller.searchLoading}
                  searchError={controller.searchError}
                  volumeError={controller.volumeError}
                  btStatus={controller.btStatus}
                  btPairedDevices={controller.btPairedDevices}
                  btLoadingDevices={controller.btLoadingDevices}
                  connectionMode={controller.connectionMode}
                  useBluetoothForVolume={controller.useBluetoothForVolume}
                  isNativeApp={controller.isNativeApp}
                  isLiveMode={controller.isLiveMode}
                  isConnecting={controller.isConnecting}
                  noActiveDevice={controller.noActiveDevice}
                  feedback={controller.feedback}
                  shape={shape}
                  aodMode={aodMode}
                  showSafeZone={showSafeZone}
                  onExitAod={() => setAodMode(false)}
                  onTogglePlay={controller.togglePlay}
                  onNext={controller.nextTrack}
                  onPrevious={controller.previousTrack}
                  onSeek={controller.seekTo}
                  onSetVolume={controller.setVolume}
                  onAdjustVolume={controller.adjustVolume}
                  onToggleLike={controller.toggleLike}
                  onToggleShuffle={controller.toggleShuffle}
                  onCycleRepeat={controller.cycleRepeat}
                  onSelectTrack={controller.selectTrack}
                  onTransferDevice={controller.transferDevice}
                  onConnectSpotify={controller.connectSpotify}
                  onDisconnectSpotify={controller.disconnectSpotify}
                  onRefreshBtDevices={controller.refreshBtDevices}
                  onConnectBtDevice={controller.connectBtDevice}
                  onDisconnectBt={controller.disconnectBt}
                  onRefreshDevices={controller.refreshDevices}
                  onRefreshQueue={controller.refreshQueue}
                  onRefreshLiked={controller.refreshLikedTracks}
                  onLoadMoreLiked={controller.loadMoreLikedTracks}
                  onRefreshPlaylists={controller.refreshPlaylists}
                  onOpenPlaylist={controller.openPlaylist}
                  onLoadMorePlaylistTracks={controller.loadMorePlaylistTracks}
                  onSearchTracks={controller.searchTracks}
                  onClearSearch={controller.clearSearch}
                />
              </div>
            </div>

            {/* Hardware Rotary Crown Buttons on Right Edge (Functional Volume +/-) */}
            <div className="hidden sm:flex flex-col gap-2.5 ml-3">
              <button
                type="button"
                onClick={() => controller.adjustVolume(5)}
                aria-label="Hardware volume up"
                title="Rotary volume up"
                className="w-[40px] h-[44px] rounded-r-xl rounded-l-md bg-[#1B1E24] border border-white/10 hover:bg-[#252932] active:scale-95 flex items-center justify-center text-[#B8C0CC] hover:text-white transition-all"
              >
                <Plus className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => controller.adjustVolume(-5)}
                aria-label="Hardware volume down"
                title="Rotary volume down"
                className="w-[40px] h-[44px] rounded-r-xl rounded-l-md bg-[#1B1E24] border border-white/10 hover:bg-[#252932] active:scale-95 flex items-center justify-center text-[#B8C0CC] hover:text-white transition-all"
              >
                <Minus className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Unboxed Dimensional Readout & Quick Hardware Toggles */}
          <div className="mt-6 flex flex-col items-center gap-3.5">
            <div className="flex items-center gap-2 text-xs text-[#8E96A4] font-mono tabular-nums">
              <span>466 × 466 px</span>
              <span aria-hidden="true">·</span>
              <span>{shape === 'round' ? 'Wear OS Circular' : 'Square Micro-Display'}</span>
              <span aria-hidden="true">·</span>
              <span>{aodMode ? 'AOD Active' : 'OLED Active'}</span>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-2">
              <div className="flex items-center gap-1 p-1 rounded-xl bg-[#141619] border border-white/[0.08]">
                <button
                  type="button"
                  onClick={() => setShape('round')}
                  className={`min-h-[36px] px-3.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                    shape === 'round'
                      ? 'bg-[#23272F] text-white'
                      : 'text-[#8E96A4] hover:text-white'
                  }`}
                >
                  Round
                </button>
                <button
                  type="button"
                  onClick={() => setShape('square')}
                  className={`min-h-[36px] px-3.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                    shape === 'square'
                      ? 'bg-[#23272F] text-white'
                      : 'text-[#8E96A4] hover:text-white'
                  }`}
                >
                  Square
                </button>
              </div>

              <button
                type="button"
                onClick={() => setShowSafeZone((prev) => !prev)}
                className={`min-h-[44px] px-3.5 rounded-xl text-xs font-medium border transition-colors whitespace-nowrap ${
                  showSafeZone
                    ? 'bg-[#1DB954]/15 border-[#1DB954]/40 text-[#1DB954]'
                    : 'bg-[#141619] border-white/[0.08] text-[#A0A8B4] hover:text-white'
                }`}
              >
                Safe Inset
              </button>

              <button
                type="button"
                onClick={() => setAodMode((prev) => !prev)}
                className={`min-h-[44px] px-3.5 rounded-xl text-xs font-medium border transition-colors whitespace-nowrap ${
                  aodMode
                    ? 'bg-[#1DB954]/15 border-[#1DB954]/40 text-[#1DB954]'
                    : 'bg-[#141619] border-white/[0.08] text-[#A0A8B4] hover:text-white'
                }`}
              >
                Always-On
              </button>

              <button
                type="button"
                onClick={() => setManualStandalone(true)}
                className="min-h-[44px] px-3.5 rounded-xl text-xs font-medium bg-[#141619] border border-white/[0.08] text-[#A0A8B4] hover:text-white flex items-center gap-1.5 transition-colors whitespace-nowrap"
              >
                <Maximize2 className="w-3.5 h-3.5" />
                <span>Pure 466px</span>
              </button>
            </div>
          </div>
        </section>

        {/* Right Companion Panel: Single-Elevation Inspector with Hairline Dividers */}
        <aside className="bg-[#141619] border border-white/[0.08] rounded-2xl p-7 divide-y divide-white/[0.07]">
          {/* Section 1: Spotify Web API Connection */}
          <div className="pb-6">
            <h2 className="text-[20px] font-bold tracking-tight text-white [text-wrap:balance]">
              Lightweight Spotify Controller
            </h2>
            <p className="mt-2 text-sm text-[#9AA2AE] leading-relaxed">
              Engineered for 466 × 466 Android displays with pure OLED black backgrounds, 48dp+
              zero-miss transport targets, radial progress, and rotary bezel volume.
            </p>

            <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs text-[#A0A8B4]">
                {controller.isLiveMode ? (
                  <span>
                    Connected as{' '}
                    <strong className="text-white font-semibold">
                      {controller.authStatus.displayName}
                    </strong>
                    <span className="mx-1.5 text-white/30">·</span>
                    <span className="text-[#1DB954] font-medium">Live Spotify API</span>
                  </span>
                ) : (
                  <span>
                    Local Preview Mode
                    <span className="mx-1.5 text-white/30">·</span>
                    <span>
                      {controller.authStatus.configured
                        ? 'OAuth ready'
                        : 'Add Spotify secrets to sync'}
                    </span>
                  </span>
                )}
              </div>

              {controller.feedback && (
                <p className="w-full text-xs text-[#1DB954] font-medium" role="status">
                  {controller.feedback}
                </p>
              )}
            </div>

            {!controller.isLiveMode && (
              <div className="mt-5 pt-4 border-t border-white/[0.06] space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[#C2C9D4]">Spotify Redirect URI</span>
                  <button
                    type="button"
                    onClick={() => copyText(controller.authStatus.redirectUri, 'redirect')}
                    className="min-h-[36px] px-2.5 rounded-lg text-xs font-medium text-[#B8C0CC] hover:text-white hover:bg-white/[0.06] flex items-center gap-1.5 transition-colors whitespace-nowrap"
                  >
                    {copiedField === 'redirect' ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-[#1DB954]" />
                        <span className="text-[#1DB954]">Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>Copy URI</span>
                      </>
                    )}
                  </button>
                </div>
                <p className="font-mono text-[11px] text-[#9AA2AE] bg-black/50 border border-white/[0.06] rounded-lg px-3 py-2.5 break-all">
                  {controller.authStatus.redirectUri}
                </p>
                {!controller.authStatus.configured ? (
                  <p className="text-xs text-[#8E96A4] leading-relaxed">
                    Add <span className="font-mono text-[#D5DBE3]">SPOTIFY_CLIENT_ID</span> and{' '}
                    <span className="font-mono text-[#D5DBE3]">SPOTIFY_CLIENT_SECRET</span> in
                    Secrets, then register the Redirect URI above in your Spotify Developer
                    Dashboard.
                  </p>
                ) : (
                  controller.isInIframe && (
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        const ok = await controller.completeManualExchange(callbackInput);
                        if (ok) setCallbackInput('');
                      }}
                      className="pt-2 space-y-2.5"
                    >
                      <p className="text-xs text-[#9AA2AE] leading-relaxed">
                        Free preview connect: add the <span className="font-mono text-[#D5DBE3]">127.0.0.1</span>{' '}
                        URI above in Spotify, click <strong className="text-white font-medium">Connect Spotify</strong>{' '}
                        and <strong className="text-white font-medium">Agree</strong>, then copy the popup&apos;s address bar URL here:
                      </p>
                      <div className="flex items-center gap-2">
                        <input
                          type="url"
                          value={callbackInput}
                          onChange={(e) => setCallbackInput(e.target.value)}
                          placeholder="http://127.0.0.1:3000/auth/callback?code=..."
                          aria-label="Paste Spotify callback URL"
                          className={`flex-1 min-w-0 h-[40px] px-3 rounded-lg bg-black/60 border text-xs font-mono text-white placeholder:text-[#667080] focus:outline-none focus:border-[#1DB954] ${
                            controller.awaitingCallbackPaste
                              ? 'border-[#1DB954]/60'
                              : 'border-white/[0.1]'
                          }`}
                        />
                        <button
                          type="submit"
                          disabled={controller.isExchangingCode || !callbackInput.trim()}
                          className="h-[40px] px-4 rounded-lg bg-[#1DB954] hover:bg-[#1ED760] disabled:opacity-45 text-black text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                        >
                          {controller.isExchangingCode ? 'Linking...' : 'Finish'}
                        </button>
                      </div>
                    </form>
                  )
                )}
              </div>
            )}
          </div>

          {/* Section 2: Tactile & Keyboard Controls */}
          <div className="py-6">
            <h3 className="text-sm font-semibold text-white">Hardware & Keyboard Controls</h3>
            <dl className="mt-3.5 grid grid-cols-2 gap-x-6 gap-y-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#9AA2AE]">Play / Pause</dt>
                <dd className="font-mono text-[#E5E9F0]">Space</dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#9AA2AE]">Previous / Next</dt>
                <dd className="font-mono text-[#E5E9F0]">← / →</dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#9AA2AE]">Rotary Volume</dt>
                <dd className="font-mono text-[#E5E9F0]">Wheel / ↑ ↓</dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#9AA2AE]">Save / AOD</dt>
                <dd className="font-mono text-[#E5E9F0]">L / A</dd>
              </div>
            </dl>
          </div>

          {/* Section 3: Android 466x466 Direct WebView URL */}
          <div className="pt-6">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-white">Android 466 × 466 Direct URL</h3>
              <button
                type="button"
                onClick={() => copyText(standaloneUrl, 'standalone')}
                className="min-h-[36px] px-2.5 rounded-lg text-xs font-medium text-[#B8C0CC] hover:text-white hover:bg-white/[0.06] flex items-center gap-1.5 transition-colors whitespace-nowrap"
              >
                {copiedField === 'standalone' ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-[#1DB954]" />
                    <span className="text-[#1DB954]">Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copy URL</span>
                  </>
                )}
              </button>
            </div>
            <p className="mt-2 text-xs text-[#8E96A4] leading-relaxed">
              Automatically collapses to edge-to-edge OLED 466 × 466 mode on Wear OS browsers and
              Android WebViews, or launch directly with{' '}
              <span className="font-mono text-[#D5DBE3]">?standalone=1</span>.
            </p>
          </div>
        </aside>
      </main>
    </div>
  );
}
