"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import CreatorOnboarding, {
  type CreatorOnboardingResult,
} from "@/components/ui/cue-pixel-perfect-shop-onboarding";
import { useAuth } from "@/context/AuthContext";
import * as api from "@/api/client";

export default function Onboarding() {
  const router = useRouter();
  const { user, updateUser } = useAuth();
  const [ytName, setYtName] = useState<string | null>(null);
  const [ytSubs, setYtSubs] = useState<number | null>(null);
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
    api
      .getYouTubeStatus()
      .then((status) => {
        if (cancelled) return;
        const title = status?.channelTitle?.trim();
        if (title) setYtName(title);
        if (typeof status?.subscriberCount === "number") {
          setYtSubs(status.subscriberCount);
        }
      })
      .catch(() => {
        /* YouTube not connected yet — keep user's current values */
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
    return {
      name: ytName ?? user.name ?? "",
      handle: user.handle ?? "",
      niches: savedNiches.length > 0 ? savedNiches : undefined,
      bio: user.bio ?? "",
      experienceLevel: user.experienceLevel ?? "new",
      subscriberCount: ytSubs ?? user.subscriberCount ?? 0,
    };
  }, [user, ytName, ytSubs]);

  if (!user || user.onboarded) return null;

  async function handleComplete(result: CreatorOnboardingResult) {
    setError(null);
    setSaving(true);
    const niche =
      result.niches.length > 0
        ? result.niches.join(", ")
        : result.formats.join(", ");
    const payload = {
      name: result.name || user?.name || "Creator",
      handle: result.handle,
      niche,
      bio: result.bio,
      experienceLevel: result.experienceLevel,
      subscriberCount: result.subscriberCount,
      onboarded: true,
    };

    try {
      const updated = await api.updateProfile(payload);
      if (result.pinnedHooks.length > 0) {
        void api
          .addMindMemory({
            category: "hook_preference",
            key: "onboarding_hooks",
            content: `Preferred starter hooks: ${result.pinnedHooks.join(", ")}. Formats: ${result.formats.join(", ")}. Weekly Shorts goal: ${result.weeklyGoal}/wk.`,
          })
          .catch(() => {});
      }
      updateUser({
        name: updated.name,
        handle: updated.handle ?? payload.handle,
        niche: updated.niche ?? payload.niche,
        bio: updated.bio ?? payload.bio,
        experienceLevel: updated.experienceLevel ?? payload.experienceLevel,
        subscriberCount: updated.subscriberCount ?? payload.subscriberCount,
        onboarded: true,
      });
      router.replace("/home?tour=1");
    } catch {
      updateUser(payload);
      router.replace("/home?tour=1");
    } finally {
      setSaving(false);
    }
  }

  async function handleSkip() {
    setSaving(true);
    await api.updateProfile({ onboarded: true }).catch(() => null);
    updateUser({ onboarded: true });
    router.replace("/home");
  }

  return (
    <main
      className="flex min-h-screen w-full items-center justify-center bg-[#050505] px-4 py-10"
      style={{
        backgroundImage:
          "radial-gradient(55% 45% at 50% 0%, rgba(252, 120, 25, 0.14), transparent 70%)",
      }}
    >
      <CreatorOnboarding
        defaultValues={defaultValues}
        autofilledFromYt={Boolean(ytName)}
        subsFromYt={ytSubs !== null}
        saving={saving}
        error={error}
        onComplete={handleComplete}
        onSkip={handleSkip}
      />
    </main>
  );
}
