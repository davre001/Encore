"use client";

import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import Reveal from "@/components/motion/Reveal";
import { Stagger, StaggerItem } from "@/components/motion/Stagger";
import { DUR, EASE } from "@/lib/motion";
import { useAuth } from "@/context/AuthContext";
import * as api from "@/api/client";
import type { AiSettings, MindTransport, YouTubeStatus } from "@/types";
import {
  defaultSettings,
  loadSettings,
  saveSettings,
  type SettingsState,
} from "@/lib/mockSettings";

const BADGE_TONES = {
  ok: { background: "rgba(34, 197, 94, 0.15)", color: "var(--success, #22c55e)" },
  warn: { background: "rgba(245, 158, 11, 0.15)", color: "var(--warning, #f59e0b)" },
  idle: { background: "rgba(148, 163, 184, 0.15)", color: "var(--muted, #94a3b8)" },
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

export default function Settings() {
  const { user } = useAuth();
  const [settings, setSettings] = useState<SettingsState>(defaultSettings);
  const [permissionMode, setPermissionMode] = useState<AiSettings["aiPermissionMode"]>("ask");
  const [mindStatus, setMindStatus] = useState<{
    mindsAvailable: boolean;
    persistentMemoryEnabled: boolean;
    memoriesCount: number;
    transport: MindTransport | null;
  } | null>(null);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [youtubeStatus, setYoutubeStatus] = useState<YouTubeStatus | null>(null);
  const [youtubeBusy, setYoutubeBusy] = useState(false);

  useEffect(() => {
    const local = loadSettings();
    setSettings(local);

    api
      .getAiSettings()
      .then((res) => {
        if (res?.aiPermissionMode) {
          setPermissionMode(res.aiPermissionMode);
        }
      })
      .catch(() => {});

    api
      .getMindMemories("tenet")
      .then((mems) => {
        if (mems && mems.length > 0) {
          const latest = mems[mems.length - 1];
          if (latest && latest.content) {
            setSettings((prev) => ({ ...prev, tenets: latest.content }));
          }
        }
      })
      .catch(() => {});

    api
      .getMindStatus()
      .then((status) => {
        if (status) {
          setMindStatus({
            mindsAvailable: Boolean(status.mindsAvailable),
            persistentMemoryEnabled: Boolean(status.persistentMemoryEnabled),
            memoriesCount: status.memoriesCount || 0,
            transport: status.transport ?? null,
          });
        }
      })
      .catch(() => {});

    api
      .getYouTubeStatus()
      .then((status) => {
        setYoutubeStatus(status);
        setSettings((prev) => ({
          ...prev,
          youtubeConnected: status.connected,
          youtubeChannel: status.channelTitle || prev.youtubeChannel,
        }));
      })
      .catch(() => {});
  }, [user]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (!params.has("youtube")) return;
    void refreshYouTubeStatus().finally(() => {
      const url = new URL(window.location.href);
      url.searchParams.delete("youtube");
      window.history.replaceState({}, "", url.toString());
    });
  }, []);

  function update(partial: Partial<SettingsState>) {
    setSettings((prev) => ({ ...prev, ...partial }));
    setSaved(false);
  }

  async function handleSave() {
    setSaving(true);
    saveSettings(settings);

    try {
      await Promise.all([
        api.updateAiSettings(permissionMode),
        api.addMindMemory({
          category: "tenet",
          key: "standing_rules",
          content: settings.tenets,
        }),
      ]);
      api
        .getMindStatus()
        .then((s) => {
          if (s) {
            setMindStatus({
              mindsAvailable: Boolean(s.mindsAvailable),
              persistentMemoryEnabled: Boolean(s.persistentMemoryEnabled),
              memoriesCount: s.memoriesCount || 0,
              transport: s.transport ?? null,
            });
          }
        })
        .catch(() => {});
    } catch (e) {
      console.warn("Failed to save settings:", e);
    } finally {
      setSaving(false);
      setSaved(true);
    }
  }

  async function refreshYouTubeStatus() {
    const status = await api.getYouTubeStatus();
    setYoutubeStatus(status);
    update({
      youtubeConnected: status.connected,
      youtubeChannel: status.channelTitle || "",
    });
  }

  async function handleConnectYouTube() {
    setYoutubeBusy(true);
    try {
      const { authUrl } = await api.connectYouTube();
      window.location.href = authUrl;
    } catch (err) {
      console.warn("Failed to start YouTube OAuth:", err);
      setYoutubeBusy(false);
    }
  }

  async function handleDisconnectYouTube() {
    setYoutubeBusy(true);
    try {
      const status = await api.disconnectYouTube();
      setYoutubeStatus(status);
      update({ youtubeConnected: false, youtubeChannel: "" });
    } catch (err) {
      console.warn("Failed to disconnect YouTube:", err);
    } finally {
      setYoutubeBusy(false);
    }
  }

  const channelLabel =
    youtubeStatus?.channelTitle ||
    settings.youtubeChannel ||
    "Connected channel";

  const transport = mindStatus?.transport ?? null;
  const mindLive = Boolean(transport?.reachable);
  const mindKeyed = Boolean(mindStatus?.mindsAvailable);
  const mindTone = mindLive ? "ok" : mindKeyed ? "warn" : "idle";
  const mindHeadline = mindLive
    ? "Connected"
    : mindKeyed
      ? "Connection error"
      : "Local memory";
  const mindDetail = mindLive
    ? "Synced with your AI assistant for persistent editing memory across sessions."
    : mindKeyed
      ? transport?.error || "Could not reach the Minds service right now."
      : "Your editing rules and past video notes are saved locally on this server.";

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
              {settings.youtubeConnected ? "Connected" : "Not connected"}
            </span>
          </div>
          <div className="youtube-row">
            <div>
              <strong>
                {settings.youtubeConnected
                  ? channelLabel
                  : "No channel connected"}
              </strong>
              <span>
                {settings.youtubeConnected
                  ? "Shorts uploads and live YouTube analytics use this channel."
                  : "Connect your YouTube channel to publish Shorts and track views."}
              </span>
            </div>
            <button
              type="button"
              className={`btn btn--small ${settings.youtubeConnected ? "btn--danger" : "btn--primary"}`}
              disabled={youtubeBusy || (!settings.youtubeConnected && !youtubeStatus?.oauthReady)}
              onClick={
                settings.youtubeConnected
                  ? handleDisconnectYouTube
                  : handleConnectYouTube
              }
            >
              {youtubeBusy
                ? "Opening..."
                : settings.youtubeConnected
                  ? "Disconnect"
                  : youtubeStatus?.oauthReady
                    ? "Connect"
                    : "Unavailable"}
            </button>
          </div>
          {!youtubeStatus?.oauthReady && !settings.youtubeConnected ? (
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
              <strong>24-hour performance review</strong>
              <p>
                Uploaded Shorts are reviewed against your YouTube median 24
                hours after upload before being marked hit, mid, or flop.
              </p>
            </div>
            <span style={badgeStyle("ok")}>24 hours</span>
          </div>
        </StaggerItem>

        <StaggerItem as="section" className="panel">
          <div className="panel__head">
            <h2 className="panel__title">Editing rules</h2>
            <span className="panel__meta">Applied to every new video</span>
          </div>
          <div className="field">
            <label htmlFor="tenets">Your style &amp; instructions</label>
            <textarea
              id="tenets"
              rows={6}
              value={settings.tenets}
              onChange={(e) => update({ tenets: e.target.value })}
              placeholder="Write any standing instructions for your cuts, captions, pacing, or tone..."
            />
          </div>
        </StaggerItem>

        <StaggerItem as="section" className="panel">
          <div className="panel__head">
            <h2 className="panel__title">AI memory</h2>
            <span className="panel__meta">{mindHeadline}</span>
          </div>
          <div className="toggle-row">
            <div>
              <strong>Saved rules &amp; notes</strong>
              <p>
                {!mindStatus
                  ? "Checking saved memory..."
                  : mindStatus.memoriesCount === 0
                    ? "Nothing saved yet. Editing rules you save here and lessons from past videos are remembered automatically."
                    : `${mindStatus.memoriesCount} ${mindStatus.memoriesCount === 1 ? "note" : "notes"} saved for future videos.`}
              </p>
            </div>
            <span style={badgeStyle(mindStatus?.memoriesCount ? "ok" : "idle")}>
              {mindStatus?.memoriesCount ? "Active" : "Empty"}
            </span>
          </div>
          <div className="toggle-row">
            <div>
              <strong>Memory sync</strong>
              <p>{mindDetail}</p>
            </div>
            <span style={badgeStyle(mindTone)}>
              {mindLive ? "Live" : mindKeyed ? "Error" : "Local"}
            </span>
          </div>
        </StaggerItem>
      </Stagger>

      <div className="settings__save">
        <button type="button" className="btn btn--primary" disabled={saving} onClick={handleSave}>
          {saving ? "Saving..." : "Save"}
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
              Saved
            </motion.span>
          ) : null}
        </AnimatePresence>
      </div>
    </main>
  );
}
