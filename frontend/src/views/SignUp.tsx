"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import AuthSectionOne from "@/components/ui/auth-section-1";
import { useAuth } from "@/context/AuthContext";

function readSafeNext(): string | null {
  if (typeof window === "undefined") return null;
  const raw = new URLSearchParams(window.location.search).get("next");
  if (!raw || !raw.startsWith("/") || raw.startsWith("//")) return null;
  return raw;
}

export default function SignUp() {
  const router = useRouter();
  const { user, ready } = useAuth();

  useEffect(() => {
    if (ready && user) {
      const next = readSafeNext();
      router.replace(next || (user.onboarded ? "/home" : "/onboarding"));
    }
  }, [ready, user, router]);

  return <AuthSectionOne mode="signup" />;
}
