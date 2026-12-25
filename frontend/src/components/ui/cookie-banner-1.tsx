"use client";

import { useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Cookie,
  Info,
  KeyRound,
  Shield,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";

type Prefs = {
  necessary: boolean;
  functional: boolean;
  analytics: boolean;
  marketing: boolean;
};

export interface CookiePanelInfoItem {
  title: string;
  desc: string;
}

export interface CookiePanelProps {
  open?: boolean;
  title?: string;
  message?: string;
  acceptText?: string;
  acceptDisabled?: boolean;
  customizeText?: string;
  secondaryActionText?: string;
  icon?: "cookie" | "shield" | "info" | "key";
  className?: string;
  zIndexClass?: string;
  showLegalLinks?: boolean;
  privacyHref?: string;
  termsHref?: string;
  error?: string | null;
  infoItems?: CookiePanelInfoItem[];
  onAccept?: () => void | Promise<void>;
  onSecondaryAction?: () => void;
  onDismiss?: () => void;
}

const CookiePanel = (props: CookiePanelProps) => {
  const {
    open,
    title = "This site uses cookies",
    message = "We use cookies to enhance your experience.",
    acceptText = "Accept all",
    acceptDisabled = false,
    customizeText = "Customize",
    secondaryActionText,
    icon = "cookie",
    className,
    zIndexClass = "z-50",
    showLegalLinks = true,
    privacyHref = "/privacy",
    termsHref = "/terms",
    error,
    infoItems,
    onAccept,
    onSecondaryAction,
    onDismiss,
  } = props;

  const isControlled = open !== undefined;
  const [visible, setVisible] = useState(false);
  const [render, setRender] = useState(false);
  const [showPrefs, setShowPrefs] = useState(false);
  const [prefs, setPrefs] = useState<Prefs>({
    necessary: true,
    functional: false,
    analytics: false,
    marketing: false,
  });

  const prefsRef = useRef<HTMLDivElement | null>(null);
  const [prefsHeight, setPrefsHeight] = useState<number>(0);

  useEffect(() => {
    if (isControlled) {
      if (open) {
        setRender(true);
        const frame = requestAnimationFrame(() => setVisible(true));
        return () => cancelAnimationFrame(frame);
      }
      setVisible(false);
      setShowPrefs(false);
      const timer = window.setTimeout(() => setRender(false), 300);
      return () => window.clearTimeout(timer);
    }

    const stored =
      typeof window !== "undefined"
        ? localStorage.getItem("cookie-consent")
        : null;

    if (!stored) {
      setRender(true);
      requestAnimationFrame(() => setVisible(true));
    }

    const storedPrefs = localStorage.getItem("cookie-preferences");
    if (storedPrefs) {
      try {
        const parsed = JSON.parse(storedPrefs) as Partial<Prefs>;
        setPrefs((prev) => ({ ...prev, ...parsed, necessary: true }));
      } catch {
        /* ignore invalid stored preferences */
      }
    }
  }, [isControlled, open]);

  useEffect(() => {
    if (showPrefs && prefsRef.current) {
      setPrefsHeight(prefsRef.current.scrollHeight);
    } else {
      setPrefsHeight(0);
    }
  }, [showPrefs, prefs, infoItems]);

  const closeWithExit = (val?: "true" | "false") => {
    if (!isControlled && val) {
      localStorage.setItem("cookie-consent", val);
    }
    setVisible(false);
    setTimeout(() => setRender(false), 300);
  };

  const handleDismiss = () => {
    if (onDismiss) {
      onDismiss();
      return;
    }
    closeWithExit();
  };

  const handleAccept = () => {
    if (onAccept) {
      void onAccept();
      return;
    }
    closeWithExit("true");
  };

  const savePreferences = () => {
    localStorage.setItem("cookie-preferences", JSON.stringify(prefs));
    localStorage.setItem("cookie-consent", "true");
    setShowPrefs(false);
    setVisible(false);
    setTimeout(() => setRender(false), 300);
  };

  if (!render) return null;

  const IconEl =
    icon === "shield"
      ? Shield
      : icon === "info"
        ? Info
        : icon === "key"
          ? KeyRound
          : Cookie;

  const PrefRow = ({
    title: rowTitle,
    desc,
    field,
    locked,
  }: {
    title: string;
    desc: string;
    field: keyof Prefs;
    locked?: boolean;
  }) => (
    <div className="flex items-start gap-2 rounded-lg border border-border p-2">
      <button
        type="button"
        disabled={locked}
        onClick={() =>
          !locked && setPrefs((p) => ({ ...p, [field]: !p[field] }))
        }
        className={cn(
          "mt-0.5 inline-flex size-5 items-center justify-center rounded border",
          locked
            ? "cursor-not-allowed border-border bg-muted text-muted-foreground"
            : "cursor-pointer border-border bg-background hover:bg-accent",
        )}
        aria-pressed={prefs[field]}
        aria-label={`${rowTitle} cookie preference`}
      >
        {prefs[field] && <Check className="size-4" />}
      </button>

      <div className="flex-1">
        <div className="text-xs font-medium">
          {rowTitle}{" "}
          {locked && (
            <span className="text-[10px] text-muted-foreground">(required)</span>
          )}
        </div>
        <p className="mt-0.5 text-[10px] text-muted-foreground">{desc}</p>
      </div>
    </div>
  );

  return (
    <div
      role="dialog"
      aria-live="polite"
      aria-label={title}
      className={cn(
        "fixed right-4 bottom-4 md:right-6 md:bottom-6",
        zIndexClass,
        "w-[360px] max-w-[90vw]",
      )}
    >
      <div
        className={cn(
          "relative flex flex-col gap-3 rounded-xl border border-border/70 bg-card/95 p-4 text-card-foreground shadow-xl backdrop-blur",
          "transition-all duration-300 ease-out",
          visible
            ? "translate-y-0 opacity-100"
            : "pointer-events-none translate-y-4 opacity-0",
          className,
        )}
      >
        <div className="flex items-center gap-3">
          <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary ring-1 ring-primary/20">
            <IconEl className="size-5" aria-hidden="true" />
          </span>

          <h2 className="text-sm font-semibold leading-5">{title}</h2>

          <button
            type="button"
            disabled={acceptDisabled}
            onClick={handleDismiss}
            className="ml-auto inline-flex size-8 cursor-pointer items-center justify-center rounded-md hover:bg-foreground/5 disabled:cursor-not-allowed disabled:opacity-50"
            aria-label={`Close ${title}`}
          >
            <X className="size-4 text-muted-foreground" />
          </button>
        </div>

        <p className="text-xs leading-5 text-muted-foreground">
          {message}
          {showLegalLinks ? (
            <>
              {" "}
              See our{" "}
              <a
                href={privacyHref}
                className="cursor-pointer underline underline-offset-4 hover:text-foreground"
              >
                Privacy Policy
              </a>{" "}
              and{" "}
              <a
                href={termsHref}
                className="cursor-pointer underline underline-offset-4 hover:text-foreground"
              >
                Terms &amp; Conditions
              </a>
              .
            </>
          ) : null}
        </p>

        {error ? (
          <p className="text-xs leading-4 text-destructive" role="alert">
            {error}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowPrefs((p) => !p)}
            className={cn(
              "flex cursor-pointer items-center gap-1 rounded-md border border-border/70 px-3 py-1.5",
              "bg-muted text-xs text-muted-foreground transition-colors hover:bg-muted/80",
            )}
            aria-expanded={showPrefs}
            aria-controls="cookie-preferences-inline"
          >
            {customizeText}
            {showPrefs ? (
              <ChevronUp className="size-3" />
            ) : (
              <ChevronDown className="size-3" />
            )}
          </button>

          {secondaryActionText && onSecondaryAction ? (
            <button
              type="button"
              disabled={acceptDisabled}
              onClick={onSecondaryAction}
              className={cn(
                "cursor-pointer rounded-md border border-border/70 px-3 py-1.5 text-xs",
                "bg-background text-foreground transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50",
              )}
            >
              {secondaryActionText}
            </button>
          ) : null}

          <button
            type="button"
            disabled={acceptDisabled}
            onClick={handleAccept}
            className={cn(
              "cursor-pointer rounded-md px-3 py-1.5 text-xs",
              "bg-primary text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50",
            )}
          >
            {acceptText}
          </button>
        </div>

        <div
          id="cookie-preferences-inline"
          ref={prefsRef}
          style={{ height: prefsHeight ? `${prefsHeight}px` : 0 }}
          className="overflow-hidden transition-[height] duration-300 ease-out will-change-[height]"
        >
          {showPrefs && (
            <div className="mt-2 flex flex-col gap-2">
              {infoItems && infoItems.length > 0 ? (
                infoItems.map((item) => (
                  <div
                    key={item.title}
                    className="rounded-lg border border-border bg-muted/30 p-2.5"
                  >
                    <div className="text-xs font-medium">{item.title}</div>
                    <p className="mt-0.5 text-[11px] leading-4 text-muted-foreground">
                      {item.desc}
                    </p>
                  </div>
                ))
              ) : (
                <>
                  <PrefRow
                    title="Strictly necessary"
                    desc="Required for site functionality."
                    field="necessary"
                    locked
                  />
                  <PrefRow
                    title="Functional"
                    desc="Remembers your preferences."
                    field="functional"
                  />
                  <PrefRow
                    title="Analytics"
                    desc="Helps us improve the site."
                    field="analytics"
                  />
                  <PrefRow
                    title="Marketing"
                    desc="Personalized ads."
                    field="marketing"
                  />

                  <div className="mt-1 flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setShowPrefs(false)}
                      className="cursor-pointer rounded-md border border-border bg-muted px-2.5 py-1 text-xs text-muted-foreground hover:bg-muted/80"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={savePreferences}
                      className="cursor-pointer rounded-md bg-primary px-2.5 py-1 text-xs text-primary-foreground hover:bg-primary/90"
                    >
                      Save preferences
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export { CookiePanel };
