import { memo, useEffect, useState } from 'react';
import spottyLogoUrl from '../assets/spotty-logo.png';

const SIZE = 466;
const RING_RADIUS = 223;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const MANDATORY_SPLASH_MS = 3000;
const FADE_OUT_MS = 420;

// Ensure splash displays mandatorily on first app startup, never re-triggering on view switches
let splashCompletedThisSession = false;

const CARDINAL_TICKS = [0, 90, 180, 270].map((angleDeg) => {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  const cx = SIZE / 2;
  const cy = SIZE / 2;
  return {
    angleDeg,
    x1: cx + 226 * Math.cos(rad),
    y1: cy + 226 * Math.sin(rad),
    x2: cx + 216 * Math.cos(rad),
    y2: cy + 216 * Math.sin(rad),
  };
});

export const SplashOverlay = memo(function SplashOverlay() {
  const [visible, setVisible] = useState(() => !splashCompletedThisSession);
  const [fadingOut, setFadingOut] = useState(false);

  useEffect(() => {
    if (!visible) return;

    const fadeTimer = window.setTimeout(() => {
      setFadingOut(true);
    }, MANDATORY_SPLASH_MS);

    const doneTimer = window.setTimeout(() => {
      splashCompletedThisSession = true;
      setVisible(false);
    }, MANDATORY_SPLASH_MS + FADE_OUT_MS);

    return () => {
      window.clearTimeout(fadeTimer);
      window.clearTimeout(doneTimer);
    };
  }, [visible]);

  if (!visible) return null;

  return (
    <div
      role="status"
      aria-label="Spotty Watch loading — Developed by HaxSif"
      className="absolute inset-0 z-[60] bg-black flex flex-col items-center justify-between pt-[64px] pb-[36px] px-[48px] text-center select-none"
      style={{
        backgroundColor: '#000000',
        opacity: fadingOut ? 0 : 1,
        transition: `opacity ${FADE_OUT_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`,
        pointerEvents: fadingOut ? 'none' : 'auto',
      }}
    >
      {/* Precision 3-Second AMOLED Perimeter Sweep Ring */}
      <svg
        width={SIZE}
        height={SIZE}
        viewBox={`0 0 ${SIZE} ${SIZE}`}
        className="pointer-events-none absolute inset-0"
        aria-hidden="true"
      >
        <circle
          cx={SIZE / 2}
          cy={SIZE / 2}
          r={RING_RADIUS}
          fill="none"
          stroke="rgba(255,255,255,0.07)"
          strokeWidth={2}
        />
        <circle
          cx={SIZE / 2}
          cy={SIZE / 2}
          r={RING_RADIUS}
          fill="none"
          stroke="#1DB954"
          strokeWidth={2.5}
          strokeLinecap="round"
          strokeDasharray={RING_CIRCUMFERENCE}
          strokeDashoffset={RING_CIRCUMFERENCE}
          transform={`rotate(-90 ${SIZE / 2} ${SIZE / 2})`}
          className="spotty-splash-ring"
          style={
            {
              '--splash-circumference': `${RING_CIRCUMFERENCE}`,
            } as React.CSSProperties
          }
        />
        {CARDINAL_TICKS.map((t) => (
          <line
            key={t.angleDeg}
            x1={t.x1}
            y1={t.y1}
            x2={t.x2}
            y2={t.y2}
            stroke="rgba(29,185,84,0.55)"
            strokeWidth={2}
            strokeLinecap="round"
          />
        ))}
      </svg>

      {/* Center Brand Emblem & Developer Signature */}
      <div className="relative z-10 flex-1 flex flex-col items-center justify-center spotty-splash-enter">
        {/* Crisp Circular Emblem with Lightweight Radial AMOLED Halo (No GPU Blur) */}
        <div
          className="relative flex items-center justify-center"
          style={{
            width: '148px',
            height: '148px',
            background:
              'radial-gradient(circle, rgba(29,185,84,0.22) 0%, rgba(29,185,84,0.06) 46%, rgba(0,0,0,0) 72%)',
          }}
        >
          <img
            src={spottyLogoUrl}
            alt="Spotty Watch emblem"
            width={114}
            height={114}
            decoding="sync"
            className="w-[114px] h-[114px] object-contain"
          />
        </div>

        {/* Wordmark */}
        <div className="mt-2 text-[17px] font-bold tracking-[0.22em] text-white/95 uppercase">
          Spotty Watch
        </div>

        {/* Hairline Emerald Accent */}
        <div className="mt-4 mb-4 w-[42px] h-[1.5px] bg-[#1DB954]/80" aria-hidden="true" />

        {/* Developer Credit */}
        <div className="flex flex-col items-center">
          <span className="text-[11px] font-medium tracking-[0.2em] text-white/50 uppercase">
            Developed by
          </span>
          <span className="mt-1 text-[25px] font-bold tracking-[0.04em] text-white leading-tight">
            HaxSif
          </span>
        </div>
      </div>

      {/* Bottom Small Copyright Line: Copyright [logo] 2026 */}
      <div className="relative z-10 flex items-center justify-center text-[11px] font-medium tracking-[0.09em] text-white/50">
        <span>Copyright</span>
        <img
          src={spottyLogoUrl}
          alt="Spotty logo"
          width={15}
          height={15}
          decoding="sync"
          className="w-[15px] h-[15px] object-contain rounded-full"
          style={{ marginLeft: '5px', marginRight: '5px' }}
        />
        <span className="tabular-nums">2026</span>
      </div>
    </div>
  );
});
