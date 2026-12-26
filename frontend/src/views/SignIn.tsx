"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import AuthSectionOne from "@/components/ui/auth-section-1";
import { useAuth } from "@/context/AuthContext";

export default function SignIn() {
  const router = useRouter();
  const { user, ready } = useAuth();

  useEffect(() => {
    if (ready && user) {
      router.replace(user.onboarded ? "/home" : "/onboarding");
    }
  }, [ready, user, router]);

  return <AuthSectionOne mode="signin" />;
}
