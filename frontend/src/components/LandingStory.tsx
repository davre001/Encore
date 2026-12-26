"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { AnimatePresence, motion } from "motion/react";
import {
  Activity,
  Camera,
  Captions,
  Check,
  Film,
  Mic,
  Scissors,
  Sparkles,
  TrendingUp,
  Upload,
  X,
} from "lucide-react";
import { Badge, BadgeDot } from "@/components/ui/badge-2";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import StartProjectButton from "@/components/ui/start-project-button";
import { useReducedMotionSafe } from "@/components/motion/useReducedMotionSafe";
import { cn } from "@/lib/utils";
import { EASE } from "@/lib/motion";

const WORKFLOW_IDS = ["upload", "detect", "caption", "publish"] as const;
type WorkflowId = (typeof WORKFLOW_IDS)[number];

const DETECT_MOMENTS = [
  { id: "m1", time: "04:12", title: "Cold open confession", score: 96 },
  { id: "m2", time: "18:45", title: "Biggest production mistake", score: 91 },
  { id: "m3", time: "31:08", title: "Audience question payoff", score: 87 },
];

type CaptionStyleId = "bold" | "minimal" | "amber";

const CAPTION_STYLES: { id: CaptionStyleId; label: string; sample: string[] }[] = [
  { id: "bold", label: "Bold Pop", sample: ["ONE", "TIGHT", "CUT", "LANDS."] },
  { id: "minimal", label: "Minimal", sample: ["One", "tight", "cut", "lands."] },
  { id: "amber", label: "Amber Focus", sample: ["One", "tight", "cut", "lands."] },
];

const CREATOR_CARDS = [
  {
    id: "podcasts",
    badge: "Audio-first",
    title: "Podcasts & Interviews",
    description:
      "Turn an hour-long studio conversation into punchy vertical clips right at the best quote or punchline.",
    stat: "Average 8 Shorts per episode",
    video: "https://assets.mixkit.co/videos/2963/2963-720.mp4",
    poster: "https://assets.mixkit.co/videos/2963/2963-thumb-720-0.jpg",
    Icon: Mic,
    graphic: "vu" as const,
  },
  {
    id: "studio",
    badge: "Frame-aware",
    title: "Studio & Camera Takes",
    description:
      "Clean reframing keeps the speaker centered when converting horizontal DSLR footage into 9:16 Shorts.",
    stat: "Auto 16:9 to 9:16 framing",
    video: "https://assets.mixkit.co/videos/44049/44049-720.mp4",
    poster: "https://assets.mixkit.co/videos/44049/44049-thumb-720-0.jpg",
    Icon: Camera,
    graphic: "focus" as const,
  },
  {
    id: "channels",
    badge: "High velocity",
    title: "High-Output Channels",
    description:
      "Queue moments, refine captions, and publish consistently without losing your editing voice.",
    stat: "Under 5 minutes to publish",
    video: "https://assets.mixkit.co/videos/5381/5381-720.mp4",
    poster: "https://assets.mixkit.co/videos/5381/5381-thumb-720-0.jpg",
    Icon: Film,
    graphic: "beat" as const,
  },
];

const SIMULATOR_OUTCOMES = [
  {
    id: "hit",
    tabLabel: "Confession hook · Hit",
    verdict: "Hit",
    badgeClass: "border-emerald-500/40 bg-emerald-500/15 text-emerald-300",
    score: 92,
    multiple: "4.2x median",
    views: "18,400 views",
    window: "Reviewed at 24h",
    path: "M 0 18 C 30 22, 60 28, 100 32 C 145 36, 185 38, 220 42 C 250 45, 280 48, 300 50",
    stroke: "#34d399",
    diagnosis: [
      "Direct confession opened at 0.3s before any greeting.",
      "Word-synced caption highlight held 74% past the 5s mark.",
      "Payoff resolved cleanly before the loop reset.",
    ],
    rule: "Prioritize direct story hooks under 4 seconds with no intro greeting.",
  },
  {
    id: "flop",
    tabLabel: "Slow cold open · Flop",
    verdict: "Flop",
    badgeClass: "border-rose-500/40 bg-rose-500/15 text-rose-300",
    score: 28,
    multiple: "0.3x median",
    views: "1,120 views",
    window: "Reviewed at 48h",
    path: "M 0 14 C 28 52, 60 76, 100 84 C 145 90, 190 92, 240 94 C 270 95, 290 96, 300 96",
    stroke: "#fb7185",
    diagnosis: [
      "Opening 4 seconds contained ambient silence and setup.",
      "Viewers swiped away before the main thesis arrived.",
      "Caption line exceeded two rows on mobile framing.",
    ],
    rule: "Skip setup lines and start directly on the highest-tension beat.",
  },
  {
    id: "mid",
    tabLabel: "Quick tutorial · Mid",
    verdict: "Mid",
    badgeClass: "border-amber-500/40 bg-amber-500/15 text-amber-300",
    score: 58,
    multiple: "1.1x median",
    views: "4,680 views",
    window: "Reviewed at 72h",
    path: "M 0 18 C 35 34, 70 46, 110 54 C 155 60, 200 66, 250 72 C 275 75, 290 78, 300 80",
    stroke: "#fbbf24",
    diagnosis: [
      "Clear value promise kept steady mid-clip retention.",
      "Pacing slowed slightly during the final tool walkthrough.",
      "Strong saves and comments signaled evergreen interest.",
    ],
    rule: "Trim tutorial transitions tighter to push completion past 65%.",
  },
] as const;

export default function LandingStory() {
  const reduced = useReducedMotionSafe();
  const [workflowTab, setWorkflowTab] = useState<WorkflowId>("upload");
  const [autoAdvance, setAutoAdvance] = useState(true);
  const [keptMoments, setKeptMoments] = useState<Record<string, boolean>>({
    m1: true,
    m2: true,
    m3: false,
  });
  const [captionStyle, setCaptionStyle] = useState<CaptionStyleId>("amber");
  const [simTab, setSimTab] = useState<string>("hit");
  const [captionBeat, setCaptionBeat] = useState(0);
  const [viewCounter, setViewCounter] = useState(14200);

  // Auto-advance workflow tabs until the user clicks one.
  useEffect(() => {
    if (!autoAdvance || reduced) return;
    const timer = window.setInterval(() => {
      setWorkflowTab((prev) => {
        const idx = WORKFLOW_IDS.indexOf(prev);
        return WORKFLOW_IDS[(idx + 1) % WORKFLOW_IDS.length];
      });
    }, 6500);
    return () => window.clearInterval(timer);
  }, [autoAdvance, reduced]);

  // Animate caption highlight inside step 3.
  useEffect(() => {
    if (workflowTab !== "caption" || reduced) return;
    const timer = window.setInterval(() => {
      setCaptionBeat((b) => (b + 1) % 4);
    }, 550);
    return () => window.clearInterval(timer);
  }, [workflowTab, reduced]);

  // Animate live view counter inside step 4.
  useEffect(() => {
    if (workflowTab !== "publish" || reduced) return;
    setViewCounter(14200);
    const timer = window.setInterval(() => {
      setViewCounter((v) => (v < 19400 ? v + 260 : 19400));
    }, 180);
    return () => window.clearInterval(timer);
  }, [workflowTab, reduced]);

  const keptCount = Object.values(keptMoments).filter(Boolean).length;
  const activeSim =
    SIMULATOR_OUTCOMES.find((o) => o.id === simTab) ?? SIMULATOR_OUTCOMES[0];
  const activeCaptionStyle =
    CAPTION_STYLES.find((c) => c.id === captionStyle) ?? CAPTION_STYLES[0];

  function toggleMoment(id: string, keep: boolean) {
    setKeptMoments((prev) => ({ ...prev, [id]: keep }));
  }

  return (
    <div className="landing-grid-bg relative w-full bg-[#050304] text-white">
      {/* 1. Interactive 4-Step Workflow */}
      <section
        id="workflow"
        className="mx-auto flex w-full max-w-7xl flex-col gap-10 px-6 py-20 sm:px-10 lg:py-28"
      >
        <motion.div
          initial={reduced ? false : { opacity: 0, y: 16 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 0.25 }}
          transition={{ duration: 0.55, ease: EASE }}
          className="flex flex-col items-start gap-3"
        >
          <Badge
            variant="outline"
            size="md"
            shape="circle"
            className="border-amber-500/35 bg-black/70 text-amber-200"
          >
            Workflow
          </Badge>
          <h2 className="max-w-2xl text-3xl font-bold tracking-tight text-white sm:text-4xl lg:text-5xl">
            From raw take to published Short in four steps.
          </h2>
          <p className="max-w-2xl text-base leading-relaxed text-zinc-400">
            Click any stage below to test how Encore processes footage, ranks
            standout beats, styles captions, and tracks what lands.
          </p>
        </motion.div>

        <Tabs
          value={workflowTab}
          onValueChange={(val) => {
            setAutoAdvance(false);
            setWorkflowTab(val as WorkflowId);
          }}
          className="w-full gap-6"
        >
          <TabsList className="grid h-auto w-full grid-cols-2 gap-1.5 rounded-xl border border-white/10 bg-black/70 p-1.5 backdrop-blur-xl sm:grid-cols-4">
            <TabsTrigger
              value="upload"
              className="h-10 rounded-lg text-xs text-zinc-400 data-[state=active]:border-amber-500/40 data-[state=active]:bg-amber-500/15 data-[state=active]:text-white sm:text-sm"
            >
              <Upload aria-hidden="true" />
              01 Upload
            </TabsTrigger>
            <TabsTrigger
              value="detect"
              className="h-10 rounded-lg text-xs text-zinc-400 data-[state=active]:border-amber-500/40 data-[state=active]:bg-amber-500/15 data-[state=active]:text-white sm:text-sm"
            >
              <Scissors aria-hidden="true" />
              02 Detect cuts
            </TabsTrigger>
            <TabsTrigger
              value="caption"
              className="h-10 rounded-lg text-xs text-zinc-400 data-[state=active]:border-amber-500/40 data-[state=active]:bg-amber-500/15 data-[state=active]:text-white sm:text-sm"
            >
              <Captions aria-hidden="true" />
              03 Caption
            </TabsTrigger>
            <TabsTrigger
              value="publish"
              className="h-10 rounded-lg text-xs text-zinc-400 data-[state=active]:border-amber-500/40 data-[state=active]:bg-amber-500/15 data-[state=active]:text-white sm:text-sm"
            >
              <TrendingUp aria-hidden="true" />
              04 Publish &amp; learn
            </TabsTrigger>
          </TabsList>

          {/* Step 1: Upload */}
          <TabsContent value="upload">
            <Card className="overflow-hidden border-white/15 bg-black/75 backdrop-blur-xl">
              <div className="grid grid-cols-1 lg:grid-cols-12">
                <div className="flex flex-col justify-between gap-6 p-6 sm:p-8 lg:col-span-5">
                  <div className="flex flex-col gap-4">
                    <CardTitle className="text-2xl text-white">
                      Drop your longest take
                    </CardTitle>
                    <CardDescription className="text-base leading-relaxed text-zinc-400">
                      Upload a stream, podcast, or studio recording with
                      resumable chunked sync. Encore probes duration, extracts
                      audio, and prepares your timeline automatically.
                    </CardDescription>
                    <ul className="flex flex-col gap-2.5 text-sm text-zinc-300">
                      <li className="flex items-center gap-2.5">
                        <Check className="size-4 shrink-0 text-amber-400" aria-hidden="true" />
                        Resumable chunked upload for large 4K files
                      </li>
                      <li className="flex items-center gap-2.5">
                        <Check className="size-4 shrink-0 text-amber-400" aria-hidden="true" />
                        Preserves original frame aspect and audio fidelity
                      </li>
                      <li className="flex items-center gap-2.5">
                        <Check className="size-4 shrink-0 text-amber-400" aria-hidden="true" />
                        Projects auto-save straight to your account
                      </li>
                    </ul>
                  </div>

                  <div className="flex flex-col gap-2 rounded-lg border border-white/10 bg-zinc-950/90 p-4">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-mono text-zinc-300">
                        42:18 raw take
                      </span>
                      <span className="font-medium text-emerald-400">
                        Chunked sync ready
                      </span>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-white/10">
                      <motion.div
                        initial={reduced ? { width: "100%" } : { width: "18%" }}
                        animate={{ width: "100%" }}
                        transition={{ duration: 1.8, ease: EASE }}
                        className="h-full rounded-full bg-amber-400"
                      />
                    </div>
                  </div>
                </div>

                <div className="relative aspect-video w-full overflow-hidden bg-zinc-950 lg:col-span-7 lg:aspect-auto lg:min-h-[360px]">
                  <video
                    src="https://assets.mixkit.co/videos/2948/2948-720.mp4"
                    poster="https://assets.mixkit.co/videos/2948/2948-thumb-720-0.jpg"
                    muted
                    loop
                    playsInline
                    autoPlay={!reduced}
                    preload="metadata"
                    className="size-full object-cover"
                  />
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/75 via-transparent to-black/25"
                  />
                  <div className="absolute right-4 bottom-4 left-4 flex items-center justify-between gap-3 rounded-lg border border-white/15 bg-black/75 px-4 py-2.5 backdrop-blur-md">
                    <span className="font-mono text-xs text-white">
                      podcast-episode-14.mp4
                    </span>
                    <div className="flex h-4 items-end gap-0.5" aria-hidden="true">
                      {[0.4, 0.9, 0.6, 1, 0.5, 0.8, 0.35].map((h, i) => (
                        <span
                          key={i}
                          style={{
                            height: `${Math.round(h * 100)}%`,
                            animationDelay: `${i * 0.12}s`,
                          }}
                          className="landing-eq-bar w-1 rounded-full bg-amber-400"
                        />
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            </Card>
          </TabsContent>

          {/* Step 2: Detect cuts */}
          <TabsContent value="detect">
            <Card className="overflow-hidden border-white/15 bg-black/75 backdrop-blur-xl">
              <div className="grid grid-cols-1 lg:grid-cols-12">
                <div className="flex flex-col justify-between gap-5 p-6 sm:p-8 lg:col-span-5">
                  <div className="flex flex-col gap-3">
                    <div className="flex items-center justify-between gap-2">
                      <CardTitle className="text-2xl text-white">
                        Keep hits, drop filler
                      </CardTitle>
                      <Badge
                        variant="outline"
                        size="md"
                        shape="circle"
                        className="border-amber-500/40 bg-amber-500/15 font-mono text-amber-200"
                      >
                        {keptCount} selected cuts
                      </Badge>
                    </div>
                    <CardDescription className="text-sm leading-relaxed text-zinc-400">
                      Try keeping or skipping the detected moments below. Your
                      choices shape future picks.
                    </CardDescription>
                  </div>

                  <div className="flex flex-col gap-2.5">
                    {DETECT_MOMENTS.map((m) => {
                      const isKept = Boolean(keptMoments[m.id]);
                      return (
                        <div
                          key={m.id}
                          className={cn(
                            "flex items-center justify-between gap-3 rounded-lg border p-3 transition-colors",
                            isKept
                              ? "border-amber-500/40 bg-amber-500/10"
                              : "border-white/10 bg-zinc-950/80 opacity-75",
                          )}
                        >
                          <div className="flex min-w-0 flex-col gap-0.5">
                            <span className="truncate text-sm font-medium text-white">
                              {m.title}
                            </span>
                            <span className="font-mono text-xs text-zinc-400">
                              {m.time} · {m.score}% score
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <Button
                              type="button"
                              size="sm"
                              variant={isKept ? "default" : "outline"}
                              aria-pressed={isKept}
                              onClick={() => toggleMoment(m.id, true)}
                              className={cn(
                                isKept && "border-emerald-500/50 text-emerald-300",
                              )}
                            >
                              <Check data-icon="inline-start" />
                              Keep
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant={!isKept ? "default" : "outline"}
                              aria-pressed={!isKept}
                              onClick={() => toggleMoment(m.id, false)}
                              className={cn(
                                !isKept && "border-rose-500/50 text-rose-300",
                              )}
                            >
                              <X data-icon="inline-start" />
                              Skip
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="relative aspect-video w-full overflow-hidden bg-zinc-950 lg:col-span-7 lg:aspect-auto lg:min-h-[360px]">
                  <video
                    src="https://assets.mixkit.co/videos/50610/50610-720.mp4"
                    poster="https://assets.mixkit.co/videos/50610/50610-thumb-720-0.jpg"
                    muted
                    loop
                    playsInline
                    autoPlay={!reduced}
                    preload="metadata"
                    className="size-full object-cover"
                  />
                  <div className="landing-scanline" aria-hidden="true" />
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/75 via-transparent to-black/25"
                  />
                  <div className="absolute top-4 left-4 flex items-center gap-2 rounded-full border border-amber-400/40 bg-black/75 px-3 py-1 text-xs font-medium text-amber-200 backdrop-blur-md">
                    <Sparkles className="size-3.5" aria-hidden="true" />
                    Scanning beats in real time
                  </div>
                </div>
              </div>
            </Card>
          </TabsContent>

          {/* Step 3: Caption */}
          <TabsContent value="caption">
            <Card className="overflow-hidden border-white/15 bg-black/75 backdrop-blur-xl">
              <div className="grid grid-cols-1 lg:grid-cols-12">
                <div className="flex flex-col justify-between gap-6 p-6 sm:p-8 lg:col-span-5">
                  <div className="flex flex-col gap-4">
                    <CardTitle className="text-2xl text-white">
                      Word-synced captions in one tap
                    </CardTitle>
                    <CardDescription className="text-base leading-relaxed text-zinc-400">
                      Every phrase is timed to the spoken word and sized to your
                      frame so text stays readable on mobile feeds.
                    </CardDescription>
                  </div>

                  <div className="flex flex-col gap-2.5">
                    <span className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                      Preview caption style
                    </span>
                    <div className="flex flex-wrap gap-2">
                      {CAPTION_STYLES.map((style) => {
                        const active = style.id === captionStyle;
                        return (
                          <Button
                            key={style.id}
                            type="button"
                            size="sm"
                            variant={active ? "default" : "outline"}
                            aria-pressed={active}
                            onClick={() => setCaptionStyle(style.id)}
                            className={cn(
                              active && "border-amber-400/60 text-amber-200",
                            )}
                          >
                            {style.label}
                          </Button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                <div className="relative aspect-video w-full overflow-hidden bg-zinc-950 lg:col-span-7 lg:aspect-auto lg:min-h-[360px]">
                  <video
                    src="https://assets.mixkit.co/videos/50605/50605-720.mp4"
                    poster="https://assets.mixkit.co/videos/50605/50605-thumb-720-0.jpg"
                    muted
                    loop
                    playsInline
                    autoPlay={!reduced}
                    preload="metadata"
                    className="size-full object-cover"
                  />
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/80 via-black/15 to-black/25"
                  />
                  <div className="absolute inset-x-6 bottom-8 flex flex-wrap items-center justify-center gap-2">
                    {activeCaptionStyle.sample.map((word, idx) => {
                      const active = idx === captionBeat;
                      return (
                        <span
                          key={`${captionStyle}-${word}-${idx}`}
                          className={cn(
                            "rounded-md px-2.5 py-1 text-lg transition-all sm:text-2xl",
                            captionStyle === "bold" &&
                              "font-black uppercase tracking-tight",
                            captionStyle === "minimal" && "font-medium tracking-normal",
                            captionStyle === "amber" && "font-bold tracking-tight",
                            captionStyle === "amber" && active
                              ? "bg-amber-400 text-black"
                              : captionStyle === "bold" && active
                                ? "scale-105 bg-white text-black"
                                : captionStyle === "minimal" && active
                                  ? "border-b-2 border-white bg-black/70 text-white"
                                  : "bg-black/65 text-white/85",
                          )}
                        >
                          {word}
                        </span>
                      );
                    })}
                  </div>
                </div>
              </div>
            </Card>
          </TabsContent>

          {/* Step 4: Publish & learn */}
          <TabsContent value="publish">
            <Card className="overflow-hidden border-white/15 bg-black/75 backdrop-blur-xl">
              <div className="grid grid-cols-1 lg:grid-cols-12">
                <div className="flex flex-col justify-between gap-6 p-6 sm:p-8 lg:col-span-5">
                  <div className="flex flex-col gap-4">
                    <CardTitle className="text-2xl text-white">
                      Publish, review, and sharpen every cut
                    </CardTitle>
                    <CardDescription className="text-base leading-relaxed text-zinc-400">
                      Connect YouTube once. Encore uploads your Short with
                      generated title, tags, and description, then grades it
                      after your chosen 24h, 48h, or 72h review window.
                    </CardDescription>
                  </div>

                  <div className="flex flex-col gap-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-4">
                    <div className="flex items-center justify-between gap-2">
                      <Badge
                        variant="outline"
                        size="md"
                        shape="circle"
                        className="border-emerald-400/50 bg-black/60 text-emerald-300"
                      >
                        <BadgeDot className="bg-emerald-400 opacity-100" />
                        HIT · 4.8x median
                      </Badge>
                      <span className="font-mono text-sm font-bold tabular-nums text-white">
                        {viewCounter.toLocaleString("en-US")} views
                      </span>
                    </div>
                    <p className="text-xs leading-relaxed text-emerald-100/85">
                      Playbook rule saved: lead with the tension quote before
                      introducing the topic.
                    </p>
                  </div>
                </div>

                <div className="relative aspect-video w-full overflow-hidden bg-zinc-950 lg:col-span-7 lg:aspect-auto lg:min-h-[360px]">
                  <video
                    src="https://assets.mixkit.co/videos/44062/44062-720.mp4"
                    poster="https://assets.mixkit.co/videos/44062/44062-thumb-720-0.jpg"
                    muted
                    loop
                    playsInline
                    autoPlay={!reduced}
                    preload="metadata"
                    className="size-full object-cover"
                  />
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-black/25"
                  />
                  <div className="absolute right-4 bottom-4 left-4 flex items-center justify-between gap-3 rounded-lg border border-white/15 bg-black/75 px-4 py-2.5 backdrop-blur-md">
                    <span className="text-xs font-medium text-white">
                      YouTube Shorts published
                    </span>
                    <span className="font-mono text-xs text-emerald-300">
                      Live analytics synced
                    </span>
                  </div>
                </div>
              </div>
            </Card>
          </TabsContent>
        </Tabs>
      </section>

      <Separator className="mx-auto max-w-7xl bg-white/10" />

      {/* 2. Creator Video Showcase Grid */}
      <section
        id="creators"
        className="mx-auto flex w-full max-w-7xl flex-col gap-10 px-6 py-20 sm:px-10 lg:py-28"
      >
        <motion.div
          initial={reduced ? false : { opacity: 0, y: 16 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 0.25 }}
          transition={{ duration: 0.55, ease: EASE }}
          className="flex flex-col items-start gap-3"
        >
          <Badge
            variant="outline"
            size="md"
            shape="circle"
            className="border-amber-500/35 bg-black/70 text-amber-200"
          >
            Built for creators
          </Badge>
          <h2 className="max-w-2xl text-3xl font-bold tracking-tight text-white sm:text-4xl lg:text-5xl">
            Every format that starts long ends sharp.
          </h2>
        </motion.div>

        <div className="grid grid-cols-1 gap-6 md:grid-cols-3">
          {CREATOR_CARDS.map((card, index) => (
            <motion.div
              key={card.id}
              initial={reduced ? false : { opacity: 0, y: 20 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, amount: 0.2 }}
              transition={{
                duration: 0.55,
                delay: reduced ? 0 : index * 0.08,
                ease: EASE,
              }}
              className="group"
            >
              <Card className="h-full overflow-hidden border-white/15 bg-black/75 backdrop-blur-xl transition-colors group-hover:border-amber-500/35">
                <CardHeader className="border-white/10 p-5">
                  <div className="flex w-full items-center justify-between gap-2">
                    <Badge
                      variant="outline"
                      size="sm"
                      shape="circle"
                      className="border-white/15 bg-black/70 text-zinc-300 group-hover:border-amber-500/40 group-hover:text-amber-200"
                    >
                      {card.badge}
                    </Badge>
                    <card.Icon
                      className="size-4 text-amber-400"
                      aria-hidden="true"
                    />
                  </div>
                  <CardTitle className="pt-2 text-lg text-white">
                    {card.title}
                  </CardTitle>
                  <CardDescription className="text-sm leading-relaxed text-zinc-400">
                    {card.description}
                  </CardDescription>
                </CardHeader>

                <CardContent className="p-0">
                  <div className="relative aspect-[16/10] w-full overflow-hidden bg-zinc-950">
                    <video
                      src={card.video}
                      poster={card.poster}
                      muted
                      loop
                      playsInline
                      autoPlay={!reduced}
                      preload="metadata"
                      className="size-full object-cover transition-transform duration-500 group-hover:scale-105"
                    />
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/75 via-transparent to-black/20"
                    />

                    {/* Custom motion graphic per creator card */}
                    {card.graphic === "vu" ? (
                      <div
                        aria-hidden="true"
                        className="absolute right-3 bottom-3 flex h-7 items-end gap-1 rounded-md border border-white/15 bg-black/75 px-2 py-1 backdrop-blur-md"
                      >
                        {[0.55, 0.95, 0.4, 0.85, 0.65, 1, 0.45].map((h, i) => (
                          <span
                            key={i}
                            style={{
                              height: `${Math.round(h * 100)}%`,
                              animationDelay: `${i * 0.14}s`,
                            }}
                            className="landing-eq-bar w-1 rounded-full bg-amber-400"
                          />
                        ))}
                      </div>
                    ) : null}

                    {card.graphic === "focus" ? (
                      <div
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-0 flex items-center justify-center"
                      >
                        <div className="relative size-20">
                          <span className="absolute top-0 left-0 size-4 border-t-2 border-l-2 border-amber-400/90" />
                          <span className="absolute top-0 right-0 size-4 border-t-2 border-r-2 border-amber-400/90" />
                          <span className="absolute bottom-0 left-0 size-4 border-b-2 border-l-2 border-amber-400/90" />
                          <span className="absolute right-0 bottom-0 size-4 border-r-2 border-b-2 border-amber-400/90" />
                          <span className="landing-cut-pulse absolute inset-4 rounded-full border border-amber-300/70" />
                        </div>
                      </div>
                    ) : null}

                    {card.graphic === "beat" ? (
                      <div
                        aria-hidden="true"
                        className="absolute right-3 bottom-3 left-3 flex items-center gap-1.5 rounded-md border border-white/15 bg-black/75 px-2.5 py-1.5 backdrop-blur-md"
                      >
                        <span className="relative inline-flex size-2.5 shrink-0">
                          <span className="landing-cut-pulse absolute inset-0 rounded-full bg-amber-400" />
                          <span className="relative inline-flex size-2.5 rounded-full bg-amber-400" />
                        </span>
                        <span className="h-1 flex-1 rounded-full bg-white/15">
                          <span className="block h-full w-2/3 rounded-full bg-amber-400" />
                        </span>
                        <span className="font-mono text-[10px] text-amber-200">
                          CUT
                        </span>
                      </div>
                    ) : null}
                  </div>
                </CardContent>

                <CardFooter className="border-white/10 px-5 py-3 text-xs font-medium text-zinc-300">
                  {card.stat}
                </CardFooter>
              </Card>
            </motion.div>
          ))}
        </div>
      </section>

      <Separator className="mx-auto max-w-7xl bg-white/10" />

      {/* 3. Interactive Taste Memory & Verdict Simulator */}
      <section
        id="taste-memory"
        className="mx-auto flex w-full max-w-7xl flex-col gap-10 px-6 py-20 sm:px-10 lg:py-28"
      >
        <motion.div
          initial={reduced ? false : { opacity: 0, y: 16 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 0.25 }}
          transition={{ duration: 0.55, ease: EASE }}
          className="flex flex-col items-start gap-3"
        >
          <Badge
            variant="outline"
            size="md"
            shape="circle"
            className="border-amber-500/35 bg-black/70 text-amber-200"
          >
            <Activity className="size-3.5" aria-hidden="true" />
            Taste memory
          </Badge>
          <h2 className="max-w-2xl text-3xl font-bold tracking-tight text-white sm:text-4xl lg:text-5xl">
            Every Short teaches the next one.
          </h2>
          <p className="max-w-2xl text-base leading-relaxed text-zinc-400">
            After your 24h, 48h, or 72h review window, Encore compares each clip
            against your channel median, marks it Hit, Mid, or Flop, and writes
            what worked directly into your playbook.
          </p>
        </motion.div>

        <Tabs value={simTab} onValueChange={setSimTab} className="w-full gap-6">
          <TabsList className="grid h-auto w-full max-w-xl grid-cols-1 gap-1.5 rounded-xl border border-white/10 bg-black/70 p-1.5 sm:grid-cols-3">
            {SIMULATOR_OUTCOMES.map((item) => (
              <TabsTrigger
                key={item.id}
                value={item.id}
                className="h-9 rounded-lg text-xs text-zinc-400 data-[state=active]:border-white/20 data-[state=active]:bg-white/10 data-[state=active]:text-white"
              >
                {item.tabLabel}
              </TabsTrigger>
            ))}
          </TabsList>

          <AnimatePresence mode="wait">
            <motion.div
              key={activeSim.id}
              initial={reduced ? false : { opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reduced ? undefined : { opacity: 0, y: -6 }}
              transition={{ duration: 0.25, ease: EASE }}
            >
              <Card className="border-white/15 bg-black/75 backdrop-blur-xl">
                <div className="grid grid-cols-1 gap-8 p-6 sm:p-8 lg:grid-cols-12">
                  {/* Animated SVG Gauge + Retention Curve */}
                  <div className="flex flex-col gap-6 lg:col-span-5">
                    <div className="flex items-center gap-5">
                      <div className="relative size-28 shrink-0">
                        <svg
                          viewBox="0 0 100 100"
                          className="size-full -rotate-90"
                          aria-label={`Performance score ${activeSim.score} out of 100`}
                        >
                          <circle
                            cx="50"
                            cy="50"
                            r="42"
                            fill="none"
                            stroke="rgba(255,255,255,0.1)"
                            strokeWidth="8"
                          />
                          <motion.circle
                            cx="50"
                            cy="50"
                            r="42"
                            fill="none"
                            stroke={activeSim.stroke}
                            strokeWidth="8"
                            strokeLinecap="round"
                            initial={
                              reduced
                                ? { pathLength: activeSim.score / 100 }
                                : { pathLength: 0 }
                            }
                            animate={{ pathLength: activeSim.score / 100 }}
                            transition={{ duration: 0.75, ease: EASE }}
                          />
                        </svg>
                        <div className="absolute inset-0 flex flex-col items-center justify-center">
                          <span className="font-mono text-2xl font-bold tabular-nums text-white">
                            {activeSim.score}
                          </span>
                          <span className="text-[10px] uppercase tracking-wider text-zinc-400">
                            score
                          </span>
                        </div>
                      </div>

                      <div className="flex flex-col items-start gap-2">
                        <Badge
                          variant="outline"
                          size="lg"
                          shape="circle"
                          className={activeSim.badgeClass}
                        >
                          {activeSim.verdict} · {activeSim.multiple}
                        </Badge>
                        <span className="text-lg font-semibold text-white">
                          {activeSim.views}
                        </span>
                        <span className="text-xs text-zinc-400">
                          {activeSim.window}
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-col gap-2 rounded-lg border border-white/10 bg-zinc-950/90 p-4">
                      <div className="flex items-center justify-between text-xs text-zinc-400">
                        <span>Retention curve</span>
                        <span className="font-mono">0s to 30s</span>
                      </div>
                      <svg
                        viewBox="0 0 300 104"
                        className="h-24 w-full overflow-visible"
                        aria-hidden="true"
                      >
                        <line
                          x1="0"
                          y1="52"
                          x2="300"
                          y2="52"
                          stroke="rgba(255,255,255,0.08)"
                          strokeDasharray="4 4"
                        />
                        <motion.path
                          d={activeSim.path}
                          fill="none"
                          stroke={activeSim.stroke}
                          strokeWidth="3"
                          strokeLinecap="round"
                          initial={reduced ? { pathLength: 1 } : { pathLength: 0 }}
                          animate={{ pathLength: 1 }}
                          transition={{ duration: 0.85, ease: EASE }}
                        />
                      </svg>
                    </div>
                  </div>

                  {/* Diagnosis & Taste Memory Rule */}
                  <div className="flex flex-col justify-between gap-6 lg:col-span-7">
                    <div className="flex flex-col gap-3">
                      <h3 className="text-lg font-semibold text-white">
                        AI Diagnosis
                      </h3>
                      <ul className="flex flex-col gap-2.5 text-sm leading-relaxed text-zinc-300">
                        {activeSim.diagnosis.map((line) => (
                          <li key={line} className="flex items-start gap-2.5">
                            <span
                              className="mt-1.5 inline-flex size-1.5 shrink-0 rounded-full bg-amber-400"
                              aria-hidden="true"
                            />
                            <span>{line}</span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    <div className="flex flex-col gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4">
                      <span className="text-xs font-semibold uppercase tracking-wider text-amber-300">
                        Saved to Taste Memory
                      </span>
                      <p className="text-sm font-medium leading-relaxed text-white">
                        &ldquo;{activeSim.rule}&rdquo;
                      </p>
                    </div>
                  </div>
                </div>
              </Card>
            </motion.div>
          </AnimatePresence>
        </Tabs>
      </section>

      {/* 4. Closing CTA Cinema Card */}
      <section
        id="start"
        className="mx-auto w-full max-w-7xl px-6 pb-20 sm:px-10"
      >
        <motion.div
          initial={reduced ? false : { opacity: 0, y: 18 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 0.25 }}
          transition={{ duration: 0.6, ease: EASE }}
          className="relative overflow-hidden rounded-2xl border border-white/15 bg-black px-6 py-16 text-center sm:px-12 sm:py-24"
        >
          <video
            src="https://assets.mixkit.co/videos/2378/2378-720.mp4"
            poster="https://assets.mixkit.co/videos/2378/2378-thumb-720-0.jpg"
            muted
            loop
            playsInline
            autoPlay={!reduced}
            preload="metadata"
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 size-full object-cover opacity-22"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_center,rgba(5,3,4,0.35)_0%,rgba(5,3,4,0.92)_78%)]"
          />

          {/* Subtle animated corner focus brackets */}
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-5 left-5 size-6 border-t-2 border-l-2 border-amber-400/50"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-5 right-5 size-6 border-t-2 border-r-2 border-amber-400/50"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute bottom-5 left-5 size-6 border-b-2 border-l-2 border-amber-400/50"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute right-5 bottom-5 size-6 border-r-2 border-b-2 border-amber-400/50"
          />

          <div className="relative z-10 mx-auto flex max-w-2xl flex-col items-center gap-6">
            <h2 className="text-3xl font-bold tracking-tight text-white sm:text-4xl lg:text-5xl">
              Bring your longest take. Walk away with the clip that lands.
            </h2>
            <p className="max-w-lg text-base leading-relaxed text-zinc-300">
              Start free, connect your YouTube channel, and let Encore find the
              beats worth publishing.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
              <StartProjectButton href="/signup" label="Start free" size="lg" />
              <Button variant="outline" size="lg" asChild>
                <Link href="/signin">Sign in</Link>
              </Button>
            </div>
          </div>
        </motion.div>
      </section>

      <Separator className="mx-auto max-w-7xl bg-white/10" />

      <footer className="mx-auto flex w-full max-w-7xl flex-col items-center justify-between gap-4 px-6 py-8 text-sm text-zinc-400 sm:flex-row sm:px-10">
        <Link href="/" className="nav__mark text-white">
          <span className="nav__glyph" aria-hidden="true" />
          Encore
        </Link>

        <nav className="flex flex-wrap items-center justify-center gap-6" aria-label="Footer navigation">
          <a href="#workflow" className="transition-colors hover:text-white">
            Workflow
          </a>
          <a href="#creators" className="transition-colors hover:text-white">
            Creators
          </a>
          <a href="#taste-memory" className="transition-colors hover:text-white">
            Taste memory
          </a>
          <Link href="/signin" className="transition-colors hover:text-white">
            Sign in
          </Link>
          <Link href="/signup" className="transition-colors hover:text-white">
            Sign up
          </Link>
        </nav>
      </footer>
    </div>
  );
}
