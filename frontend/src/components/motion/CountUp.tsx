"use client";

import { useEffect } from "react";
import { motion, useSpring, useTransform } from "motion/react";
import { useReducedMotionSafe } from "./useReducedMotionSafe";

type CountUpProps = {
  value: number;
  /** Defaults to a thousands-separated integer. */
  format?: (value: number) => string;
  suffix?: string;
  className?: string;
};

function thousands(value: number) {
  return Math.round(value).toLocaleString();
}

/**
 * Counts smoothly toward `value` whenever it updates. Starts at `value` so
 * cached numbers render immediately without flashing 0.
 *
 * Callers should give the target element `font-variant-numeric: tabular-nums`,
 * otherwise the box width jitters as the digits change.
 */
export default function CountUp({
  value,
  format = thousands,
  suffix = "",
  className,
}: CountUpProps) {
  const reduced = useReducedMotionSafe();
  const progress = useSpring(value, { stiffness: 280, damping: 30, mass: 0.6 });
  const text = useTransform(progress, (n) => `${format(n)}${suffix}`);

  useEffect(() => {
    if (!reduced) progress.set(value);
  }, [reduced, progress, value]);

  if (reduced) {
    return (
      <span className={className}>
        {format(value)}
        {suffix}
      </span>
    );
  }

  return <motion.span className={className}>{text}</motion.span>;
}
