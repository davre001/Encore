"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import CreatorOnboarding, {
  type CreatorOnboardingResult,
} from "@/components/ui/cue-pixel-perfect-shop-onboarding";
import { useAuth } from "@/context/AuthContext";
import * as api from "@/api/client";

const DRAFT_KEY = "encore.onboarding.draft";

type OnboardingDraft = {
  name?: string;
  niches?: string[];
};

function readDraft(): OnboardingDraft | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(DRAFT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as OnboardingDraft;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function saveDraft(draft: OnboardingDraft): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
  } catch {
    /* ignore storage errors */
  }
}

function clearDraft(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(DRAFT_KEY);
  } catch {
    /* ignore storage errors */
  }
}

export default function Onboarding() {
  const router = useRouter();
  const { user, updateUser } = useAuth();

  const [initialStep, setInitialStep] = useState<1 | 2>(1);
  const [draft, setDraft] = useState<OnboardingDraft | null>(null);
  const [ytConnected, setYtConnected] = useState(false);
  const [ytName, setYtName] = useState<string | null>(null);
  const [ytSubs, setYtSubs] = useState<number | null>(null);
  const [ytOauthReady, setYtOauthReady] = useState(true);
  const [connectingYt, setConnectingYt] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (user?.onboarded) {
      router.replace("/home");
    }
  }, [user?.onboarded, router]);

  useEffect(() => {
    if (!user || user.onboarded) return;
    let cancelled = false;

    const stored = readDraft();
    if (stored) setDraft(stored);

    let ytParam: string | null = null;
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      ytParam = params.get("youtube");
      if (ytParam) {
        setInitialStep(2);
        if (ytParam === "error" || ytParam === "token" || ytParam === "expired" || ytParam === "no_refresh") {
          setError("Could not connect YouTube. You can try again or finish setup now.");
        }
        const cleanUrl = new URL(window.location.href);
        cleanUrl.searchParams.delete("youtube");
        window.history.replaceState({}, "", cleanUrl.toString());
      }
    }

    api
      .getYouTubeStatus()
      .then((status) => {
        if (cancelled) return;
        setYtOauthReady(Boolean(status?.oauthReady ?? true));
        if (status?.connected) {
          setYtConnected(true);
          const title = status.channelTitle?.trim();
          if (title) setYtName(title);
          if (typeof status.subscriberCount === "number") {
            setYtSubs(Math.max(0, Math.round(status.subscriberCount)));
          }
        } else {
          setYtConnected(false);
        }
      })
      .catch(() => {
        /* YouTube not connected yet */
      });

    return () => {
      cancelled = true;
    };
  }, [user]);

  const defaultValues = useMemo(() => {
    if (!user) return undefined;
    const savedNiches = user.niche
      ? user.niche
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
    const draftNiches = draft?.niches?.filter(Boolean) ?? [];
    return {
      name: draft?.name || ytName || user.name || "",
      niches: draftNiches.length > 0 ? draftNiches : savedNiches,
      experienceLevel: user.experienceLevel ?? "new",
    };
  }, [user, draft, ytName]);

  if (!user || user.onboarded) return null;

  async function handleConnectYouTube(currentDraft: {
    name: string;
    niches: string[];
  }) {
    setError(null);
    setConnectingYt(true);
    saveDraft(currentDraft);
    try {
      const { authUrl } = await api.connectYouTube("/onboarding");
      window.location.href = authUrl;
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : "Could not start YouTube connection.";
      setError(msg);
      setConnectingYt(false);
    }
  }

  async function handleComplete(result: CreatorOnboardingResult) {
    setError(null);
    setSaving(true);
    const niche = result.niches.join(", ");
    const payload = {
      name: result.name || user?.name || "Creator",
      niche,
      experienceLevel: result.experienceLevel,
      onboarded: true,
      ...(ytConnected && typeof ytSubs === "number"
        ? { subscriberCount: ytSubs }
        : {}),
    };

    try {
      const updated = await api.updateProfile(payload);
      clearDraft();
      updateUser({
        name: updated.name,
        niche: updated.niche ?? payload.niche,
        experienceLevel: updated.experienceLevel ?? payload.experienceLevel,
        subscriberCount:
          ytConnected && typeof ytSubs === "number"
            ? ytSubs
            : (updated.subscriberCount ?? user?.subscriberCount ?? 0),
        onboarded: true,
      });
      router.replace("/home?tour=1");
    } catch {
      clearDraft();
      updateUser({
        name: payload.name,
        niche: payload.niche,
        experienceLevel: payload.experienceLevel,
        ...(ytConnected && typeof ytSubs === "number"
          ? { subscriberCount: ytSubs }
          : {}),
        onboarded: true,
      });
      router.replace("/home?tour=1");
    } finally {
      setSaving(false);
    }
  }

  async function handleSkip() {
    setSaving(true);
    clearDraft();
    await api.updateProfile({ onboarded: true }).catch(() => null);
    updateUser({ onboarded: true });
    router.replace("/home");
  }

  return (
    <main
      className="relative flex min-h-screen w-full items-center justify-center overflow-hidden bg-black px-4 py-10"
      style={{
        backgroundImage:
          "radial-gradient(60% 50% at 50% 18%, rgba(255, 255, 255, 0.08), transparent 72%), radial-gradient(rgba(255, 255, 255, 0.09) 1px, transparent 1px)",
        backgroundSize: "100% 100%, 24px 24px",
      }}
    >
      <CreatorOnboarding
        defaultValues={defaultValues}
        initialStep={initialStep}
        ytConnected={ytConnected}
        ytChannelTitle={ytName}
        ytSubscriberCount={ytSubs}
        ytOauthReady={ytOauthReady}
        connectingYt={connectingYt}
        onConnectYouTube={handleConnectYouTube}
        saving={saving}
        error={error}
        onComplete={handleComplete}
        onSkip={handleSkip}
      />
    </main>
  );
}
