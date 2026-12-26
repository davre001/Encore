"use client";

import EdgeBlurMarqueeHero, {
  type EdgeBlurMarqueeImage,
} from "@/components/ui/edge-blur-marquee-hero";
import StartProjectButton from "@/components/ui/start-project-button";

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

export default function LandingHero() {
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
        backdropWidth={66}
        backdropHeight={74}
        backdropSoftness={26}
        backdropOpacity={88}
        backdropBlur={14}
        background="#050304"
        backdropColor="#050304"
        contentWidth={840}
        headline="Turn long takes into Shorts that land."
      >
        <div className="flex flex-col items-center gap-6 px-2 text-center">
          <h1 className="landing-hero__title mx-auto text-center text-white">
            Turn long takes into Shorts that land.
          </h1>

          <p className="landing-hero__lede mx-auto max-w-[806px] text-white/80">
            Drop a raw podcast, stream, or vlog. Encore detects the standout
            moments,
            <br className="hidden sm:inline" /> builds word-synced captions, posts
            to YouTube, and learns which hooks win.
          </p>

          <div className="flex justify-center pt-2">
            <StartProjectButton
              href="/signup"
              label="Start new project"
              size="lg"
            />
          </div>
        </div>
      </EdgeBlurMarqueeHero>
    </section>
  );
}
