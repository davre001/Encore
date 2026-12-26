"use client";

import { useEffect, useState, type CSSProperties } from "react";
import { useReducedMotionSafe } from "@/components/motion/useReducedMotionSafe";

type Flake = {
  id: number;
  emoji: string;
  left: string;
  size: number;
  duration: number;
  delay: number;
  drift: number;
  spin: number;
  opacity: number;
};

const EMOJI_POOL = [
  "❄️",
  "❄️",
  "❄️",
  "❄️",
  "❄️",
  "❄️",
  "❄️",
  "❄️",
  "❄️",
  "❄️",
  "❄️",
  "❄️",
  "❄️",
];

// Deterministic so SSR and client hydration agree with zero Math.random jitter.
const FLAKES: Flake[] = Array.from({ length: 26 }, (_, i) => {
  const emoji = EMOJI_POOL[i % EMOJI_POOL.length];
  const left = ((i * 37 + 7) % 98) + 1;
  const size = 12 + (i % 4) * 3;
  const duration = 9 + ((i * 7) % 10);
  const delay = -((i * 1.3) % 18);
  const drift = (i % 2 === 0 ? 1 : -1) * (10 + ((i * 9) % 19));
  const spin = (i % 2 === 0 ? 1 : -1) * (40 + ((i * 17) % 80));
  const opacity = Number((0.3 + ((i * 11) % 48) / 100).toFixed(2));
  return {
    id: i,
    emoji,
    left: `${left}%`,
    size,
    duration,
    delay,
    drift,
    spin,
    opacity,
  };
});

const SNOW_CSS = `
.encore-snow {
  position: absolute;
  inset: 0;
  z-index: 0;
  pointer-events: none;
  user-select: none;
}
.encore-snow__viewport {
  position: sticky;
  top: 0;
  width: 100%;
  height: 100vh;
  overflow: hidden;
}
.encore-snow__flake {
  position: absolute;
  top: -10vh;
  left: 0;
  line-height: 1;
  will-change: transform, opacity;
  animation-name: encore-snow-fall;
  animation-timing-function: linear;
  animation-iteration-count: infinite;
}
.encore-snow.is-paused .encore-snow__flake {
  animation-play-state: paused;
}
@keyframes encore-snow-fall {
  0% {
    transform: translate3d(0, -10vh, 0) rotate(0deg);
    opacity: 0;
  }
  8% {
    opacity: var(--snow-o, 0.55);
  }
  50% {
    transform: translate3d(var(--snow-drift, 18px), 52vh, 0) rotate(calc(var(--snow-spin, 60deg) * 0.5));
    opacity: var(--snow-o, 0.55);
  }
  92% {
    opacity: var(--snow-o, 0.55);
  }
  100% {
    transform: translate3d(calc(var(--snow-drift, 18px) * -0.4), 112vh, 0) rotate(var(--snow-spin, 60deg));
    opacity: 0;
  }
}
@media (prefers-reduced-motion: reduce) {
  .encore-snow {
    display: none;
  }
}
`;

export default function SeasonalSnowfall({ active }: { active: boolean }) {
  const reduced = useReducedMotionSafe();
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (!active || reduced) return;
    const sync = () => setPaused(document.hidden);
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => document.removeEventListener("visibilitychange", sync);
  }, [active, reduced]);

  if (!active || reduced) return null;

  return (
    <div
      className={`encore-snow${paused ? " is-paused" : ""}`}
      aria-hidden="true"
    >
      <style>{SNOW_CSS}</style>
      <div className="encore-snow__viewport">
        {FLAKES.map((flake) => (
          <span
            key={flake.id}
            className="encore-snow__flake"
            style={
              {
                left: flake.left,
                fontSize: `${flake.size}px`,
                animationDuration: `${flake.duration}s`,
                animationDelay: `${flake.delay}s`,
                "--snow-drift": `${flake.drift}px`,
                "--snow-spin": `${flake.spin}deg`,
                "--snow-o": flake.opacity,
              } as CSSProperties
            }
          >
            {flake.emoji}
          </span>
        ))}
      </div>
    </div>
  );
}
