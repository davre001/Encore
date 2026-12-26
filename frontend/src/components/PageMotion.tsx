"use client";

import { motion } from "motion/react";
import { usePathname } from "next/navigation";
import { useRef, type ReactNode } from "react";
import { useReducedMotionSafe } from "@/components/motion/useReducedMotionSafe";
import { EASE } from "@/lib/motion";

/*
 * Persists across the remounts `template.tsx` triggers on every navigation.
 * The very first mount of a session (a hard load or refresh) renders content
 * immediately with `initial={false}` so nothing is held at `opacity: 0` waiting
 * on hydration. Every client-side route change after that plays a smooth
 * compositor-only enter transition.
 *
 * Guarding on `window` keeps SSR always settled so hydration never mismatches.
 */
let clientMountedOnce = false;

export default function PageMotion({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const reduced = useReducedMotionSafe();
  const animateEnter = useRef(
    typeof window !== "undefined" && clientMountedOnce,
  );
  if (typeof window !== "undefined") clientMountedOnce = true;

  const shouldAnimate = animateEnter.current && !reduced;

  return (
    <motion.div
      key={pathname}
      initial={shouldAnimate ? { opacity: 0, y: 12, scale: 0.994 } : false}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={
        reduced ? { duration: 0 } : { duration: 0.28, ease: EASE }
      }
    >
      {children}
    </motion.div>
  );
}
