import { useEffect, useState } from 'react';
import { Disc3 } from 'lucide-react';
import {
  btProxyImageDataUrl,
  canProxySpotifyOverBluetooth,
  isAllowedSpotifyImageUrl,
} from '../lib/pulseBluetooth';

interface AlbumArtProps {
  src: string;
  alt: string;
  className?: string;
}

export function AlbumArt({ src, alt, className = '' }: AlbumArtProps) {
  const [resolvedSrc, setResolvedSrc] = useState<string>(src);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);

    if (!src) {
      setResolvedSrc('');
      return;
    }

    // Already an inline base64 image pushed over Bluetooth or local asset
    if (src.startsWith('data:') || !src.startsWith('https://')) {
      setResolvedSrc(src);
      return;
    }

    // If watch Wi-Fi is off and Bluetooth phone bridge is active, fetch Spotify artwork over Bluetooth immediately
    const watchOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    if (watchOffline && canProxySpotifyOverBluetooth() && isAllowedSpotifyImageUrl(src)) {
      setResolvedSrc('');
      void btProxyImageDataUrl(src).then((dataUrl) => {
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

    setResolvedSrc(src);
    return () => {
      cancelled = true;
    };
  }, [src]);

  const handleImgError = () => {
    // Fallback to Bluetooth Companion image proxy if direct watch network load failed
    if (
      resolvedSrc &&
      resolvedSrc.startsWith('https://') &&
      canProxySpotifyOverBluetooth() &&
      isAllowedSpotifyImageUrl(resolvedSrc)
    ) {
      const targetUrl = resolvedSrc;
      void btProxyImageDataUrl(targetUrl).then((dataUrl) => {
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
        className={`flex items-center justify-center bg-gradient-to-br from-[#1E242B] to-[#0D1014] text-[#1DB954]/80 ${className}`}
        aria-label={alt}
      >
        <Disc3 className="w-1/2 h-1/2" strokeWidth={1.6} />
      </div>
    );
  }

  return (
    <img
      src={resolvedSrc}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={handleImgError}
      className={`object-cover ${className}`}
    />
  );
}
