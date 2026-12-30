"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import LandingHero from "@/components/LandingHero";
import LandingStory from "@/components/LandingStory";
import { EncoreMark, EncoreWordmark } from "@/components/EncoreLogo";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/context/AuthContext";

export default function Landing() {
  const router = useRouter();
  const { user, ready } = useAuth();

  useEffect(() => {
    if (ready && user) {
      router.replace("/home");
    }
  }, [ready, user, router]);

  return (
    <div className="landing landing--agent bg-black text-foreground">
      <header className="sticky top-0 z-40 border-b border-white/10 bg-black/75 backdrop-blur-xl">
        <div className="landing-sticky-bar">
          <Link href="/" className="nav__mark text-white" aria-label="Encore">
            <EncoreMark size={22} />
            <EncoreWordmark height={17} />
          </Link>

          <Button variant="outline" size="sm" asChild>
            <Link href="/signin">Sign in</Link>
          </Button>
        </div>
      </header>

      <LandingHero />
      <LandingStory />
    </div>
  );
}
