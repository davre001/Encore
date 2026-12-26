"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { AnimatePresence, motion } from "motion/react";
import { ArrowLeft, ArrowRight, Compass, X } from "lucide-react";
import { EASE } from "@/lib/motion";
import { useReducedMotionSafe } from "@/components/motion/useReducedMotionSafe";

export function walkthroughStorageKey(userId?: string | null): string {
  return `encore.walkthrough.done.${userId ?? "anon"}`;
}

type TourStep = {
  id: string;
  target: string;
  badge: string;
  title: string;
  description: string;
  ctaHref?: string;
  ctaLabel?: string;
};

const TOUR_STEPS: TourStep[] = [
  {
    id: "kpis",
    target: "home-kpis",
    badge: "Performance KPIs",
    title: "Track what lands at a glance",
    description:
      "Total views, hit rate, median views, and your tape count live here, calibrated to your experience level and subscriber count.",
  },
  {
    id: "editor",
    target: "home-editor-cta",
    badge: "Cut Room",
    title: "Drop a long take into the editor",
    description:
      "Upload a stream, vlog, or interview. Encore finds the standout moments, drafts captions and hashtags, and gets your Short ready to post.",
    ctaHref: "/editor",
    ctaLabel: "Open editor →",
  },
  {
    id: "views-chart",
    target: "home-views-chart",
    badge: "Daily Activity",
    title: "See views and uploads day by day",
    description:
      "Toggle between Views and Uploads across the last 7 days and hover any bar to compare each Short against your median.",
  },
  {
    id: "verdict",
    target: "home-verdict",
    badge: "Taste Memory",
    title: "Encore grades every Short and remembers",
    description:
      "Once a Short passes your review window, Encore marks it hit, mid, or flop and folds what worked into your personal playbook.",
  },
  {
    id: "recent",
    target: "home-recent",
    badge: "Your Tapes",
    title: "Jump back into any tape",
    description:
      "Pick up drafts or inspect posted Shorts from recent activity. Use the left rail anytime to switch between History, Analytics, Profile, and Settings.",
  },
];

type RectBox = {
  top: number;
  left: number;
  width: number;
  height: number;
};

const SPOTLIGHT_PAD = 8;
const VIEWPORT_MARGIN = 16;
const POPOVER_GAP = 14;
const POPOVER_FALLBACK_HEIGHT = 260;

export interface InteractiveWalkthroughProps {
  open: boolean;
  onClose: () => void;
  userId?: string | null;
}

export default function InteractiveWalkthrough({
  open,
  onClose,
}: InteractiveWalkthroughProps) {
  const reduced = useReducedMotionSafe();
  const [mounted, setMounted] = useState(false);
  const [stepIndex, setStepIndex] = useState(0);
  const [rect, setRect] = useState<RectBox | null>(null);
  const [vp, setVp] = useState({ width: 1280, height: 800 });
  const [cardHeight, setCardHeight] = useState(POPOVER_FALLBACK_HEIGHT);
  const dialogRef = useRef<HTMLDivElement>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  const step = TOUR_STEPS[stepIndex] ?? TOUR_STEPS[0];
  const isFirst = stepIndex === 0;
  const isLast = stepIndex === TOUR_STEPS.length - 1;

  const measureTarget = useCallback(() => {
    if (typeof window === "undefined") return;
    setVp({ width: window.innerWidth, height: window.innerHeight });

    const el = document.querySelector(`[data-tour="${step.target}"]`);
    if (!el) {
      setRect(null);
      return;
    }
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) {
      setRect(null);
      return;
    }
    setRect({
      top: r.top,
      left: r.left,
      width: r.width,
      height: r.height,
    });
  }, [step.target]);

  // Reset to step 0 and save/restore keyboard focus on open/close
  useEffect(() => {
    if (open) {
      prevFocusRef.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      setStepIndex(0);
      const id = window.requestAnimationFrame(() => {
        dialogRef.current?.focus({ preventScroll: true });
      });
      return () => window.cancelAnimationFrame(id);
    } else if (prevFocusRef.current) {
      prevFocusRef.current.focus({ preventScroll: true });
      prevFocusRef.current = null;
    }
  }, [open]);

  // Measure actual rendered dialog height so placement never clips vertically
  useLayoutEffect(() => {
    if (!open || !mounted) return;
    const node = dialogRef.current;
    if (!node) return;
    const measureCard = () => {
      const h = node.getBoundingClientRect().height;
      if (h > 0) setCardHeight(Math.ceil(h));
    };
    measureCard();
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(measureCard);
      ro.observe(node);
    }
    return () => {
      ro?.disconnect();
    };
  }, [open, mounted, step.id]);

  // Scroll target into view and observe layout changes
  useLayoutEffect(() => {
    if (!open || !mounted) return;

    const el = document.querySelector(`[data-tour="${step.target}"]`);
    if (el instanceof HTMLElement) {
      el.scrollIntoView({
        behavior: reduced ? "auto" : "smooth",
        block: "center",
        inline: "nearest",
      });
    }

    measureTarget();
    const rafId = window.requestAnimationFrame(measureTarget);
    const settleId1 = window.setTimeout(measureTarget, reduced ? 0 : 300);
    const settleId2 = window.setTimeout(measureTarget, reduced ? 0 : 600);

    let ro: ResizeObserver | null = null;
    if (el && typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(measureTarget);
      ro.observe(el);
    }

    window.addEventListener("resize", measureTarget, { passive: true });
    window.addEventListener("scroll", measureTarget, { passive: true });
    window.addEventListener("scrollend", measureTarget as EventListener, {
      passive: true,
    });

    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(settleId1);
      window.clearTimeout(settleId2);
      ro?.disconnect();
      window.removeEventListener("resize", measureTarget);
      window.removeEventListener("scroll", measureTarget);
      window.removeEventListener("scrollend", measureTarget as EventListener);
    };
  }, [open, mounted, step.target, reduced, measureTarget]);

  // Keyboard navigation: Escape to skip/close, arrows to step
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      } else if (event.key === "ArrowRight" && !isLast) {
        event.preventDefault();
        setStepIndex((i) => Math.min(TOUR_STEPS.length - 1, i + 1));
      } else if (event.key === "ArrowLeft" && !isFirst) {
        event.preventDefault();
        setStepIndex((i) => Math.max(0, i - 1));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, isFirst, isLast, onClose]);

  const cutout = useMemo(() => {
    if (!rect) return null;
    const left = Math.max(6, rect.left - SPOTLIGHT_PAD);
    const top = Math.max(6, rect.top - SPOTLIGHT_PAD);
    const right = Math.min(vp.width - 6, rect.left + rect.width + SPOTLIGHT_PAD);
    const bottom = Math.min(
      vp.height - 6,
      rect.top + rect.height + SPOTLIGHT_PAD,
    );
    return {
      left,
      top,
      width: Math.max(0, right - left),
      height: Math.max(0, bottom - top),
      right,
      bottom,
    };
  }, [rect, vp.width, vp.height]);

  const blurClipPath = useMemo(() => {
    if (!cutout) return undefined;
    return `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${cutout.left}px ${cutout.top}px, ${cutout.left}px ${cutout.bottom}px, ${cutout.right}px ${cutout.bottom}px, ${cutout.right}px ${cutout.top}px, ${cutout.left}px ${cutout.top}px)`;
  }, [cutout]);

  const popoverStyle = useMemo<CSSProperties>(() => {
    const cardWidth = Math.min(380, Math.max(280, vp.width - VIEWPORT_MARGIN * 2));
    const clampedH = Math.min(cardHeight, Math.max(120, vp.height - VIEWPORT_MARGIN * 2));
    const maxLeft = Math.max(VIEWPORT_MARGIN, vp.width - cardWidth - VIEWPORT_MARGIN);
    const maxTop = Math.max(VIEWPORT_MARGIN, vp.height - clampedH - VIEWPORT_MARGIN);

    const clampLeft = (val: number) => Math.max(VIEWPORT_MARGIN, Math.min(maxLeft, val));
    const clampTop = (val: number) => Math.max(VIEWPORT_MARGIN, Math.min(maxTop, val));

    if (!cutout) {
      return {
        position: "fixed",
        width: cardWidth,
        left: clampLeft((vp.width - cardWidth) / 2),
        top: clampTop((vp.height - clampedH) / 2),
      };
    }

    const centeredLeft = clampLeft(cutout.left + cutout.width / 2 - cardWidth / 2);
    const centeredTop = clampTop(cutout.top + cutout.height / 2 - clampedH / 2);

    const spaceBelow = vp.height - cutout.bottom - VIEWPORT_MARGIN;
    if (spaceBelow >= clampedH + POPOVER_GAP) {
      return {
        position: "fixed",
        width: cardWidth,
        left: centeredLeft,
        top: clampTop(cutout.bottom + POPOVER_GAP),
      };
    }

    const spaceAbove = cutout.top - VIEWPORT_MARGIN;
    if (spaceAbove >= clampedH + POPOVER_GAP) {
      return {
        position: "fixed",
        width: cardWidth,
        left: centeredLeft,
        top: clampTop(cutout.top - POPOVER_GAP - clampedH),
      };
    }

    const spaceRight = vp.width - cutout.right - VIEWPORT_MARGIN;
    if (spaceRight >= cardWidth + POPOVER_GAP) {
      return {
        position: "fixed",
        width: cardWidth,
        left: clampLeft(cutout.right + POPOVER_GAP),
        top: centeredTop,
      };
    }

    const spaceLeft = cutout.left - VIEWPORT_MARGIN;
    if (spaceLeft >= cardWidth + POPOVER_GAP) {
      return {
        position: "fixed",
        width: cardWidth,
        left: clampLeft(cutout.left - POPOVER_GAP - cardWidth),
        top: centeredTop,
      };
    }

    return {
      position: "fixed",
      width: cardWidth,
      left: centeredLeft,
      top: maxTop,
    };
  }, [cutout, vp.width, vp.height, cardHeight]);

  const handleNext = () => {
    if (isLast) {
      onClose();
    } else {
      setStepIndex((i) => Math.min(TOUR_STEPS.length - 1, i + 1));
    }
  };

  const handleBack = () => {
    if (!isFirst) {
      setStepIndex((i) => Math.max(0, i - 1));
    }
  };

  if (!mounted) return null;

  return createPortal(
    <AnimatePresence>
      {open ? (
        <div
          className="fixed inset-0 z-[900]"
          role="presentation"
          aria-live="polite"
        >
          {/* SVG spotlight mask backdrop */}
          <motion.div
            key="tour-backdrop"
            initial={reduced ? { opacity: 1 } : { opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0 }}
            transition={
              reduced ? { duration: 0 } : { duration: 0.2, ease: EASE }
            }
            className="fixed inset-0"
            onClick={onClose}
          >
            <div
              aria-hidden="true"
              className="pointer-events-none fixed inset-0"
              style={{
                backdropFilter: "blur(6px)",
                WebkitBackdropFilter: "blur(6px)",
                clipPath: blurClipPath,
              }}
            />
            <svg
              className="block h-full w-full"
              viewBox={`0 0 ${vp.width} ${vp.height}`}
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              <defs>
                <mask id="encore-tour-mask">
                  <rect
                    x="0"
                    y="0"
                    width={vp.width}
                    height={vp.height}
                    fill="white"
                  />
                  {cutout ? (
                    <rect
                      x={cutout.left}
                      y={cutout.top}
                      width={cutout.width}
                      height={cutout.height}
                      rx="16"
                      ry="16"
                      fill="black"
                    />
                  ) : null}
                </mask>
              </defs>
              <rect
                x="0"
                y="0"
                width={vp.width}
                height={vp.height}
                fill="rgba(0, 0, 0, 0.48)"
                mask="url(#encore-tour-mask)"
              />
            </svg>
          </motion.div>

          {/* White highlight ring around spotlighted target */}
          {cutout ? (
            <div
              aria-hidden="true"
              className="pointer-events-none fixed rounded-[16px]"
              style={{
                left: cutout.left,
                top: cutout.top,
                width: cutout.width,
                height: cutout.height,
                boxShadow:
                  "0 0 0 2px #ffffff, 0 0 24px rgba(255, 255, 255, 0.2)",
                transition: reduced
                  ? "none"
                  : "left 0.26s cubic-bezier(0.22,1,0.36,1), top 0.26s cubic-bezier(0.22,1,0.36,1), width 0.26s cubic-bezier(0.22,1,0.36,1), height 0.26s cubic-bezier(0.22,1,0.36,1)",
              }}
            />
          ) : null}

          {/* Walkthrough dialog popover */}
          <motion.div
            ref={dialogRef}
            key={step.id}
            role="dialog"
            aria-modal="true"
            aria-labelledby="encore-tour-title"
            aria-describedby="encore-tour-desc"
            tabIndex={-1}
            initial={
              reduced ? { opacity: 1 } : { opacity: 0, y: 10, scale: 0.98 }
            }
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, y: 6, scale: 0.98 }}
            transition={
              reduced
                ? { duration: 0 }
                : { duration: 0.24, ease: EASE }
            }
            style={{
              ...popoverStyle,
              background:
                "linear-gradient(180deg, rgba(255, 255, 255, 0.12) 0%, rgba(16, 16, 22, 0.32) 100%)",
              backdropFilter: "blur(26px) saturate(165%)",
              WebkitBackdropFilter: "blur(26px) saturate(165%)",
              border: "1px solid rgba(255, 255, 255, 0.22)",
              boxShadow:
                "inset 0 1px 0 rgba(255, 255, 255, 0.3), 0 24px 60px -18px rgba(0, 0, 0, 0.65)",
            }}
            className="z-[910] max-h-[calc(100vh-2rem)] overflow-y-auto rounded-2xl p-5 text-white outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
          >
            {/* 5-segment progress bar */}
            <div
              className="grid grid-cols-5 gap-1.5"
              role="tablist"
              aria-label="Walkthrough steps"
            >
              {TOUR_STEPS.map((item, idx) => {
                const active = idx === stepIndex;
                const done = idx < stepIndex;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-label={`Step ${idx + 1}: ${item.title}`}
                    aria-selected={active}
                    onClick={() => setStepIndex(idx)}
                    className="h-1.5 cursor-pointer rounded-full bg-white/15 p-0 transition-colors hover:bg-white/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                  >
                    <span
                      className="block h-full rounded-full"
                      style={{
                        width: done || active ? "100%" : "0%",
                        background:
                          "linear-gradient(90deg, rgba(255,255,255,0.65), #ffffff)",
                        transition: reduced
                          ? "none"
                          : "width 0.3s cubic-bezier(0.22,1,0.36,1)",
                      }}
                    />
                  </button>
                );
              })}
            </div>

            {/* Header row */}
            <div className="mt-3.5 flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-2.5 py-1 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-white ring-1 ring-inset ring-white/20">
                <Compass className="size-3" aria-hidden="true" />
                <span>
                  {stepIndex + 1}/{TOUR_STEPS.length} · {step.badge}
                </span>
              </span>

              <button
                type="button"
                onClick={onClose}
                aria-label="Close walkthrough"
                className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            </div>

            <h2
              id="encore-tour-title"
              className="mt-3 text-[17px] font-semibold leading-snug tracking-[-0.02em] text-white"
            >
              {step.title}
            </h2>
            <p
              id="encore-tour-desc"
              className="mt-1.5 text-[13.5px] leading-relaxed text-zinc-100/90"
            >
              {step.description}
            </p>

            {step.ctaHref && step.ctaLabel ? (
              <Link
                href={step.ctaHref}
                onClick={onClose}
                className="mt-3 inline-flex items-center gap-1 text-[12.5px] font-medium text-white underline underline-offset-4 transition-colors hover:text-zinc-300 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
              >
                {step.ctaLabel}
              </Link>
            ) : null}

            {/* Footer controls */}
            <div className="mt-5 flex items-center justify-between gap-2 border-t border-white/10 pt-3.5">
              <button
                type="button"
                onClick={onClose}
                className="cursor-pointer rounded-lg px-2 py-1.5 text-xs font-medium text-zinc-400 transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
              >
                Skip tour
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleBack}
                  disabled={isFirst}
                  className="inline-flex h-9 cursor-pointer items-center gap-1 rounded-xl border border-white/[0.2] bg-[linear-gradient(180deg,rgba(255,255,255,0.08)_0%,rgba(16,16,22,0.24)_100%)] px-3 text-xs font-medium text-white backdrop-blur-[26px] backdrop-saturate-[165%] shadow-[inset_0_1px_0_rgba(255,255,255,0.3)] transition-all hover:border-white/[0.28] hover:bg-[linear-gradient(180deg,rgba(255,255,255,0.14)_0%,rgba(16,16,22,0.3)_100%)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:cursor-default disabled:opacity-35 disabled:hover:border-white/[0.2] disabled:hover:bg-[linear-gradient(180deg,rgba(255,255,255,0.08)_0%,rgba(16,16,22,0.24)_100%)]"
                >
                  <ArrowLeft className="size-3.5" aria-hidden="true" />
                  <span>Back</span>
                </button>
                <button
                  type="button"
                  onClick={handleNext}
                  className="inline-flex h-9 cursor-pointer items-center gap-1 rounded-xl border border-white/[0.28] bg-[linear-gradient(180deg,rgba(255,255,255,0.16)_0%,rgba(16,16,22,0.32)_100%)] px-3.5 text-xs font-semibold text-white backdrop-blur-[26px] backdrop-saturate-[165%] shadow-[inset_0_1px_0_rgba(255,255,255,0.3)] transition-all hover:border-white/[0.36] hover:bg-[linear-gradient(180deg,rgba(255,255,255,0.22)_0%,rgba(16,16,22,0.36)_100%)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                >
                  <span>{isLast ? "Done" : "Next"}</span>
                  {!isLast ? (
                    <ArrowRight className="size-3.5" aria-hidden="true" />
                  ) : null}
                </button>
              </div>
            </div>
          </motion.div>
        </div>
      ) : null}
    </AnimatePresence>,
    document.body,
  );
}
