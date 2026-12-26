"use client";

import { GrainGradient } from "@paper-design/shaders-react";
import { AlertCircle, ArrowLeft, CheckCircle2, KeyRound, Loader2, Mail, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type ChangeEvent, type FormEvent, type ReactNode } from "react";
import {
  exchangeGitHubCode,
  requestEmailCode,
  startGitHubAuth,
  verifyEmailCode,
} from "@/api/client";
import { useAuth } from "@/context/AuthContext";
import { useGoogleSignIn } from "@/hooks/useGoogleSignIn";
import {
  formatAuthError,
  formatHttpStatusError,
  USER_CANCELED_MESSAGE,
} from "@/lib/authErrors";
import { signInWithPasskey, supportsPasskeys } from "@/lib/passkey";

export interface AuthSectionOneProps {
  mode?: "signin" | "signup";
}

export default function AuthSectionOne({ mode = "signin" }: AuthSectionOneProps) {
  const router = useRouter();
  const { signIn } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const { signInWithGoogle } = useGoogleSignIn({
    onError: (err) => setError(formatAuthError(err)),
  });

  const [mounted, setMounted] = useState(false);
  const [passkeySupported, setPasskeySupported] = useState(false);
  const [loading, setLoading] = useState(false);
  const [email, setEmail] = useState("");

  const [otpModalOpen, setOtpModalOpen] = useState(false);
  const [otpCode, setOtpCode] = useState("");
  const [otpError, setOtpError] = useState<string | null>(null);
  const [verifyingOtp, setVerifyingOtp] = useState(false);
  const [resendingOtp, setResendingOtp] = useState(false);
  const [resentNotice, setResentNotice] = useState<string | null>(null);

  useEffect(() => {
    setMounted(true);
    setPasskeySupported(supportsPasskeys());

    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("reason") === "inactive") {
      setError(formatHttpStatusError(401));
    }
    const ghError = params.get("github_error");
    if (ghError) {
      if (ghError === "cancelled" || ghError === "access_denied") {
        setError(USER_CANCELED_MESSAGE);
      } else if (ghError === "expired") {
        setError(formatHttpStatusError(401));
      } else if (ghError === "token_failed" || ghError === "oauth_error") {
        setError(formatHttpStatusError(502));
      } else if (ghError === "no_email") {
        setError(formatHttpStatusError(422));
      } else if (ghError === "network") {
        setError(formatHttpStatusError(503));
      } else {
        setError(formatHttpStatusError(500));
      }
    }

    const ghCode = params.get("github_code");
    if (ghCode) {
      setLoading(true);
      exchangeGitHubCode(ghCode)
        .then((session) => {
          signIn(session, true);
          router.replace(session.user.onboarded ? "/home" : "/onboarding");
        })
        .catch((err: unknown) => {
          setError(formatAuthError(err));
        })
        .finally(() => {
          setLoading(false);
        });
    }
  }, [router, signIn]);

  useEffect(() => {
    if (!otpModalOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOtpModalOpen(false);
        setOtpError(null);
        setResentNotice(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [otpModalOpen]);

  const handleGoogleSignIn = () => {
    setError(null);
    signInWithGoogle();
  };

  const handleGitHubSignIn = async () => {
    setError(null);
    setLoading(true);
    try {
      const { authUrl } = await startGitHubAuth(mode);
      window.location.href = authUrl;
    } catch (err: unknown) {
      setError(formatAuthError(err));
      setLoading(false);
    }
  };

  const handlePasskeySignIn = async () => {
    setError(null);
    setLoading(true);
    try {
      const session = await signInWithPasskey(email);
      signIn(session, true);
      router.replace(session.user.onboarded ? "/home" : "/onboarding");
    } catch (err: unknown) {
      setError(formatAuthError(err));
    } finally {
      setLoading(false);
    }
  };

  const handleRequestOtp = async (e?: FormEvent, isResend = false) => {
    if (e) e.preventDefault();
    setError(null);
    setOtpError(null);
    setResentNotice(null);

    const normalizedEmail = email.trim().toLowerCase();
    if (!normalizedEmail || !normalizedEmail.includes("@")) {
      setError(formatHttpStatusError(400));
      return;
    }

    if (isResend) {
      setResendingOtp(true);
    } else {
      setLoading(true);
    }

    try {
      await requestEmailCode(normalizedEmail);
      setOtpCode("");
      setOtpModalOpen(true);
      if (isResend) {
        setResentNotice("A fresh verification code has been sent.");
      }
    } catch (err: unknown) {
      const message = formatAuthError(err);
      if (isResend) {
        setOtpError(message);
      } else {
        setError(message);
      }
    } finally {
      setLoading(false);
      setResendingOtp(false);
    }
  };

  const handleVerifyOtp = async (e: FormEvent) => {
    e.preventDefault();
    setOtpError(null);
    setResentNotice(null);

    const normalizedEmail = email.trim().toLowerCase();
    const trimmedCode = otpCode.trim();
    if (!/^\d{6}$/.test(trimmedCode)) {
      setOtpError(formatHttpStatusError(400));
      return;
    }

    setVerifyingOtp(true);
    try {
      const session = await verifyEmailCode(normalizedEmail, trimmedCode);
      signIn(session, true);
      router.replace(session.user.onboarded ? "/home" : "/onboarding");
    } catch (err: unknown) {
      setOtpError(formatAuthError(err));
    } finally {
      setVerifyingOtp(false);
    }
  };

  const closeOtpModal = () => {
    setOtpModalOpen(false);
    setOtpError(null);
    setResentNotice(null);
  };

  const heading = mode === "signup" ? "Create an account" : "Welcome back";

  return (
    <section className="min-h-screen bg-[#050505] p-3 text-white antialiased [font-synthesis:none]">
      <div className="grid min-h-[calc(100vh-1.5rem)] gap-6 lg:grid-cols-[0.94fr_1.06fr]">
        <div className="flex min-h-[700px] items-start rounded-md border border-white/10 bg-[#0a0a0a] px-6 py-8 sm:px-10 lg:min-h-0 lg:px-14 lg:py-10 xl:px-20">
          <div className="mx-auto flex w-full max-w-[590px] flex-col">
            <div className="mb-10 flex items-center justify-between gap-4 text-sm text-white/60">
              <Link
                href="/"
                className="inline-flex items-center gap-2 transition-colors hover:text-white"
              >
                <ArrowLeft className="size-4" aria-hidden="true" />
                <span>Back</span>
              </Link>
            </div>

            <div>
              <h1 className="text-3xl font-medium tracking-[-0.04em] sm:text-4xl lg:text-[42px] lg:leading-[1.05] xl:text-[50px]">
                {heading}
              </h1>
              <p className="mt-3 text-base leading-snug text-white/55 sm:text-lg lg:text-xl">
                Cut long takes into Shorts that land
              </p>
            </div>

            {error ? (
              <div
                role="alert"
                className="mt-6 flex items-start gap-2.5 rounded-[10px] border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-200"
              >
                <AlertCircle className="mt-0.5 size-4 shrink-0 text-red-400" aria-hidden="true" />
                <span>{error}</span>
              </div>
            ) : null}

            <div className="mt-8 grid gap-3 sm:grid-cols-2">
              <SocialButton
                icon={<GoogleIcon />}
                label="Continue with Google"
                onClick={handleGoogleSignIn}
                disabled={loading}
              />
              <SocialButton
                icon={<GitHubIcon />}
                label="Continue with GitHub"
                onClick={handleGitHubSignIn}
                disabled={loading}
              />
            </div>

            {mode === "signin" && passkeySupported ? (
              <button
                type="button"
                disabled={loading}
                onClick={handlePasskeySignIn}
                className="mt-3 flex h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-[10px] border border-white/20 bg-white/5 px-4 text-sm font-medium text-white transition-colors hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <KeyRound className="size-4 shrink-0" aria-hidden="true" />
                <span>Sign in with Passkey</span>
              </button>
            ) : null}

            <div className="my-7 text-center text-base font-medium text-white/50">or</div>

            <form className="space-y-3" onSubmit={(e) => void handleRequestOtp(e, false)}>
              <FieldBox
                label="Email"
                hideLabel
                type="email"
                value={email}
                onChange={(e) => {
                  setError(null);
                  setEmail(e.target.value);
                }}
                placeholder="Enter your email"
                autoComplete="email"
                required
              />

              <button
                type="submit"
                disabled={loading}
                className="mt-4 flex h-12 w-full cursor-pointer items-center justify-center rounded-[10px] border border-white/40 bg-white text-lg font-medium text-black transition-colors hover:bg-white/85 disabled:cursor-not-allowed disabled:opacity-70"
              >
                {loading ? (
                  <>
                    <Loader2 className="size-5 animate-spin" aria-hidden="true" />
                    <span className="sr-only">Loading</span>
                  </>
                ) : (
                  "Continue with email"
                )}
              </button>

            </form>

            <p className="mt-7 text-center text-sm text-white/60">
              {mode === "signup" ? "Existing user? " : "New to Encore? "}
              <Link
                href={mode === "signup" ? "/signin" : "/signup"}
                className="font-medium text-white underline underline-offset-4 transition-colors hover:text-white/80"
              >
                {mode === "signup" ? "Sign in" : "Sign up"}
              </Link>
            </p>
          </div>
        </div>

        <div className="relative flex min-h-[520px] overflow-hidden rounded-md bg-black p-8 text-white sm:p-12 lg:min-h-0">
          {mounted ? (
            <GrainGradient
              speed={1}
              scale={1}
              rotation={0}
              offsetX={0}
              offsetY={0}
              softness={0.5}
              intensity={0.5}
              noise={0.25}
              shape="corners"
              frame={2854.5}
              colors={["#FFFFFF", "#FC7819", "#FC7819", "#FFFFFF"]}
              colorBack="#00000000"
              className="absolute inset-0 bg-black"
            />
          ) : null}

          <div className="relative z-10 flex h-full w-full flex-col justify-between">
            <h2 className="max-w-[620px] pt-0 text-5xl font-medium tracking-[-0.05em] text-white sm:text-6xl lg:pt-16 lg:text-[64px] lg:leading-[0.98] xl:text-[70px]">
              Shoot long,
              <br />
              Ship hits
            </h2>
          </div>
        </div>
      </div>

      {otpModalOpen ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          onClick={closeOtpModal}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="check-email-title"
            className="w-full max-w-md rounded-2xl border border-white/15 bg-[#0e0f12] p-6 text-white shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4">
              <span className="inline-flex size-11 shrink-0 items-center justify-center rounded-xl border border-white/15 bg-white/10 text-white">
                <Mail className="size-5" aria-hidden="true" />
              </span>
              <button
                type="button"
                onClick={closeOtpModal}
                aria-label="Close"
                className="inline-flex size-8 cursor-pointer items-center justify-center rounded-lg text-white/50 transition-colors hover:bg-white/10 hover:text-white"
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            </div>

            <h2 id="check-email-title" className="mt-4 text-xl font-semibold tracking-[-0.02em]">
              Check your email
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-white/65">
              We sent a 6-digit verification code to{" "}
              <span className="font-medium text-white">{email.trim().toLowerCase()}</span>. Enter
              it below to continue — it expires in 15 minutes.
            </p>

            <form className="mt-5 space-y-4" onSubmit={handleVerifyOtp}>
              <FieldBox
                label="OTP code"
                type="text"
                inputMode="numeric"
                maxLength={6}
                autoComplete="one-time-code"
                autoFocus
                value={otpCode}
                onChange={(e) => {
                  setOtpError(null);
                  setOtpCode(e.target.value.replace(/\D/g, "").slice(0, 6));
                }}
                placeholder="123456"
                required
              />

              {otpError ? (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-200"
                >
                  <AlertCircle className="mt-0.5 size-4 shrink-0 text-red-400" aria-hidden="true" />
                  <span>{otpError}</span>
                </div>
              ) : null}

              {resentNotice ? (
                <div
                  role="status"
                  className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200"
                >
                  <CheckCircle2 className="size-4 shrink-0 text-emerald-400" aria-hidden="true" />
                  <span>{resentNotice}</span>
                </div>
              ) : null}

              <div className="space-y-1.5 text-xs leading-relaxed text-white/60">
                <p>
                  Not seeing the email in your inbox?{" "}
                  <button
                    type="button"
                    disabled={resendingOtp || verifyingOtp}
                    onClick={() => void handleRequestOtp(undefined, true)}
                    className="cursor-pointer font-medium text-[#FC7819] underline underline-offset-2 transition-opacity hover:opacity-80 disabled:opacity-50"
                  >
                    {resendingOtp ? "Sending…" : "Try sending again."}
                  </button>
                </p>
                <p>
                  Wrong email?{" "}
                  <button
                    type="button"
                    disabled={verifyingOtp}
                    onClick={closeOtpModal}
                    className="cursor-pointer font-medium text-[#FC7819] underline underline-offset-2 transition-opacity hover:opacity-80 disabled:opacity-50"
                  >
                    Change email address
                  </button>
                </p>
              </div>

              <button
                type="submit"
                disabled={verifyingOtp}
                className="flex h-11 w-full cursor-pointer items-center justify-center rounded-[10px] border border-white/40 bg-white text-base font-medium text-black transition-colors hover:bg-white/85 disabled:cursor-not-allowed disabled:opacity-70"
              >
                {verifyingOtp ? (
                  <>
                    <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                    <span className="sr-only">Verifying</span>
                  </>
                ) : (
                  "Verify"
                )}
              </button>
            </form>
          </div>
        </div>
      ) : null}
    </section>
  );
}

function SocialButton({
  icon,
  label,
  onClick,
  disabled,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="flex h-11 cursor-pointer items-center justify-center gap-2 rounded-[10px] border border-white/20 bg-white/5 px-3 text-sm leading-none text-white transition-colors hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-50"
    >
      <span className="shrink-0">{icon}</span>
      <span className="whitespace-nowrap">{label}</span>
    </button>
  );
}

function FieldBox({
  label,
  hideLabel = false,
  value,
  onChange,
  type = "text",
  placeholder,
  autoComplete,
  inputMode,
  maxLength,
  autoFocus,
  required,
}: {
  label: string;
  hideLabel?: boolean;
  value: string;
  onChange: (event: ChangeEvent<HTMLInputElement>) => void;
  type?: string;
  placeholder?: string;
  autoComplete?: string;
  inputMode?: "text" | "numeric" | "email";
  maxLength?: number;
  autoFocus?: boolean;
  required?: boolean;
}) {
  return (
    <label className="flex h-14 items-center justify-between gap-3 rounded-[10px] border border-white/15 bg-white/5 px-5 text-base leading-none transition-colors focus-within:border-white/40">
      <input
        type={type}
        value={value}
        onChange={onChange}
        placeholder={placeholder}
        autoComplete={autoComplete}
        inputMode={inputMode}
        maxLength={maxLength}
        autoFocus={autoFocus}
        required={required}
        aria-label={label}
        className="min-w-0 flex-1 bg-transparent text-white outline-none placeholder:text-white/30"
      />
      {!hideLabel ? <span className="shrink-0 text-sm text-white/60">{label}</span> : null}
    </label>
  );
}

function GoogleIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09Z"
        fill="#4285F4"
      />
      <path
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23Z"
        fill="#34A853"
      />
      <path
        d="M5.84 14.1c-.22-.66-.35-1.36-.35-2.1s.13-1.44.35-2.1V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l3.66-2.84Z"
        fill="#FBBC05"
      />
      <path
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84C6.71 7.3 9.14 5.38 12 5.38Z"
        fill="#EB4335"
      />
    </svg>
  );
}

function GitHubIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 0c-6.626 0-12 5.373-12 12 0 5.302 3.438 9.8 8.207 11.387.599.111.793-.261.793-.577v-2.234c-3.338.726-4.033-1.416-4.033-1.416-.546-1.387-1.333-1.756-1.333-1.756-1.089-.745.083-.729.083-.729 1.205.084 1.839 1.237 1.839 1.237 1.07 1.834 2.807 1.304 3.492.997.107-.775.418-1.305.762-1.604-2.665-.305-5.467-1.334-5.467-5.931 0-1.311.469-2.381 1.236-3.221-.124-.303-.535-1.524.117-3.176 0 0 1.008-.322 3.301 1.23.957-.266 1.983-.399 3.003-.404 1.02.005 2.047.138 3.006.404 2.291-1.552 3.297-1.23 3.297-1.23.653 1.653.242 2.874.118 3.176.77.84 1.235 1.911 1.235 3.221 0 4.609-2.807 5.624-5.479 5.921.43.372.823 1.102.823 2.222v3.293c0 .319.192.694.801.576 4.765-1.589 8.199-6.086 8.199-11.386 0-6.627-5.373-12-12-12Z" />
    </svg>
  );
}
