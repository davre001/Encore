"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { Download, FileUp, Laptop, LogOut, MapPin, Smartphone, Tablet } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import Reveal from "@/components/motion/Reveal";
import { Stagger, StaggerItem } from "@/components/motion/Stagger";
import { DUR, EASE } from "@/lib/motion";
import { useAuth } from "@/context/AuthContext";
import * as api from "@/api/client";
import { formatWhen } from "@/lib/mockProjects";
import {
  loadYouTubeStatus,
  readCachedYouTubeStatus,
  writeCachedYouTubeStatus,
} from "@/lib/youtubeCache";
import type { AiSettings, ReviewWindowHours, SessionItem, YouTubeStatus } from "@/types";
import {
  defaultSettings,
  loadSettings,
  saveSettings,
  type SettingsState,
} from "@/lib/mockSettings";

const REVIEW_WINDOWS: { hours: ReviewWindowHours; label: string }[] = [
  { hours: 24, label: "24 hours" },
  { hours: 48, label: "48 hours" },
  { hours: 72, label: "72 hours" },
];

const BADGE_TONES = {
  ok: { background: "rgba(34, 197, 94, 0.15)", color: "var(--success, #22c55e)" },
  warn: { background: "rgba(245, 158, 11, 0.15)", color: "var(--warning, #f59e0b)" },
  idle: { background: "rgba(148, 163, 184, 0.15)", color: "var(--mute, #94a3b8)" },
} as const;

function badgeStyle(tone: keyof typeof BADGE_TONES) {
  return {
    fontSize: "0.8rem",
    padding: "3px 10px",
    borderRadius: "999px",
    fontWeight: 600,
    ...BADGE_TONES[tone],
  };
}

function SessionDeviceIcon({ type }: { type: SessionItem["deviceType"] }) {
  if (type === "mobile") return <Smartphone size={16} aria-hidden="true" />;
  if (type === "tablet") return <Tablet size={16} aria-hidden="true" />;
  return <Laptop size={16} aria-hidden="true" />;
}

function formatLastActive(ts: number): string {
  if (Date.now() - ts < 2 * 60 * 1000) return "Active now";
  return `Active ${formatWhen(ts)}`;
}

export default function Settings() {
  const { user, signOut } = useAuth();
  const router = useRouter();
  const [settings, setSettings] = useState<SettingsState>(defaultSettings);
  const [permissionMode, setPermissionMode] = useState<AiSettings["aiPermissionMode"]>("ask");
  const [appliedPermissionMode, setAppliedPermissionMode] = useState<AiSettings["aiPermissionMode"]>("ask");
  const [reviewWindowHours, setReviewWindowHours] = useState<ReviewWindowHours>(24);
  const [appliedReviewWindowHours, setAppliedReviewWindowHours] = useState<ReviewWindowHours>(24);
  const [rulesDraft, setRulesDraft] = useState("");
  const [savedRules, setSavedRules] = useState("");
  const [appliedRules, setAppliedRules] = useState("");
  const [rulesFileName, setRulesFileName] = useState<string | null>(null);
  const [rulesStatus, setRulesStatus] = useState<"idle" | "dirty" | "saved" | "applied">("idle");
  const [rulesLocked, setRulesLocked] = useState(false);
  const rulesFileInputRef = useRef<HTMLInputElement | null>(null);
  const [exportingData, setExportingData] = useState(false);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [sessionsList, setSessionsList] = useState<SessionItem[]>([]);
  const [sessionsLoaded, setSessionsLoaded] = useState(false);
  const [sessionsBusy, setSessionsBusy] = useState(false);
  const [signOutAllConfirmOpen, setSignOutAllConfirmOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [youtubeStatus, setYoutubeStatus] = useState<YouTubeStatus | null>(() =>
    readCachedYouTubeStatus(user?.id),
  );
  const [youtubeBusy, setYoutubeBusy] = useState(false);
  const [youtubeNotice, setYoutubeNotice] = useState<{
    tone: "ok" | "err";
    text: string;
  } | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  const refreshSessions = useCallback(() => {
    api
      .listSessions()
      .then((rows) => {
        if (Array.isArray(rows)) setSessionsList(rows);
      })
      .catch(() => {})
      .finally(() => {
        setSessionsLoaded(true);
      });
  }, []);

  const dirtyRef = useRef(false);

  const syncSettingsFromServer = useCallback((ignoreDirty = false) => {
    if (!ignoreDirty && dirtyRef.current) return;
    api
      .getAiSettings()
      .then((res) => {
        if (!ignoreDirty && dirtyRef.current) return;
        if (res?.aiPermissionMode) {
          setPermissionMode(res.aiPermissionMode);
          setAppliedPermissionMode(res.aiPermissionMode);
        }
        if (res?.reviewWindowHours) {
          setReviewWindowHours(res.reviewWindowHours);
          setAppliedReviewWindowHours(res.reviewWindowHours);
        }
      })
      .catch(() => {});

    api
      .getMindMemories("tenet")
      .then((mems) => {
        if (!ignoreDirty && dirtyRef.current) return;
        if (mems && mems.length > 0) {
          const latest = mems[mems.length - 1];
          if (latest && latest.content) {
            setSettings((prev) => ({ ...prev, tenets: latest.content }));
            setRulesDraft(latest.content);
            setSavedRules(latest.content);
            setAppliedRules(latest.content);
            setRulesStatus("applied");
            setRulesLocked(true);
          }
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    const local = loadSettings();
    const cachedYt = readCachedYouTubeStatus(user?.id);
    setSettings({
      ...local,
      youtubeConnected: cachedYt ? cachedYt.connected : local.youtubeConnected,
      youtubeChannel: cachedYt?.channelTitle || local.youtubeChannel,
    });
    if (cachedYt) setYoutubeStatus(cachedYt);
    setRulesDraft(local.tenets || "");
    setSavedRules(local.tenets || "");
    setAppliedRules(local.tenets || "");
    if (local.tenets) {
      setRulesStatus("applied");
      setRulesLocked(true);
    }

    syncSettingsFromServer(true);
  }, [user?.id, syncSettingsFromServer]);

  useEffect(() => {
    if (!user?.id) return;
    const cancel = loadYouTubeStatus(
      user.id,
      (status) => {
        setYoutubeStatus(status);
        setSettings((prev) => {
          const nextChannel = status.connected ? (status.channelTitle || prev.youtubeChannel) : "";
          const next = {
            ...prev,
            youtubeConnected: status.connected,
            youtubeChannel: nextChannel,
          };
          saveSettings(next);
          return next;
        });
      },
      { pollIntervalMs: 60_000 },
    );
    return cancel;
  }, [user?.id]);

  useEffect(() => {
    let lastRefreshAt = Date.now();
    refreshSessions();
    const maybeRefresh = (force = false) => {
      const now = Date.now();
      if (!force && now - lastRefreshAt < 15_000) return;
      lastRefreshAt = now;
      refreshSessions();
      syncSettingsFromServer(false);
    };
    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        maybeRefresh(true);
      }
    }, 45_000);
    const onFocus = () => maybeRefresh(false);
    const onVisibility = () => {
      if (document.visibilityState === "visible") maybeRefresh(false);
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [user?.id, refreshSessions, syncSettingsFromServer]);

  useEffect(() => {
    if (!signOutAllConfirmOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSignOutAllConfirmOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [signOutAllConfirmOpen]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const ytParam = params.get("youtube");
    if (!ytParam) return;
    const noticeByStatus: Record<string, { tone: "ok" | "err"; text: string }> = {
      connected: { tone: "ok", text: "YouTube channel connected and synced." },
      error: { tone: "err", text: "YouTube authorization was cancelled or returned an error." },
      expired: { tone: "err", text: "YouTube sign-in session expired. Please try connecting again." },
      token: { tone: "err", text: "Could not complete YouTube token exchange. Please try again." },
      no_refresh: {
        tone: "err",
        text: "Google did not return an offline refresh token. Remove Encore from your Google account permissions and connect again.",
      },
      missing: { tone: "err", text: "Missing authorization response from Google. Please try again." },
    };
    setYoutubeNotice(noticeByStatus[ytParam] ?? { tone: "err", text: "YouTube connection could not be completed." });
    void refreshYouTubeStatus().finally(() => {
      const url = new URL(window.location.href);
      url.searchParams.delete("youtube");
      window.history.replaceState({}, "", url.toString());
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function update(partial: Partial<SettingsState>) {
    setSettings((prev) => ({ ...prev, ...partial }));
    setSaved(false);
  }

  async function handleRulesFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      setRulesDraft(text);
      setRulesFileName(file.name);
      setRulesLocked(false);
      setRulesStatus("dirty");
      setSaved(false);
    } catch (err) {
      console.warn("Failed to read markdown file:", err);
    }
  }

  function handleSaveEditingRules() {
    setSavedRules(rulesDraft);
    setRulesLocked(true);
    setRulesStatus("saved");
    setSaved(false);
  }

  const hasGeneralChanges =
    permissionMode !== appliedPermissionMode ||
    reviewWindowHours !== appliedReviewWindowHours ||
    savedRules !== appliedRules;
  dirtyRef.current = hasGeneralChanges || rulesStatus === "dirty";

  async function handleSave() {
    setSaving(true);
    const nextSettings: SettingsState = { ...settings, tenets: savedRules };
    setSettings(nextSettings);
    saveSettings(nextSettings);

    try {
      await Promise.all([
        api.updateAiSettings(permissionMode, reviewWindowHours),
        api.addMindMemory({
          category: "tenet",
          key: "standing_rules",
          content: savedRules,
        }),
      ]);
      setAppliedPermissionMode(permissionMode);
      setAppliedReviewWindowHours(reviewWindowHours);
      setAppliedRules(savedRules);
      if (rulesDraft === savedRules) {
        setRulesStatus("applied");
      }
    } catch (e) {
      console.warn("Failed to save settings:", e);
    } finally {
      setSaving(false);
      setSaved(true);
    }
  }

  async function refreshYouTubeStatus() {
    const status = await api.getYouTubeStatus();
    if (user?.id) writeCachedYouTubeStatus(user.id, status);
    setYoutubeStatus(status);
    setSettings((prev) => {
      const next = {
        ...prev,
        youtubeConnected: status.connected,
        youtubeChannel: status.connected ? (status.channelTitle || prev.youtubeChannel) : "",
      };
      saveSettings(next);
      return next;
    });
  }

  async function handleConnectYouTube() {
    setYoutubeBusy(true);
    setYoutubeNotice(null);
    try {
      const { authUrl } = await api.connectYouTube();
      window.location.href = authUrl;
    } catch (err) {
      console.warn("Failed to start YouTube OAuth:", err);
      setYoutubeNotice({
        tone: "err",
        text: err instanceof Error ? err.message : "Failed to start YouTube connection.",
      });
      setYoutubeBusy(false);
    }
  }

  async function handleDisconnectYouTube() {
    setYoutubeBusy(true);
    setYoutubeNotice(null);
    try {
      const status = await api.disconnectYouTube();
      if (user?.id) writeCachedYouTubeStatus(user.id, status);
      setYoutubeStatus(status);
      setSettings((prev) => {
        const next = { ...prev, youtubeConnected: false, youtubeChannel: "" };
        saveSettings(next);
        return next;
      });
      setSaved(false);
      setYoutubeNotice({ tone: "ok", text: "YouTube channel disconnected." });
    } catch (err) {
      console.warn("Failed to disconnect YouTube:", err);
      setYoutubeNotice({
        tone: "err",
        text: err instanceof Error ? err.message : "Failed to disconnect YouTube.",
      });
    } finally {
      setYoutubeBusy(false);
    }
  }

  async function handleExportData() {
    setExportingData(true);
    setExportNotice(null);
    try {
      const payload = await api.exportUserData();
      const blob = new Blob([JSON.stringify(payload, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      const stamp = new Date().toISOString().slice(0, 10);
      a.href = url;
      a.download = `encore-data-${stamp}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setExportNotice("Export downloaded.");
    } catch (err) {
      setExportNotice(
        err instanceof Error ? err.message : "Could not export data right now.",
      );
    } finally {
      setExportingData(false);
    }
  }

  async function handleRevokeSession(session: SessionItem) {
    setSessionsBusy(true);
    try {
      await api.revokeSession(session.id);
      if (session.current) {
        signOut();
        router.push("/signin");
        return;
      }
      setSessionsList((prev) => prev.filter((item) => item.id !== session.id));
    } catch (err) {
      console.warn("Failed to revoke session:", err);
    } finally {
      setSessionsBusy(false);
    }
  }

  async function handleSignOutAllDevices() {
    setSignOutAllConfirmOpen(false);
    setSessionsBusy(true);
    try {
      await api.signOutAllDevices();
    } catch {
      /* even if the request fails, clear local session */
    } finally {
      setSessionsBusy(false);
      signOut();
      router.push("/signin");
    }
  }

  const isYouTubeConnected = youtubeStatus
    ? youtubeStatus.connected
    : settings.youtubeConnected;

  const channelLabel =
    youtubeStatus?.channelTitle ||
    settings.youtubeChannel ||
    "Connected channel";

  return (
    <main className="settings">
      <Reveal as="header" className="settings__intro">
        <h1>Settings</h1>
        <p>
          Connect your YouTube channel, choose how the AI handles cuts and
          uploads, and set your editing rules.
        </p>
      </Reveal>

      <Stagger className="settings__panels" stagger={0.08}>
        <StaggerItem as="section" className="panel">
          <div className="panel__head">
            <h2 className="panel__title">YouTube</h2>
            <span className="panel__meta">
              {isYouTubeConnected ? "Connected" : "Not connected"}
            </span>
          </div>
          <div className="youtube-row">
            <div>
              <strong>
                {isYouTubeConnected
                  ? channelLabel
                  : "No channel connected"}
              </strong>
              <span>
                {isYouTubeConnected
                  ? "Shorts uploads and live YouTube analytics use this channel."
                  : "Connect your YouTube channel to publish Shorts and track views."}
              </span>
            </div>
            <button
              type="button"
              className={`btn btn--small ${isYouTubeConnected ? "btn--danger" : "btn--primary"}`}
              disabled={youtubeBusy || (!isYouTubeConnected && !youtubeStatus?.oauthReady)}
              onClick={
                isYouTubeConnected
                  ? handleDisconnectYouTube
                  : handleConnectYouTube
              }
            >
              {youtubeBusy
                ? "Opening..."
                : isYouTubeConnected
                  ? "Disconnect"
                  : youtubeStatus?.oauthReady
                    ? "Connect"
                    : "Unavailable"}
            </button>
          </div>
          {youtubeNotice ? (
            <p
              style={{
                marginTop: "0.75rem",
                fontSize: "0.84rem",
                color: youtubeNotice.tone === "ok" ? "var(--success, #22c55e)" : "#f87171",
              }}
            >
              {youtubeNotice.text}
            </p>
          ) : null}
          {!youtubeStatus?.oauthReady && !isYouTubeConnected ? (
            <p className="panel__empty" style={{ marginTop: "0.75rem" }}>
              YouTube sign-in is not configured on this server yet.
            </p>
          ) : null}
        </StaggerItem>

        <StaggerItem as="section" className="panel">
          <div className="panel__head">
            <h2 className="panel__title">AI behavior</h2>
            <span className="panel__meta">
              {permissionMode === "auto" ? "Auto approve" : "Ask every time"}
            </span>
          </div>

          <div className="toggle-row">
            <div>
              <strong>Publishing permission</strong>
              <p>
                Choose whether Encore asks before cutting and posting, or
                automatically picks and publishes the best cut.
              </p>
              <div className="interval">
                <button
                  type="button"
                  className={`btn btn--ghost-solid btn--small${permissionMode === "ask" ? " is-on" : ""}`}
                  onClick={() => {
                    setPermissionMode("ask");
                    setSaved(false);
                  }}
                >
                  Ask every time
                </button>
                <button
                  type="button"
                  className={`btn btn--ghost-solid btn--small${permissionMode === "auto" ? " is-on" : ""}`}
                  onClick={() => {
                    setPermissionMode("auto");
                    setSaved(false);
                  }}
                >
                  Auto approve
                </button>
              </div>
            </div>
          </div>

          <div className="toggle-row">
            <div>
              <strong>Performance review</strong>
              <p>
                Choose when Encore grades your Short (hit, mid, or flop) and
                emails you the stats and feedback.
              </p>
              <div className="interval">
                {REVIEW_WINDOWS.map((item) => (
                  <button
                    key={item.hours}
                    type="button"
                    className={`btn btn--ghost-solid btn--small${reviewWindowHours === item.hours ? " is-on" : ""}`}
                    onClick={() => {
                      setReviewWindowHours(item.hours);
                      setSaved(false);
                    }}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </StaggerItem>

        <StaggerItem as="section" className="panel">
          <div className="panel__head">
            <h2 className="panel__title">Editing rules</h2>
            <span className="panel__meta">
              {rulesStatus === "dirty"
                ? "Unsaved edits"
                : rulesStatus === "saved"
                  ? "Saved, ready to apply"
                  : rulesStatus === "applied"
                    ? "Applied to general settings"
                    : "Applied to every new video"}
            </span>
          </div>
          <div className="field">
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "0.75rem",
                flexWrap: "wrap",
                marginBottom: "0.35rem",
              }}
            >
              <label htmlFor="tenets" style={{ margin: 0 }}>
                Your style &amp; instructions
                {rulesFileName ? ` (${rulesFileName})` : ""}
              </label>
              <div>
                <input
                  ref={rulesFileInputRef}
                  type="file"
                  accept=".md,.markdown,text/markdown"
                  style={{ display: "none" }}
                  onChange={handleRulesFileChange}
                />
                <button
                  type="button"
                  className="btn btn--ghost-solid btn--small"
                  style={{ display: "inline-flex", alignItems: "center", gap: "0.4rem" }}
                  onClick={() => rulesFileInputRef.current?.click()}
                >
                  <FileUp size={14} aria-hidden="true" />
                  Upload .md file
                </button>
              </div>
            </div>
            <textarea
              id="tenets"
              rows={7}
              value={rulesDraft}
              readOnly={rulesLocked}
              onFocus={() => {
                if (rulesLocked) setRulesLocked(false);
              }}
              onClick={() => {
                if (rulesLocked) setRulesLocked(false);
              }}
              onChange={(e) => {
                setRulesDraft(e.target.value);
                setRulesStatus("dirty");
                setSaved(false);
              }}
              style={
                rulesLocked
                  ? {
                      color: "var(--mute, #94a3b8)",
                      background: "var(--muted, rgba(148, 163, 184, 0.08))",
                      borderColor: "var(--line)",
                      cursor: "text",
                      transition: "color 0.15s ease, background 0.15s ease",
                    }
                  : {
                      transition: "color 0.15s ease, background 0.15s ease",
                    }
              }
              placeholder="Write or upload a .md file with your standing instructions for cuts, captions, pacing, or tone..."
            />
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "flex-end",
                gap: "0.75rem",
                marginTop: "0.65rem",
              }}
            >
              <button
                type="button"
                className="btn btn--primary btn--small"
                disabled={rulesDraft === savedRules && rulesStatus !== "dirty"}
                onClick={handleSaveEditingRules}
              >
                Save rules
              </button>
            </div>
          </div>
        </StaggerItem>

        <StaggerItem as="section" className="panel">
          <div className="panel__head">
            <h2 className="panel__title">History &amp; data</h2>
            <span className="panel__meta">Your account export</span>
          </div>
          <div className="toggle-row">
            <div>
              <strong>Export your data</strong>
              <p>
                Download a JSON copy of your profile, projects, YouTube analytics
                history, editing rules, and saved AI notes.
              </p>
              {exportNotice ? (
                <p style={{ marginTop: "0.35rem", fontSize: "0.8rem", color: "var(--mute)" }}>
                  {exportNotice}
                </p>
              ) : null}
            </div>
            <button
              type="button"
              className="btn btn--ghost-solid btn--small"
              style={{ display: "inline-flex", alignItems: "center", gap: "0.4rem" }}
              disabled={exportingData}
              onClick={handleExportData}
            >
              <Download size={14} aria-hidden="true" />
              {exportingData ? "Exporting..." : "Export data"}
            </button>
          </div>
        </StaggerItem>

        <StaggerItem as="section" className="panel">
          <div className="panel__head">
            <h2 className="panel__title">Security</h2>
            <span className="panel__meta">
              {sessionsList.length} active {sessionsList.length === 1 ? "device" : "devices"}
            </span>
          </div>

          <div>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "0.75rem",
                marginBottom: "0.65rem",
                flexWrap: "wrap",
              }}
            >
              <div>
                <strong>Where you&apos;re logged in</strong>
                <p style={{ fontSize: "0.85rem", color: "var(--mute)", marginTop: "0.15rem" }}>
                  Review devices signed in to your account and sign out any you don&apos;t recognize.
                </p>
              </div>
              <button
                type="button"
                className="btn btn--danger btn--small"
                style={{ display: "inline-flex", alignItems: "center", gap: "0.35rem" }}
                disabled={sessionsBusy}
                onClick={() => setSignOutAllConfirmOpen(true)}
              >
                <LogOut size={14} aria-hidden="true" />
                Sign out of all devices
              </button>
            </div>

            {!sessionsLoaded && sessionsList.length === 0 ? (
              <p className="panel__empty">Loading active sessions...</p>
            ) : sessionsList.length === 0 ? (
              <p className="panel__empty">No active sessions found.</p>
            ) : (
              <div className="session-list">
                {sessionsList.map((sess) => (
                  <div key={sess.id} className="session-row">
                    <div className="session-row__main">
                      <span className="session-row__icon">
                        <SessionDeviceIcon type={sess.deviceType} />
                      </span>
                      <div className="session-row__info">
                        <strong className="session-row__title">
                          {sess.device}
                          {sess.current ? (
                            <span style={badgeStyle("ok")}>This device</span>
                          ) : null}
                        </strong>
                        <p className="session-row__meta">
                          <span className="session-row__loc">
                            <MapPin size={12} aria-hidden="true" />
                            {sess.location || "Unknown location"}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>IP {sess.ip}</span>
                          <span aria-hidden="true">·</span>
                          <span>{formatLastActive(sess.lastActiveAt)}</span>
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn btn--ghost-solid btn--small"
                      disabled={sessionsBusy}
                      onClick={() => handleRevokeSession(sess)}
                    >
                      Sign out
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </StaggerItem>
      </Stagger>

      <div className="settings__save">
        <button type="button" className="btn btn--primary" disabled={saving} onClick={handleSave}>
          {saving
            ? hasGeneralChanges
              ? "Applying..."
              : "Saving..."
            : hasGeneralChanges
              ? "Apply"
              : "Save"}
        </button>
        <AnimatePresence>
          {saved ? (
            <motion.span
              className="settings__saved"
              initial={{ opacity: 0, x: -6 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -6 }}
              transition={{ duration: DUR.fast, ease: EASE }}
            >
              Applied
            </motion.span>
          ) : null}
        </AnimatePresence>
      </div>

      {mounted
        ? createPortal(
            <AnimatePresence>
              {signOutAllConfirmOpen ? (
                <motion.div
                  key="settings-signout-all-modal"
                  className="profile__modal-backdrop profile__modal-backdrop--solid"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.16, ease: EASE }}
                  onClick={() => setSignOutAllConfirmOpen(false)}
                >
                  <motion.div
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="settings-signout-all-title"
                    className="profile__modal profile__modal--solid"
                    initial={{ opacity: 0, scale: 0.97, y: 8 }}
                    animate={{ opacity: 1, scale: 1, y: 0 }}
                    exit={{ opacity: 0, scale: 0.97, y: 6 }}
                    transition={{ duration: 0.18, ease: EASE }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <h3 id="settings-signout-all-title">Sign out of all devices?</h3>
                    <p>
                      This will end every active session on your account, including this device.
                      You will need to sign in again everywhere.
                    </p>
                    <div className="profile__modal-actions">
                      <button
                        type="button"
                        className="btn btn--ghost profile__compact-btn"
                        onClick={() => setSignOutAllConfirmOpen(false)}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        className="btn btn--primary profile__compact-btn"
                        disabled={sessionsBusy}
                        onClick={handleSignOutAllDevices}
                      >
                        Sign out all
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
