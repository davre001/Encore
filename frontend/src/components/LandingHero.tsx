"use client";

import { motion } from "motion/react";
import { MoveHorizontal, Play } from "lucide-react";
import EdgeBlurMarqueeHero, {
  type EdgeBlurMarqueeImage,
} from "@/components/ui/edge-blur-marquee-hero";
import { Badge, BadgeDot } from "@/components/ui/badge-2";
import { Button } from "@/components/ui/button";
import StartProjectButton from "@/components/ui/start-project-button";
import { useReducedMotionSafe } from "@/components/motion/useReducedMotionSafe";
import { cn } from "@/lib/utils";
import { EASE } from "@/lib/motion";

const ENCORE_MARQUEE_ROWS: EdgeBlurMarqueeImage[][] = [
  // Row 1 (LTR): Podcasts & Filming
  [
    {
      src: "https://assets.mixkit.co/videos/2948/2948-thumb-720-0.jpg",
      alt: "Podcast studio recording",
    },
    {
      src: "https://assets.mixkit.co/videos/2963/2963-thumb-720-0.jpg",
      alt: "Creator speaking into a broadcast mic",
    },
    {
      src: "https://assets.mixkit.co/videos/1512/1512-thumb-720-0.jpg",
      alt: "Professional video camera recording a talk",
    },
    {
      src: "https://assets.mixkit.co/videos/2952/2952-thumb-720-0.jpg",
      alt: "Broadcasters recording in studio",
    },
    {
      src: "https://assets.mixkit.co/videos/44062/44062-thumb-720-0.jpg",
      alt: "Behind the scenes commercial shoot",
    },
  ],
  // Row 2 (RTL): Video Editing & Timelines
  [
    {
      src: "https://assets.mixkit.co/videos/50610/50610-thumb-720-0.jpg",
      alt: "Video editing timeline on screen",
    },
    {
      src: "https://assets.mixkit.co/videos/5381/5381-thumb-720-0.jpg",
      alt: "Timelapse of creator editing video",
    },
    {
      src: "https://assets.mixkit.co/videos/50605/50605-thumb-720-0.jpg",
      alt: "Close-up of video editing software",
    },
    {
      src: "https://assets.mixkit.co/videos/21546/21546-thumb-720-0.jpg",
      alt: "Video editor working on large monitor",
    },
    {
      src: "https://assets.mixkit.co/videos/44074/44074-thumb-720-0.jpg",
      alt: "Close-up of creator cutting footage",
    },
  ],
  // Row 3 (LTR): Studio Gear & Cameras
  [
    {
      src: "https://assets.mixkit.co/videos/44049/44049-thumb-720-0.jpg",
      alt: "Condenser microphone studio close-up",
    },
    {
      src: "https://assets.mixkit.co/videos/2378/2378-thumb-720-0.jpg",
      alt: "DSLR camera lens pulling focus",
    },
    {
      src: "https://assets.mixkit.co/videos/32389/32389-thumb-720-0.jpg",
      alt: "Studio audio sound level LED indicators",
    },
    {
      src: "https://assets.mixkit.co/videos/2374/2374-thumb-720-0.jpg",
      alt: "DSLR camera shutter opening",
    },
    {
      src: "https://assets.mixkit.co/videos/44071/44071-thumb-720-0.jpg",
      alt: "Creator editing clips at workstation",
    },
  ],
];

const HEADLINE_WORDS = [
  { text: "Turn", highlight: false },
  { text: "long", highlight: false },
  { text: "takes", highlight: false },
  { text: "into", highlight: false },
  { text: "Shorts", highlight: true },
  { text: "that", highlight: true },
  { text: "land.", highlight: true },
];

export default function LandingHero() {
  const reduced = useReducedMotionSafe();

  function scrollToWorkflow() {
    const el = document.getElementById("workflow");
    if (!el) return;
    el.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
  }

  return (
    <section className="relative h-[calc(100svh-4rem)] min-h-[640px] w-full bg-[#050304]">
      <EdgeBlurMarqueeHero
        rowImages={ENCORE_MARQUEE_ROWS}
        rows={3}
        directions={["ltr", "rtl", "ltr"]}
        speed={34}
        draggable
        dragMode="row"
        hoverPause={false}
        cardWidth={340}
        cardHeight={220}
        phoneCardWidth={170}
        phoneCardHeight={120}
        cardGap={24}
        rowGap={24}
        radius={20}
        sharp={50}
        curve={90}
        depth={70}
        blur={18}
        stretch={135}
        smear={55}
        rainbow={70}
        wobble={18}
        sideFade={6}
        edgeFade={14}
        backdrop
        backdropShape="oval"
        backdropWidth={58}
        backdropHeight={68}
        backdropSoftness={26}
        backdropOpacity={88}
        backdropBlur={14}
        background="#050304"
        backdropColor="#050304"
        contentWidth={680}
        headline="Turn long takes into Shorts that land."
      >
        <div className="flex flex-col items-center gap-6 px-2 text-center">
          <motion.div
            initial={reduced ? false : { opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5, ease: EASE }}
          >
            <Badge
              variant="outline"
              size="lg"
              shape="circle"
              className="border-amber-500/35 bg-black/70 px-3.5 text-amber-200 backdrop-blur-md"
            >
              <BadgeDot className="animate-pulse bg-amber-400 opacity-100" />
              AI video editor for YouTube Shorts
            </Badge>
          </motion.div>

          <h1 className="landing-hero__title mx-auto text-center">
            {HEADLINE_WORDS.map((word, idx) => (
              <motion.span
                key={`${word.text}-${idx}`}
                initial={reduced ? false : { opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{
                  duration: 0.55,
                  delay: reduced ? 0 : 0.08 + idx * 0.06,
                  ease: EASE,
                }}
                className={cn(
                  "mr-[0.22em] inline-block last:mr-0",
                  word.highlight &&
                    "bg-gradient-to-r from-amber-300 via-amber-100 to-white bg-clip-text text-transparent",
                )}
              >
                {word.text}
              </motion.span>
            ))}
          </h1>

          <motion.p
            initial={reduced ? false : { opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{
              duration: 0.55,
              delay: reduced ? 0 : 0.45,
              ease: EASE,
            }}
            className="landing-hero__lede mx-auto max-w-xl"
          >
            Drop a raw podcast, stream, or vlog. Encore detects the standout
            moments, builds word-synced captions, posts to YouTube, and learns
            which hooks win.
          </motion.p>

          <motion.div
            initial={reduced ? false : { opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{
              duration: 0.55,
              delay: reduced ? 0 : 0.56,
              ease: EASE,
            }}
            className="flex flex-wrap items-center justify-center gap-3 pt-1"
          >
            <StartProjectButton
              href="/signup"
              label="Start new project"
              size="lg"
            />
            <Button variant="outline" size="lg" onClick={scrollToWorkflow}>
              <Play data-icon="inline-start" />
              See how it works
            </Button>
          </motion.div>

          <motion.div
            initial={reduced ? false : { opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{
              duration: 0.55,
              delay: reduced ? 0 : 0.68,
              ease: EASE,
            }}
            className="inline-flex items-center gap-2 text-xs font-medium text-zinc-400"
          >
            <MoveHorizontal className="size-3.5" aria-hidden="true" />
            <span>Drag any row to scrub</span>
          </motion.div>
        </div>
      </EdgeBlurMarqueeHero>
    </section>
  );
}
