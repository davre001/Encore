"use client";

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent as RPointerEvent,
} from "react";
import { Bookmark, Check, Heart, Sparkles, X } from "lucide-react";
import type { ExperienceLevel } from "@/types";

/* ---------- types ---------- */
export type CreatorFormat = "Vlogs" | "Podcasts" | "Gaming" | "Tutorials";
export type HookArtKind =
  | "flame"
  | "quote"
  | "bolt"
  | "film"
  | "mic"
  | "spark"
  | "clock"
  | "trophy";

export type HookCard = {
  n: string;
  fmt: CreatorFormat;
  st: string[];
  a: HookArtKind;
  c: string;
  bg: string;
  tag: string;
};

export type CreatorOnboardingResult = {
  name: string;
  handle: string;
  formats: CreatorFormat[];
  niches: string[];
  experienceLevel: ExperienceLevel;
  weeklyGoal: number;
  subscriberCount: number;
  bio: string;
  pinnedHooks: string[];
  likedHooks: string[];
};

export type CreatorOnboardingProps = {
  defaultValues?: Partial<
    Pick<
      CreatorOnboardingResult,
      | "name"
      | "handle"
      | "formats"
      | "niches"
      | "experienceLevel"
      | "weeklyGoal"
      | "subscriberCount"
      | "bio"
    >
  >;
  autofilledFromYt?: boolean;
  subsFromYt?: boolean;
  saving?: boolean;
  error?: string | null;
  onComplete?: (result: CreatorOnboardingResult) => void | Promise<void>;
  onSkip?: () => void | Promise<void>;
  className?: string;
  style?: CSSProperties;
};

/* ---------- copy & data ---------- */
const COPY: Record<number, [string, string]> = {
  1: [
    "Set up your creator booth",
    "Name your channel and pick every format you shoot so Encore tunes your cuts.",
  ],
  2: [
    "Pick your niche & style",
    "Type a topic or tap one below. The more you add, the sharper your edit.",
  ],
  3: [
    "Experience & channel size",
    "So Encore calibrates hit, mid, and flop targets fairly for your stage.",
  ],
  4: [
    "Your Encore booth is ready",
    "Starter hooks matched to your formats and style. Pin the ones you want Encore to favor.",
  ],
};

const MAXS = 12;
const MINS = 1;
const SMIN = 0;
const SMAX = 100000;

const EXPERIENCE_OPTIONS: { id: ExperienceLevel; label: string }[] = [
  { id: "new", label: "New" },
  { id: "intermediate", label: "Intermediate" },
  { id: "expert", label: "Expert" },
];

const SUGG = [
  "Storytelling",
  "Tech reviews",
  "Hot takes",
  "Comedy",
  "Study vlogs",
  "Gaming",
  "Finance",
  "Fitness",
  "Tutorials",
  "Podcasts",
  "Minimal",
  "High-energy",
];

// 12×12 pixel sprites — one character per pixel, "." is empty
const PAL: Record<string, string> = {
  E: "#1f1f22",
  W: "#f5f5f5",
  w: "#b8b8c2",
  O: "#fc7819",
  o: "#b45309",
  B: "#4d86f5",
  b: "#2a4e9e",
  G: "#38b778",
  g: "#1e6e46",
  P: "#f06a99",
  p: "#9e365c",
  Y: "#f5c242",
  y: "#a67c14",
  C: "#60606b",
  c: "#35353d",
};

const PX: Record<CreatorFormat, string[]> = {
  Vlogs: [
    "............",
    "...OO.OO....",
    "..OOOOOOO...",
    ".CCCCCCCCCC.",
    ".CWWWWWWWWC.",
    ".CWEEWWEEWC.",
    ".CWWWWWWWWC.",
    ".CWcOOOOcWC.",
    ".CCCCCCCCCC.",
    "..oCC..CCo..",
    "..ooo..ooo..",
    "............",
  ],
  Podcasts: [
    "............",
    "....BBBB....",
    "...BWWWWB...",
    "...BWEEWB...",
    "...BWWWWB...",
    ".b..BBBB..b.",
    ".b.bBBBBb.b.",
    "..bbBBBBbb..",
    ".....bb.....",
    ".....bb.....",
    "...bbbbbb...",
    "............",
  ],
  Gaming: [
    "............",
    "............",
    "..GGGGGGGG..",
    ".GggggggggG.",
    ".GgWgggPggG.",
    "GgWWWgPggPgG",
    "GgWgWggYggGG",
    "GGggggggggGG",
    ".GG..gg..GG.",
    ".gg......gg.",
    "............",
    "............",
  ],
  Tutorials: [
    "............",
    "...YYYYYY...",
    "..YWWWWWWY..",
    ".YWyyyyyyWY.",
    ".YWyyyyyyWY.",
    "..YWWWWWWY..",
    "...YYYYYY...",
    "....CCCC....",
    "....cOOc....",
    "....CCCC....",
    ".....cc.....",
    "............",
  ],
};

const FORMATS: { n: CreatorFormat; d: string; c: string }[] = [
  { n: "Vlogs", d: "Daily life, travel, builds", c: "rgba(252,120,25,0.16)" },
  { n: "Podcasts", d: "Interviews, debates, clips", c: "rgba(77,134,245,0.16)" },
  { n: "Gaming", d: "Streams, highlights, clutch", c: "rgba(56,183,120,0.16)" },
  { n: "Tutorials", d: "How-to, tech, breakdowns", c: "rgba(245,194,66,0.16)" },
];

export const HOOK_CARDS: HookCard[] = [
  {
    n: "Confession opener",
    fmt: "Vlogs",
    st: ["Storytelling", "Minimal", "Study vlogs", "Fitness"],
    a: "quote",
    c: "#fc7819",
    bg: "rgba(252,120,25,0.12)",
    tag: "0–3s hook",
  },
  {
    n: "Before / after smash cut",
    fmt: "Vlogs",
    st: ["High-energy", "Fitness", "Study vlogs", "Tech reviews"],
    a: "film",
    c: "#f59e0b",
    bg: "rgba(245,158,11,0.12)",
    tag: "Visual proof",
  },
  {
    n: "Cold-open tension",
    fmt: "Vlogs",
    st: ["Storytelling", "Comedy", "High-energy"],
    a: "flame",
    c: "#ef4444",
    bg: "rgba(239,68,68,0.12)",
    tag: "Retention spike",
  },
  {
    n: "Contrarian hot take",
    fmt: "Podcasts",
    st: ["Hot takes", "Podcasts", "Finance", "Tech reviews"],
    a: "bolt",
    c: "#60a5fa",
    bg: "rgba(96,165,250,0.12)",
    tag: "Comment bait",
  },
  {
    n: "Unfiltered mic drop",
    fmt: "Podcasts",
    st: ["Podcasts", "Storytelling", "Comedy", "Hot takes"],
    a: "mic",
    c: "#818cf8",
    bg: "rgba(129,140,248,0.12)",
    tag: "Replay loop",
  },
  {
    n: "60-second myth bust",
    fmt: "Podcasts",
    st: ["Finance", "Fitness", "Hot takes", "Minimal"],
    a: "clock",
    c: "#38bdf8",
    bg: "rgba(56,189,248,0.12)",
    tag: "Fast payoff",
  },
  {
    n: "Clutch payoff first",
    fmt: "Gaming",
    st: ["Gaming", "High-energy", "Comedy"],
    a: "trophy",
    c: "#34d399",
    bg: "rgba(52,211,153,0.12)",
    tag: "Peak moment",
  },
  {
    n: "Instant fail reaction",
    fmt: "Gaming",
    st: ["Gaming", "Comedy", "High-energy", "Storytelling"],
    a: "spark",
    c: "#fb7185",
    bg: "rgba(251,113,133,0.12)",
    tag: "Share trigger",
  },
  {
    n: "Secret mechanic reveal",
    fmt: "Gaming",
    st: ["Gaming", "Tutorials", "Tech reviews"],
    a: "bolt",
    c: "#2dd4bf",
    bg: "rgba(45,212,191,0.12)",
    tag: "Save driver",
  },
  {
    n: "One-mistake fix",
    fmt: "Tutorials",
    st: ["Tutorials", "Tech reviews", "Finance", "Minimal"],
    a: "spark",
    c: "#fbbf24",
    bg: "rgba(251,191,36,0.12)",
    tag: "High saves",
  },
  {
    n: "Result in frame one",
    fmt: "Tutorials",
    st: ["Tutorials", "Minimal", "Tech reviews", "Study vlogs"],
    a: "film",
    c: "#fc7819",
    bg: "rgba(252,120,25,0.12)",
    tag: "Stop the scroll",
  },
  {
    n: "3-step speedrun",
    fmt: "Tutorials",
    st: ["Tutorials", "Finance", "High-energy", "Fitness"],
    a: "clock",
    c: "#a3e635",
    bg: "rgba(163,230,53,0.12)",
    tag: "Loop finish",
  },
];

/* ---------- helpers ---------- */
function formatSubs(n: number): string {
  if (n >= SMAX) return "100K+";
  if (n >= 1000) {
    const val = n / 1000;
    return `${Number.isInteger(val) ? val : val.toFixed(1)}K`;
  }
  return Math.round(n).toLocaleString();
}

// Piecewise mapping so 0–10K uses the first half of the slider cleanly
function pctToSubs(pct: number): number {
  const clamped = Math.max(0, Math.min(1, pct));
  if (clamped <= 0.5) {
    const raw = (clamped / 0.5) * 10000;
    return Math.round(raw / 250) * 250;
  }
  if (clamped <= 0.75) {
    const raw = 10000 + ((clamped - 0.5) / 0.25) * 15000;
    return Math.round(raw / 500) * 500;
  }
  const raw = 25000 + ((clamped - 0.75) / 0.25) * 75000;
  return Math.round(raw / 1000) * 1000;
}

function subsToPct(subs: number): number {
  const s = Math.max(SMIN, Math.min(SMAX, subs));
  if (s <= 10000) return (s / 10000) * 0.5;
  if (s <= 25000) return 0.5 + ((s - 10000) / 15000) * 0.25;
  return 0.75 + ((s - 25000) / 75000) * 0.25;
}

/* ---------- matching ---------- */
// score: shared niche/style tags (×2) + format match (×3); top 4 returned
export function matchHookCards(
  list: HookCard[],
  formats: CreatorFormat[],
  niches: string[],
): Array<{ x: HookCard; s: number }> {
  const want = niches.map((s) => s.toLowerCase());
  return list
    .map((x) => ({
      x,
      s:
        x.st.filter((t) => want.includes(t.toLowerCase())).length * 2 +
        (formats.includes(x.fmt) ? 3 : 0),
    }))
    .sort((a, b) => b.s - a.s)
    .slice(0, 4);
}

/* ---------- small svg pieces ---------- */
const Pixel = ({ rows }: { rows: string[] }) => (
  <svg viewBox="0 0 12 12" aria-hidden="true">
    {rows.flatMap((row, y) =>
      [...row].map((ch, x) =>
        PAL[ch] ? (
          <rect
            key={`${x}-${y}`}
            x={x}
            y={y}
            width="1.02"
            height="1.02"
            fill={PAL[ch]}
          />
        ) : null,
      ),
    )}
  </svg>
);

function Art({ a, c }: { a: HookArtKind; c: string }) {
  switch (a) {
    case "flame":
      return (
        <path
          d="M12 2.5c2 3.2 5.5 5.4 5.5 9.8a5.5 5.5 0 1 1-11 0c0-2.5 1.3-4.6 3-6.2-.1 1.4.6 2.6 1.8 2.9-.5-2.3.1-4.5.7-6.5z"
          fill={c}
        />
      );
    case "quote":
      return (
        <>
          <path d="M5 7h5v5H8a3 3 0 0 1-3 3v-2a1 1 0 0 0 1-1H5z" fill={c} />
          <path d="M14 7h5v5h-2a3 3 0 0 1-3 3v-2a1 1 0 0 0 1-1h-1z" fill={c} />
        </>
      );
    case "bolt":
      return <path d="M13 2 5 13h6l-1 9 8-11h-6z" fill={c} />;
    case "film":
      return (
        <>
          <rect x="3" y="5" width="18" height="14" rx="2.5" fill={c} opacity="0.28" />
          <path d="M10 9.2v5.6L15.2 12z" fill={c} />
          <rect x="5" y="7" width="2" height="2" rx="0.5" fill={c} />
          <rect x="5" y="15" width="2" height="2" rx="0.5" fill={c} />
          <rect x="17" y="7" width="2" height="2" rx="0.5" fill={c} />
          <rect x="17" y="15" width="2" height="2" rx="0.5" fill={c} />
        </>
      );
    case "mic":
      return (
        <>
          <rect x="9" y="3" width="6" height="10" rx="3" fill={c} />
          <path
            d="M6.5 11.5a5.5 5.5 0 0 0 11 0M12 17v3.5M9 20.5h6"
            fill="none"
            stroke={c}
            strokeWidth="1.9"
            strokeLinecap="round"
          />
        </>
      );
    case "spark":
      return (
        <path
          d="M12 2.5l2.2 6.3 6.3 2.2-6.3 2.2L12 19.5l-2.2-6.3L3.5 11l6.3-2.2z"
          fill={c}
        />
      );
    case "clock":
      return (
        <>
          <circle cx="12" cy="12" r="8.5" fill={c} opacity="0.22" />
          <circle cx="12" cy="12" r="8.5" fill="none" stroke={c} strokeWidth="1.8" />
          <path
            d="M12 7.5V12l3.2 2.2"
            fill="none"
            stroke={c}
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      );
    case "trophy":
      return (
        <>
          <path d="M7 4h10v5a5 5 0 0 1-10 0z" fill={c} />
          <path
            d="M12 14v4M8.5 20h7M7 6H4.5v2A2.5 2.5 0 0 0 7 10.5M17 6h2.5v2A2.5 2.5 0 0 1 17 10.5"
            fill="none"
            stroke={c}
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      );
  }
}

/* ---------- scoped dark Encore stylesheet ---------- */
const CSS = `.so, .so *{box-sizing: border-box;}
.so{display:flex;justify-content:center;width:100%;font-family:var(--font-inter),Inter,system-ui,sans-serif;color:#f5f5f5;-webkit-font-smoothing:antialiased;--card:#0e0e12;--card-2:#16161c;--line:rgba(255,255,255,0.1);--line-strong:rgba(255,255,255,0.18);--ink:#ffffff;--text:#a1a1aa;--muted:#71717a;--ember:#fc7819;--chip:rgba(252,120,25,0.14);--chip-ink:#ffd2b0;--sugg:#1b1b22;--sel:#ffffff;}
.so button, .so input{font: inherit; color: inherit;}
.so .card{width:min(100%, 460px);background:linear-gradient(180deg, #121217 0%, #0b0b0e 100%);border-radius:26px;padding:24px 26px 20px;box-shadow:0 0 0 1px var(--line), 0 24px 60px -28px rgba(0,0,0,0.85);overflow:hidden;}
.so .steps{display:grid;grid-template-columns:repeat(4, 1fr);gap:6px;}
.so .steps button{height:6px;padding:0;border:0;border-radius:99px;background:rgba(255,255,255,0.1);position:relative;overflow:hidden;cursor:pointer;}
.so .steps button:disabled{cursor:default;}
.so .steps button::after{content:'';position:absolute;inset:0;border-radius:inherit;transform:scaleX(var(--f, 0));transform-origin:left;transition:transform .5s cubic-bezier(.3,.8,.3,1);background:linear-gradient(90deg, var(--ember), #ffb067);}
.so .top{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:9px;font-size:11.5px;color:var(--muted);}
.so .top b{font-weight:500;color:var(--ink);}
.so .top-right{display:inline-flex;align-items:center;gap:8px;}
.so .skip-btn{border:0;background:none;padding:2px 4px;font-size:11.5px;color:var(--muted);cursor:pointer;transition:color .15s;}
.so .skip-btn:hover{color:var(--ink);}
.so .skip-btn:disabled{opacity:.4;cursor:default;}
.so .cart{display:inline-flex;align-items:center;gap:5px;height:22px;padding:0 8px;border-radius:99px;background:var(--card-2);box-shadow:inset 0 0 0 1px var(--line);font-size:11px;font-weight:500;color:var(--ink);transition:transform .2s;}
.so .cart.bump{animation:so-bump .35s cubic-bezier(.3,1.6,.5,1);}
@keyframes so-bump{50%{transform:scale(1.18);}}
.so .badge{display:flex;width:fit-content;align-items:center;gap:6px;margin:20px auto 0;padding:5px 10px;border-radius:999px;font-size:10.5px;font-weight:600;letter-spacing:.05em;text-transform:uppercase;color:#ffb980;background:rgba(252,120,25,0.1);box-shadow:inset 0 0 0 1px rgba(252,120,25,0.24);}
.so h1{margin:13px 0 7px;text-align:center;font-size:24px;font-weight:500;letter-spacing:-.025em;color:var(--ink);}
.so .sub{margin:0 auto;max-width:360px;text-align:center;font-size:13.5px;line-height:1.45;color:var(--text);}
.so .err{margin:14px 0 0;padding:9px 12px;border-radius:10px;background:rgba(239,68,68,0.12);box-shadow:inset 0 0 0 1px rgba(239,68,68,0.3);color:#fecaca;font-size:12.5px;text-align:center;}
.so .stage{position:relative;margin-top:20px;min-height:292px;}
.so .pane{display:none;}
.so .pane.on{display:block;animation:so-inR .35s cubic-bezier(.2,.8,.2,1);}
.so .stage.back .pane.on{animation-name:so-inL;}
@keyframes so-inR{from{opacity:0;transform:translateX(26px);}}
@keyframes so-inL{from{opacity:0;transform:translateX(-26px);}}
.so .lbl{display:flex;align-items:baseline;justify-content:space-between;margin:0 0 7px;font-size:13px;font-weight:500;color:var(--ink);}
.so .lbl span{color:var(--muted);font-weight:400;margin-left:3px;}
.so .lbl .cnt{font-size:12px;font-variant-numeric:tabular-nums;}
.so .lbl .cnt.full{color:var(--ember);font-weight:500;}
.so .hint{min-height:16px;margin-top:6px;font-size:11.5px;color:var(--muted);}
.so .fields-row{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:14px;}
.so .inp-wrap label{display:block;margin-bottom:5px;font-size:12px;font-weight:500;color:var(--text);}
.so .inp{width:100%;height:38px;padding:0 11px;border-radius:10px;border:0;background:var(--card-2);box-shadow:inset 0 0 0 1px var(--line);font-size:13px;color:var(--ink);outline:0;transition:box-shadow .18s;}
.so .inp::placeholder{color:var(--muted);}
.so .inp:focus{box-shadow:inset 0 0 0 1px rgba(252,120,25,0.65), 0 0 0 3px rgba(252,120,25,0.16);}
.so .yt-note{display:block;margin-top:4px;font-size:11px;color:#ffb980;}
.so .who{display:grid;grid-template-columns:1fr 1fr;gap:10px;}
.so .who button{position:relative;display:flex;flex-direction:column;align-items:flex-start;gap:12px;padding:12px 13px;border:0;border-radius:16px;background:var(--card-2);box-shadow:inset 0 0 0 1px var(--line);cursor:pointer;text-align:left;transition:box-shadow .15s,transform .12s,background-color .15s;}
.so .who button:hover{background:#1c1c24;}
.so .who button:active{transform:scale(.98);}
.so .who button[aria-pressed=true]{background:#181820;box-shadow:inset 0 0 0 1.8px var(--ember);}
.so .who .ic{width:44px;height:44px;border-radius:12px;display:grid;place-items:center;}
.so .who .ic svg{width:34px;height:34px;shape-rendering:crispEdges;transition:transform .25s cubic-bezier(.3,1.6,.5,1);}
.so .who button:hover .ic svg, .so .who button[aria-pressed=true] .ic svg{transform:translateY(-2px) rotate(-4deg);}
.so .who b{display:block;font-size:14px;font-weight:500;color:var(--ink);}
.so .who small{display:block;margin-top:2px;font-size:11.5px;color:var(--muted);}
.so .who .ck{position:absolute;top:11px;right:11px;width:18px;height:18px;border-radius:50%;box-shadow:inset 0 0 0 1.5px rgba(255,255,255,0.28);background:transparent;display:grid;place-items:center;color:#000;transition:background-color .15s,box-shadow .15s;}
.so .who button[aria-pressed=true] .ck{background:var(--ember);box-shadow:none;}
.so .tags{display:flex;flex-wrap:wrap;gap:6px;min-height:110px;padding:9px;border-radius:12px;background:var(--card-2);box-shadow:inset 0 0 0 1px var(--line);cursor:text;align-content:flex-start;transition:box-shadow .2s;}
.so .tags:focus-within{box-shadow:inset 0 0 0 1px rgba(252,120,25,0.6), 0 0 0 3px rgba(252,120,25,0.14);}
.so .tag{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 6px 0 10px;border-radius:7px;background:var(--chip);color:var(--chip-ink);font-size:12.5px;animation:so-tagIn .22s cubic-bezier(.3,1.4,.5,1) both;}
.so .tag button{width:16px;height:16px;padding:0;border:0;border-radius:4px;background:none;display:grid;place-items:center;color:var(--chip-ink);cursor:pointer;opacity:.75;}
.so .tag button:hover{opacity:1;background:rgba(255,255,255,0.14);}
.so .tag.pending{box-shadow:0 0 0 1.5px #fb7185;}
@keyframes so-tagIn{from{opacity:0;transform:scale(.8);}}
.so .tags input{flex:1;min-width:110px;height:28px;border:0;outline:0;background:none;font-size:12.5px;color:var(--ink);padding:0 4px;}
.so .tags input::placeholder{color:var(--muted);}
.so .sg-l{margin:12px 0 7px;font-size:12px;color:var(--muted);}
.so .suggs{display:flex;flex-wrap:wrap;gap:6px;}
.so .sg{height:28px;padding:0 10px;border:0;border-radius:7px;background:var(--sugg);color:#e4e4e7;box-shadow:inset 0 0 0 1px rgba(255,255,255,0.06);font-size:12.5px;cursor:pointer;transition:background-color .15s,transform .12s,color .15s;}
.so .sg:hover{background:#252530;color:#fff;}
.so .sg:active{transform:scale(.95);}
.so .sg:disabled{opacity:.4;cursor:default;}
.so .sizes{display:grid;grid-template-columns:repeat(3, 1fr);gap:8px;}
.so .sizes button{height:38px;padding:0 10px;border:0;border-radius:10px;background:var(--card-2);box-shadow:inset 0 0 0 1px var(--line);font-size:13px;font-weight:500;color:#e4e4e7;cursor:pointer;transition:box-shadow .15s,background-color .15s,color .15s;}
.so .sizes button:hover{background:#1d1d26;}
.so .sizes button[aria-pressed=true]{background:var(--ink);color:#09090b;box-shadow:none;}
.so .row{display:flex;align-items:center;justify-content:space-between;margin-top:22px;}
.so .row .lbl{margin:0;}
.so .stepper{display:inline-flex;align-items:center;height:36px;border-radius:10px;background:var(--card-2);box-shadow:inset 0 0 0 1px var(--line);}
.so .stepper button{width:36px;height:36px;border:0;background:none;font-size:17px;cursor:pointer;border-radius:10px;color:var(--ink);}
.so .stepper button:hover{background:rgba(255,255,255,0.08);}
.so .stepper button:disabled{opacity:.3;cursor:default;}
.so .stepper output{min-width:74px;text-align:center;font-size:13px;font-weight:500;font-variant-numeric:tabular-nums;color:var(--ink);}
.so .budget{margin-top:24px;}
.so .bud-right{display:inline-flex;align-items:center;gap:8px;}
.so .bud-v{font-size:13px;font-weight:500;font-variant-numeric:tabular-nums;color:var(--ember);}
.so .subs-inp{width:92px;height:28px;padding:0 8px;border:0;border-radius:8px;background:var(--card-2);box-shadow:inset 0 0 0 1px var(--line);font-size:12px;font-variant-numeric:tabular-nums;color:var(--ink);outline:0;text-align:right;}
.so .subs-inp:focus{box-shadow:inset 0 0 0 1px rgba(252,120,25,0.65);}
.so .slider{position:relative;height:24px;margin-top:11px;border-radius:99px;background:rgba(255,255,255,0.1);touch-action:none;cursor:pointer;}
.so .slider .fill{position:absolute;left:0;top:0;bottom:0;min-width:24px;border-radius:inherit;background:linear-gradient(90deg, #b45309, var(--ember));}
.so .slider .knob{position:absolute;top:2px;width:20px;height:20px;margin-left:-22px;border-radius:50%;background:#fff;box-shadow:0 2px 6px rgba(0,0,0,0.45);display:grid;place-items:center;outline:0;transition:transform .15s;}
.so .slider .knob:focus-visible{box-shadow:0 0 0 3px rgba(252,120,25,0.45), 0 2px 6px rgba(0,0,0,0.45);}
.so .slider.drag .knob{transform:scale(1.12);}
.so .scale{display:flex;justify-content:space-between;margin-top:6px;font-size:11px;color:var(--muted);}
.so .edit-sum{display:flex;flex-wrap:wrap;gap:5px;margin-bottom:10px;}
.so .edit-sum span{height:22px;padding:0 8px;border-radius:6px;background:var(--card-2);box-shadow:inset 0 0 0 1px var(--line);font-size:11px;line-height:22px;color:var(--text);}
.so .grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;}
.so .prod{position:relative;border-radius:16px;background:var(--card-2);box-shadow:inset 0 0 0 1px var(--line);padding:8px;animation:so-tagIn .35s cubic-bezier(.3,1.3,.5,1) both;}
.so .prod .art{aspect-ratio:1.75;border-radius:11px;display:grid;place-items:center;}
.so .prod .art svg{width:38%;height:68%;transition:transform .3s cubic-bezier(.3,1.4,.5,1);}
.so .prod:hover .art svg{transform:scale(1.08) rotate(-4deg);}
.so .prod b{display:block;margin:8px 2px 2px;font-size:12.5px;font-weight:500;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.so .prod .pr{display:flex;align-items:center;justify-content:space-between;gap:4px;margin:0 2px;font-size:11px;color:var(--muted);}
.so .prod .pr .tag-txt{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.so .add{height:24px;padding:0 8px;border:0;border-radius:7px;background:rgba(255,255,255,0.12);color:#fff;font-size:11px;font-weight:500;cursor:pointer;white-space:nowrap;transition:background-color .2s,transform .1s,color .2s;}
.so .add:hover{background:rgba(255,255,255,0.2);}
.so .add:active{transform:scale(.94);}
.so .add.in{background:var(--ember);color:#09090b;}
.so .heart{position:absolute;top:14px;right:14px;width:26px;height:26px;border:0;border-radius:50%;background:rgba(12,12,16,0.75);backdrop-filter:blur(4px);display:grid;place-items:center;cursor:pointer;color:#e4e4e7;transition:transform .15s,color .2s;}
.so .heart:active{transform:scale(.85);}
.so .heart[aria-pressed=true]{color:#fb7185;}
.so .match{position:absolute;left:14px;top:14px;height:20px;padding:0 7px;border-radius:99px;background:rgba(12,12,16,0.82);font-size:10px;font-weight:600;line-height:20px;color:#fff;}
.so .bio-wrap{margin-top:12px;}
.so .bio-wrap label{display:block;margin-bottom:5px;font-size:12px;font-weight:500;color:var(--text);}
.so .foot{display:flex;justify-content:space-between;gap:10px;margin-top:18px;padding-top:16px;border-top:1px solid var(--line);}
.so .btn{height:42px;padding:0 18px;border-radius:12px;border:1px solid var(--line-strong);background:transparent;color:var(--ink);font-size:14px;font-weight:500;cursor:pointer;transition:background-color .15s,transform .12s,opacity .2s;}
.so .btn:hover{background:rgba(255,255,255,0.06);}
.so .btn:active{transform:scale(.97);}
.so .btn.dark{background:#fff;color:#09090b;border-color:#fff;box-shadow:0 0 0 2px #0e0e12, 0 0 0 3.5px rgba(255,255,255,0.35);}
.so .btn.dark:hover{background:#e4e4e7;}
.so .btn:disabled{opacity:.35;cursor:default;transform:none;}
.so .btn:focus-visible,.so .sg:focus-visible,.so .who button:focus-visible,.so .sizes button:focus-visible,.so .stepper button:focus-visible,.so .add:focus-visible,.so .heart:focus-visible,.so .tag button:focus-visible,.so .steps button:focus-visible,.so .skip-btn:focus-visible{outline:2px solid var(--ember);outline-offset:2px;}
@media (max-width:460px){.so .card{padding:20px 16px 16px;border-radius:22px;}.so .fields-row{grid-template-columns:1fr;gap:8px;}.so h1{font-size:21px;}}
@media (prefers-reduced-motion:reduce){.so,.so *,.so *::before,.so *::after{animation:none !important;transition:none !important;}}`;

export default function CreatorOnboarding({
  defaultValues,
  autofilledFromYt = false,
  subsFromYt = false,
  saving = false,
  error = null,
  onComplete,
  onSkip,
  className,
  style,
}: CreatorOnboardingProps) {
  const [step, setStep] = useState(1);
  const [dir, setDir] = useState(1);

  // Step 1
  const [name, setName] = useState(defaultValues?.name ?? "");
  const [handle, setHandle] = useState(defaultValues?.handle ?? "");
  const [formats, setFormats] = useState<CreatorFormat[]>(
    defaultValues?.formats?.length ? defaultValues.formats : ["Vlogs"],
  );
  const nameDirtyRef = useRef(false);
  const handleDirtyRef = useRef(false);

  // Step 2
  const [niches, setNiches] = useState<string[]>(
    defaultValues?.niches?.length
      ? defaultValues.niches
      : ["Storytelling", "Hot takes"],
  );
  const [draft, setDraft] = useState("");
  const [hint, setHint] = useState("");
  const [pendingDel, setPendingDel] = useState(false);
  const [lastAdded, setLastAdded] = useState<string | null>(null);

  // Step 3
  const [experienceLevel, setExperienceLevel] = useState<ExperienceLevel>(
    defaultValues?.experienceLevel ?? "new",
  );
  const [weeklyGoal, setWeeklyGoal] = useState(defaultValues?.weeklyGoal ?? 3);
  const [subscriberCount, setSubscriberCount] = useState(
    defaultValues?.subscriberCount ?? 0,
  );
  const subsDirtyRef = useRef(false);
  const [drag, setDrag] = useState(false);

  // Step 4
  const [bio, setBio] = useState(defaultValues?.bio ?? "");
  const [pinned, setPinned] = useState<string[]>([]);
  const [liked, setLiked] = useState<string[]>([]);
  const [bump, setBump] = useState(0);

  const inputRef = useRef<HTMLInputElement>(null);
  const sliderRef = useRef<HTMLDivElement>(null);
  const counterRef = useRef<HTMLSpanElement>(null);

  // Sync async autofill values from YouTube/user without clobbering user edits
  useEffect(() => {
    if (defaultValues?.name && !nameDirtyRef.current) {
      setName(defaultValues.name);
    }
  }, [defaultValues?.name]);

  useEffect(() => {
    if (defaultValues?.handle && !handleDirtyRef.current) {
      setHandle(defaultValues.handle);
    }
  }, [defaultValues?.handle]);

  useEffect(() => {
    if (
      typeof defaultValues?.subscriberCount === "number" &&
      !subsDirtyRef.current
    ) {
      setSubscriberCount(defaultValues.subscriberCount);
    }
  }, [defaultValues?.subscriberCount]);

  // Pop the pinned-hooks pill whenever pins change
  useEffect(() => {
    if (!bump || !counterRef.current) return;
    const el = counterRef.current;
    el.classList.remove("bump");
    void el.offsetWidth;
    el.classList.add("bump");
  }, [bump]);

  /* ---------- step 2 helpers ---------- */
  const has = (list: string[], s: string) =>
    list.some((x) => x.toLowerCase() === s.toLowerCase());

  const addTo = (list: string[], raw: string): string[] | null => {
    const s = raw.trim().replace(/\s+/g, " ").slice(0, 28);
    if (!s) return null;
    if (has(list, s)) {
      setHint(`“${s}” is already on your list.`);
      return null;
    }
    if (list.length >= MAXS) {
      setHint("You’ve picked 12 topics — remove one to add another.");
      return null;
    }
    setHint("");
    setPendingDel(false);
    setLastAdded(s);
    return [...list, s];
  };

  const addNiche = (raw: string) => {
    const next = addTo(niches, raw);
    if (next) setNiches(next);
    return Boolean(next);
  };

  const removeNiche = (s: string) => {
    setNiches((l) => l.filter((x) => x !== s));
    setPendingDel(false);
    setHint("");
  };

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    const v = draft;
    if ((e.key === "Enter" || e.key === ",") && v.trim()) {
      e.preventDefault();
      if (addNiche(v)) setDraft("");
    } else if (e.key === "Enter") {
      e.preventDefault();
    } else if (e.key === "Backspace" && !v && niches.length) {
      e.preventDefault();
      if (pendingDel) removeNiche(niches[niches.length - 1]);
      else setPendingDel(true);
    } else if (pendingDel) {
      setPendingDel(false);
    }
  };

  const onDraft = (v: string) => {
    if (!v.includes(",")) return setDraft(v);
    const parts = v.split(",");
    let list = niches;
    parts.slice(0, -1).forEach((p) => {
      const n = addTo(list, p);
      if (n) list = n;
    });
    if (list !== niches) setNiches(list);
    setDraft(parts[parts.length - 1]);
  };

  const full = niches.length >= MAXS;
  const hint2 =
    hint ||
    (niches.length < MINS
      ? `Add at least ${MINS} topic to continue.`
      : "Press Enter or comma to add. Double Backspace removes the last.");

  /* ---------- step 3 slider helpers ---------- */
  const setSubsFromPointer = (e: RPointerEvent) => {
    const rect = sliderRef.current!.getBoundingClientRect();
    const ratio = (e.clientX - rect.left - 12) / (rect.width - 24);
    subsDirtyRef.current = true;
    setSubscriberCount(pctToSubs(ratio));
  };

  const pct = subsToPct(subscriberCount) * 100;
  const pos = `calc(${pct}% + ${24 * (1 - pct / 100)}px)`;
  const subsText = formatSubs(subscriberCount);

  const onKnobKey = (e: KeyboardEvent) => {
    const stepSize = subscriberCount < 10000 ? 250 : subscriberCount < 25000 ? 500 : 1000;
    const deltas: Record<string, number> = {
      ArrowRight: stepSize,
      ArrowUp: stepSize,
      ArrowLeft: -stepSize,
      ArrowDown: -stepSize,
      PageUp: stepSize * 4,
      PageDown: -stepSize * 4,
    };
    const d = deltas[e.key];
    if (d) {
      e.preventDefault();
      subsDirtyRef.current = true;
      setSubscriberCount((v) => Math.max(SMIN, Math.min(SMAX, v + d)));
    } else if (e.key === "Home") {
      e.preventDefault();
      subsDirtyRef.current = true;
      setSubscriberCount(SMIN);
    } else if (e.key === "End") {
      e.preventDefault();
      subsDirtyRef.current = true;
      setSubscriberCount(SMAX);
    }
  };

  /* ---------- step 4 ---------- */
  const picks = useMemo(
    () => matchHookCards(HOOK_CARDS, formats, niches),
    [formats, niches],
  );

  const togglePin = (id: string) => {
    setPinned((curr) =>
      curr.includes(id) ? curr.filter((x) => x !== id) : [...curr, id],
    );
    setBump((b) => b + 1);
  };

  const toggleLike = (id: string) => {
    setLiked((curr) =>
      curr.includes(id) ? curr.filter((x) => x !== id) : [...curr, id],
    );
  };

  /* ---------- flow ---------- */
  const valid = (st: number) =>
    st === 1
      ? formats.length > 0
      : st === 2
        ? niches.length >= MINS
        : st === 3
          ? Boolean(experienceLevel)
          : true;

  const go = (n: number, d: number) => {
    setDir(d);
    setStep(n);
  };

  const handleNext = () => {
    if (!valid(step) || saving) return;
    if (step < 4) return go(step + 1, 1);
    void onComplete?.({
      name: name.trim(),
      handle: handle.trim(),
      formats,
      niches,
      experienceLevel,
      weeklyGoal,
      subscriberCount: Math.max(0, Math.round(subscriberCount)),
      bio: bio.trim(),
      pinnedHooks: pinned,
      likedHooks: liked,
    });
  };

  const nextLabel =
    step === 3
      ? "Preview my booth"
      : step === 4
        ? saving
          ? "Saving…"
          : "Enter Encore"
        : "Continue";

  const [title, sub] = COPY[step];

  return (
    <div className={"so" + (className ? " " + className : "")} style={style}>
      <style>{CSS}</style>
      <section className="card" aria-labelledby="so-title">
        <div className="steps" role="tablist" aria-label="Onboarding steps">
          {[1, 2, 3, 4].map((n, i) => (
            <button
              key={n}
              type="button"
              role="tab"
              aria-label={`Step ${n}`}
              aria-selected={n === step}
              disabled={n > step || saving}
              style={{ "--f": i < step ? 1 : 0 } as CSSProperties}
              onClick={() => {
                if (n < step) go(n, -1);
              }}
            />
          ))}
        </div>

        <div className="top">
          <span>
            <b>{step * 25}% of your booth</b> ready ✦
          </span>
          <span className="top-right">
            <span className="cart" ref={counterRef} aria-live="polite">
              <Bookmark width={11} height={11} aria-hidden="true" />
              <span>{pinned.length}</span>
            </span>
            {onSkip ? (
              <button
                type="button"
                className="skip-btn"
                disabled={saving}
                onClick={() => void onSkip()}
              >
                Skip
              </button>
            ) : null}
          </span>
        </div>

        <div className="badge">
          <Sparkles width={11} height={11} aria-hidden="true" />
          <span>{step === 4 ? "Your booth" : "Creator setup"}</span>
        </div>

        <h1 id="so-title">{title}</h1>
        <p className="sub">{sub}</p>

        {error ? (
          <div className="err" role="alert">
            {error}
          </div>
        ) : null}

        <div className={"stage" + (dir < 0 ? " back" : "")} aria-live="polite">
          {/* 1 · creator booth + formats */}
          <div className={"pane" + (step === 1 ? " on" : "")}>
            <div className="fields-row">
              <div className="inp-wrap">
                <label htmlFor="onb-name">Channel / name</label>
                <input
                  id="onb-name"
                  className="inp"
                  value={name}
                  placeholder="Creator or channel"
                  onChange={(e) => {
                    nameDirtyRef.current = true;
                    setName(e.target.value);
                  }}
                />
                {autofilledFromYt && !nameDirtyRef.current ? (
                  <span className="yt-note">Autofilled from YouTube</span>
                ) : null}
              </div>
              <div className="inp-wrap">
                <label htmlFor="onb-handle">Username</label>
                <input
                  id="onb-handle"
                  className="inp"
                  value={handle}
                  placeholder="@yourname"
                  onChange={(e) => {
                    handleDirtyRef.current = true;
                    setHandle(e.target.value);
                  }}
                />
              </div>
            </div>

            <div className="lbl">
              Formats you shoot <span>(pick any)</span>
            </div>
            <div className="who">
              {FORMATS.map((f) => {
                const selected = formats.includes(f.n);
                return (
                  <button
                    key={f.n}
                    type="button"
                    aria-pressed={selected}
                    onClick={() =>
                      setFormats((curr) =>
                        curr.includes(f.n)
                          ? curr.filter((x) => x !== f.n)
                          : [...curr, f.n],
                      )
                    }
                  >
                    <span className="ck" aria-hidden="true">
                      {selected ? <Check width={11} height={11} strokeWidth={2.6} /> : null}
                    </span>
                    <span className="ic" style={{ background: f.c }}>
                      <Pixel rows={PX[f.n]} />
                    </span>
                    <span>
                      <b>{f.n}</b>
                      <small>{f.d}</small>
                    </span>
                  </button>
                );
              })}
            </div>
            <div className="hint">
              {step === 1 && !formats.length
                ? "Pick at least one format to continue."
                : ""}
            </div>
          </div>

          {/* 2 · niche & style tags */}
          <div className={"pane" + (step === 2 ? " on" : "")}>
            <div className="lbl">
              <label htmlFor="so-st">
                Niche &amp; style <span>(1 to 12)</span>
              </label>
              <span className={"cnt" + (full ? " full" : "")}>
                {niches.length}/{MAXS}
              </span>
            </div>
            <div className="tags" onClick={() => inputRef.current?.focus()}>
              {niches.map((s, i) => (
                <span
                  key={s}
                  className={
                    "tag" +
                    (pendingDel && i === niches.length - 1 ? " pending" : "")
                  }
                  style={s === lastAdded ? undefined : { animation: "none" }}
                >
                  {s}
                  <button
                    type="button"
                    aria-label={`Remove ${s}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      removeNiche(s);
                      inputRef.current?.focus();
                    }}
                  >
                    <X width={11} height={11} strokeWidth={2.2} />
                  </button>
                </span>
              ))}
              <input
                id="so-st"
                ref={inputRef}
                autoComplete="off"
                aria-describedby="so-h2"
                value={draft}
                disabled={full}
                placeholder={
                  full
                    ? "That’s the maximum"
                    : niches.length
                      ? "Add another topic…"
                      : "Type a topic, press Enter"
                }
                onChange={(e) => onDraft(e.target.value)}
                onKeyDown={onKey}
                onBlur={() => {
                  if (draft.trim() && addNiche(draft)) setDraft("");
                }}
              />
            </div>
            <div className="hint" id="so-h2" aria-live="polite">
              {hint2}
            </div>
            <div className="sg-l">Popular niches:</div>
            <div className="suggs">
              {SUGG.filter((s) => !has(niches, s)).map((s) => (
                <button
                  key={s}
                  type="button"
                  className="sg"
                  disabled={full}
                  onClick={() => addNiche(s)}
                >
                  {s}
                </button>
              ))}
              {SUGG.every((s) => has(niches, s)) && (
                <span className="sg-l" style={{ margin: 0 }}>
                  All added
                </span>
              )}
            </div>
          </div>

          {/* 3 · experience, weekly goal, subscribers */}
          <div className={"pane" + (step === 3 ? " on" : "")}>
            <div className="lbl">Experience level</div>
            <div className="sizes" role="radiogroup" aria-label="Experience level">
              {EXPERIENCE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={experienceLevel === opt.id}
                  aria-pressed={experienceLevel === opt.id}
                  onClick={() => setExperienceLevel(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="row">
              <span className="lbl">
                Weekly Shorts goal <span>(target)</span>
              </span>
              <span className="stepper">
                <button
                  type="button"
                  aria-label="Fewer shorts per week"
                  disabled={weeklyGoal <= 1}
                  onClick={() => setWeeklyGoal((v) => Math.max(1, v - 1))}
                >
                  −
                </button>
                <output aria-live="polite">{weeklyGoal} / wk</output>
                <button
                  type="button"
                  aria-label="More shorts per week"
                  disabled={weeklyGoal >= 14}
                  onClick={() => setWeeklyGoal((v) => Math.min(14, v + 1))}
                >
                  +
                </button>
              </span>
            </div>

            <div className="budget">
              <div className="lbl" style={{ margin: 0 }}>
                <span>YouTube subscribers</span>
                <span className="bud-right">
                  <span className="bud-v">{subsText}</span>
                  <input
                    type="number"
                    min={0}
                    inputMode="numeric"
                    aria-label="Exact YouTube subscriber count"
                    className="subs-inp"
                    value={subscriberCount}
                    onChange={(e) => {
                      subsDirtyRef.current = true;
                      const parsed = Number.parseInt(e.target.value || "0", 10);
                      setSubscriberCount(
                        Number.isFinite(parsed) ? Math.max(0, parsed) : 0,
                      );
                    }}
                  />
                </span>
              </div>

              <div
                className={"slider" + (drag ? " drag" : "")}
                ref={sliderRef}
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  setDrag(true);
                  setSubsFromPointer(e);
                }}
                onPointerMove={(e) => {
                  if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                    setSubsFromPointer(e);
                  }
                }}
                onPointerUp={() => setDrag(false)}
                onPointerCancel={() => setDrag(false)}
              >
                <span className="fill" style={{ width: pos }} />
                <span
                  className="knob"
                  style={{ left: pos }}
                  role="slider"
                  tabIndex={0}
                  aria-label="YouTube subscriber count"
                  aria-valuemin={SMIN}
                  aria-valuemax={SMAX}
                  aria-valuenow={Math.min(SMAX, subscriberCount)}
                  aria-valuetext={`${subscriberCount.toLocaleString()} subscribers`}
                  onKeyDown={onKnobKey}
                >
                  <svg width="8" height="8" viewBox="0 0 8 8" fill="#444" aria-hidden="true">
                    <circle cx="2" cy="2" r=".9" />
                    <circle cx="6" cy="2" r=".9" />
                    <circle cx="2" cy="6" r=".9" />
                    <circle cx="6" cy="6" r=".9" />
                  </svg>
                </span>
              </div>
              <div className="scale">
                <span>0</span>
                <span>10K</span>
                <span>100K+</span>
              </div>
              {subsFromYt && !subsDirtyRef.current ? (
                <span className="yt-note">Fetched from your YouTube channel</span>
              ) : null}
            </div>
          </div>

          {/* 4 · matched starter hooks + optional bio */}
          <div className={"pane" + (step === 4 ? " on" : "")}>
            {step === 4 ? (
              <>
                <div className="edit-sum">
                  {[
                    ...formats,
                    ...niches.slice(0, 3),
                    experienceLevel[0].toUpperCase() + experienceLevel.slice(1),
                    `${weeklyGoal}/wk`,
                    `${formatSubs(subscriberCount)} subs`,
                  ].map((t, i) => (
                    <span key={i}>{t}</span>
                  ))}
                </div>

                <div className="grid">
                  {picks.map(({ x, s }, i) => {
                    const isPinned = pinned.includes(x.n);
                    const isLiked = liked.includes(x.n);
                    return (
                      <article
                        key={x.n}
                        className="prod"
                        style={{ animationDelay: `${i * 60}ms` }}
                      >
                        <div className="art" style={{ background: x.bg }}>
                          <svg viewBox="0 0 24 24" aria-hidden="true">
                            <Art a={x.a} c={x.c} />
                          </svg>
                        </div>
                        <span className="match">
                          {Math.min(99, 64 + s * 6)}% match
                        </span>
                        <button
                          type="button"
                          className="heart"
                          aria-pressed={isLiked}
                          aria-label={`${isLiked ? "Unlike" : "Like"} hook: ${x.n}`}
                          onClick={() => toggleLike(x.n)}
                        >
                          <Heart
                            width={13}
                            height={13}
                            fill={isLiked ? "currentColor" : "none"}
                            strokeWidth={2}
                          />
                        </button>
                        <b title={x.n}>{x.n}</b>
                        <div className="pr">
                          <span className="tag-txt">{x.tag}</span>
                          <button
                            type="button"
                            className={"add" + (isPinned ? " in" : "")}
                            onClick={() => togglePin(x.n)}
                          >
                            {isPinned ? "Pinned ✓" : "Pin"}
                          </button>
                        </div>
                      </article>
                    );
                  })}
                </div>

                <div className="bio-wrap">
                  <label htmlFor="onb-bio">
                    Channel bio <span style={{ color: "var(--muted)" }}>(optional)</span>
                  </label>
                  <input
                    id="onb-bio"
                    className="inp"
                    value={bio}
                    placeholder="What you make and who you make it for"
                    onChange={(e) => setBio(e.target.value)}
                  />
                </div>
              </>
            ) : null}
          </div>
        </div>

        <div className="foot">
          <button
            type="button"
            className="btn"
            disabled={step === 1 || saving}
            onClick={() => step > 1 && go(step - 1, -1)}
          >
            Back
          </button>
          <button
            type="button"
            className="btn dark"
            disabled={!valid(step) || saving}
            onClick={handleNext}
          >
            {nextLabel}
          </button>
        </div>
      </section>
    </div>
  );
}

export { CreatorOnboarding as ShopOnboarding };
