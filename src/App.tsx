import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Minimize2 } from 'lucide-react';
import { WatchController } from './components/WatchController';
import { useSpotifyController } from './hooks/useSpotifyController';
import type { DisplayShape } from './types';

const DesktopWorkbench = lazy(() => import('./components/DesktopWorkbench'));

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
  const [aodMode, setAodMode] = useState(false);
  const [progressTickActive, setProgressTickActive] = useState(true);
  const controller = useSpotifyController({
    aodMode,
    pauseProgressTick: !progressTickActive && !aodMode,
  });
  const controllerRef = useRef(controller);
  controllerRef.current = controller;
  const { width, height } = useViewportMetrics();

  const [shape, setShape] = useState<DisplayShape>('round');
  const [showSafeZone, setShowSafeZone] = useState(false);
  const [manualStandalone, setManualStandalone] = useState(() => {
    if (typeof window === 'undefined') return false;
    return new URLSearchParams(window.location.search).get('standalone') === '1';
  });

  const isNativeCompactViewport = width <= 540 || height <= 540;
  const isStandalone = controller.isNativeApp || isNativeCompactViewport || manualStandalone;

  const handleEnterAod = useCallback(() => setAodMode(true), []);
  const handleExitAod = useCallback(() => setAodMode(false), []);
  const handleEnterStandalone = useCallback(() => setManualStandalone(true), []);

  // On native Android smartwatch/device, scale 466x466 edge-to-edge to match exact display diameter
  // regardless of Android 8.0 DPI (e.g. 233px @ 2x, 311px @ 1.5x, 400px, or 466px @ 1x)
  const minViewportSide = Math.max(120, Math.min(width, height));
  const watchScale = controller.isNativeApp
    ? minViewportSide / 466
    : minViewportSide < 466
      ? minViewportSide / 466
      : 1;
  const scaledWatchPx = Math.round(466 * watchScale);

  // Global keyboard shortcuts (skip on native touch-only watch; stable listener via ref)
  useEffect(() => {
    if (controller.isNativeApp) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      const ctrl = controllerRef.current;

      if (e.code === 'Space') {
        e.preventDefault();
        ctrl.togglePlay();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        ctrl.nextTrack();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        ctrl.previousTrack();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        ctrl.adjustVolume(5);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        ctrl.adjustVolume(-5);
      } else if (e.key.toLowerCase() === 'l') {
        ctrl.toggleLike();
      } else if (e.key.toLowerCase() === 'a') {
        setAodMode((prev) => !prev);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [controller.isNativeApp]);

  // NATIVE 466×466 OR STANDALONE DIRECT MODE (Zero outer chrome, zero page scroll, pure AMOLED #000000)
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
              queueLoading={controller.queueLoading}
              likedTracks={controller.likedTracks}
              likedStartOffset={controller.likedStartOffset}
              likedTotal={controller.likedTotal}
              likedLoading={controller.likedLoading}
              likedLoadingMore={controller.likedLoadingMore}
              likedLoadingPrev={controller.likedLoadingPrev}
              likedHasMore={controller.likedHasMore}
              likedHasPrev={controller.likedHasPrev}
              playlists={controller.playlists}
              playlistsLoading={controller.playlistsLoading}
              playlistsNeedsReconnect={controller.playlistsNeedsReconnect}
              playlistTracks={controller.playlistTracks}
              playlistStartOffset={controller.playlistStartOffset}
              playlistTotal={controller.playlistTotal}
              playlistTracksLoading={controller.playlistTracksLoading}
              playlistTracksLoadingMore={controller.playlistTracksLoadingMore}
              playlistTracksLoadingPrev={controller.playlistTracksLoadingPrev}
              playlistHasMore={controller.playlistHasMore}
              playlistHasPrev={controller.playlistHasPrev}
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
              onEnterAod={handleEnterAod}
              onExitAod={handleExitAod}
              onProgressVisibilityChange={setProgressTickActive}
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
              customClientId={controller.customClientId}
              hasDefaultClientId={controller.hasDefaultClientId}
              onSaveCustomClientId={controller.saveCustomClientId}
              onResetCustomClientId={controller.resetCustomClientId}
              onConnectSpotify={controller.connectSpotify}
              onDisconnectSpotify={controller.disconnectSpotify}
              onRefreshBtDevices={controller.refreshBtDevices}
              onConnectBtDevice={controller.connectBtDevice}
              onDisconnectBt={controller.disconnectBt}
              onRefreshDevices={controller.refreshDevices}
              onRefreshQueue={controller.refreshQueue}
              onRefreshLiked={controller.refreshLikedTracks}
              onLoadMoreLiked={controller.loadMoreLikedTracks}
              onLoadPreviousLiked={controller.loadPreviousLikedTracks}
              onRefreshPlaylists={controller.refreshPlaylists}
              onOpenPlaylist={controller.openPlaylist}
              onLoadMorePlaylistTracks={controller.loadMorePlaylistTracks}
              onLoadPreviousPlaylistTracks={controller.loadPreviousPlaylistTracks}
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

  // DESKTOP STUDIO WORKBENCH (Code-split so Android 8.0 watch APK skips parsing desktop UI)
  return (
    <Suspense fallback={<div className="min-h-screen bg-black" />}>
      <DesktopWorkbench
        controller={controller}
        shape={shape}
        setShape={setShape}
        aodMode={aodMode}
        setAodMode={setAodMode}
        showSafeZone={showSafeZone}
        setShowSafeZone={setShowSafeZone}
        onEnterStandalone={handleEnterStandalone}
        onProgressVisibilityChange={setProgressTickActive}
      />
    </Suspense>
  );
}
