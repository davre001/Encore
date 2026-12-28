"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { usePathname, useRouter } from "next/navigation";
import * as api from "@/api/client";
import { CookiePanel } from "@/components/ui/cookie-banner-1";
import { prefetchAnalytics } from "@/lib/analyticsCache";
import { clearYouTubeCache, prefetchYouTubeStatus } from "@/lib/youtubeCache";
import {
  hasLocalDevicePasskey,
  markLocalDevicePasskey,
  registerDevicePasskey,
  supportsPasskeys,
} from "@/lib/passkey";
import type { AuthSession, User } from "@/types";

const STORAGE_KEY = "encore.user";
const TOKEN_KEY = "encore.accessToken";
const LAST_ACTIVE_KEY = "encore.lastActiveAt";
const DEFAULT_IDLE_TIMEOUT_MS = 15 * 60 * 1000; // 15 minutes

type AuthContextValue = {
  user: User | null;
  ready: boolean;
  signIn: (session: AuthSession, remember?: boolean) => void;
  updateUser: (partial: Partial<User>) => void;
  refreshUser: () => void;
  signOut: () => void;
};

const AuthContext = createContext<AuthContextValue | null>(null);

function clearStoredSession() {
  localStorage.removeItem(STORAGE_KEY);
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(LAST_ACTIVE_KEY);
  sessionStorage.removeItem(STORAGE_KEY);
  sessionStorage.removeItem(TOKEN_KEY);
}

function readStoredSession(): User | null {
  const persistentUser = localStorage.getItem(STORAGE_KEY);
  const persistentToken = localStorage.getItem(TOKEN_KEY);
  if (persistentUser && persistentToken) {
    return JSON.parse(persistentUser) as User;
  }

  const sessionUser = sessionStorage.getItem(STORAGE_KEY);
  const sessionToken = sessionStorage.getItem(TOKEN_KEY);
  if (sessionUser && sessionToken) {
    return JSON.parse(sessionUser) as User;
  }

  clearStoredSession();
  return null;
}

function activeStorage() {
  return localStorage.getItem(TOKEN_KEY) ? localStorage : sessionStorage;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(false);
  const [idleTimeoutMs, setIdleTimeoutMs] = useState(DEFAULT_IDLE_TIMEOUT_MS);
  const [passkeyPromptUser, setPasskeyPromptUser] = useState<User | null>(null);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [passkeyError, setPasskeyError] = useState<string | null>(null);
  const [sessionExpired, setSessionExpired] = useState(false);
  const idleTimerRef = useRef<number | null>(null);

  const expireForInactivity = useCallback(() => {
    void api.logoutSession();
    setPasskeyPromptUser(null);
    clearStoredSession();
    if (pathname !== "/signin" && pathname !== "/signup" && pathname !== "/") {
      // Keep `user` mounted so RequireAuth doesn't immediately redirect before the
      // user sees the Session expired popup and clicks "Log in again".
      setSessionExpired(true);
    } else {
      setUser(null);
      setSessionExpired(false);
    }
  }, [pathname]);

  const handleRelogin = useCallback(() => {
    setSessionExpired(false);
    setUser(null);
    clearStoredSession();
    router.replace("/signin?reason=inactive");
  }, [router]);

  const syncUserFromServer = useCallback((nextUser?: User | null) => {
    if (!nextUser) return;
    setUser((prev) => {
      if (
        prev &&
        prev.id === nextUser.id &&
        prev.name === nextUser.name &&
        prev.email === nextUser.email &&
        (prev.picture ?? "") === (nextUser.picture ?? "") &&
        (prev.handle ?? "") === (nextUser.handle ?? "") &&
        (prev.niche ?? "") === (nextUser.niche ?? "") &&
        (prev.bio ?? "") === (nextUser.bio ?? "") &&
        (prev.experienceLevel ?? "new") === (nextUser.experienceLevel ?? "new") &&
        (prev.subscriberCount ?? 0) === (nextUser.subscriberCount ?? 0) &&
        Boolean(prev.onboarded) === Boolean(nextUser.onboarded) &&
        (prev.role ?? "user") === (nextUser.role ?? "user") &&
        Boolean(prev.isAdmin) === Boolean(nextUser.isAdmin)
      ) {
        return prev;
      }
      try {
        activeStorage().setItem(STORAGE_KEY, JSON.stringify(nextUser));
      } catch {
        /* ignore storage quota errors */
      }
      return nextUser;
    });
  }, []);

  // Validate session with the server, sync idle timeout, and sync latest profile fields.
  const applySessionCheck = useCallback(() => {
    api
      .checkSession()
      .then((res) => {
        if (res?.idleTimeoutSeconds) {
          setIdleTimeoutMs(res.idleTimeoutSeconds * 1000);
        }
        if (res?.user) {
          syncUserFromServer(res.user);
        }
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : "";
        if (msg.includes("401") || msg.toLowerCase().includes("inactivity") || msg.toLowerCase().includes("signed out")) {
          expireForInactivity();
        }
      });
  }, [expireForInactivity, syncUserFromServer]);

  useEffect(() => {
    let stored: User | null = null;
    try {
      stored = readStoredSession();
    } catch {
      clearStoredSession();
    }

    if (!stored) {
      setReady(true);
      return;
    }

    // Check if client-side inactivity already exceeded the timeout before reload
    const lastActive = Number(localStorage.getItem(LAST_ACTIVE_KEY) || 0);
    if (lastActive && Date.now() - lastActive > DEFAULT_IDLE_TIMEOUT_MS) {
      clearStoredSession();
      void api.logoutSession();
      setUser(null);
      setReady(true);
      return;
    }

    setUser(stored);
    localStorage.setItem(LAST_ACTIVE_KEY, String(Date.now()));
    prefetchAnalytics(stored.id);
    prefetchYouTubeStatus(stored.id);
    setReady(true);

    applySessionCheck();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Any 401 on a protected API request clears a stale/expired session immediately.
  useEffect(() => {
    const onExpired = () => {
      expireForInactivity();
    };
    window.addEventListener("encore:session-expired", onExpired);
    return () => window.removeEventListener("encore:session-expired", onExpired);
  }, [expireForInactivity]);

  // Keep session validity and account/profile fields synced across devices.
  useEffect(() => {
    if (!user || sessionExpired) return;
    let lastCheckedAt = Date.now();
    const verifyActiveSession = (force = false) => {
      const now = Date.now();
      if (!force && now - lastCheckedAt < 15_000) return;
      lastCheckedAt = now;
      applySessionCheck();
    };
    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") verifyActiveSession(true);
    }, 45_000);
    const onFocus = () => verifyActiveSession(false);
    const onVisibility = () => {
      if (document.visibilityState === "visible") verifyActiveSession(false);
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [user, sessionExpired, applySessionCheck]);

  // Sliding inactivity timer — expires the session after idleTimeoutMs without interaction
  useEffect(() => {
    if (!user || sessionExpired) return;

    const resetTimer = () => {
      try {
        localStorage.setItem(LAST_ACTIVE_KEY, String(Date.now()));
      } catch {
        /* ignore */
      }
      if (idleTimerRef.current) {
        window.clearTimeout(idleTimerRef.current);
      }
      idleTimerRef.current = window.setTimeout(() => {
        expireForInactivity();
      }, idleTimeoutMs);
    };

    resetTimer();
    const events: (keyof WindowEventMap)[] = [
      "mousemove",
      "mousedown",
      "keydown",
      "touchstart",
      "scroll",
    ];
    events.forEach((ev) => window.addEventListener(ev, resetTimer, { passive: true }));

    return () => {
      if (idleTimerRef.current) window.clearTimeout(idleTimerRef.current);
      events.forEach((ev) => window.removeEventListener(ev, resetTimer));
    };
  }, [user, sessionExpired, idleTimeoutMs, expireForInactivity]);

  const signIn = useCallback((session: AuthSession, remember = true) => {
    clearStoredSession();
    const storage = remember ? localStorage : sessionStorage;
    setSessionExpired(false);
    setUser(session.user);
    storage.setItem(STORAGE_KEY, JSON.stringify(session.user));
    storage.setItem(TOKEN_KEY, session.accessToken);
    try {
      localStorage.setItem(LAST_ACTIVE_KEY, String(Date.now()));
    } catch {
      /* ignore */
    }
    prefetchAnalytics(session.user.id);
    clearYouTubeCache();
    prefetchYouTubeStatus(session.user.id);
    // First time signing in on this device -> prompt to generate a device passkey
    if (supportsPasskeys() && !hasLocalDevicePasskey(session.user.id)) {
      setPasskeyError(null);
      setPasskeyPromptUser(session.user);
    }
  }, []);

  const updateUser = useCallback((partial: Partial<User>) => {
    setUser((prev) => {
      if (!prev) return prev;
      const next = { ...prev, ...partial };
      activeStorage().setItem(STORAGE_KEY, JSON.stringify(next));
      return next;
    });
  }, []);

  const signOut = useCallback(() => {
    void api.logoutSession();
    try {
      sessionStorage.removeItem("encore.adminToken");
    } catch {
      /* ignore */
    }
    clearYouTubeCache();
    setSessionExpired(false);
    setUser(null);
    setPasskeyPromptUser(null);
    clearStoredSession();
  }, []);

  const handleCreatePasskey = async () => {
    if (!passkeyPromptUser) return;
    setPasskeyBusy(true);
    setPasskeyError(null);
    try {
      await registerDevicePasskey(passkeyPromptUser.id);
      setPasskeyPromptUser(null);
    } catch (err) {
      setPasskeyError(
        err instanceof Error ? err.message : "Could not generate passkey on this device.",
      );
    } finally {
      setPasskeyBusy(false);
    }
  };

  const handleSkipPasskey = () => {
    if (passkeyPromptUser) {
      markLocalDevicePasskey(passkeyPromptUser.id);
    }
    setPasskeyPromptUser(null);
  };

  const value = useMemo(
    () => ({ user, ready, signIn, updateUser, refreshUser: applySessionCheck, signOut }),
    [user, ready, signIn, updateUser, applySessionCheck, signOut],
  );

  return (
    <AuthContext.Provider value={value}>
      {children}
      {sessionExpired ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="session-expired-title"
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 1100,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: "1.5rem",
            background: "rgba(0, 0, 0, 0.65)",
            backdropFilter: "blur(6px)",
          }}
        >
          <div
            style={{
              width: "100%",
              maxWidth: "24rem",
              padding: "1.5rem",
              borderRadius: "16px",
              background: "var(--popover, #141518)",
              border: "1px solid var(--border, rgba(255,255,255,0.14))",
              boxShadow: "0 24px 60px rgba(0, 0, 0, 0.55)",
              color: "var(--foreground, #fff)",
              textAlign: "center",
            }}
          >
            <h2
              id="session-expired-title"
              style={{ margin: 0, fontSize: "1.15rem", fontWeight: 600 }}
            >
              Session expired
            </h2>
            <p
              style={{
                marginTop: "0.55rem",
                marginBottom: "1.25rem",
                fontSize: "0.88rem",
                lineHeight: 1.5,
                color: "var(--muted-foreground, #a1a1aa)",
              }}
            >
              Your session has expired. Please log in again to continue using Encore.
            </p>
            <button
              type="button"
              style={{
                width: "100%",
                padding: "0.75rem 1.25rem",
                borderRadius: "10px",
                border: "1px solid #ffffff",
                background: "#ffffff",
                color: "#000000",
                fontWeight: 600,
                fontSize: "0.92rem",
                cursor: "pointer",
                backdropFilter: "none",
                WebkitBackdropFilter: "none",
                boxShadow: "none",
              }}
              onClick={handleRelogin}
            >
              Log in again
            </button>
          </div>
        </div>
      ) : null}
      <CookiePanel
        open={Boolean(passkeyPromptUser && user)}
        icon="shield"
        zIndexClass="z-[1000]"
        title="Enable passkey on this device"
        message="Sign in faster next time using your device's Windows Hello, Touch ID, Face ID, or PIN."
        showLegalLinks={false}
        customizeText="Learn more"
        secondaryActionText="Not now"
        onSecondaryAction={handleSkipPasskey}
        acceptText={passkeyBusy ? "Generating..." : "Create passkey"}
        acceptDisabled={passkeyBusy}
        onAccept={handleCreatePasskey}
        onDismiss={handleSkipPasskey}
        error={passkeyError}
        infoItems={[
          {
            title: "Device-bound security",
            desc: "Protected by your device biometrics or PIN. Private keys never leave this device.",
          },
          {
            title: "Multi-account ready",
            desc: "Each account on this browser keeps its own passkey cleanly separated.",
          },
          {
            title: "One-tap sign in",
            desc: "Use Sign in with Passkey next time instead of typing your password.",
          },
        ]}
      />
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used inside AuthProvider");
  }
  return context;
}
