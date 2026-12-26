"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Pause, Play, X } from "lucide-react";
import {
  ProgressiveFluxLoader,
  type ProgressiveFluxPhase,
} from "./progressive-flux-loader";
import { Spokes } from "./spokes";
import styles from "./task-progress.module.css";

export type TaskProgressProps = {
  message: string;
  percent?: number;
  onStop: () => void;
  onPause?: () => void;
  onResume?: () => void;
  status?: "running" | "paused" | "success" | "error";
  completionTitle?: string;
  onDismiss?: () => void;
  modalContainer?: HTMLElement | null;
  startMinimized?: boolean;
};

const BURNT_ORANGE_GRADIENT =
  "linear-gradient(90deg, #8f3200 0%, #cc5500 35%, #f08a3c 55%, #cc5500 78%, #8f3200 100%)";
const BURNT_ORANGE_SHADOW =
  "0 0 18px rgba(204, 85, 0, 0.65), 0 0 32px rgba(240, 138, 60, 0.45), inset 0 1.5px 0 rgba(255, 224, 194, 0.45), inset 0 -2px 3px rgba(102, 34, 0, 0.5)";

function deriveFluxLabel(message: string): string {
  const lower = message.toLowerCase();
  if (/upload/.test(lower)) return "uploading";
  if (/moment|re-analy|reanaly/.test(lower)) return "finding moments";
  if (/analy|transcrib|audio|score|queue|prepar/.test(lower)) return "analyzing";
  if (/caption|subtitle/.test(lower)) return "adding captions";
  if (/cut|clip|render|trim/.test(lower)) return "cutting clip";
  if (/publish|youtube|post/.test(lower)) return "publishing";
  if (/export|download/.test(lower)) return "exporting";
  if (/complete|done|finish/.test(lower)) return "all done";

  const cleaned = message.trim().replace(/[.?!]+$/, "");
  if (cleaned.length > 0 && cleaned.length <= 22) {
    return cleaned.toLowerCase();
  }
  return "processing";
}

function deriveCompletionCopy(phase: string): { title: string; message: string } {
  if (phase === "uploading" || phase === "analyzing" || phase === "finding moments") {
    return {
      title: "Take analyzed",
      message: "Standout moments are ready to review in your project.",
    };
  }
  if (phase === "cutting clip") {
    return {
      title: "Cut ready",
      message: "Your clip has been added to the timeline.",
    };
  }
  if (phase === "adding captions") {
    return {
      title: "Captions ready",
      message: "Word-synced captions are ready on your clip.",
    };
  }
  if (phase === "publishing") {
    return {
      title: "Short published",
      message: "Your Short is live on YouTube.",
    };
  }
  if (phase === "exporting") {
    return {
      title: "Export ready",
      message: "Your video export is ready.",
    };
  }
  return {
    title: "All set",
    message: "Your project is updated and ready in the editor.",
  };
}

/** Task workflow progress modal powered by ProgressiveFluxLoader and live job updates. */
export default function TaskProgress({
  message,
  percent,
  onStop,
  onPause,
  onResume,
  status = "running",
  completionTitle,
  onDismiss,
  modalContainer,
  startMinimized = false,
}: TaskProgressProps) {
  const [minimized, setMinimized] = useState(Boolean(startMinimized));
  const [mounted, setMounted] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  const popupRef = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const detailId = useId();
  const isPaused = status === "paused";
  const finished = status === "success" || status === "error";
  const value = status === "success" ? 100 : percent !== undefined && Number.isFinite(percent)
    ? Math.round(Math.max(0, Math.min(100, percent)))
    : undefined;
  const donePhases = useMemo<ProgressiveFluxPhase[]>(
    () => [{ at: 0, label: "all done" }],
    [],
  );

  useEffect(() => {
    setMounted(true);
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(max-width: 900px)");
    const update = () => setIsMobile(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  // Clicking away or clicking another control minimizes the modal into the sidebar.
  useEffect(() => {
    if (minimized || !mounted) return;
    let active = false;
    const handleOutside = (event: PointerEvent) => {
      if (!active) return;
      const target = event.target as Node | null;
      if (target && popupRef.current && !popupRef.current.contains(target)) {
        setMinimized(true);
      }
    };
    const timer = window.setTimeout(() => {
      active = true;
      document.addEventListener("pointerdown", handleOutside);
    }, 250);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointerdown", handleOutside);
    };
  }, [minimized, mounted]);

  if (minimized) {
    return (
      <button
        type="button"
        className={styles.compact}
        data-status={status}
        onClick={() => setMinimized(false)}
        aria-label={`Show project progress: ${isPaused ? "Paused" : message}${value !== undefined ? `, ${value}%` : ""}`}
        title={isPaused ? "Paused" : message}
      >
        {status === "running" ? (
          <>
            <Spokes className={styles.compactSpinner} aria-hidden="true" />
            <span>{value !== undefined ? `${value}%` : "Working"}</span>
          </>
        ) : isPaused ? (
          <>
            <Pause size={15} aria-hidden="true" />
            <span>Paused</span>
          </>
        ) : status === "success" ? (
          <>
            <span className={`${styles.resultIcon} ${styles.success}`}>
              <Check size={14} aria-hidden="true" />
            </span>
            <span>Done</span>
          </>
        ) : (
          <>
            <span className={`${styles.resultIcon} ${styles.error}`}>
              <X size={14} aria-hidden="true" />
            </span>
            <span>Failed</span>
          </>
        )}
      </button>
    );
  }

  if (!mounted) return null;

  const useMonitorPortal = !isMobile && Boolean(modalContainer);
  const target = useMonitorPortal ? modalContainer! : document.body;

  return createPortal(
    <div
      className={styles.overlay}
      style={
        useMonitorPortal
          ? {
              position: "absolute",
              top: 0,
              right: 0,
              bottom: 0,
              left: 0,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: "16px",
              zIndex: 40,
              pointerEvents: "none",
            }
          : {
              position: "fixed",
              top: 0,
              right: 0,
              bottom: 0,
              left: 0,
              width: "100vw",
              height: "100dvh",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: "16px",
              zIndex: 120,
              pointerEvents: "none",
            }
      }
    >
      <section
        ref={popupRef}
        className={styles.popup}
        data-status={status}
        role="dialog"
        aria-modal="false"
        aria-labelledby={titleId}
        aria-describedby={detailId}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            if (finished) onDismiss?.();
            else setMinimized(true);
          }
        }}
      >
        <div className={styles.body}>
          {!finished ? (
            <>
              <h2 id={titleId} className={styles.srOnly}>
                {isPaused ? "Project workflow paused" : "Encore is working on your project"}
              </h2>
              <ProgressiveFluxLoader
                value={isPaused ? (value ?? 35) : value}
                phases={donePhases}
                duration={8}
                loop={!isPaused}
                paused={isPaused}
                showLabel={false}
                gradient={BURNT_ORANGE_GRADIENT}
                shadow={BURNT_ORANGE_SHADOW}
                className={styles.flux}
                barClassName={styles.fluxBar}
              />
              <div className={styles.statusRow}>
                <p id={detailId} role="status" className={styles.statusText}>
                  {isPaused ? "Paused" : message}
                </p>
                <strong className={styles.statusPct}>
                  {value !== undefined ? `${value}%` : isPaused ? "Paused" : "Working"}
                </strong>
              </div>
              <p className={styles.hint}>
                {isPaused
                  ? "Click Resume to continue where Encore left off."
                  : "You can keep editing while Encore works."}
              </p>
            </>
          ) : (
            <>
              <div className={styles.heading}>
                <span key={status} className={`${styles.resultIcon} ${status === "success" ? styles.success : styles.error}`}>
                  {status === "success" ? <Check size={22} aria-hidden="true" /> : <X size={22} aria-hidden="true" />}
                </span>
                <h2 id={titleId}>{status === "success" ? (completionTitle || "All set") : "Something went wrong"}</h2>
              </div>
              <p id={detailId} role="status">{message}</p>
              {status === "success" ? (
                <ProgressiveFluxLoader
                  value={100}
                  phases={donePhases}
                  showLabel={false}
                  gradient={BURNT_ORANGE_GRADIENT}
                  shadow={BURNT_ORANGE_SHADOW}
                  className={styles.fluxDone}
                  barClassName={styles.fluxBar}
                />
              ) : null}
            </>
          )}
        </div>
        <footer className={styles.footer}>
          {finished ? (
            <button type="button" onClick={onDismiss}>Dismiss</button>
          ) : isPaused ? (
            <button type="button" onClick={onResume}>
              <Play size={14} aria-hidden="true" /> Resume
            </button>
          ) : (
            <button type="button" onClick={onPause ?? onStop}>
              <Pause size={14} aria-hidden="true" /> Pause
            </button>
          )}
        </footer>
      </section>
    </div>,
    target,
  );
}

type TrackerProps = TaskProgressProps & {
  active: boolean;
  stopped: boolean;
  paused?: boolean;
  error?: string | null;
  analysisRunning: boolean;
  analysisError?: string | null;
  resetKey?: string | null;
  hideOnComplete?: boolean;
};

export function TaskProgressTracker({
  active,
  stopped,
  paused,
  error,
  analysisRunning,
  analysisError,
  resetKey,
  hideOnComplete = false,
  message,
  percent,
  onStop,
  onPause,
  onResume,
  modalContainer,
  startMinimized = false,
}: TrackerProps) {
  const [task, setTask] = useState<(TaskProgressProps & { id: number }) | null>(null);
  const wasActive = useRef(false);
  const lastWasAnalysis = useRef(false);
  const lastPhaseRef = useRef("processing");
  const lastPercentRef = useRef<number | undefined>(undefined);
  const prevResetKeyRef = useRef(resetKey);
  const sequence = useRef(0);
  const isPaused = Boolean(paused ?? stopped);

  useEffect(() => {
    const prevKey = prevResetKeyRef.current;
    prevResetKeyRef.current = resetKey;
    if (prevKey === resetKey) return;
    // Never dismiss the modal while a task is actively running or paused.
    if (active || isPaused || wasActive.current) {
      return;
    }
    wasActive.current = false;
    lastWasAnalysis.current = false;
    lastPhaseRef.current = "processing";
    lastPercentRef.current = undefined;
    setTask(null);
  }, [resetKey, active, isPaused]);

  useEffect(() => {
    if (isPaused) {
      if (wasActive.current || task?.status === "running" || task?.status === "paused") {
        const frozenPercent =
          percent !== undefined && Number.isFinite(percent) ? percent : lastPercentRef.current;
        setTask((previous) =>
          previous
            ? { ...previous, status: "paused", percent: frozenPercent, onStop, onPause, onResume }
            : {
                id: sequence.current || 1,
                message: "Paused",
                percent: frozenPercent,
                status: "paused",
                onStop,
                onPause,
                onResume,
              },
        );
      }
      return;
    }

    if (active) {
      if (!wasActive.current) {
        sequence.current += 1;
        lastWasAnalysis.current = analysisRunning;
      } else if (analysisRunning) {
        lastWasAnalysis.current = true;
      }
      lastPhaseRef.current = deriveFluxLabel(message);
      if (percent !== undefined && Number.isFinite(percent)) {
        lastPercentRef.current = percent;
      }
      wasActive.current = true;
      setTask({ id: sequence.current, message, percent, status: "running", onStop, onPause, onResume });
    } else if (wasActive.current) {
      wasActive.current = false;
      const failure = error || (lastWasAnalysis.current ? analysisError : null);
      if (!failure && hideOnComplete) {
        setTask(null);
      } else if (failure) {
        setTask((previous) => (previous ? { ...previous, status: "error", message: failure } : null));
      } else {
        const completion = deriveCompletionCopy(lastPhaseRef.current);
        setTask((previous) =>
          previous
            ? {
                ...previous,
                status: "success",
                completionTitle: completion.title,
                message: completion.message,
              }
            : null,
        );
      }
    }
    // onStop/onPause/onResume are read from the current render below; callback identity must not restart tracking.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, isPaused, error, analysisRunning, analysisError, hideOnComplete, message, percent]);

  return task ? (
    <TaskProgress
      key={task.id}
      {...task}
      modalContainer={modalContainer}
      startMinimized={startMinimized}
      onStop={onStop}
      onPause={onPause}
      onResume={onResume}
      onDismiss={() => {
        wasActive.current = false;
        setTask(null);
      }}
    />
  ) : null;
}
