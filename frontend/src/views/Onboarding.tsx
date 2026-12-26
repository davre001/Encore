"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import Reveal from "@/components/motion/Reveal";
import * as api from "@/api/client";
import type { ExperienceLevel } from "@/types";

const EXPERIENCE_OPTIONS: { id: ExperienceLevel; label: string }[] = [
  { id: "new", label: "New" },
  { id: "intermediate", label: "Intermediate" },
  { id: "expert", label: "Expert" },
];

export default function Onboarding() {
  const router = useRouter();
  const { user, updateUser } = useAuth();
  const [name, setName] = useState("");
  const [handle, setHandle] = useState("");
  const [niche, setNiche] = useState("");
  const [bio, setBio] = useState("");
  const [experienceLevel, setExperienceLevel] = useState<ExperienceLevel>("new");
  const [subscriberCount, setSubscriberCount] = useState("");
  const [nameEdited, setNameEdited] = useState(false);
  const [subsEdited, setSubsEdited] = useState(false);
  const [autofilledFromYt, setAutofilledFromYt] = useState(false);
  const [subsFromYt, setSubsFromYt] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const initializedRef = useRef(false);

  useEffect(() => {
    if (user?.onboarded) {
      router.replace("/home");
    }
  }, [user?.onboarded, router]);

  useEffect(() => {
    if (!user || initializedRef.current) return;
    initializedRef.current = true;
    setName(user.name ?? "");
    setHandle(user.handle ?? "");
    setNiche(user.niche ?? "");
    setBio(user.bio ?? "");
    if (user.experienceLevel) setExperienceLevel(user.experienceLevel);
    if (typeof user.subscriberCount === "number" && user.subscriberCount > 0) {
      setSubscriberCount(String(user.subscriberCount));
    }
  }, [user]);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    api
      .getYouTubeStatus()
      .then((status) => {
        if (cancelled) return;
        const ytName = status?.channelTitle?.trim();
        if (ytName && !nameEdited) {
          setName(ytName);
          setAutofilledFromYt(true);
        }
        if (typeof status?.subscriberCount === "number" && !subsEdited) {
          setSubscriberCount(String(status.subscriberCount));
          setSubsFromYt(true);
        }
      })
      .catch(() => {
        /* YouTube not connected yet — keep user's current values */
      });
    return () => {
      cancelled = true;
    };
  }, [user, nameEdited, subsEdited]);

  if (!user || user.onboarded) return null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSaving(true);
    const parsedSubs = Math.max(0, Number.parseInt(subscriberCount.trim() || "0", 10) || 0);
    const payload = {
      name: name.trim() || user?.name || "Creator",
      handle: handle.trim(),
      niche: niche.trim(),
      bio: bio.trim(),
      experienceLevel,
      subscriberCount: parsedSubs,
      onboarded: true,
    };
    try {
      const updated = await api.updateProfile(payload);
      updateUser({
        name: updated.name,
        handle: updated.handle ?? payload.handle,
        niche: updated.niche ?? payload.niche,
        bio: updated.bio ?? payload.bio,
        experienceLevel: updated.experienceLevel ?? payload.experienceLevel,
        subscriberCount: updated.subscriberCount ?? payload.subscriberCount,
        onboarded: true,
      });
      router.replace("/home");
    } catch {
      updateUser(payload);
      router.replace("/home");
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
    <main className="profile">
      <Reveal as="header" className="profile__head">
        <h1>Welcome to Encore</h1>
        <p>
          Tell us about your channel and experience so Encore can grade your
          Shorts fairly as hit, mid, or flop.
        </p>
      </Reveal>

      <Reveal as="section" className="panel profile__form" style={{ maxWidth: "42rem" }}>
        <form onSubmit={handleSubmit}>
          <div className="profile__fields">
            <div className="field">
              <label htmlFor="onb-name">Name</label>
              <input
                id="onb-name"
                value={name}
                placeholder="Your creator or channel name"
                onChange={(e) => {
                  setNameEdited(true);
                  setAutofilledFromYt(false);
                  setName(e.target.value);
                }}
              />
              {autofilledFromYt ? (
                <span style={{ fontSize: "0.78rem", color: "var(--mute)" }}>
                  Autofilled from your YouTube channel
                </span>
              ) : null}
            </div>

            <div className="field">
              <label htmlFor="onb-handle">Username</label>
              <input
                id="onb-handle"
                placeholder="@yourname"
                value={handle}
                onChange={(e) => setHandle(e.target.value)}
              />
            </div>

            <div className="field field--full">
              <label>Content creation experience</label>
              <div className="hist__filters" role="radiogroup" aria-label="Experience level">
                {EXPERIENCE_OPTIONS.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    role="radio"
                    aria-checked={experienceLevel === option.id}
                    className={experienceLevel === option.id ? "chip is-on" : "chip"}
                    onClick={() => setExperienceLevel(option.id)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              <span style={{ fontSize: "0.78rem", color: "var(--mute)" }}>
                Used with your subscriber count to calibrate hit, mid, and flop targets.
              </span>
            </div>

            <div className="field">
              <label htmlFor="onb-subs">YouTube subscribers</label>
              <input
                id="onb-subs"
                type="number"
                min={0}
                inputMode="numeric"
                placeholder="0"
                value={subscriberCount}
                onChange={(e) => {
                  setSubsEdited(true);
                  setSubsFromYt(false);
                  setSubscriberCount(e.target.value);
                }}
              />
              {subsFromYt ? (
                <span style={{ fontSize: "0.78rem", color: "var(--mute)" }}>
                  Fetched from your YouTube channel
                </span>
              ) : null}
            </div>

            <div className="field">
              <label htmlFor="onb-niche">Niche</label>
              <input
                id="onb-niche"
                placeholder="Tech reviews, study vlogs, gaming, comedy…"
                value={niche}
                onChange={(e) => setNiche(e.target.value)}
              />
            </div>

            <div className="field field--full">
              <label htmlFor="onb-bio">Bio</label>
              <textarea
                id="onb-bio"
                rows={4}
                placeholder="A line or two about what you make and who you make it for."
                value={bio}
                onChange={(e) => setBio(e.target.value)}
              />
            </div>
          </div>

          {error ? (
            <p style={{ marginTop: "0.75rem", fontSize: "0.85rem", color: "#ef4444" }}>
              {error}
            </p>
          ) : null}

          <div className="profile__actions" style={{ marginTop: "1.25rem" }}>
            <button type="submit" className="btn btn--primary" disabled={saving}>
              {saving ? "Saving..." : "Continue to Encore"}
            </button>
            <button
              type="button"
              className="btn btn--ghost-solid"
              disabled={saving}
              onClick={handleSkip}
            >
              Skip for now
            </button>
          </div>
        </form>
      </Reveal>
    </main>
  );
}
