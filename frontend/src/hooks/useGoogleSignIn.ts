"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { syncGoogleUser } from "@/api/client";
import { createCanceledError, createHttpError } from "@/lib/authErrors";
import type { User } from "@/types";

type GooglePromptNotification = {
  isDismissedMoment?: () => boolean;
  getDismissedReason?: () => string;
  isSkippedMoment?: () => boolean;
};

declare global {
  interface Window {
    google?: {
      accounts: {
        id: {
          initialize: (config: {
            client_id: string;
            callback: (response: { credential: string }) => void;
          }) => void;
          prompt: (callback?: (notification: GooglePromptNotification) => void) => void;
        };
        oauth2: {
          initTokenClient: (config: {
            client_id: string;
            scope: string;
            callback: (response: { access_token?: string; error?: string }) => void;
            error_callback?: (error: { type?: string }) => void;
          }) => {
            requestAccessToken: (overrideConfig?: { prompt?: string }) => void;
          };
        };
      };
    };
  }
}

function parseJwt(token: string): User {
  const payload = token.split(".")[1];
  const normalized = payload.replace(/-/g, "+").replace(/_/g, "/");
  const data = JSON.parse(atob(normalized)) as {
    sub: string;
    name?: string;
    email?: string;
    picture?: string;
  };

  return {
    id: data.sub,
    name: data.name ?? "Creator",
    email: data.email ?? "",
    picture: data.picture,
  };
}

/**
 * Google sign-in, shared by `GoogleSignInButton` and the landing hero CTA so the
 * auth flow is not duplicated per call site.
 */
export function useGoogleSignIn(options?: {
  onError?: (err: unknown) => void;
  onLoadingChange?: (loading: boolean) => void;
}) {
  const router = useRouter();
  const { signIn } = useAuth();
  const clientId = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;

  useEffect(() => {
    if (!clientId || document.getElementById("google-gsi")) {
      return;
    }

    const script = document.createElement("script");
    script.id = "google-gsi";
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    document.head.appendChild(script);
  }, [clientId]);

  async function finish(user: User) {
    if (!user.email || user.id === "local") {
      options?.onLoadingChange?.(false);
      options?.onError?.(createHttpError(422));
      return;
    }
    try {
      const synced = await syncGoogleUser({
        email: user.email,
        name: user.name,
        picture: user.picture,
        sub: user.id,
      });
      signIn(synced);
      router.replace(synced.user.onboarded ? "/home" : "/onboarding");
    } catch (e) {
      options?.onLoadingChange?.(false);
      options?.onError?.(e);
    }
  }

  function signInWithGoogle() {
    if (!clientId) {
      options?.onLoadingChange?.(false);
      options?.onError?.(createHttpError(503));
      return;
    }

    // 1. Prefer Google OAuth2 popup: opens standard Google account chooser directly on button click
    if (window.google?.accounts?.oauth2) {
      options?.onLoadingChange?.(true);
      const client = window.google.accounts.oauth2.initTokenClient({
        client_id: clientId,
        scope: "openid email profile",
        error_callback: (err) => {
          options?.onLoadingChange?.(false);
          if (err?.type === "popup_closed") {
            options?.onError?.(createCanceledError());
          } else {
            options?.onError?.(createHttpError(503));
          }
        },
        callback: async (tokenRes) => {
          if (
            tokenRes.error === "access_denied" ||
            tokenRes.error === "user_cancel" ||
            tokenRes.error === "interaction_required"
          ) {
            options?.onLoadingChange?.(false);
            options?.onError?.(createCanceledError());
            return;
          }
          if (tokenRes.error || !tokenRes.access_token) {
            options?.onLoadingChange?.(false);
            options?.onError?.(createHttpError(401));
            return;
          }
          try {
            const userRes = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
              headers: { Authorization: `Bearer ${tokenRes.access_token}` },
            });
            if (!userRes.ok) {
              options?.onLoadingChange?.(false);
              options?.onError?.(createHttpError(userRes.status));
              return;
            }
            const info = (await userRes.json()) as {
              sub: string;
              name?: string;
              email?: string;
              picture?: string;
            };
            await finish({
              id: info.sub,
              name: info.name ?? "Creator",
              email: info.email ?? "",
              picture: info.picture,
            });
          } catch (err) {
            options?.onLoadingChange?.(false);
            options?.onError?.(err);
          }
        },
      });
      client.requestAccessToken({ prompt: "select_account" });
      return;
    }

    // 2. Fallback to Google ID Token / One Tap
    if (window.google?.accounts?.id) {
      options?.onLoadingChange?.(true);
      window.google.accounts.id.initialize({
        client_id: clientId,
        callback: (response) => finish(parseJwt(response.credential)),
      });
      window.google.accounts.id.prompt((notification) => {
        if (
          (notification?.isDismissedMoment?.() &&
            notification.getDismissedReason?.() !== "credential_returned") ||
          notification?.isSkippedMoment?.()
        ) {
          options?.onLoadingChange?.(false);
          options?.onError?.(createCanceledError());
        }
      });
      return;
    }

    options?.onLoadingChange?.(false);
    options?.onError?.(createHttpError(503));
  }

  return { signInWithGoogle };
}
