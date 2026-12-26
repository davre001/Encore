"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion } from "motion/react";
import { Check, Loader2, Lock, LogOut, Sparkles, Trash2, Upload } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import * as api from "@/api/client";
import { loadYouTubeStatus, readCachedYouTubeStatus } from "@/lib/youtubeCache";
import type { ExperienceLevel, YouTubeStatus } from "@/types";
import Reveal from "@/components/motion/Reveal";
import { useReducedMotionSafe } from "@/components/motion/useReducedMotionSafe";
import { DUR, EASE } from "@/lib/motion";

const EXPERIENCE_OPTIONS: { id: ExperienceLevel; label: string }[] = [
  { id: "new", label: "New" },
  { id: "intermediate", label: "Intermediate" },
  { id: "expert", label: "Expert" },
];

const NICHE_OPTIONS = [
  "Tech & Reviews",
  "Vlogs & Lifestyle",
  "Gaming",
  "Podcasts & Interviews",
  "Comedy & Entertainment",
  "Education & Study",
  "Fitness & Health",
  "Finance & Business",
  "Beauty & Fashion",
  "Food & Cooking",
  "Travel",
  "Music & Audio",
  "Art & Design",
  "News & Commentary",
  "Sports",
  "Other",
];

const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const AVATAR_SIZE = 256;

function resizeImageToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read the selected image."));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Invalid image file."));
      img.onload = () => {
        const canvas = document.createElement("canvas");
        canvas.width = AVATAR_SIZE;
        canvas.height = AVATAR_SIZE;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          reject(new Error("Could not process the image."));
          return;
        }
        const side = Math.min(img.width, img.height);
        const sx = (img.width - side) / 2;
        const sy = (img.height - side) / 2;
        ctx.drawImage(img, sx, sy, side, side, 0, 0, AVATAR_SIZE, AVATAR_SIZE);
        resolve(canvas.toDataURL("image/jpeg", 0.86));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

function extractApiError(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : fallback;
  const match = raw.match(/:\s*(.+)$/);
  return match?.[1]?.trim() || raw || fallback;
}

export default function Profile() {
  const router = useRouter();
  const reduced = useReducedMotionSafe();
  const { user, updateUser, signOut } = useAuth();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [mounted, setMounted] = useState(false);
  const [picture, setPicture] = useState("");
  const [niche, setNiche] = useState("");
  const [bio, setBio] = useState("");
  const [experienceLevel, setExperienceLevel] = useState<ExperienceLevel>("new");

  const [ytStatus, setYtStatus] = useState<YouTubeStatus | null>(() =>
    readCachedYouTubeStatus(user?.id),
  );

  const [photoError, setPhotoError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  const [deactivateOpen, setDeactivateOpen] = useState(false);
  const [deactivateInput, setDeactivateInput] = useState("");
  const [deactivating, setDeactivating] = useState(false);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  const resetFromUser = useCallback(() => {
    if (!user) return;
    setPicture(user.picture ?? "");
    setNiche(user.niche ?? "");
    setBio(user.bio ?? "");
    setExperienceLevel(user.experienceLevel ?? "new");
    setPhotoError(null);
    setSaveError(null);
  }, [user]);

  useEffect(() => {
    resetFromUser();
  }, [resetFromUser]);

  // Keep read-only channel metadata & subscriber count synced instantly and live.
  useEffect(() => {
    if (!user) return;
    const cancel = loadYouTubeStatus(
      user.id,
      (status) => {
        setYtStatus(status);
        const title = status?.channelTitle?.trim() || null;
        const subs =
          typeof status?.subscriberCount === "number"
            ? Math.max(0, Math.round(status.subscriberCount))
            : null;
        const syncPatch: { name?: string; subscriberCount?: number } = {};
        if (title && title !== user.name) syncPatch.name = title;
        if (subs !== null && subs !== (user.subscriberCount ?? 0)) {
          syncPatch.subscriberCount = subs;
        }
        if (Object.keys(syncPatch).length > 0) {
          updateUser(syncPatch);
        }
      },
      { pollIntervalMs: 20_000 },
    );
    return cancel;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  useEffect(() => {
    if (!savedNotice) return;
    const id = window.setTimeout(() => setSavedNotice(false), 2500);
    return () => window.clearTimeout(id);
  }, [savedNotice]);

  useEffect(() => {
    if (!deactivateOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !deactivating) {
        setDeactivateOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [deactivateOpen, deactivating]);

  const isDirty = useMemo(() => {
    if (!user) return false;
    return (
      picture !== (user.picture ?? "") ||
      niche.trim() !== (user.niche ?? "").trim() ||
      bio.trim() !== (user.bio ?? "").trim() ||
      experienceLevel !== (user.experienceLevel ?? "new")
    );
  }, [user, picture, niche, bio, experienceLevel]);

  const nicheChoices = useMemo(() => {
    const trimmed = niche.trim();
    if (trimmed && !NICHE_OPTIONS.includes(trimmed)) {
      return [trimmed, ...NICHE_OPTIONS];
    }
    return NICHE_OPTIONS;
  }, [niche]);

  if (!user) return null;

  const current = user;
  const ytConnected = Boolean(ytStatus?.connected);
  const ytChannelTitle = ytStatus?.channelTitle?.trim() || null;
  const ytSubscribers =
    typeof ytStatus?.subscriberCount === "number"
      ? Math.max(0, Math.round(ytStatus.subscriberCount))
      : null;
  const displayName = ytChannelTitle || current.name;
  const displaySubs = ytSubscribers ?? current.subscriberCount ?? 0;
  const initial = (displayName || "?").slice(0, 1).toUpperCase();

  async function handlePhotoSelected(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setPhotoError(null);

    if (!file.type.startsWith("image/")) {
      setPhotoError("Please select a PNG, JPG, or WebP image.");
      return;
    }
    if (file.size > MAX_PHOTO_BYTES) {
      setPhotoError("Image must be 5 MB or smaller.");
      return;
    }

    try {
      const dataUrl = await resizeImageToDataUrl(file);
      setPicture(dataUrl);
      setSaveError(null);
      setSavedNotice(false);
    } catch (err) {
      setPhotoError(err instanceof Error ? err.message : "Could not process photo.");
    }
  }

  async function handleSave() {
    if (saving || !isDirty) return;
    setSaving(true);
    setSaveError(null);

    const payload = {
      picture,
      niche: niche.trim(),
      bio: bio.trim(),
      experienceLevel,
      onboarded: true,
    };

    try {
      const updated = await api.updateProfile(payload);
      updateUser({
        picture: updated.picture ?? undefined,
        niche: updated.niche ?? payload.niche,
        bio: updated.bio ?? payload.bio,
        experienceLevel: updated.experienceLevel ?? payload.experienceLevel,
        onboarded: true,
      });
      setSavedNotice(true);
    } catch (err) {
      setSaveError(extractApiError(err, "Could not save your changes."));
    } finally {
      setSaving(false);
    }
  }

  function handleDiscard() {
    resetFromUser();
    setSavedNotice(false);
  }

  function handleSignOut() {
    signOut();
    router.push("/");
  }

  async function handleDeactivate() {
    if (deactivating || deactivateInput.trim() !== "DEACTIVATE") return;
    setDeactivating(true);
    setDeactivateError(null);
    try {
      await api.deactivateAccount();
      setDeactivateOpen(false);
      signOut();
      router.replace("/");
    } catch (err) {
      setDeactivateError(extractApiError(err, "Could not deactivate account."));
    } finally {
      setDeactivating(false);
    }
  }

  const showBar = isDirty || Boolean(saveError);

  return (
    <main className="profile">
      <Reveal as="header" className="profile__head">
        <div>
          <h1>My profile</h1>
          <p>
            Manage your creator photo, niche, bio, and experience level. Channel details sync
            from YouTube.
          </p>
        </div>

        <AnimatePresence>
          {savedNotice ? (
            <motion.span
              className="profile__saved-pill"
              initial={reduced ? { opacity: 1 } : { opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reduced ? { opacity: 0 } : { opacity: 0, y: -4 }}
              transition={{ duration: reduced ? 0 : DUR.fast, ease: EASE }}
            >
              <Check size={14} aria-hidden="true" />
              Changes saved
            </motion.span>
          ) : null}
        </AnimatePresence>
      </Reveal>

      {/* Section 1: Channel identity (read-only) + Niche & Bio (AI-aware) */}
      <Reveal as="section" className="profile__section">
        <div className="profile__section-meta">
          <h2>General</h2>
          <p>
            Your name and email are read-only and synced from your account and YouTube channel.
          </p>
        </div>
        <div className="profile__card">
          <div className="profile__fields">
            <div className="field">
              <label htmlFor="profile-name">Name</label>
              <input
                id="profile-name"
                className="profile__readonly"
                value={displayName}
                readOnly
                aria-readonly="true"
              />
              <span className="profile__readonly-meta">
                <Lock size={12} aria-hidden="true" />
                {ytConnected ? "Synced from YouTube" : "Managed by account"}
              </span>
            </div>

            <div className="field">
              <label htmlFor="profile-email">Email address</label>
              <input
                id="profile-email"
                type="email"
                className="profile__readonly"
                value={current.email}
                readOnly
                aria-readonly="true"
              />
              <span className="profile__readonly-meta">
                <Lock size={12} aria-hidden="true" />
                Read-only
              </span>
            </div>

            <div className="field field--full">
              <label htmlFor="profile-niche">Niche</label>
              <select
                id="profile-niche"
                value={niche}
                onChange={(e) => {
                  setNiche(e.target.value);
                  setSavedNotice(false);
                }}
              >
                <option value="">Select your niche</option>
                {nicheChoices.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </div>

            <div className="field field--full">
              <label htmlFor="profile-bio">Bio</label>
              <textarea
                id="profile-bio"
                rows={3}
                placeholder="Tell Encore what you make, who watches you, and the tone you want for Shorts."
                value={bio}
                onChange={(e) => {
                  setBio(e.target.value);
                  setSavedNotice(false);
                }}
              />
            </div>
          </div>

          <p className="profile__ai-note">
            <Sparkles size={14} aria-hidden="true" />
            <span>
              Encore AI remembers your niche and bio to tailor hooks, captions, and chat
              suggestions.
            </span>
          </p>
        </div>
      </Reveal>

      {/* Section 2: Profile photo */}
      <Reveal as="section" className="profile__section">
        <div className="profile__section-meta">
          <h2>Profile photo</h2>
          <p>Shown in the sidebar and account menu. Square images look best.</p>
        </div>
        <div className="profile__card">
          <div className="profile__photo-row">
            <div className="profile__avatar" aria-label="Profile photo preview">
              {picture ? <img src={picture} alt={displayName} /> : initial}
            </div>

            <div className="profile__photo-actions">
              <div className="profile__photo-btns">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="sr-only"
                  aria-label="Upload profile photo"
                  onChange={(e) => void handlePhotoSelected(e)}
                />
                <button
                  type="button"
                  className="btn btn--ghost profile__compact-btn"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Upload size={14} aria-hidden="true" />
                  Upload photo
                </button>
                {picture ? (
                  <button
                    type="button"
                    className="btn btn--ghost profile__compact-btn"
                    onClick={() => {
                      setPicture("");
                      setPhotoError(null);
                      setSavedNotice(false);
                    }}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                    Remove
                  </button>
                ) : null}
              </div>
              <span className="profile__photo-hint">PNG, JPG, or WebP up to 5 MB.</span>
              {photoError ? <span className="profile__photo-error">{photoError}</span> : null}
            </div>
          </div>
        </div>
      </Reveal>

      {/* Section 3: Creator calibration */}
      <Reveal as="section" className="profile__section">
        <div className="profile__section-meta">
          <h2>Creator calibration</h2>
          <p>Used to calibrate hit, mid, and flop targets for your YouTube Shorts.</p>
        </div>
        <div className="profile__card">
          <div className="profile__fields">
            <div className="field">
              <label htmlFor="profile-subscribers">YouTube subscribers</label>
              <input
                id="profile-subscribers"
                className="profile__readonly"
                value={displaySubs.toLocaleString()}
                readOnly
                aria-readonly="true"
              />
              <span className="profile__readonly-meta">
                <Lock size={12} aria-hidden="true" />
                {ytConnected ? (
                  "Synced from YouTube"
                ) : (
                  <Link href="/settings">Connect YouTube in Settings</Link>
                )}
              </span>
            </div>

            <div className="field">
              <label>Experience level</label>
              <div className="hist__filters" role="radiogroup" aria-label="Experience level">
                {EXPERIENCE_OPTIONS.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    role="radio"
                    aria-checked={experienceLevel === option.id}
                    className={experienceLevel === option.id ? "chip is-on" : "chip"}
                    onClick={() => {
                      setExperienceLevel(option.id);
                      setSavedNotice(false);
                    }}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      </Reveal>

      {/* Section 4: Deactivate account */}
      <Reveal as="section" className="profile__section">
        <div className="profile__section-meta">
          <h2>Deactivate account</h2>
          <p>Permanently remove your Encore account, saved projects, and analytics history.</p>
        </div>
        <div className="profile__card profile__card--danger">
          <p className="profile__danger-copy">
            Once deactivated, your account, active sessions, projects, and taste memory are
            removed immediately and cannot be recovered.
          </p>
          <div className="profile__danger-actions">
            <button
              type="button"
              className="profile__danger-btn"
              onClick={() => {
                setDeactivateInput("");
                setDeactivateError(null);
                setDeactivateOpen(true);
              }}
            >
              Deactivate account
            </button>
            <button
              type="button"
              className="btn btn--ghost profile__compact-btn"
              onClick={handleSignOut}
            >
              <LogOut size={14} aria-hidden="true" />
              Sign out
            </button>
          </div>
        </div>
      </Reveal>

      {/* Floating Unsaved Changes Bar (portaled to body so position: fixed stays true) */}
      {mounted
        ? createPortal(
            <AnimatePresence>
              {showBar ? (
                <motion.div
                  key="unsaved-bar"
                  className="profile__unsaved"
                  role="status"
                  aria-live="polite"
                  initial={reduced ? { opacity: 1 } : { opacity: 0, y: 18 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={reduced ? { opacity: 0 } : { opacity: 0, y: 14 }}
                  transition={{ duration: reduced ? 0 : 0.22, ease: EASE }}
                >
                  <span className={`profile__unsaved-msg${saveError ? " is-error" : ""}`}>
                    <span
                      className={`profile__unsaved-dot${saveError ? " is-error" : ""}`}
                      aria-hidden="true"
                    />
                    <span>{saveError || "You have unsaved changes"}</span>
                  </span>
                  <div className="profile__unsaved-actions">
                    <button
                      type="button"
                      className="btn btn--ghost profile__compact-btn"
                      disabled={saving}
                      onClick={handleDiscard}
                    >
                      Discard
                    </button>
                    <button
                      type="button"
                      className="btn btn--primary profile__compact-btn"
                      disabled={saving || !isDirty}
                      onClick={() => void handleSave()}
                    >
                      {saving ? (
                        <>
                          <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                          Saving...
                        </>
                      ) : (
                        "Save changes"
                      )}
                    </button>
                  </div>
                </motion.div>
              ) : null}
            </AnimatePresence>,
            document.body,
          )
        : null}

      {/* Deactivate Account Confirmation Dialog */}
      {mounted
        ? createPortal(
            <AnimatePresence>
              {deactivateOpen ? (
                <motion.div
                  key="deactivate-modal"
                  className="profile__modal-backdrop"
                  initial={reduced ? { opacity: 1 } : { opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: reduced ? 0 : 0.18, ease: EASE }}
                  onClick={() => {
                    if (!deactivating) setDeactivateOpen(false);
                  }}
                >
                  <motion.div
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="deactivate-title"
                    className="profile__modal"
                    initial={reduced ? { opacity: 1 } : { opacity: 0, scale: 0.97, y: 8 }}
                    animate={{ opacity: 1, scale: 1, y: 0 }}
                    exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.97, y: 6 }}
                    transition={{ duration: reduced ? 0 : 0.2, ease: EASE }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <h3 id="deactivate-title">Deactivate your account?</h3>
                    <p>
                      This permanently deletes your profile, projects, analytics, and active
                      sessions. Type <strong>DEACTIVATE</strong> below to confirm.
                    </p>
                    <div className="profile__modal-field">
                      <label htmlFor="deactivate-confirm">Confirmation</label>
                      <input
                        id="deactivate-confirm"
                        value={deactivateInput}
                        autoComplete="off"
                        placeholder="DEACTIVATE"
                        onChange={(e) => {
                          setDeactivateInput(e.target.value);
                          setDeactivateError(null);
                        }}
                      />
                    </div>
                    {deactivateError ? (
                      <p className="profile__photo-error">{deactivateError}</p>
                    ) : null}
                    <div className="profile__modal-actions">
                      <button
                        type="button"
                        className="btn btn--ghost profile__compact-btn"
                        disabled={deactivating}
                        onClick={() => setDeactivateOpen(false)}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        className="profile__danger-btn"
                        disabled={deactivating || deactivateInput.trim() !== "DEACTIVATE"}
                        onClick={() => void handleDeactivate()}
                      >
                        {deactivating ? "Deactivating..." : "Deactivate account"}
                      </button>
                    </div>
                  </motion.div>
                </motion.div>
              ) : null}
            </AnimatePresence>,
            document.body,
          )
        : null}
    </main>
  );
}
