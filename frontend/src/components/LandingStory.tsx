"use client";

import { Separator } from "@/components/ui/separator";
import FlowArt, { FlowSection } from "@/components/ui/story-scroll";
import RallyWordmarkFooter from "@/components/ui/rally-wordmark-footer";

/**
 * Encore landing narrative: 4 pinned, rotate-in monochrome panels tailored
 * to Encore's YouTube Shorts workflow, followed by the minimal interactive
 * RallyWordmarkFooter.
 */
export default function LandingStory() {
  return (
    <div className="relative w-full bg-[#050304] text-white">
      <FlowArt aria-label="How Encore works" className="landing-story">
        {/* 01: The long take */}
        <FlowSection
          id="the-long-take"
          aria-label="The long take"
          style={{ backgroundColor: "#111114", color: "#ffffff" }}
        >
          <p className="text-xs font-semibold uppercase tracking-[0.25em] opacity-75 sm:text-sm">
            01 · The long take
          </p>

          <div>
            <Separator className="mb-[3vw] bg-white/25" />
            <h2 className="text-[clamp(3rem,11vw,12rem)] font-bold uppercase leading-[0.82] tracking-tight">
              Buried
              <br />
              in the
              <br />
              footage
            </h2>
          </div>

          <p className="ml-auto max-w-md text-right text-base leading-relaxed opacity-85 sm:text-lg">
            You shot for an hour. The Short that lands is twelve seconds, and
            finding it is the whole job.
          </p>
        </FlowSection>

        {/* 02: The cut room */}
        <FlowSection
          id="the-cut-room"
          aria-label="The cut room"
          style={{ backgroundColor: "#050304", color: "#ffffff" }}
        >
          <p className="text-xs font-semibold uppercase tracking-[0.25em] opacity-70 sm:text-sm">
            02 · The cut room
          </p>

          <div>
            <Separator className="mb-[3vw] bg-white/20" />
            <h2 className="text-[clamp(3rem,11vw,12rem)] font-bold uppercase leading-[0.82] tracking-tight">
              Cut
              <br />
              to
              <br />
              the hit
            </h2>
          </div>

          <div className="grid grid-cols-1 gap-8 sm:grid-cols-3">
            <div>
              <h3 className="text-sm font-semibold uppercase tracking-[0.15em]">
                Moments
              </h3>
              <p className="mt-3 max-w-[29ch] text-base leading-relaxed opacity-70">
                Encore watches your full take and surfaces the hooks worth
                cutting.
              </p>
            </div>
            <div>
              <h3 className="text-sm font-semibold uppercase tracking-[0.15em]">
                Captions
              </h3>
              <p className="mt-3 max-w-[29ch] text-base leading-relaxed opacity-70">
                Word-synced captions, titles, and tags are built for every clip.
              </p>
            </div>
            <div>
              <h3 className="text-sm font-semibold uppercase tracking-[0.15em]">
                YouTube
              </h3>
              <p className="mt-3 max-w-[29ch] text-base leading-relaxed opacity-70">
                Publish Shorts directly to YouTube and track views in real time.
              </p>
            </div>
          </div>
        </FlowSection>

        {/* 03: How it works (crisp light contrast panel) */}
        <FlowSection
          id="how-it-works"
          aria-label="How it works"
          style={{ backgroundColor: "#f4f4f5", color: "#09090b" }}
        >
          <p className="text-xs font-semibold uppercase tracking-[0.25em] opacity-60 sm:text-sm">
            03 · How it works
          </p>

          <div>
            <Separator className="mb-[3vw] bg-black/20" />
            <h2 className="text-[clamp(3rem,11vw,12rem)] font-bold uppercase leading-[0.82] tracking-tight">
              Upload
              <br />
              review
              <br />
              post
            </h2>
          </div>

          <div className="grid grid-cols-1 gap-8 sm:grid-cols-3">
            <div>
              <h3 className="text-sm font-semibold uppercase tracking-[0.15em] text-zinc-950">
                01 · Upload
              </h3>
              <p className="mt-3 max-w-[29ch] text-base leading-relaxed opacity-70">
                Drop a raw stream, podcast, or vlog straight into the Cut Room.
              </p>
            </div>
            <div>
              <h3 className="text-sm font-semibold uppercase tracking-[0.15em] text-zinc-950">
                02 · Review
              </h3>
              <p className="mt-3 max-w-[29ch] text-base leading-relaxed opacity-70">
                Keep the strongest moments, trim beats, and style your captions.
              </p>
            </div>
            <div>
              <h3 className="text-sm font-semibold uppercase tracking-[0.15em] text-zinc-950">
                03 · Publish
              </h3>
              <p className="mt-3 max-w-[29ch] text-base leading-relaxed opacity-70">
                Post to YouTube Shorts and get graded after your review window.
              </p>
            </div>
          </div>
        </FlowSection>

        {/* 04: Taste memory */}
        <FlowSection
          id="taste-memory"
          aria-label="Taste memory"
          style={{ backgroundColor: "#141418", color: "#ffffff" }}
        >
          <p className="text-xs font-semibold uppercase tracking-[0.25em] opacity-70 sm:text-sm">
            04 · Taste memory
          </p>

          <div>
            <Separator className="mb-[3vw] bg-white/20" />
            <h2 className="text-[clamp(3rem,11vw,12rem)] font-bold uppercase leading-[0.82] tracking-tight">
              It
              <br />
              learns
              <br />
              you
            </h2>
          </div>

          <div className="grid grid-cols-1 gap-8 sm:grid-cols-3">
            <div>
              <h3 className="text-sm font-semibold uppercase tracking-[0.15em]">
                Hit or flop
              </h3>
              <p className="mt-3 max-w-[29ch] text-base leading-relaxed opacity-70">
                Grades every Short against your channel median after 24h to 72h.
              </p>
            </div>
            <div>
              <h3 className="text-sm font-semibold uppercase tracking-[0.15em]">
                Flop diagnosis
              </h3>
              <p className="mt-3 max-w-[29ch] text-base leading-relaxed opacity-70">
                Explains why a clip missed and gives you a sharper re-cut.
              </p>
            </div>
            <div>
              <h3 className="text-sm font-semibold uppercase tracking-[0.15em]">
                Playbook
              </h3>
              <p className="mt-3 max-w-[29ch] text-base leading-relaxed opacity-70">
                Remembers your niche, rules, and hooks so every edit improves.
              </p>
            </div>
          </div>
        </FlowSection>
      </FlowArt>

      <div className="relative z-10 bg-[#050304]">
        <Separator className="mx-auto max-w-7xl bg-white/10" />

        <RallyWordmarkFooter
          word="encore"
          headline="Every long take hides a hit."
          subline="Upload, cut, caption, and learn what lands."
          email="hello@encore.studio"
          contactLines={[]}
          links={[]}
          legalLinks={[
            { label: "Privacy Policy", href: "/privacy" },
            { label: "Terms of Service", href: "/terms" },
          ]}
          socials={[]}
          showSubscribe={false}
          copyright={["© 2026 Encore"]}
          ballColor="#e2321b"
          autoPlay
          height="92svh"
          style={{ backgroundColor: "#050304", color: "#ffffff" }}
        />
      </div>
    </div>
  );
}
