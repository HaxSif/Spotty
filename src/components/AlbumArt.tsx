import { memo, useEffect, useRef, useState } from 'react';
import { Disc3 } from 'lucide-react';
import {
  btProxyImageDataUrl,
  canProxySpotifyOverBluetooth,
  getCachedBtImageDataUrl,
  isAllowedSpotifyImageUrl,
} from '../lib/pulseBluetooth';

interface AlbumArtProps {
  src: string;
  alt: string;
  className?: string;
  btSize?: number;
  priority?: 'high' | 'normal';
  lazy?: boolean;
}

// Single shared IntersectionObserver for all lazy list thumbnails (avoids creating 30+ observers per list)
const lazyIntersectCallbacks = new WeakMap<Element, () => void>();
let sharedLazyObserver: IntersectionObserver | null = null;

function getSharedLazyObserver(): IntersectionObserver | null {
  if (typeof IntersectionObserver === 'undefined') return null;
  if (!sharedLazyObserver) {
    sharedLazyObserver = new IntersectionObserver(
      (entries, observer) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const cb = lazyIntersectCallbacks.get(entry.target);
            lazyIntersectCallbacks.delete(entry.target);
            observer.unobserve(entry.target);
            if (cb) cb();
          }
        }
      },
      { rootMargin: '90px 0px', threshold: 0.01 }
    );
  }
  return sharedLazyObserver;
}

export const AlbumArt = memo(function AlbumArt({
  src,
  alt,
  className = '',
  btSize = 160,
  priority = 'normal',
  lazy = false,
}: AlbumArtProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [inView, setInView] = useState<boolean>(() => !lazy || typeof IntersectionObserver === 'undefined');
  const [resolvedSrc, setResolvedSrc] = useState<string>(() => {
    if (!src) return '';
    if (src.startsWith('data:') || !src.startsWith('https://')) return src;
    const cached = getCachedBtImageDataUrl(src, btSize);
    if (cached) return cached;
    const watchOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    return watchOffline ? '' : src;
  });
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState<boolean>(() => Boolean(resolvedSrc && resolvedSrc.startsWith('data:')));

  // Lazy-observe list thumbnails via one shared observer so off-screen rows don't flood Bluetooth RFCOMM
  useEffect(() => {
    if (!lazy || inView) return;
    const node = containerRef.current;
    const observer = getSharedLazyObserver();
    if (!node || !observer) {
      setInView(true);
      return;
    }
    lazyIntersectCallbacks.set(node, () => setInView(true));
    observer.observe(node);
    return () => {
      lazyIntersectCallbacks.delete(node);
      observer.unobserve(node);
    };
  }, [inView, lazy]);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);

    if (!src) {
      setResolvedSrc('');
      setLoaded(false);
      return;
    }

    // Already an inline base64 image pushed over Bluetooth or local asset
    if (src.startsWith('data:') || !src.startsWith('https://')) {
      setResolvedSrc(src);
      setLoaded(true);
      return;
    }

    // Instant hit from in-memory Bluetooth artwork LRU cache
    const cached = getCachedBtImageDataUrl(src, btSize);
    if (cached) {
      setResolvedSrc(cached);
      setLoaded(true);
      return;
    }

    // Wait until row scrolls near the watch viewport before hitting network / Bluetooth
    if (!inView) {
      setResolvedSrc('');
      setLoaded(false);
      return;
    }

    // If watch Wi-Fi is off and Bluetooth phone bridge is active, fetch Spotify artwork over Bluetooth
    const watchOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    if (watchOffline && canProxySpotifyOverBluetooth() && isAllowedSpotifyImageUrl(src)) {
      setResolvedSrc('');
      setLoaded(false);
      void btProxyImageDataUrl(src, btSize, priority).then((dataUrl) => {
        if (cancelled) return;
        if (dataUrl) {
          setResolvedSrc(dataUrl);
          setFailed(false);
        } else {
          setFailed(true);
        }
      });
      return () => {
        cancelled = true;
      };
    }

    setLoaded(false);
    setResolvedSrc(src);
    return () => {
      cancelled = true;
    };
  }, [btSize, inView, priority, src]);

  // Immediately reveal browser-cached images that completed before onLoad attached
  useEffect(() => {
    const img = imgRef.current;
    if (img && img.complete && img.naturalWidth > 0) {
      setLoaded(true);
    }
  }, [resolvedSrc]);

  const handleImgError = () => {
    // Fallback to Bluetooth Companion image proxy if direct watch network load failed
    if (
      resolvedSrc &&
      resolvedSrc.startsWith('https://') &&
      canProxySpotifyOverBluetooth() &&
      isAllowedSpotifyImageUrl(resolvedSrc)
    ) {
      const targetUrl = resolvedSrc;
      void btProxyImageDataUrl(targetUrl, btSize, priority).then((dataUrl) => {
        if (dataUrl) {
          setResolvedSrc(dataUrl);
          setFailed(false);
        } else {
          setFailed(true);
        }
      });
      return;
    }
    setFailed(true);
  };

  if (!resolvedSrc || failed) {
    return (
      <div
        ref={containerRef}
        className={`flex items-center justify-center bg-[#12151A] text-[#1DB954]/80 ${className}`}
        aria-label={alt}
      >
        <Disc3 className="w-1/2 h-1/2" strokeWidth={1.6} />
      </div>
    );
  }

  return (
    <div className={`relative bg-[#12151A] overflow-hidden ${className}`}>
      <img
        ref={imgRef}
        src={resolvedSrc}
        alt={alt}
        decoding="async"
        referrerPolicy="no-referrer"
        onLoad={() => setLoaded(true)}
        onError={handleImgError}
        className={`w-full h-full object-cover transition-opacity duration-200 ease-out ${
          loaded ? 'opacity-100' : 'opacity-0'
        }`}
      />
    </div>
  );
});
