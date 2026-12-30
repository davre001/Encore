"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Activity,
  CheckCircle2,
  Database,
  HardDrive,
  KeyRound,
  Lock,
  Mail,
  RefreshCw,
  RotateCcw,
  Save,
  Shield,
  Trash2,
  UserPlus,
  Users,
} from "lucide-react";
import * as api from "@/api/client";
import { useAuth } from "@/context/AuthContext";
import { DominoCode } from "@/components/ui/domino-code";
import { EncoreMark } from "@/components/EncoreLogo";
import { Spokes } from "@/components/ui/spokes";
import { AdminBarChart, AdminLineChart } from "@/components/charts/AdminAnalyticsCharts";
import type { AnalyticsRange } from "@/components/charts/WeeklyPostsChart";
import { verifyAdminPasskeyStepUp, supportsPasskeys } from "@/lib/passkey";
import type {
  AdminAiData,
  AdminAuditData,
  AdminAuthStatus,
  AdminJobsData,
  AdminOverview,
  AdminRole,
  AdminStorageData,
  AdminTeamData,
  AdminUserRow,
  LoadBalancerStatus,
} from "@/types";

type AdminTab =
  | "overview"
  | "team"
  | "users"
  | "jobs"
  | "ai"
  | "storage"
  | "audit";

const ALL_TABS: { id: AdminTab; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "team", label: "Admins" },
  { id: "users", label: "Users" },
  { id: "jobs", label: "Jobs" },
  { id: "ai", label: "AI & DNA" },
  { id: "storage", label: "Storage" },
  { id: "audit", label: "Audit Log" },
];

const ROLE_OPTIONS: { id: AdminRole; label: string; desc: string }[] = [
  {
    id: "superadmin",
    label: "Super admin",
    desc: "Full access: manage admins, users, AI DNA, storage, and audit logs.",
  },
  {
    id: "editor",
    label: "Editor",
    desc: "Can view users, clear stuck jobs, edit & sync AI DNA, remove lessons, and clear proxies.",
  },
  {
    id: "viewer",
    label: "Viewer",
    desc: "Read-only access to Overview, Jobs, AI & DNA, and Storage metrics.",
  },
];

const RANGES: { id: AnalyticsRange; label: string }[] = [
  { id: "week", label: "Weekly" },
  { id: "month", label: "Monthly" },
  { id: "6m", label: "6 months" },
  { id: "year", label: "Yearly" },
];

type ConfirmState = {
  title: string;
  body: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => Promise<void>;
};

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

function formatDate(ts: number | null | undefined): string {
  if (!ts) return "None";
  return new Date(ts).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatRemaining(ms: number | null): string {
  if (!ms) return "";
  const left = Math.max(0, Math.floor((ms - Date.now()) / 1000));
  const mins = Math.floor(left / 60);
  const secs = left % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function roleLabelFor(role: string, isMainAdmin?: boolean): string {
  if (isMainAdmin) return "Main Super Admin";
  if (role === "superadmin") return "Super admin";
  if (role === "editor") return "Editor";
  if (role === "viewer") return "Viewer";
  return "Creator";
}

function AdminAvatar({
  picture,
  name,
  email,
}: {
  picture?: string | null;
  name?: string | null;
  email?: string | null;
}) {
  const [imgError, setImgError] = useState(false);
  const label = (name || email || "?").trim();
  const initial = label.charAt(0).toUpperCase() || "?";

  useEffect(() => {
    setImgError(false);
  }, [picture]);

  if (picture && !imgError) {
    return (
      <span className="admin__avatar">
        <img
          src={picture}
          alt={name || email || "User avatar"}
          referrerPolicy="no-referrer"
          onError={() => setImgError(true)}
        />
      </span>
    );
  }

  return (
    <span className="admin__avatar" aria-hidden="true">
      {initial}
    </span>
  );
}

export default function AdminView() {
  const router = useRouter();
  const { user, ready } = useAuth();
  const [authStatus, setAuthStatus] = useState<AdminAuthStatus | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [accessDenied, setAccessDenied] = useState(false);

  const [stepUpMode, setStepUpMode] = useState<"choose" | "otp">("choose");
  const [stepUpBusy, setStepUpBusy] = useState(false);
  const [stepUpError, setStepUpError] = useState<string | null>(null);
  const [stepUpNotice, setStepUpNotice] = useState<string | null>(null);
  const [countdownTick, setCountdownTick] = useState(0);

  const [tab, setTab] = useState<AdminTab>("overview");
  const [range, setRange] = useState<AnalyticsRange>("week");
  const [loadingTab, setLoadingTab] = useState(false);
  const [notice, setNotice] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [lbStatus, setLbStatus] = useState<LoadBalancerStatus | null>(null);
  const [team, setTeam] = useState<AdminTeamData | null>(null);
  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [userSearch, setUserSearch] = useState("");
  const [jobsData, setJobsData] = useState<AdminJobsData | null>(null);
  const [aiData, setAiData] = useState<AdminAiData | null>(null);
  const [storageData, setStorageData] = useState<AdminStorageData | null>(null);
  const [auditData, setAuditData] = useState<AdminAuditData | null>(null);

  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<AdminRole>("editor");
  const [inviting, setInviting] = useState(false);
  const [lastInviteUrl, setLastInviteUrl] = useState<string | null>(null);

  const [activeDnaKey, setActiveDnaKey] = useState<string>("core");
  const [dnaDraft, setDnaDraft] = useState<string>("");
  const [dnaSaving, setDnaSaving] = useState(false);

  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [testingEmail, setTestingEmail] = useState(false);

  const tabRef = useRef<AdminTab>(tab);
  useEffect(() => {
    tabRef.current = tab;
  }, [tab]);

  const checkedUserIdRef = useRef<string | null>(null);

  const checkAdminStatus = useCallback(async () => {
    setAuthLoading(true);
    setAccessDenied(false);
    try {
      const status = await api.getAdminAuthStatus();
      setAuthStatus(status);
      if (
        status.permissions?.tabs?.length &&
        !status.permissions.tabs.includes(tabRef.current)
      ) {
        setTab(status.permissions.tabs[0]);
      }
    } catch (err) {
      const status = (err as { status?: number })?.status;
      const msg = err instanceof Error ? err.message : "";
      const isUnauth =
        status === 401 ||
        msg.includes("401") ||
        msg.toLowerCase().includes("authentication required");
      setAuthStatus(null);
      setAccessDenied(true);
      router.replace(isUnauth ? "/signin" : "/home");
    } finally {
      setAuthLoading(false);
    }
  }, [router]);

  useEffect(() => {
    if (!ready) return;
    if (!user) {
      checkedUserIdRef.current = null;
      setAuthStatus(null);
      setAccessDenied(true);
      setAuthLoading(false);
      router.replace("/signin");
      return;
    }
    if (user.isAdmin === false) {
      checkedUserIdRef.current = null;
      setAuthStatus(null);
      setAccessDenied(true);
      setAuthLoading(false);
      router.replace("/home");
      return;
    }
    if (checkedUserIdRef.current === user.id) return;
    checkedUserIdRef.current = user.id;
    void checkAdminStatus();
  }, [ready, user, checkAdminStatus, router]);

  useEffect(() => {
    if (!authStatus?.verified || !authStatus.verifiedUntil) return;
    const timer = window.setInterval(() => {
      setCountdownTick((t) => t + 1);
      if (authStatus.verifiedUntil && Date.now() >= authStatus.verifiedUntil) {
        api.setStoredAdminToken(null);
        setAuthStatus((prev) => (prev ? { ...prev, verified: false, verifiedUntil: null } : prev));
        setStepUpMode("choose");
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [authStatus?.verified, authStatus?.verifiedUntil]);

  useEffect(() => {
    if (aiData?.editorialDna) {
      setDnaDraft(aiData.editorialDna[activeDnaKey] || "");
    }
  }, [aiData, activeDnaKey]);

  const loadTabData = useCallback(
    async (target: AdminTab, query = userSearch) => {
      if (!authStatus?.verified) return;
      setLoadingTab(true);
      setNotice(null);
      try {
        if (target === "overview") {
          const [ov, lb] = await Promise.all([
            api.getAdminOverview(),
            api.getLoadBalancerStatus().catch(() => null),
          ]);
          setOverview(ov);
          setLbStatus(lb);
        } else if (target === "team") {
          setTeam(await api.getAdminTeam());
        } else if (target === "users") {
          const res = await api.getAdminUsers(query);
          setUsers(res.users);
        } else if (target === "jobs") {
          setJobsData(await api.getAdminJobs());
        } else if (target === "ai") {
          setAiData(await api.getAdminAi());
        } else if (target === "storage") {
          setStorageData(await api.getAdminStorage());
        } else if (target === "audit") {
          setAuditData(await api.getAdminAudit());
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Request failed.";
        if (msg.toLowerCase().includes("verification required")) {
          api.setStoredAdminToken(null);
          setAuthStatus((prev) => (prev ? { ...prev, verified: false, verifiedUntil: null } : prev));
          setStepUpMode("choose");
          setStepUpError("Your admin verification expired. Verify again to continue.");
        } else {
          setNotice({ tone: "err", text: msg });
        }
      } finally {
        setLoadingTab(false);
      }
    },
    [authStatus?.verified, userSearch],
  );

  useEffect(() => {
    if (authStatus?.verified) {
      void loadTabData(tab);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authStatus?.verified, tab]);

  const handleRequestOtp = async () => {
    setStepUpBusy(true);
    setStepUpError(null);
    setStepUpNotice(null);
    try {
      const res = await api.requestAdminOtp();
      setStepUpNotice(res.message);
      setStepUpMode("otp");
    } catch (err) {
      setStepUpError(err instanceof Error ? err.message : "Could not send verification code.");
    } finally {
      setStepUpBusy(false);
    }
  };

  const handlePasskeyVerify = async () => {
    setStepUpBusy(true);
    setStepUpError(null);
    setStepUpNotice(null);
    try {
      const res = await verifyAdminPasskeyStepUp();
      setAuthStatus((prev) =>
        prev
          ? {
              ...prev,
              verified: true,
              verifiedUntil: res.verifiedUntil,
              method: res.method,
            }
          : prev,
      );
    } catch (err) {
      setStepUpError(err instanceof Error ? err.message : "Passkey verification failed.");
    } finally {
      setStepUpBusy(false);
    }
  };

  const handleLock = async () => {
    try {
      await api.lockAdminSession();
    } catch {
      api.setStoredAdminToken(null);
    }
    setAuthStatus((prev) => (prev ? { ...prev, verified: false, verifiedUntil: null, method: null } : prev));
    setStepUpMode("choose");
  };

  const handleInviteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = inviteEmail.trim().toLowerCase();
    if (!cleaned) return;
    setInviting(true);
    setNotice(null);
    setLastInviteUrl(null);
    try {
      const res = await api.inviteAdmin(cleaned, inviteRole);
      setInviteEmail("");
      setNotice({ tone: res.emailSent ? "ok" : "err", text: res.message });
      if (res.inviteUrl) setLastInviteUrl(res.inviteUrl);
      await loadTabData("team");
    } catch (err) {
      setNotice({ tone: "err", text: err instanceof Error ? err.message : "Failed to send invite." });
    } finally {
      setInviting(false);
    }
  };

  const handleRoleChange = async (userId: string, nextRole: AdminRole, email: string) => {
    setNotice(null);
    try {
      const res = await api.updateAdminRole(userId, nextRole);
      setNotice({ tone: "ok", text: `Updated ${email} to ${res.roleLabel}.` });
      await loadTabData("team");
    } catch (err) {
      setNotice({ tone: "err", text: err instanceof Error ? err.message : "Could not update role." });
    }
  };

  const handleSaveDna = async () => {
    setDnaSaving(true);
    setNotice(null);
    try {
      const res = await api.updateEditorialDna(activeDnaKey, dnaDraft);
      setAiData((prev) =>
        prev
          ? {
              ...prev,
              editorialDna: res.editorialDna,
              editorialDnaMeta: res.editorialDnaMeta,
            }
          : prev,
      );
      setNotice({
        tone: "ok",
        text: `Saved '${activeDnaKey}' prompt and synced it live with Encore's AI.`,
      });
    } catch (err) {
      setNotice({ tone: "err", text: err instanceof Error ? err.message : "Failed to save prompt." });
    } finally {
      setDnaSaving(false);
    }
  };

  const handleResetDna = async () => {
    setDnaSaving(true);
    setNotice(null);
    try {
      const res = await api.resetEditorialDna(activeDnaKey);
      setAiData((prev) =>
        prev
          ? {
              ...prev,
              editorialDna: res.editorialDna,
              editorialDnaMeta: res.editorialDnaMeta,
            }
          : prev,
      );
      setNotice({
        tone: "ok",
        text: `Reset '${activeDnaKey}' prompt back to default and synced live with AI.`,
      });
    } catch (err) {
      setNotice({ tone: "err", text: err instanceof Error ? err.message : "Failed to reset prompt." });
    } finally {
      setDnaSaving(false);
    }
  };

  const handleTestEmail = async () => {
    setTestingEmail(true);
    setNotice(null);
    try {
      const res = await api.adminTestEmail();
      if (res.sent) {
        setNotice({
          tone: "ok",
          text: `Test email sent to ${res.to}${res.provider ? ` via ${res.provider}` : ""}.`,
        });
      } else {
        setNotice({
          tone: "err",
          text: `Test email to ${res.to} failed: ${res.error || "Unknown email error."}`,
        });
      }
    } catch (err) {
      setNotice({
        tone: "err",
        text: err instanceof Error ? err.message : "Could not run email delivery test.",
      });
    } finally {
      setTestingEmail(false);
    }
  };

  const runConfirm = async () => {
    if (!confirmState) return;
    setConfirmBusy(true);
    try {
      await confirmState.onConfirm();
      setConfirmState(null);
    } catch (err) {
      setNotice({ tone: "err", text: err instanceof Error ? err.message : "Action failed." });
      setConfirmState(null);
    } finally {
      setConfirmBusy(false);
    }
  };

  if (!ready || !user || user.isAdmin === false || accessDenied) {
    return null;
  }

  if (authLoading || !authStatus) {
    return (
      <main className="admin__gate">
        <div className="admin__gate-card">
          <div style={{ display: "flex", justifyContent: "center" }}>
            <Spokes className="size-7 text-white" />
          </div>
          <p>Checking admin authorization...</p>
        </div>
      </main>
    );
  }

  if (!authStatus.verified) {
    return (
      <main className="admin__gate">
        {stepUpMode === "otp" ? (
          <div style={{ width: "100%", maxWidth: "440px" }}>
            <DominoCode
              autoFocus
              length={6}
              copy={{
                title: "Verify admin session",
                description: `Enter the {length}-digit code sent to ${authStatus.email}.`,
                submit: "Unlock Admin",
                done: "Unlocked",
                wrong: "Invalid or expired OTP code.",
                back: "Choose another method",
              }}
              onVerify={async (code) => {
                try {
                  const res = await api.verifyAdminOtp(code);
                  setAuthStatus((prev) =>
                    prev
                      ? {
                          ...prev,
                          verified: true,
                          verifiedUntil: res.verifiedUntil,
                          method: res.method,
                        }
                      : prev,
                  );
                  return true;
                } catch {
                  return false;
                }
              }}
              onResend={() => {
                void handleRequestOtp();
              }}
              onBack={() => {
                setStepUpMode("choose");
                setStepUpError(null);
              }}
            />
            {stepUpNotice ? (
              <p className="admin__notice is-success" style={{ marginTop: "0.9rem", textAlign: "center" }}>
                {stepUpNotice}
              </p>
            ) : null}
          </div>
        ) : (
          <div className="admin__gate-card">
            <div style={{ display: "flex", justifyContent: "center" }}>
              <Shield className="size-8 text-white" />
            </div>
            <h1>Verify admin access</h1>
            <p>
              Signed in as <strong style={{ color: "#ffffff" }}>{authStatus.email}</strong> (
              {roleLabelFor(authStatus.role, authStatus.isMainAdmin)}). Complete step-up
              verification to unlock the Admin Console for 30 minutes.
            </p>
            {stepUpError ? <div className="admin__notice is-error">{stepUpError}</div> : null}
            <div style={{ display: "flex", flexDirection: "column", gap: "0.6rem", marginTop: "0.25rem" }}>
              {authStatus.hasPasskey && supportsPasskeys() ? (
                <button
                  type="button"
                  className="admin__btn is-primary"
                  disabled={stepUpBusy}
                  onClick={handlePasskeyVerify}
                >
                  {stepUpBusy ? <Spokes className="size-4" /> : <KeyRound className="size-4" />}
                  Verify with Passkey
                </button>
              ) : null}
              <button
                type="button"
                className={authStatus.hasPasskey ? "admin__btn" : "admin__btn is-primary"}
                disabled={stepUpBusy}
                onClick={handleRequestOtp}
              >
                {stepUpBusy ? <Spokes className="size-4" /> : <Mail className="size-4" />}
                Send Email OTP
              </button>
            </div>
            <Link href="/home" style={{ fontSize: "0.82rem", color: "#a1a1aa", marginTop: "0.25rem" }}>
              Return to Encore
            </Link>
          </div>
        )}
      </main>
    );
  }

  void countdownTick;

  const perms = authStatus.permissions;
  const visibleTabs = ALL_TABS.filter((item) => perms.tabs.includes(item.id));
  const dnaMeta = aiData?.editorialDnaMeta?.[activeDnaKey];
  const dnaDirty = Boolean(aiData && dnaDraft !== (aiData.editorialDna[activeDnaKey] || ""));

  return (
    <main className="admin">
      <header className="admin__header">
        <span className="admin__eyebrow" style={{ display: "inline-flex", alignItems: "center", gap: "0.45rem" }}>
          <EncoreMark size={16} />
          Encore Operations
        </span>
        <h1>Admin Console</h1>
        <p className="admin__subtitle">
          Monitor platform analytics, AI pipelines, storage, users, and admin access.
        </p>
        <div className="admin__session-bar">
          <span className={`admin__badge${authStatus.role === "superadmin" ? " is-main" : ""}`}>
            {roleLabelFor(authStatus.role, authStatus.isMainAdmin)}
          </span>
          <span className="admin__badge is-good">
            <CheckCircle2 className="size-3.5" />
            Verified ({formatRemaining(authStatus.verifiedUntil)})
          </span>
          <button
            type="button"
            className="admin__btn is-sm"
            onClick={() => void loadTabData(tab)}
            disabled={loadingTab}
          >
            {loadingTab ? <Spokes className="size-3.5" /> : <RefreshCw className="size-3.5" />}
            Refresh
          </button>
          <button type="button" className="admin__btn is-sm" onClick={handleLock}>
            <Lock className="size-3.5" />
            Lock
          </button>
        </div>
      </header>

      <nav className="admin__tabs" role="tablist" aria-label="Admin sections">
        {visibleTabs.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            className={tab === item.id ? "admin__tab is-on" : "admin__tab"}
            onClick={() => {
              setNotice(null);
              setTab(item.id);
            }}
          >
            {item.label}
          </button>
        ))}
      </nav>

      {notice ? (
        <div className={`admin__notice${notice.tone === "err" ? " is-error" : " is-success"}`}>
          {notice.text}
        </div>
      ) : null}

      {tab === "overview" && overview ? (
        <section className="admin__section">
          <div style={{ display: "flex", justifyContent: "center" }}>
            <div className="hist__filters" role="tablist" aria-label="Filter platform analytics range">
              {RANGES.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={range === item.id}
                  className={range === item.id ? "chip is-on" : "chip"}
                  onClick={() => setRange(item.id)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          <div className="admin__kpi-grid">
            <div className="admin__kpi">
              <div className="admin__kpi-label">Total Creators</div>
              <div className="admin__kpi-value">{overview.totals.totalUsers.toLocaleString()}</div>
              <div className="admin__kpi-sub">
                {overview.totals.activeUsers7d} active this week
              </div>
            </div>
            <div className="admin__kpi">
              <div className="admin__kpi-label">Total Projects</div>
              <div className="admin__kpi-value">{overview.totals.totalProjects.toLocaleString()}</div>
              <div className="admin__kpi-sub">
                {overview.totals.totalVideos.toLocaleString()} uploaded videos
              </div>
            </div>
            <div className="admin__kpi">
              <div className="admin__kpi-label">Platform Views</div>
              <div className="admin__kpi-value">{overview.totals.totalViews.toLocaleString()}</div>
              <div className="admin__kpi-sub">
                {overview.totals.totalPosts.toLocaleString()} published Shorts
              </div>
            </div>
            <div className="admin__kpi">
              <div className="admin__kpi-label">Storage Used</div>
              <div className="admin__kpi-value">{formatBytes(overview.totals.storageBytes)}</div>
              <div className="admin__kpi-sub">
                {overview.totals.deactivatedUsers} deactivated, {overview.totals.suspendedUsers} suspended
              </div>
            </div>
          </div>

          <AdminLineChart posts={overview.posts} signups={overview.signups} range={range} />
          <AdminBarChart posts={overview.posts} range={range} />

          <div className="admin__card">
            <div className="admin__card-head">
              <div>
                <h2>System health</h2>
                <p>Live backend capabilities and database dialect.</p>
              </div>
              <div className="admin__actions">
                {perms.canManageAdmins ? (
                  <button
                    type="button"
                    className="admin__btn is-sm"
                    disabled={testingEmail}
                    onClick={() => void handleTestEmail()}
                  >
                    {testingEmail ? <Spokes className="size-3.5" /> : <Mail className="size-3.5" />}
                    Send test email
                  </button>
                ) : null}
                {overview.capabilities.instanceId ? (
                  <span className="admin__badge">
                    Instance {overview.capabilities.instanceId}
                  </span>
                ) : null}
                {typeof overview.capabilities.workers === "number" ? (
                  <span className="admin__badge">
                    {overview.capabilities.workers} worker{overview.capabilities.workers === 1 ? "" : "s"}
                  </span>
                ) : null}
                <span className="admin__badge">
                  <Database className="size-3.5" />
                  {overview.capabilities.databaseDialect || "unknown"}
                </span>
              </div>
            </div>
            <div className="admin__health-grid">
              {[
                { label: "FFmpeg", ok: overview.capabilities.ffmpeg },
                { label: "FFprobe", ok: overview.capabilities.ffprobe },
                { label: "Whisper", ok: overview.capabilities.whisper },
                { label: "Gemini AI", ok: overview.capabilities.gemini },
                { label: "Minds API", ok: overview.capabilities.minds },
                { label: "YouTube OAuth", ok: overview.capabilities.youtube },
                { label: "Brevo API", ok: Boolean(overview.capabilities.email?.brevo) },
                { label: "Resend API", ok: Boolean(overview.capabilities.email?.resend) },
                { label: "SendGrid API", ok: Boolean(overview.capabilities.email?.sendgrid) },
                { label: "SMTP Email", ok: Boolean(overview.capabilities.email?.smtp) },
              ].map((item) => (
                <div key={item.label} className="admin__health-item">
                  <span>{item.label}</span>
                  <span className={`admin__badge ${item.ok ? "is-good" : "is-bad"}`}>
                    {item.ok ? "Online" : "Offline"}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {lbStatus ? (
            <div className="admin__card">
              <div className="admin__card-head">
                <div>
                  <h2>Load Balancer Pool</h2>
                  <p>
                    Strategy: {lbStatus.strategy} ({lbStatus.healthyCount}/{lbStatus.totalCount}{" "}
                    healthy node{lbStatus.totalCount === 1 ? "" : "s"})
                  </p>
                </div>
                <span className={`admin__badge ${lbStatus.healthyCount > 0 ? "is-good" : "is-bad"}`}>
                  {lbStatus.multiNode ? "Multi-node" : "Single-node"}
                </span>
              </div>
              <div className="admin__health-grid">
                {lbStatus.nodes.map((node) => (
                  <div key={node.url} className="admin__health-item" style={{ flexDirection: "column", alignItems: "flex-start", gap: "0.35rem" }}>
                    <div style={{ display: "flex", width: "100%", alignItems: "center", justifyContent: "space-between", gap: "0.5rem" }}>
                      <span style={{ fontFamily: "var(--font-geist-mono)", fontSize: "0.75rem", wordBreak: "break-all" }}>
                        {node.url}
                      </span>
                      <span className={`admin__badge ${node.ok ? "is-good" : "is-bad"}`}>
                        {node.ok ? "Online" : "Offline"}
                      </span>
                    </div>
                    <span style={{ fontSize: "0.74rem", color: "#a1a1aa" }}>
                      {node.latencyMs} ms{node.instanceId ? ` | ${node.instanceId}` : ""}
                      {typeof node.workers === "number" ? ` | ${node.workers}w` : ""}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </section>
      ) : null}

      {tab === "team" && team && perms.canManageAdmins ? (
        <section className="admin__section">
          <div className="admin__card">
            <div className="admin__card-head">
              <div>
                <h2>Invite a new admin</h2>
                <p>
                  Choose the role to assign first. They will receive an email with a secure link to
                  accept or reject admin access.
                </p>
              </div>
            </div>
            <div className="admin__role-grid" role="radiogroup" aria-label="Select admin role">
              {ROLE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={inviteRole === opt.id}
                  className={`admin__role-card${inviteRole === opt.id ? " is-on" : ""}`}
                  onClick={() => setInviteRole(opt.id)}
                >
                  <strong>{opt.label}</strong>
                  <span>{opt.desc}</span>
                </button>
              ))}
            </div>
            <form className="admin__form-row" onSubmit={handleInviteSubmit}>
              <input
                type="email"
                required
                className="admin__input"
                placeholder="colleague@example.com"
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
              />
              <button type="submit" className="admin__btn is-primary" disabled={inviting}>
                {inviting ? <Spokes className="size-4" /> : <UserPlus className="size-4" />}
                Send {ROLE_OPTIONS.find((r) => r.id === inviteRole)?.label} invite
              </button>
            </form>
            {lastInviteUrl ? (
              <div className="admin__notice" style={{ marginTop: "0.75rem", wordBreak: "break-all" }}>
                Email delivery did not complete. Share this secure link directly: {lastInviteUrl}
              </div>
            ) : null}
          </div>

          <div className="admin__card">
            <div className="admin__card-head">
              <div>
                <h2>Active admins</h2>
                <p>{team.admins.length} account(s) with Admin Console access.</p>
              </div>
            </div>
            <div className="admin__table-wrap">
              <table className="admin__table">
                <thead>
                  <tr>
                    <th>Admin</th>
                    <th>Email</th>
                    <th>Role</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {team.admins.map((m) => (
                    <tr key={m.id}>
                      <td>
                        <div className="admin__user-cell">
                          <AdminAvatar picture={m.picture} name={m.name} email={m.email} />
                          <span>{m.name}</span>
                        </div>
                      </td>
                      <td>{m.email}</td>
                      <td>
                        {m.isMainAdmin ? (
                          <span className="admin__badge is-main">Main Super Admin</span>
                        ) : (
                          <select
                            className="admin__select"
                            value={m.role}
                            aria-label={`Role for ${m.email}`}
                            onChange={(e) =>
                              void handleRoleChange(m.id, e.target.value as AdminRole, m.email)
                            }
                          >
                            <option value="superadmin">Super admin</option>
                            <option value="editor">Editor</option>
                            <option value="viewer">Viewer</option>
                          </select>
                        )}
                      </td>
                      <td>
                        {!m.isMainAdmin ? (
                          <button
                            type="button"
                            className="admin__btn is-danger is-sm"
                            onClick={() =>
                              setConfirmState({
                                title: "Remove admin access?",
                                body: `${m.email} will immediately lose access to the Admin Console.`,
                                confirmLabel: "Remove admin",
                                danger: true,
                                onConfirm: async () => {
                                  await api.removeAdmin(m.id);
                                  setNotice({ tone: "ok", text: `Removed admin access from ${m.email}.` });
                                  await loadTabData("team");
                                },
                              })
                            }
                          >
                            <Trash2 className="size-3.5" />
                            Remove admin
                          </button>
                        ) : (
                          <span style={{ color: "#71717a", fontSize: "0.78rem" }}>Protected</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="admin__card">
            <div className="admin__card-head">
              <div>
                <h2>Admin invitations</h2>
                <p>Pending, accepted, rejected, revoked, and expired invitations.</p>
              </div>
            </div>
            <div className="admin__table-wrap">
              <table className="admin__table">
                <thead>
                  <tr>
                    <th>Invited Email</th>
                    <th>Role</th>
                    <th>Status</th>
                    <th>Expires</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {team.invites.length === 0 ? (
                    <tr>
                      <td colSpan={5} style={{ color: "#71717a" }}>
                        No invitations sent yet.
                      </td>
                    </tr>
                  ) : (
                    team.invites.map((inv) => (
                      <tr key={inv.id}>
                        <td>{inv.email}</td>
                        <td>
                          <span className="admin__badge">
                            {inv.roleLabel || roleLabelFor(inv.role)}
                          </span>
                        </td>
                        <td>
                          <span
                            className={`admin__badge ${
                              inv.status === "accepted"
                                ? "is-good"
                                : inv.status === "pending"
                                  ? "is-warn"
                                  : "is-bad"
                            }`}
                          >
                            {inv.status}
                          </span>
                        </td>
                        <td>{formatDate(inv.expiresAt)}</td>
                        <td>
                          {inv.status === "pending" ? (
                            <button
                              type="button"
                              className="admin__btn is-danger is-sm"
                              onClick={() =>
                                setConfirmState({
                                  title: "Revoke invitation?",
                                  body: `The link sent to ${inv.email} will stop working immediately.`,
                                  confirmLabel: "Revoke",
                                  danger: true,
                                  onConfirm: async () => {
                                    await api.revokeAdminInvite(inv.id);
                                    setNotice({ tone: "ok", text: `Revoked invite for ${inv.email}.` });
                                    await loadTabData("team");
                                  },
                                })
                              }
                            >
                              Revoke
                            </button>
                          ) : (
                            <span style={{ color: "#71717a", fontSize: "0.78rem" }}>
                              {inv.respondedAt ? formatDate(inv.respondedAt) : "None"}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      ) : null}

      {tab === "users" && perms.tabs.includes("users") ? (
        <section className="admin__section">
          <div className="admin__card">
            <div className="admin__card-head">
              <div>
                <h2>
                  <Users className="size-4" style={{ display: "inline", marginRight: "0.4rem" }} />
                  Users & Sessions ({users.length})
                </h2>
                <p>
                  {perms.canManageUsers
                    ? "Search accounts, revoke active devices, reactivate accounts, or suspend access."
                    : "Read-only directory view for Editor accounts."}
                </p>
              </div>
            </div>
            <form
              className="admin__form-row"
              style={{ marginBottom: "1rem" }}
              onSubmit={(e) => {
                e.preventDefault();
                void loadTabData("users", userSearch);
              }}
            >
              <input
                type="text"
                className="admin__input"
                placeholder="Search by email, name, niche, or YouTube channel"
                value={userSearch}
                onChange={(e) => setUserSearch(e.target.value)}
              />
              <button type="submit" className="admin__btn is-primary">
                Search
              </button>
            </form>

            <div className="admin__table-wrap">
              <table className="admin__table">
                <thead>
                  <tr>
                    <th>Creator</th>
                    <th>YouTube</th>
                    <th>Projects / Posts</th>
                    <th>Sessions</th>
                    <th>Status</th>
                    {perms.canManageUsers ? <th>Actions</th> : null}
                  </tr>
                </thead>
                <tbody>
                  {users.map((u) => (
                    <tr key={u.id}>
                      <td>
                        <div className="admin__user-cell">
                          <AdminAvatar picture={u.picture} name={u.name} email={u.email} />
                          <div>
                            <div style={{ fontWeight: 600, color: "#ffffff" }}>{u.name}</div>
                            <div style={{ fontSize: "0.76rem", color: "#a1a1aa" }}>{u.email}</div>
                          </div>
                        </div>
                      </td>
                      <td>
                        {u.youtubeConnected ? (
                          <div>
                            <div style={{ fontSize: "0.82rem" }}>
                              {u.youtubeChannelTitle || "Connected"}
                            </div>
                            <div style={{ fontSize: "0.74rem", color: "#a1a1aa" }}>
                              {u.subscriberCount.toLocaleString()} subs
                            </div>
                          </div>
                        ) : (
                          <span style={{ color: "#71717a", fontSize: "0.78rem" }}>Not connected</span>
                        )}
                      </td>
                      <td>
                        {u.projectCount} / {u.postCount}
                      </td>
                      <td>{u.activeSessionCount}</td>
                      <td>
                        <div className="admin__actions">
                          {u.isAdmin ? (
                            <span className={`admin__badge ${u.isMainAdmin ? "is-main" : "is-good"}`}>
                              {roleLabelFor(u.role, u.isMainAdmin)}
                            </span>
                          ) : null}
                          {u.suspended ? (
                            <span className="admin__badge is-bad">Suspended</span>
                          ) : u.deactivatedAt ? (
                            <span className="admin__badge is-warn">Deactivated</span>
                          ) : (
                            <span className="admin__badge is-good">Active</span>
                          )}
                        </div>
                      </td>
                      {perms.canManageUsers ? (
                        <td>
                          <div className="admin__actions">
                            <button
                              type="button"
                              className="admin__btn is-sm"
                              onClick={() =>
                                setConfirmState({
                                  title: "Sign out all devices?",
                                  body: `All active sessions for ${u.email} will be revoked immediately.`,
                                  confirmLabel: "Revoke sessions",
                                  onConfirm: async () => {
                                    await api.adminRevokeUserSessions(u.id);
                                    setNotice({ tone: "ok", text: `Revoked all sessions for ${u.email}.` });
                                    await loadTabData("users", userSearch);
                                  },
                                })
                              }
                            >
                              Sign out all
                            </button>
                            {u.deactivatedAt ? (
                              <button
                                type="button"
                                className="admin__btn is-sm"
                                onClick={async () => {
                                  await api.adminReactivateUser(u.id);
                                  setNotice({ tone: "ok", text: `Reactivated ${u.email}.` });
                                  await loadTabData("users", userSearch);
                                }}
                              >
                                Reactivate
                              </button>
                            ) : null}
                            {!u.isMainAdmin ? (
                              <button
                                type="button"
                                className={`admin__btn is-sm${u.suspended ? "" : " is-danger"}`}
                                onClick={() =>
                                  setConfirmState({
                                    title: u.suspended ? "Unsuspend user?" : "Suspend user?",
                                    body: u.suspended
                                      ? `${u.email} will be able to sign in again.`
                                      : `${u.email} will be signed out and blocked from signing in.`,
                                    confirmLabel: u.suspended ? "Unsuspend" : "Suspend",
                                    danger: !u.suspended,
                                    onConfirm: async () => {
                                      await api.adminSuspendUser(u.id, !u.suspended);
                                      setNotice({
                                        tone: "ok",
                                        text: `${u.suspended ? "Unsuspended" : "Suspended"} ${u.email}.`,
                                      });
                                      await loadTabData("users", userSearch);
                                    },
                                  })
                                }
                              >
                                {u.suspended ? "Unsuspend" : "Suspend"}
                              </button>
                            ) : null}
                          </div>
                        </td>
                      ) : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      ) : null}

      {tab === "jobs" && jobsData ? (
        <section className="admin__section">
          <div className="admin__kpi-grid">
            <div className="admin__kpi">
              <div className="admin__kpi-label">Total Jobs</div>
              <div className="admin__kpi-value">{jobsData.summary.total}</div>
            </div>
            <div className="admin__kpi">
              <div className="admin__kpi-label">Running</div>
              <div className="admin__kpi-value">{jobsData.summary.running}</div>
            </div>
            <div className="admin__kpi">
              <div className="admin__kpi-label">Completed</div>
              <div className="admin__kpi-value">{jobsData.summary.completed}</div>
            </div>
            <div className="admin__kpi">
              <div className="admin__kpi-label">Failed</div>
              <div className="admin__kpi-value">{jobsData.summary.failed}</div>
            </div>
          </div>

          <div className="admin__card">
            <div className="admin__card-head">
              <div>
                <h2>
                  <Activity className="size-4" style={{ display: "inline", marginRight: "0.4rem" }} />
                  Pipeline jobs
                </h2>
                <p>Recent analysis, caption, publish, and cross-device progress jobs.</p>
              </div>
            </div>
            <div className="admin__table-wrap">
              <table className="admin__table">
                <thead>
                  <tr>
                    <th>Type</th>
                    <th>Target ID</th>
                    <th>Stage</th>
                    <th>Message</th>
                    <th>Updated</th>
                    {perms.canClearJobs ? <th>Actions</th> : null}
                  </tr>
                </thead>
                <tbody>
                  {jobsData.jobs.length === 0 ? (
                    <tr>
                      <td colSpan={perms.canClearJobs ? 6 : 5} style={{ color: "#71717a" }}>
                        No pipeline jobs recorded yet.
                      </td>
                    </tr>
                  ) : (
                    jobsData.jobs.map((job) => (
                      <tr key={`${job.kind}-${job.id}`}>
                        <td>
                          <span className="admin__badge">{job.kind}</span>
                        </td>
                        <td style={{ fontFamily: "var(--font-geist-mono)", fontSize: "0.78rem" }}>
                          {job.id}
                        </td>
                        <td>
                          <span
                            className={`admin__badge ${
                              job.stage === "error"
                                ? "is-bad"
                                : job.stage === "complete" || job.stage === "success"
                                  ? "is-good"
                                  : "is-warn"
                            }`}
                          >
                            {job.stage}
                          </span>
                        </td>
                        <td>{job.message || "No message"}</td>
                        <td>{formatDate(job.updatedAt)}</td>
                        {perms.canClearJobs ? (
                          <td>
                            {!job.done ? (
                              <button
                                type="button"
                                className="admin__btn is-danger is-sm"
                                onClick={async () => {
                                  await api.adminClearJob(job.kind, job.id);
                                  setNotice({ tone: "ok", text: `Cleared ${job.kind} job ${job.id}.` });
                                  await loadTabData("jobs");
                                }}
                              >
                                Clear
                              </button>
                            ) : (
                              <span style={{ color: "#71717a", fontSize: "0.78rem" }}>Done</span>
                            )}
                          </td>
                        ) : null}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      ) : null}

      {tab === "ai" && aiData ? (
        <section className="admin__section">
          <div className="admin__kpi-grid">
            <div className="admin__kpi">
              <div className="admin__kpi-label">Text Model</div>
              <div className="admin__kpi-value" style={{ fontSize: "1.1rem" }}>
                {aiData.models.text}
              </div>
              <div className="admin__kpi-sub">
                Gemini {aiData.models.geminiEnabled ? "enabled" : "disabled"}
              </div>
            </div>
            <div className="admin__kpi">
              <div className="admin__kpi-label">Video Model</div>
              <div className="admin__kpi-value" style={{ fontSize: "1.1rem" }}>
                {aiData.models.video}
              </div>
              <div className="admin__kpi-sub">
                Minds {aiData.models.mindsEnabled ? "enabled" : "disabled"}
              </div>
            </div>
            <div className="admin__kpi">
              <div className="admin__kpi-label">Verdicts (Hit / Mid / Flop)</div>
              <div className="admin__kpi-value" style={{ fontSize: "1.3rem" }}>
                {aiData.verdicts.hits} / {aiData.verdicts.mids} / {aiData.verdicts.flops}
              </div>
            </div>
            <div className="admin__kpi">
              <div className="admin__kpi-label">Learned Lessons</div>
              <div className="admin__kpi-value">{aiData.aiLessons.length}</div>
            </div>
          </div>

          <div className="admin__card">
            <div className="admin__card-head">
              <div>
                <h2>AI learned lessons</h2>
                <p>Notes automatically injected into future prompts from underperforming videos.</p>
              </div>
            </div>
            {aiData.aiLessons.length === 0 ? (
              <p style={{ color: "#71717a", fontSize: "0.86rem", margin: 0 }}>
                No learned lessons stored yet.
              </p>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: "0.6rem" }}>
                {aiData.aiLessons.map((lesson, idx) => (
                  <div key={`${idx}-${lesson.slice(0, 16)}`} className="admin__lesson-row">
                    <span>{lesson}</span>
                    {perms.canDeleteLessons ? (
                      <button
                        type="button"
                        className="admin__btn is-danger is-sm"
                        onClick={() =>
                          setConfirmState({
                            title: "Remove AI lesson?",
                            body: "This note will no longer be added to future AI prompts.",
                            confirmLabel: "Remove",
                            danger: true,
                            onConfirm: async () => {
                              await api.adminDeleteAiLesson(idx);
                              setNotice({ tone: "ok", text: "AI lesson removed." });
                              await loadTabData("ai");
                            },
                          })
                        }
                      >
                        Remove
                      </button>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="admin__card">
            <div className="admin__card-head">
              <div>
                <h2>Core Editorial DNA prompts</h2>
                <p>
                  {perms.canEditDna
                    ? "Edit any prompt below and click Save & sync with AI. Changes take effect immediately across Gemini and Minds."
                    : "Read-only view of the active system instructions synced with Gemini and Minds."}
                </p>
              </div>
              <div className="admin__actions">
                <span className={`admin__badge ${dnaMeta?.isCustom ? "is-warn" : "is-good"}`}>
                  {dnaMeta?.isCustom ? "Custom (synced)" : "Default"}
                </span>
                {!perms.canEditDna ? <span className="admin__badge">Read-only</span> : null}
              </div>
            </div>
            <div className="admin__actions" style={{ marginBottom: "0.9rem" }}>
              {Object.keys(aiData.editorialDna).map((key) => (
                <button
                  key={key}
                  type="button"
                  className={activeDnaKey === key ? "admin__btn is-primary is-sm" : "admin__btn is-sm"}
                  onClick={() => setActiveDnaKey(key)}
                >
                  {key}
                </button>
              ))}
            </div>

            {perms.canEditDna ? (
              <>
                <textarea
                  className="admin__dna-editor"
                  value={dnaDraft}
                  onChange={(e) => setDnaDraft(e.target.value)}
                  spellCheck={false}
                  aria-label={`Editorial DNA prompt for ${activeDnaKey}`}
                />
                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "0.75rem",
                    marginTop: "0.85rem",
                  }}
                >
                  <span style={{ fontSize: "0.78rem", color: "#a1a1aa" }}>
                    {dnaMeta?.isCustom && dnaMeta.updatedAt
                      ? `Last synced by ${dnaMeta.updatedBy || "admin"} on ${formatDate(dnaMeta.updatedAt)}`
                      : "Using built-in Editorial DNA v1.1 default."}
                  </span>
                  <div className="admin__actions">
                    {dnaMeta?.isCustom ? (
                      <button
                        type="button"
                        className="admin__btn is-sm"
                        disabled={dnaSaving}
                        onClick={() =>
                          setConfirmState({
                            title: `Reset '${activeDnaKey}' prompt?`,
                            body: "Restores the built-in Editorial DNA default and syncs it live with the AI.",
                            confirmLabel: "Reset to default",
                            onConfirm: handleResetDna,
                          })
                        }
                      >
                        <RotateCcw className="size-3.5" />
                        Reset to default
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="admin__btn is-primary is-sm"
                      disabled={dnaSaving || !dnaDirty}
                      onClick={() => void handleSaveDna()}
                    >
                      {dnaSaving ? <Spokes className="size-3.5" /> : <Save className="size-3.5" />}
                      Save & sync with AI
                    </button>
                  </div>
                </div>
              </>
            ) : (
              <pre className="admin__dna-pre">{aiData.editorialDna[activeDnaKey] || ""}</pre>
            )}
          </div>
        </section>
      ) : null}

      {tab === "storage" && storageData ? (
        <section className="admin__section">
          <div className="admin__kpi-grid">
            <div className="admin__kpi">
              <div className="admin__kpi-label">Database Storage</div>
              <div className="admin__kpi-value">{formatBytes(storageData.databaseBytes ?? 0)}</div>
              <div className="admin__kpi-sub">
                {storageData.dbCounts?.projects ?? 0} projects, {storageData.dbCounts?.videos ?? 0} videos
                {storageData.databaseDialect ? ` (${storageData.databaseDialect})` : ""}
              </div>
            </div>
            <div className="admin__kpi">
              <div className="admin__kpi-label">Source Uploads</div>
              <div className="admin__kpi-value">{formatBytes(storageData.sourceBytes)}</div>
              <div className="admin__kpi-sub">{storageData.sourceCount} files</div>
            </div>
            <div className="admin__kpi">
              <div className="admin__kpi-label">Analysis Proxies</div>
              <div className="admin__kpi-value">{formatBytes(storageData.proxyBytes)}</div>
              <div className="admin__kpi-sub">{storageData.proxyCount} cached proxies</div>
            </div>
            <div className="admin__kpi">
              <div className="admin__kpi-label">Rendered Clips</div>
              <div className="admin__kpi-value">{formatBytes(storageData.clipBytes)}</div>
              <div className="admin__kpi-sub">{storageData.clipCount} files</div>
            </div>
            <div className="admin__kpi">
              <div className="admin__kpi-label">Orphaned Media</div>
              <div className="admin__kpi-value">{formatBytes(storageData.orphanBytes)}</div>
              <div className="admin__kpi-sub">
                {storageData.orphanCount} unreferenced, {storageData.expiredAccounts} expired accounts
              </div>
            </div>
          </div>

          {storageData.ephemeralDisk && storageData.uploadBytes === 0 ? (
            <div className="admin__notice">
              Render container disk is ephemeral, so local upload and proxy folders reset to 0 B on
              each deploy or restart. Persistent creator data, sessions, projects, and YouTube
              connections are safely stored in PostgreSQL ({formatBytes(storageData.databaseBytes ?? 0)}).
            </div>
          ) : null}

          <div className="admin__card">
            <div className="admin__card-head">
              <div>
                <h2>
                  <HardDrive className="size-4" style={{ display: "inline", marginRight: "0.4rem" }} />
                  Storage overview & cleanup
                </h2>
                <p>
                  Database size: {formatBytes(storageData.databaseBytes ?? 0)} | Local disk data:{" "}
                  {formatBytes(storageData.dataBytes)}
                </p>
              </div>
            </div>
            {perms.canCleanupProxies || perms.canCleanupDestructive ? (
              <div className="admin__actions">
                {perms.canCleanupProxies ? (
                  <button
                    type="button"
                    className="admin__btn"
                    onClick={() =>
                      setConfirmState({
                        title: "Clear analysis proxies?",
                        body: `Deletes ${storageData.proxyCount} cached analysis proxy files (${formatBytes(storageData.proxyBytes)}). Originals stay safe.`,
                        confirmLabel: "Clear proxies",
                        onConfirm: async () => {
                          const res = await api.adminCleanupStorage("proxies");
                          setStorageData(res.storage);
                          setNotice({
                            tone: "ok",
                            text: `Removed ${res.removedFiles} proxy files (${formatBytes(res.freedBytes)} freed).`,
                          });
                        },
                      })
                    }
                  >
                    Clear analysis proxies
                  </button>
                ) : null}
                {perms.canCleanupDestructive ? (
                  <>
                    <button
                      type="button"
                      className="admin__btn is-danger"
                      onClick={() =>
                        setConfirmState({
                          title: "Purge orphaned media?",
                          body: `Permanently deletes ${storageData.orphanCount} unreferenced files (${formatBytes(storageData.orphanBytes)}).`,
                          confirmLabel: "Purge orphans",
                          danger: true,
                          onConfirm: async () => {
                            const res = await api.adminCleanupStorage("orphans");
                            setStorageData(res.storage);
                            setNotice({
                              tone: "ok",
                              text: `Removed ${res.removedFiles} orphaned files (${formatBytes(res.freedBytes)} freed).`,
                            });
                          },
                        })
                      }
                    >
                      Purge orphaned files
                    </button>
                    <button
                      type="button"
                      className="admin__btn is-danger"
                      onClick={() =>
                        setConfirmState({
                          title: "Purge expired deactivated accounts?",
                          body: `Permanently deletes ${storageData.expiredAccounts} accounts past their 7-day grace window.`,
                          confirmLabel: "Purge accounts",
                          danger: true,
                          onConfirm: async () => {
                            const res = await api.adminCleanupStorage("expired_accounts");
                            setStorageData(res.storage);
                            setNotice({
                              tone: "ok",
                              text: `Purged ${res.purgedAccounts} expired accounts.`,
                            });
                          },
                        })
                      }
                    >
                      Purge expired accounts
                    </button>
                  </>
                ) : null}
              </div>
            ) : (
              <p style={{ color: "#71717a", fontSize: "0.86rem", margin: 0 }}>
                Viewer accounts have read-only access to storage metrics.
              </p>
            )}
          </div>
        </section>
      ) : null}

      {tab === "audit" && auditData && perms.tabs.includes("audit") ? (
        <section className="admin__section">
          <div className="admin__kpi-grid">
            <div className="admin__kpi">
              <div className="admin__kpi-label">Review Emails Sent</div>
              <div className="admin__kpi-value">{auditData.delivery.reviewEmailsSent}</div>
            </div>
            {Object.entries(auditData.delivery.notificationsByKind).map(([kind, count]) => (
              <div key={kind} className="admin__kpi">
                <div className="admin__kpi-label">{kind}</div>
                <div className="admin__kpi-value">{count}</div>
              </div>
            ))}
          </div>

          <div className="admin__card">
            <div className="admin__card-head">
              <div>
                <h2>Admin audit log</h2>
                <p>Immutable record of admin verifications, invitations, role updates, DNA edits, and cleanups.</p>
              </div>
            </div>
            <div className="admin__table-wrap">
              <table className="admin__table">
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Actor</th>
                    <th>Action</th>
                    <th>Target</th>
                    <th>Detail</th>
                    <th>IP</th>
                  </tr>
                </thead>
                <tbody>
                  {auditData.logs.length === 0 ? (
                    <tr>
                      <td colSpan={6} style={{ color: "#71717a" }}>
                        No audit entries yet.
                      </td>
                    </tr>
                  ) : (
                    auditData.logs.map((row) => (
                      <tr key={row.id}>
                        <td>{formatDate(row.createdAt)}</td>
                        <td>{row.actorEmail}</td>
                        <td>
                          <span className="admin__badge">{row.action}</span>
                        </td>
                        <td style={{ fontFamily: "var(--font-geist-mono)", fontSize: "0.76rem" }}>
                          {row.targetType}:{row.targetId}
                        </td>
                        <td>{row.detail}</td>
                        <td>{row.ip}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      ) : null}

      {confirmState ? (
        <div className="admin__modal-backdrop" role="dialog" aria-modal="true">
          <div className="admin__modal">
            <h3>{confirmState.title}</h3>
            <p>{confirmState.body}</p>
            <div className="admin__modal-actions">
              <button
                type="button"
                className="admin__btn"
                disabled={confirmBusy}
                onClick={() => setConfirmState(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className={`admin__btn ${confirmState.danger ? "is-danger" : "is-primary"}`}
                disabled={confirmBusy}
                onClick={() => void runConfirm()}
              >
                {confirmBusy ? <Spokes className="size-3.5" /> : null}
                {confirmState.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </main>
  );
}
