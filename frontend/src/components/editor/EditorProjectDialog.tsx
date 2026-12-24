"use client";

import { useEffect, useId, useRef } from "react";
import { ArrowRight, Bookmark, X } from "lucide-react";
import styles from "./editor-project-dialog.module.css";

type Props = {
  kind: "leave" | "resume";
  draftName?: string;
  busy: boolean;
  saveDisabled?: boolean;
  error: string | null;
  onPrimary: () => void;
  onSecondary: () => void;
  onDismiss: () => void;
};

export default function EditorProjectDialog({ kind, draftName, busy, saveDisabled, error, onPrimary, onSecondary, onDismiss }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const primaryAction = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  const leaving = kind === "leave";

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    if (!primaryAction.current?.disabled) primaryAction.current?.focus();
    return () => element.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      className={styles.dialog}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      aria-busy={busy}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onDismiss();
      }}
    >
      <button type="button" className={styles.close} aria-label={leaving ? "Keep editing" : "Back to Home"} disabled={busy} onClick={onDismiss}>
        <X aria-hidden="true" />
      </button>
      <span className={styles.icon} aria-hidden="true"><Bookmark /></span>
      <p className={styles.eyebrow}>{leaving ? "Before you go" : "Welcome back"}</p>
      <h2 id={titleId}>{leaving ? "Leave this project?" : "You have a new saved draft"}</h2>
      <p id={descriptionId} className={styles.description}>
        {leaving ? "Save your project as a draft to pick up where you left off." : "Continue your saved project, or start something new."}
      </p>
      {!leaving && draftName ? <p className={styles.project}>{draftName}</p> : null}
      {error ? <p className={styles.error} role="alert">{error}</p> : null}
      <div className={styles.actions}>
        <button ref={primaryAction} type="button" className={styles.primary} disabled={busy || (leaving && saveDisabled)} onClick={onPrimary}>
          {busy ? (leaving ? "Saving…" : "Opening…") : leaving ? "Save as draft" : "Continue"}
          {!busy ? <ArrowRight aria-hidden="true" /> : null}
        </button>
        <button type="button" className={styles.secondary} disabled={busy} onClick={onSecondary}>
          {leaving ? "Quit Project" : "Start a new project"}
        </button>
      </div>
    </dialog>
  );
}
