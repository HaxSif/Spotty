import { useState } from 'react';
import { Disc3 } from 'lucide-react';

interface AlbumArtProps {
  src: string;
  alt: string;
  className?: string;
}

export function AlbumArt({ src, alt, className = '' }: AlbumArtProps) {
  const [failed, setFailed] = useState(false);

  if (!src || failed) {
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
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={`object-cover ${className}`}
    />
  );
}
