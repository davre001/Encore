"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, type MouseEvent } from "react";
import LandingHero from "@/components/LandingHero";
import LandingStory from "@/components/LandingStory";
import { Button } from "@/components/ui/button";
import StartProjectButton from "@/components/ui/start-project-button";
import { useAuth } from "@/context/AuthContext";

const NAV_ITEMS = [
  { href: "#workflow", label: "Workflow" },
  { href: "#creators", label: "Creators" },
  { href: "#taste-memory", label: "Taste memory" },
];

export default function Landing() {
  const router = useRouter();
  const { user, ready } = useAuth();

  useEffect(() => {
    if (ready && user) {
      router.replace("/home");
    }
  }, [ready, user, router]);

  function handleAnchorClick(event: MouseEvent<HTMLAnchorElement>, href: string) {
    const id = href.replace(/^#/, "");
    const el = document.getElementById(id);
    if (!el) return;
    event.preventDefault();
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
  }

  return (
    <div className="landing landing--agent bg-black text-foreground">
      <header className="sticky top-0 z-40 border-b border-white/10 bg-black/75 backdrop-blur-xl">
        <div className="landing-sticky-bar">
          <Link href="/" className="nav__mark text-white">
            <span className="nav__glyph" aria-hidden="true" />
            Encore
          </Link>

          <nav className="landing-nav hidden md:flex" aria-label="Landing navigation">
            {NAV_ITEMS.map((item) => (
              <a
                key={item.href}
                href={item.href}
                onClick={(e) => handleAnchorClick(e, item.href)}
              >
                {item.label}
              </a>
            ))}
          </nav>

          <div className="flex items-center gap-2.5">
            <Button variant="ghost" size="sm" asChild>
              <Link href="/signin">Sign in</Link>
            </Button>
            <StartProjectButton href="/signup" label="Start free" size="sm" />
          </div>
        </div>
      </header>

      <LandingHero />
      <LandingStory />
    </div>
  );
}
