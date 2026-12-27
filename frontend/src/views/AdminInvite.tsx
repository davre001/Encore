"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { CheckCircle2, Shield, ShieldAlert, XCircle } from "lucide-react";
import * as api from "@/api/client";
import { Spokes } from "@/components/ui/spokes";
import { useAuth } from "@/context/AuthContext";
import type { AdminInviteInfo } from "@/types";

function describeRole(role?: string): string {
  if (role === "superadmin") {
    return "Full access to manage admins, users, AI DNA prompts, storage, and audit logs.";
  }
  if (role === "viewer") {
    return "Read-only access to platform analytics, pipeline jobs, AI DNA, and storage metrics.";
  }
  return "Can view users, clear stuck jobs, edit and sync AI DNA prompts, remove lessons, and clear analysis proxies.";
}

export default function AdminInviteView() {
  const searchParams = useSearchParams();
  const token = (searchParams.get("token") || "").trim();
  const { user, ready, refreshUser } = useAuth();

  const [info, setInfo] = useState<AdminInviteInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<"accept" | "reject" | null>(null);
  const [result, setResult] = useState<{ tone: "ok" | "err"; title: string; body: string } | null>(null);

  useEffect(() => {
    let active = true;
    if (!token) {
      setInfo({
        valid: false,
        status: "invalid",
        email: "",
        invitedByEmail: "",
        expiresAt: 0,
        createdAt: 0,
      });
      setLoading(false);
      return;
    }
    api
      .inspectAdminInvite(token)
      .then((data) => {
        if (active) setInfo(data);
      })
      .catch(() => {
        if (active) {
          setInfo({
            valid: false,
            status: "invalid",
            email: "",
            invitedByEmail: "",
            expiresAt: 0,
            createdAt: 0,
          });
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [token]);

  const handleRespond = async (decision: "accept" | "reject") => {
    setBusy(decision);
    setResult(null);
    try {
      const res = await api.respondAdminInvite(token, decision);
      if (decision === "accept") {
        refreshUser();
        setResult({
          tone: "ok",
          title: "Admin access accepted",
          body: res.message,
        });
      } else {
        setResult({
          tone: "ok",
          title: "Invitation rejected",
          body: res.message,
        });
      }
      setInfo((prev) =>
        prev ? { ...prev, valid: false, status: decision === "accept" ? "accepted" : "rejected" } : prev,
      );
    } catch (err) {
      setResult({
        tone: "err",
        title: "Could not complete request",
        body: err instanceof Error ? err.message : "Something went wrong.",
      });
    } finally {
      setBusy(null);
    }
  };

  const signInHref = `/signin?next=${encodeURIComponent(`/admin/invite?token=${token}`)}`;
  const emailMatches =
    Boolean(user && info?.email) &&
    user!.email.trim().toLowerCase() === info!.email.trim().toLowerCase();

  const roleName =
    info?.roleLabel ||
    (info?.role === "superadmin" ? "Super admin" : info?.role === "viewer" ? "Viewer" : "Editor");

  return (
    <main className="admin__gate">
      <div className="admin__gate-card">
        {loading ? (
          <>
            <div style={{ display: "flex", justifyContent: "center" }}>
              <Spokes className="size-7 text-white" />
            </div>
            <p>Validating invitation link...</p>
          </>
        ) : result ? (
          <>
            <div style={{ display: "flex", justifyContent: "center" }}>
              {result.tone === "ok" ? (
                <CheckCircle2 className="size-8 text-teal-400" />
              ) : (
                <ShieldAlert className="size-8 text-red-400" />
              )}
            </div>
            <h1>{result.title}</h1>
            <p>{result.body}</p>
            <div style={{ display: "flex", justifyContent: "center", gap: "0.6rem", marginTop: "0.3rem" }}>
              {result.tone === "ok" && info?.status === "accepted" ? (
                <Link href="/admin" className="admin__btn is-primary">
                  Open Admin Console
                </Link>
              ) : null}
              <Link href="/home" className="admin__btn">
                Go to Home
              </Link>
            </div>
          </>
        ) : !info || !info.valid ? (
          <>
            <div style={{ display: "flex", justifyContent: "center" }}>
              <XCircle className="size-8 text-red-400" />
            </div>
            <h1>Invitation unavailable</h1>
            <p>
              {info?.status === "accepted"
                ? "This admin invitation has already been accepted."
                : info?.status === "rejected"
                  ? "This admin invitation was already rejected."
                  : info?.status === "revoked"
                    ? "This admin invitation has been revoked."
                    : info?.status === "expired"
                      ? "This admin invitation link has expired."
                      : "This admin invitation link is invalid."}
            </p>
            <div style={{ display: "flex", justifyContent: "center", marginTop: "0.25rem" }}>
              <Link href="/home" className="admin__btn is-primary">
                Return to Encore
              </Link>
            </div>
          </>
        ) : (
          <>
            <div style={{ display: "flex", justifyContent: "center" }}>
              <Shield className="size-8 text-white" />
            </div>
            <h1>Admin access invitation</h1>
            <p>
              <strong style={{ color: "#ffffff" }}>{info.invitedByEmail}</strong> invited{" "}
              <strong style={{ color: "#ffffff" }}>{info.email}</strong> to join Encore Admin as{" "}
              <strong style={{ color: "#ffffff" }}>{roleName}</strong>.
            </p>
            <div className="admin__notice" style={{ textAlign: "left" }}>
              <strong>Role permissions ({roleName}):</strong> {describeRole(info.role)}
            </div>
            {ready && !user ? (
              <div className="admin__notice">
                Sign in with <strong>{info.email}</strong> to accept this invitation, or reject it below.
              </div>
            ) : ready && user && !emailMatches ? (
              <div className="admin__notice is-error">
                You are signed in as <strong>{user.email}</strong>. Sign in as{" "}
                <strong>{info.email}</strong> to accept.
              </div>
            ) : null}
            <div style={{ display: "flex", flexDirection: "column", gap: "0.6rem", marginTop: "0.3rem" }}>
              {ready && emailMatches ? (
                <button
                  type="button"
                  className="admin__btn is-primary"
                  disabled={busy !== null}
                  onClick={() => void handleRespond("accept")}
                >
                  {busy === "accept" ? <Spokes className="size-4" /> : null}
                  Accept as {roleName}
                </button>
              ) : (
                <Link href={signInHref} className="admin__btn is-primary">
                  Sign in as {info.email}
                </Link>
              )}
              <button
                type="button"
                className="admin__btn is-danger"
                disabled={busy !== null}
                onClick={() => void handleRespond("reject")}
              >
                {busy === "reject" ? <Spokes className="size-4" /> : null}
                Reject invitation
              </button>
            </div>
          </>
        )}
      </div>
    </main>
  );
}
