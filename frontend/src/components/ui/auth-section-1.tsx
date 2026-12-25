"use client";

import { GrainGradient } from "@paper-design/shaders-react";
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  XCircle,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, type ChangeEvent, type FormEvent, type ReactNode } from "react";
import {
  exchangeGitHubCode,
  forgotPassword,
  resetPassword,
  signInWithCredentials,
  signUp,
  startGitHubAuth,
} from "@/api/client";
import { useAuth } from "@/context/AuthContext";
import { useGoogleSignIn } from "@/hooks/useGoogleSignIn";
import { signInWithPasskey, supportsPasskeys } from "@/lib/passkey";

const REMEMBERED_CREDENTIALS_KEY = "encore.rememberedCredentials";

type RememberedCredentials = {
  email: string;
  password: string;
};

export interface AuthSectionOneProps {
  mode?: "signin" | "signup";
}

function readRememberedCredentials(): RememberedCredentials | null {
  try {
    const stored = localStorage.getItem(REMEMBERED_CREDENTIALS_KEY);
    if (!stored) return null;
    const parsed = JSON.parse(stored) as Partial<RememberedCredentials>;
    if (typeof parsed.email !== "string" || typeof parsed.password !== "string") {
      localStorage.removeItem(REMEMBERED_CREDENTIALS_KEY);
      return null;
    }
    return { email: parsed.email, password: parsed.password };
  } catch {
    localStorage.removeItem(REMEMBERED_CREDENTIALS_KEY);
    return null;
  }
}

function rememberCredentials(credentials: RememberedCredentials) {
  localStorage.setItem(REMEMBERED_CREDENTIALS_KEY, JSON.stringify(credentials));
}

function forgetRememberedCredentials() {
  localStorage.removeItem(REMEMBERED_CREDENTIALS_KEY);
}

function nameFromEmail(email: string) {
  const local = email.split("@")[0] ?? "";
  return (
    local
      .split(/[._-]+/)
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(" ") || "Creator"
  );
}

function extractErrorMessage(err: unknown, fallback: string) {
  const msg = err instanceof Error ? err.message : fallback;
  const match = msg.match(/"detail":"([^"]+)"/);
  if (match?.[1]) return match[1];
  if (msg.includes("409")) {
    return "An account already exists with this email address. Please sign in instead.";
  }
  if (msg.includes("401")) {
    return "Invalid email or password.";
  }
  return msg;
}

function computeStrength(password: string) {
  const checks = {
    length: password.length >= 8,
    upper: /[A-Z]/.test(password),
    lower: /[a-z]/.test(password),
    number: /[0-9]/.test(password),
    symbol: /[!@#$%^&*()_+\-=\[\]{}|;:,.<>?/~`]/.test(password),
  };
  const passed = Object.values(checks).filter(Boolean).length;
  const label = !password
    ? ""
    : passed <= 2
      ? "Weak"
      : passed <= 3
        ? "Fair"
        : passed <= 4
          ? "Good"
          : "Strong";
  const color =
    passed <= 2
      ? "bg-red-500"
      : passed <= 3
        ? "bg-amber-500"
        : passed <= 4
          ? "bg-blue-500"
          : "bg-emerald-500";
  const valid =
    checks.length && checks.upper && checks.lower && checks.number && checks.symbol;
  return { checks, passed, label, color, valid };
}

export default function AuthSectionOne({ mode = "signin" }: AuthSectionOneProps) {
  const router = useRouter();
  const { signIn } = useAuth();
  const { signInWithGoogle } = useGoogleSignIn();

  const [mounted, setMounted] = useState(false);
  const [passkeySupported, setPasskeySupported] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [authStep, setAuthStep] = useState<"normal" | "forgot_email" | "forgot_code">("normal");

  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [rememberMe, setRememberMe] = useState(false);

  const [forgotData, setForgotData] = useState({
    email: "",
    confirmEmail: "",
    code: "",
    newPassword: "",
    confirmNewPassword: "",
  });

  useEffect(() => {
    setMounted(true);
    setPasskeySupported(supportsPasskeys());

    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("reason") === "inactive") {
      setError("Your session expired after a period of inactivity. Please sign in again.");
    }
    if (params.get("github_error")) {
      setError("GitHub sign-in could not be completed. Please try again.");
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
          setError(extractErrorMessage(err, "GitHub sign-in failed."));
        })
        .finally(() => {
          setLoading(false);
        });
    }
  }, [router, signIn]);

  useEffect(() => {
    if (mode !== "signin") return;
    const remembered = readRememberedCredentials();
    if (!remembered) return;
    setEmail(remembered.email);
    setPassword(remembered.password);
    setRememberMe(true);
  }, [mode]);

  const strength = useMemo(() => computeStrength(password), [password]);
  const newPassStrength = useMemo(
    () => computeStrength(forgotData.newPassword),
    [forgotData.newPassword],
  );

  const handleGitHubSignIn = async () => {
    setError(null);
    setLoading(true);
    try {
      const { authUrl } = await startGitHubAuth();
      window.location.href = authUrl;
    } catch (err: unknown) {
      setError(extractErrorMessage(err, "GitHub sign-in is not configured yet."));
      setLoading(false);
    }
  };

  const handlePasskeySignIn = async () => {
    setError(null);
    setLoading(true);
    try {
      const session = await signInWithPasskey(email);
      signIn(session, true);
      router.push(session.user.onboarded ? "/home" : "/onboarding");
    } catch (err: unknown) {
      setError(extractErrorMessage(err, "Passkey sign-in failed."));
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMessage(null);

    const normalizedEmail = email.trim().toLowerCase();
    if (!normalizedEmail) {
      setError("Please enter your email address.");
      return;
    }

    if (mode === "signup" && !strength.valid) {
      setError(
        "Please meet all password strength requirements including at least one special symbol.",
      );
      return;
    }

    setLoading(true);
    try {
      if (mode === "signup") {
        const fullName = `${firstName.trim()} ${lastName.trim()}`.trim() || nameFromEmail(normalizedEmail);
        const session = await signUp({
          email: normalizedEmail,
          password,
          name: fullName,
        });
        signIn(session, true);
        router.push("/onboarding");
      } else {
        const session = await signInWithCredentials({
          email: normalizedEmail,
          password,
        });
        if (rememberMe) {
          rememberCredentials({ email: normalizedEmail, password });
        } else {
          forgetRememberedCredentials();
        }
        signIn(session, rememberMe);
        router.push(session.user.onboarded ? "/home" : "/onboarding");
      }
    } catch (err: unknown) {
      setError(extractErrorMessage(err, "Authentication failed."));
    } finally {
      setLoading(false);
    }
  };

  const handleForgotEmailSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMessage(null);

    const targetEmail = forgotData.email.trim().toLowerCase();
    const confirmEmail = forgotData.confirmEmail.trim().toLowerCase();
    if (!targetEmail || !confirmEmail) {
      setError("Please fill in both email fields.");
      return;
    }
    if (targetEmail !== confirmEmail) {
      setError(
        "The email addresses you entered do not match. Please verify and confirm your email address.",
      );
      return;
    }

    setLoading(true);
    try {
      const res = await forgotPassword({ email: targetEmail, confirmEmail });
      setSuccessMessage(
        res.message || `A 6-digit verification code has been sent to ${targetEmail}.`,
      );
      setAuthStep("forgot_code");
    } catch (err: unknown) {
      setError(extractErrorMessage(err, "Failed to send verification code."));
    } finally {
      setLoading(false);
    }
  };

  const handleResetPasswordSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMessage(null);

    const targetEmail = forgotData.email.trim().toLowerCase();
    const code = forgotData.code.trim();
    if (!code || code.length !== 6 || !/^\d+$/.test(code)) {
      setError("Please enter the valid 6-digit verification code sent to your email.");
      return;
    }
    if (!newPassStrength.valid) {
      setError(
        "Please meet all password strength requirements including at least one special symbol.",
      );
      return;
    }
    if (forgotData.newPassword !== forgotData.confirmNewPassword) {
      setError("New passwords do not match. Please verify and try again.");
      return;
    }

    setLoading(true);
    try {
      const res = await resetPassword({
        email: targetEmail,
        code,
        newPassword: forgotData.newPassword,
      });
      setSuccessMessage(
        res.message || "Password reset successful! Please sign in with your new password.",
      );
      setEmail(forgotData.email.trim());
      setPassword("");
      setAuthStep("normal");
    } catch (err: unknown) {
      setError(extractErrorMessage(err, "Failed to reset password."));
    } finally {
      setLoading(false);
    }
  };

  const heading =
    authStep === "forgot_email"
      ? "Reset password"
      : authStep === "forgot_code"
        ? "Enter reset code"
        : mode === "signup"
          ? "Create an account"
          : "Welcome back";

  const subheading =
    authStep === "forgot_email"
      ? "Confirm your email to receive a 6-digit code"
      : authStep === "forgot_code"
        ? "Verify your code and choose a new password"
        : mode === "signup"
          ? "Cut long takes into Shorts that land"
          : "Sign in to your Encore studio";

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
              <p>
                {mode === "signup" ? "Already on Encore? " : "Don't have an account? "}
                <Link
                  href={mode === "signup" ? "/signin" : "/signup"}
                  className="font-medium text-white underline underline-offset-4 hover:text-white/85"
                >
                  {mode === "signup" ? "Sign in" : "Sign up"}
                </Link>
              </p>
            </div>

            <div>
              <h1 className="text-3xl font-medium tracking-[-0.04em] sm:text-4xl lg:text-[42px] lg:leading-[1.05] xl:text-[50px]">
                {heading}
              </h1>
              <p className="mt-3 text-base leading-snug text-white/55 sm:text-lg lg:text-xl">
                {subheading}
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

            {successMessage ? (
              <div
                role="status"
                className="mt-6 flex items-start gap-2.5 rounded-[10px] border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-200"
              >
                <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-400" aria-hidden="true" />
                <span>{successMessage}</span>
              </div>
            ) : null}

            {authStep === "normal" ? (
              <>
                <div className="mt-8 grid gap-3 sm:grid-cols-2">
                  <SocialButton
                    icon={<GoogleIcon />}
                    label={mode === "signup" ? "Sign up with Google" : "Sign in with Google"}
                    onClick={signInWithGoogle}
                    disabled={loading}
                  />
                  <SocialButton
                    icon={<GitHubIcon />}
                    label={mode === "signup" ? "Sign up with GitHub" : "Sign in with GitHub"}
                    onClick={handleGitHubSignIn}
                    disabled={loading}
                  />
                </div>

                {mode === "signin" && passkeySupported ? (
                  <button
                    type="button"
                    disabled={loading}
                    onClick={handlePasskeySignIn}
                    className="mt-3 flex h-11 w-full items-center justify-center gap-2 rounded-[10px] border border-white/20 bg-white/5 px-4 text-sm font-medium text-white transition-colors hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <KeyRound className="size-4 shrink-0" aria-hidden="true" />
                    <span>Sign in with Passkey</span>
                  </button>
                ) : null}

                <div className="my-7 text-center text-base font-medium text-white/50">or</div>

                <form className="space-y-4" onSubmit={handleSubmit}>
                  {mode === "signup" ? (
                    <div className="grid gap-4 sm:grid-cols-2">
                      <FieldBox
                        label="First Name"
                        value={firstName}
                        onChange={(e) => {
                          setError(null);
                          setFirstName(e.target.value);
                        }}
                        placeholder="Jane"
                        autoComplete="given-name"
                      />
                      <FieldBox
                        label="Last Name"
                        value={lastName}
                        onChange={(e) => {
                          setError(null);
                          setLastName(e.target.value);
                        }}
                        placeholder="Doe"
                        autoComplete="family-name"
                      />
                    </div>
                  ) : null}

                  <FieldBox
                    label="Email"
                    type="email"
                    value={email}
                    onChange={(e) => {
                      setError(null);
                      setEmail(e.target.value);
                    }}
                    placeholder="you@example.com"
                    autoComplete="email"
                    required
                  />

                  <FieldBox
                    label="Password"
                    type={showPassword ? "text" : "password"}
                    value={password}
                    onChange={(e) => {
                      setError(null);
                      setPassword(e.target.value);
                    }}
                    placeholder="••••••••"
                    autoComplete={mode === "signup" ? "new-password" : "current-password"}
                    required
                    trailing={
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        aria-label={showPassword ? "Hide password" : "Show password"}
                        className="text-white/50 transition-colors hover:text-white"
                      >
                        {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                      </button>
                    }
                  />

                  {mode === "signup" && password ? (
                    <PasswordStrengthMeter strength={strength} />
                  ) : null}

                  {mode === "signin" ? (
                    <div className="flex items-center justify-between gap-4 pt-1 text-sm text-white/55">
                      <CheckboxLine
                        checked={rememberMe}
                        onChange={(e) => setRememberMe(e.target.checked)}
                      >
                        Remember me
                      </CheckboxLine>
                      <button
                        type="button"
                        onClick={() => {
                          setError(null);
                          setSuccessMessage(null);
                          setForgotData((prev) => ({
                            ...prev,
                            email: email.trim(),
                            confirmEmail: email.trim(),
                          }));
                          setAuthStep("forgot_email");
                        }}
                        className="text-white/70 underline underline-offset-4 transition-colors hover:text-white"
                      >
                        Forgot password?
                      </button>
                    </div>
                  ) : null}

                  <button
                    type="submit"
                    disabled={loading}
                    className="mt-6 flex h-12 w-full cursor-pointer items-center justify-center rounded-[10px] border border-white/40 bg-white text-lg font-medium text-black transition-colors hover:bg-white/85 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {loading
                      ? "Please wait…"
                      : mode === "signup"
                        ? "Create account"
                        : "Sign in"}
                  </button>
                </form>
              </>
            ) : authStep === "forgot_email" ? (
              <form className="mt-8 space-y-4" onSubmit={handleForgotEmailSubmit}>
                <FieldBox
                  label="Email"
                  type="email"
                  value={forgotData.email}
                  onChange={(e) => {
                    setError(null);
                    setForgotData((prev) => ({ ...prev, email: e.target.value }));
                  }}
                  placeholder="you@example.com"
                  required
                />
                <FieldBox
                  label="Confirm"
                  type="email"
                  value={forgotData.confirmEmail}
                  onChange={(e) => {
                    setError(null);
                    setForgotData((prev) => ({ ...prev, confirmEmail: e.target.value }));
                  }}
                  placeholder="Repeat email"
                  required
                />
                <button
                  type="submit"
                  disabled={loading}
                  className="mt-4 flex h-12 w-full cursor-pointer items-center justify-center rounded-[10px] border border-white/40 bg-white text-lg font-medium text-black transition-colors hover:bg-white/85 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {loading ? "Sending code…" : "Send verification code"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setSuccessMessage(null);
                    setAuthStep("normal");
                  }}
                  className="w-full py-2 text-sm text-white/60 transition-colors hover:text-white"
                >
                  Back to sign in
                </button>
              </form>
            ) : (
              <form className="mt-8 space-y-4" onSubmit={handleResetPasswordSubmit}>
                <FieldBox
                  label="6-digit code"
                  type="text"
                  value={forgotData.code}
                  onChange={(e) => {
                    setError(null);
                    setForgotData((prev) => ({ ...prev, code: e.target.value }));
                  }}
                  placeholder="123456"
                  required
                />
                <FieldBox
                  label="New password"
                  type={showNewPassword ? "text" : "password"}
                  value={forgotData.newPassword}
                  onChange={(e) => {
                    setError(null);
                    setForgotData((prev) => ({ ...prev, newPassword: e.target.value }));
                  }}
                  placeholder="••••••••"
                  required
                  trailing={
                    <button
                      type="button"
                      onClick={() => setShowNewPassword((prev) => !prev)}
                      aria-label={showNewPassword ? "Hide password" : "Show password"}
                      className="text-white/50 transition-colors hover:text-white"
                    >
                      {showNewPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                    </button>
                  }
                />
                {forgotData.newPassword ? (
                  <PasswordStrengthMeter strength={newPassStrength} />
                ) : null}
                <FieldBox
                  label="Confirm"
                  type={showNewPassword ? "text" : "password"}
                  value={forgotData.confirmNewPassword}
                  onChange={(e) => {
                    setError(null);
                    setForgotData((prev) => ({ ...prev, confirmNewPassword: e.target.value }));
                  }}
                  placeholder="Repeat password"
                  required
                />
                <button
                  type="submit"
                  disabled={loading}
                  className="mt-4 flex h-12 w-full cursor-pointer items-center justify-center rounded-[10px] border border-white/40 bg-white text-lg font-medium text-black transition-colors hover:bg-white/85 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {loading ? "Resetting…" : "Reset password"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setSuccessMessage(null);
                    setAuthStep("normal");
                  }}
                  className="w-full py-2 text-sm text-white/60 transition-colors hover:text-white"
                >
                  Back to sign in
                </button>
              </form>
            )}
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

            <Link
              href="/"
              className="mb-0 inline-flex h-12 w-fit max-w-full items-center gap-3 rounded-[10px] border border-white/25 px-5 text-base font-medium text-white/85 backdrop-blur-sm transition-colors hover:border-white/45 hover:text-white xl:mb-16 xl:px-6 xl:text-lg"
            >
              <span className="size-2.5 shrink-0 rounded-full bg-white" aria-hidden="true" />
              <span className="truncate whitespace-nowrap">Every long take hides a hit</span>
            </Link>
          </div>
        </div>
      </div>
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
  value,
  onChange,
  type = "text",
  placeholder,
  autoComplete,
  required,
  trailing,
}: {
  label: string;
  value: string;
  onChange: (event: ChangeEvent<HTMLInputElement>) => void;
  type?: string;
  placeholder?: string;
  autoComplete?: string;
  required?: boolean;
  trailing?: ReactNode;
}) {
  return (
    <label className="flex h-14 items-center justify-between gap-3 rounded-[10px] border border-white/15 bg-white/5 px-5 text-base leading-none transition-colors focus-within:border-white/40">
      <input
        type={type}
        value={value}
        onChange={onChange}
        placeholder={placeholder}
        autoComplete={autoComplete}
        required={required}
        aria-label={label}
        className="min-w-0 flex-1 bg-transparent text-white outline-none placeholder:text-white/30"
      />
      {trailing ? <span className="shrink-0">{trailing}</span> : null}
      <span className="shrink-0 text-sm text-white/60">{label}</span>
    </label>
  );
}

function CheckboxLine({
  checked,
  onChange,
  children,
}: {
  checked: boolean;
  onChange: (event: ChangeEvent<HTMLInputElement>) => void;
  children: ReactNode;
}) {
  return (
    <label className="flex cursor-pointer items-center gap-2.5">
      <span className="relative size-3.5 shrink-0">
        <input
          type="checkbox"
          checked={checked}
          onChange={onChange}
          className="peer size-full appearance-none rounded-[2px] border border-white/30 bg-white/5 checked:border-white checked:bg-white"
        />
        <svg
          viewBox="0 0 12 12"
          className="pointer-events-none absolute inset-0 hidden size-full p-0.5 text-black peer-checked:block"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M3 6.2 5 8.1 9 3.9"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </span>
      <span>{children}</span>
    </label>
  );
}

function PasswordStrengthMeter({
  strength,
}: {
  strength: ReturnType<typeof computeStrength>;
}) {
  const items = [
    { ok: strength.checks.length, text: "8+ chars" },
    { ok: strength.checks.upper, text: "Uppercase" },
    { ok: strength.checks.lower, text: "Lowercase" },
    { ok: strength.checks.number, text: "Number" },
    { ok: strength.checks.symbol, text: "Symbol" },
  ];

  return (
    <div className="space-y-2 rounded-[10px] border border-white/10 bg-white/[0.03] p-3 text-xs">
      <div className="flex items-center justify-between">
        <span className="text-white/55">Password strength</span>
        <span className="font-medium text-white">{strength.label}</span>
      </div>
      <div className="grid grid-cols-5 gap-1">
        {[1, 2, 3, 4, 5].map((n) => (
          <span
            key={n}
            className={`h-1 rounded-full ${
              n <= strength.passed ? strength.color : "bg-white/10"
            }`}
          />
        ))}
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-white/55">
        {items.map((item) => (
          <span key={item.text} className="inline-flex items-center gap-1">
            {item.ok ? (
              <CheckCircle2 className="size-3 text-emerald-400" aria-hidden="true" />
            ) : (
              <XCircle className="size-3 text-white/30" aria-hidden="true" />
            )}
            <span className={item.ok ? "text-white/85" : ""}>{item.text}</span>
          </span>
        ))}
      </div>
    </div>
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
