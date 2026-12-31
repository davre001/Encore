"use client";

import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import { Lock, X } from "lucide-react";
import { EncoreMark } from "@/components/EncoreLogo";
import { Spokes } from "@/components/ui/spokes";
import type { ExperienceLevel } from "@/types";

/* ---------- types ---------- */
export type CreatorOnboardingResult = {
  name: string;
  niches: string[];
  experienceLevel: ExperienceLevel;
  subscriberCount: number | null;
};

export type CreatorOnboardingProps = {
  defaultValues?: Partial<{
    name: string;
    niches: string[];
    experienceLevel: ExperienceLevel;
  }>;
  initialStep?: 1 | 2;
  ytConnected?: boolean;
  ytChannelTitle?: string | null;
  ytSubscriberCount?: number | null;
  ytOauthReady?: boolean;
  connectingYt?: boolean;
  onConnectYouTube?: (draft: { name: string; niches: string[] }) => void | Promise<void>;
  saving?: boolean;
  error?: string | null;
  onComplete?: (result: CreatorOnboardingResult) => void | Promise<void>;
  onSkip?: () => void | Promise<void>;
  className?: string;
  style?: CSSProperties;
};

/* ---------- copy & options ---------- */
const COPY: Record<1 | 2, [string, string]> = {
  1: [
    "Set up your channel",
    "Add your channel name and pick up to 3 niches so Encore tunes every cut.",
  ],
  2: [
    "Calibrate your baseline",
    "Set your stage and sync your real subscriber count from YouTube.",
  ],
};

const MAX_NICHES = 3;
const MIN_NICHES = 1;

const EXPERIENCE_OPTIONS: { id: ExperienceLevel; label: string }[] = [
  { id: "new", label: "New" },
  { id: "intermediate", label: "Intermediate" },
  { id: "expert", label: "Expert" },
];

const NICHE_SUGGESTIONS = [
  "Tech & Reviews",
  "Vlogs & Lifestyle",
  "Gaming",
  "Podcasts & Interviews",
  "Comedy",
  "Education",
  "Fitness",
  "Finance",
  "Design",
  "Music",
  "Travel",
  "Tutorials",
];

/* ---------- monochrome black & white glass morphism stylesheet ---------- */
const CSS = `.eo, .eo *{box-sizing:border-box;}
.eo{
  display:flex;
  justify-content:center;
  width:100%;
  font-family:var(--font-inter),Inter,system-ui,sans-serif;
  color:#ffffff;
  -webkit-font-smoothing:antialiased;
}
.eo button, .eo input{font:inherit;color:inherit;}
.eo .card{
  width:min(100%, 448px);
  padding:24px 26px 22px;
  border-radius:20px;
  border:1px solid rgba(255,255,255,0.16);
  background:rgba(0,0,0,0.72);
  backdrop-filter:blur(24px) saturate(150%);
  -webkit-backdrop-filter:blur(24px) saturate(150%);
  box-shadow:0 24px 64px -20px rgba(0,0,0,0.92);
  color:#ffffff;
  overflow:hidden;
}
.eo .steps{
  display:grid;
  grid-template-columns:repeat(2, 1fr);
  gap:6px;
}
.eo .steps button{
  height:4px;
  padding:0;
  border:0;
  border-radius:999px;
  background:rgba(255,255,255,0.14);
  position:relative;
  overflow:hidden;
  cursor:pointer;
}
.eo .steps button:disabled{cursor:default;}
.eo .steps button::after{
  content:"";
  position:absolute;
  inset:0;
  border-radius:inherit;
  background:#ffffff;
  transform:scaleX(var(--f, 0));
  transform-origin:left;
  transition:transform .38s cubic-bezier(.22,1,.36,1);
}
.eo .top{
  display:flex;
  align-items:center;
  justify-content:space-between;
  gap:10px;
  margin-top:14px;
}
.eo .step-meta{
  display:inline-flex;
  align-items:center;
  gap:8px;
  font-size:12px;
  font-weight:500;
  color:rgba(255,255,255,0.68);
  letter-spacing:0.01em;
}
.eo .skip-btn{
  border:0;
  background:none;
  padding:4px 6px;
  font-size:12px;
  font-weight:500;
  color:rgba(255,255,255,0.52);
  cursor:pointer;
  transition:color .16s ease;
}
.eo .skip-btn:hover:not(:disabled){color:#ffffff;}
.eo .skip-btn:disabled{opacity:.4;cursor:default;}
.eo h1{
  margin:20px 0 6px;
  text-align:center;
  font-size:24px;
  font-weight:600;
  letter-spacing:-0.03em;
  color:#ffffff;
}
.eo .sub{
  margin:0 auto;
  max-width:348px;
  text-align:center;
  font-size:13.5px;
  line-height:1.48;
  color:rgba(255,255,255,0.6);
}
.eo .err{
  margin:14px 0 0;
  padding:10px 12px;
  border-radius:10px;
  border:1px solid rgba(255,255,255,0.28);
  background:rgba(255,255,255,0.06);
  color:#ffffff;
  font-size:12.5px;
  line-height:1.4;
  text-align:center;
}
.eo .stage{
  position:relative;
  margin-top:22px;
  min-height:242px;
}
.eo .pane{display:none;}
.eo .pane.on{
  display:flex;
  flex-direction:column;
  gap:18px;
  animation:eo-inR .28s cubic-bezier(.22,1,.36,1);
}
.eo .stage.back .pane.on{animation-name:eo-inL;}
@keyframes eo-inR{from{opacity:0;transform:translateX(18px);}}
@keyframes eo-inL{from{opacity:0;transform:translateX(-18px);}}
.eo .field{display:flex;flex-direction:column;gap:7px;}
.eo .lbl{
  display:flex;
  align-items:baseline;
  justify-content:space-between;
  gap:8px;
  font-size:12.5px;
  font-weight:500;
  color:rgba(255,255,255,0.9);
}
.eo .lbl .cnt{
  font-size:11.5px;
  font-variant-numeric:tabular-nums;
  color:rgba(255,255,255,0.5);
}
.eo .inp{
  width:100%;
  height:42px;
  padding:0 12px;
  border-radius:10px;
  border:1px solid rgba(255,255,255,0.16);
  background:rgba(0,0,0,0.48);
  font-size:13.5px;
  color:#ffffff;
  outline:0;
  transition:border-color .16s ease, background-color .16s ease;
}
.eo .inp::placeholder{color:rgba(255,255,255,0.36);}
.eo .inp:focus{
  border-color:#ffffff;
  background:rgba(0,0,0,0.68);
}
.eo .meta-note{
  display:inline-flex;
  align-items:center;
  gap:5px;
  font-size:11.5px;
  color:rgba(255,255,255,0.56);
}
.eo .tags{
  display:flex;
  flex-wrap:wrap;
  gap:6px;
  min-height:46px;
  padding:7px 8px;
  border-radius:10px;
  border:1px solid rgba(255,255,255,0.16);
  background:rgba(0,0,0,0.48);
  cursor:text;
  align-items:center;
  transition:border-color .16s ease;
}
.eo .tags:focus-within{border-color:#ffffff;}
.eo .tag{
  display:inline-flex;
  align-items:center;
  gap:5px;
  height:28px;
  padding:0 6px 0 10px;
  border-radius:7px;
  background:#ffffff;
  color:#000000;
  font-size:12px;
  font-weight:500;
  animation:eo-pop .18s cubic-bezier(.22,1,.36,1) both;
}
@keyframes eo-pop{from{opacity:0;transform:scale(.9);}}
.eo .tag button{
  width:16px;
  height:16px;
  padding:0;
  border:0;
  border-radius:4px;
  background:transparent;
  color:#000000;
  display:grid;
  place-items:center;
  cursor:pointer;
  opacity:.72;
}
.eo .tag button:hover{opacity:1;background:rgba(0,0,0,0.08);}
.eo .tag.pending{box-shadow:0 0 0 1.5px rgba(255,255,255,0.7);}
.eo .tags input{
  flex:1;
  min-width:110px;
  height:28px;
  padding:0 4px;
  border:0;
  outline:0;
  background:transparent;
  font-size:13px;
  color:#ffffff;
}
.eo .tags input::placeholder{color:rgba(255,255,255,0.36);}
.eo .suggs{
  display:flex;
  flex-wrap:wrap;
  gap:6px;
}
.eo .sg{
  height:29px;
  padding:0 11px;
  border-radius:8px;
  border:1px solid rgba(255,255,255,0.14);
  background:rgba(255,255,255,0.03);
  color:rgba(255,255,255,0.82);
  font-size:12px;
  font-weight:500;
  cursor:pointer;
  transition:background-color .15s ease, color .15s ease, border-color .15s ease;
}
.eo .sg:hover:not(:disabled){
  background:rgba(255,255,255,0.1);
  border-color:rgba(255,255,255,0.28);
  color:#ffffff;
}
.eo .sg:disabled{opacity:.35;cursor:default;}
.eo .hint{
  min-height:15px;
  font-size:11.5px;
  color:rgba(255,255,255,0.48);
}
.eo .exp-tabs{
  display:grid;
  grid-template-columns:repeat(3, 1fr);
  gap:4px;
  padding:4px;
  border-radius:12px;
  border:1px solid rgba(255,255,255,0.14);
  background:rgba(0,0,0,0.55);
}
.eo .exp-tabs button{
  height:36px;
  padding:0 10px;
  border:0;
  border-radius:8px;
  background:transparent;
  color:rgba(255,255,255,0.68);
  font-size:13px;
  font-weight:500;
  cursor:pointer;
  transition:background-color .16s ease, color .16s ease;
}
.eo .exp-tabs button:hover{
  background:rgba(255,255,255,0.08);
  color:#ffffff;
}
.eo .exp-tabs button[aria-checked=true]{
  background:#ffffff;
  color:#000000;
  font-weight:600;
}
.eo .yt-box{
  display:flex;
  flex-direction:column;
  gap:12px;
  padding:14px 15px;
  border-radius:12px;
  border:1px solid rgba(255,255,255,0.14);
  background:rgba(0,0,0,0.52);
}
.eo .yt-row{
  display:flex;
  align-items:center;
  justify-content:space-between;
  gap:12px;
}
.eo .yt-main{
  display:flex;
  flex-direction:column;
  gap:3px;
  min-width:0;
}
.eo .yt-count{
  font-family:var(--font-geist-mono),ui-monospace,monospace;
  font-size:20px;
  font-weight:600;
  letter-spacing:-0.02em;
  color:#ffffff;
  line-height:1.1;
}
.eo .yt-channel{
  font-size:12px;
  color:rgba(255,255,255,0.58);
  white-space:nowrap;
  overflow:hidden;
  text-overflow:ellipsis;
}
.eo .yt-connect-btn{
  display:inline-flex;
  align-items:center;
  justify-content:center;
  gap:6px;
  height:36px;
  padding:0 14px;
  border-radius:9px;
  border:1px solid #ffffff;
  background:#ffffff;
  color:#000000;
  font-size:12.5px;
  font-weight:600;
  white-space:nowrap;
  cursor:pointer;
  transition:background-color .16s ease, opacity .16s ease;
}
.eo .yt-connect-btn:hover:not(:disabled){background:#e4e4e7;}
.eo .yt-connect-btn:disabled{opacity:.5;cursor:default;}
.eo .yt-lock-badge{
  display:inline-flex;
  align-items:center;
  gap:5px;
  padding:4px 9px;
  border-radius:999px;
  border:1px solid rgba(255,255,255,0.16);
  background:rgba(255,255,255,0.06);
  font-size:11px;
  font-weight:500;
  color:rgba(255,255,255,0.78);
  white-space:nowrap;
}
.eo .foot{
  display:flex;
  align-items:center;
  justify-content:space-between;
  gap:10px;
  margin-top:20px;
  padding-top:16px;
  border-top:1px solid rgba(255,255,255,0.12);
}
.eo .btn{
  height:40px;
  padding:0 18px;
  border-radius:10px;
  border:1px solid rgba(255,255,255,0.18);
  background:transparent;
  color:#ffffff;
  font-size:13.5px;
  font-weight:500;
  cursor:pointer;
  transition:background-color .15s ease, border-color .15s ease, opacity .15s ease;
}
.eo .btn:hover:not(:disabled){
  background:rgba(255,255,255,0.08);
  border-color:rgba(255,255,255,0.34);
}
.eo .btn.primary{
  display:inline-flex;
  align-items:center;
  justify-content:center;
  gap:7px;
  background:#ffffff;
  color:#000000;
  border-color:#ffffff;
  font-weight:600;
}
.eo .btn.primary:hover:not(:disabled){
  background:#e4e4e7;
  border-color:#e4e4e7;
}
.eo .btn:disabled{opacity:.38;cursor:default;}
.eo button:focus-visible, .eo .inp:focus-visible{
  outline:2px solid #ffffff;
  outline-offset:2px;
}
@media (max-width:460px){
  .eo .card{padding:20px 18px 18px;border-radius:18px;}
  .eo h1{font-size:21px;}
  .eo .yt-row{flex-direction:column;align-items:flex-start;}
  .eo .yt-connect-btn{width:100%;}
}
@media (prefers-reduced-motion:reduce){
  .eo, .eo *, .eo *::before, .eo *::after{animation:none !important;transition:none !important;}
}`;

export default function CreatorOnboarding({
  defaultValues,
  initialStep = 1,
  ytConnected = false,
  ytChannelTitle = null,
  ytSubscriberCount = null,
  ytOauthReady = true,
  connectingYt = false,
  onConnectYouTube,
  saving = false,
  error = null,
  onComplete,
  onSkip,
  className,
  style,
}: CreatorOnboardingProps) {
  const [step, setStep] = useState<1 | 2>(initialStep);
  const [dir, setDir] = useState(1);

  const [name, setName] = useState(defaultValues?.name ?? "");
  const nameDirtyRef = useRef(false);

  const [niches, setNiches] = useState<string[]>(
    defaultValues?.niches?.length ? defaultValues.niches.slice(0, MAX_NICHES) : [],
  );
  const nichesDirtyRef = useRef(false);
  const [draft, setDraft] = useState("");
  const [hint, setHint] = useState("");
  const [pendingDel, setPendingDel] = useState(false);

  const [experienceLevel, setExperienceLevel] = useState<ExperienceLevel>(
    defaultValues?.experienceLevel ?? "new",
  );

  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setStep(initialStep);
  }, [initialStep]);

  useEffect(() => {
    if (defaultValues?.name && !nameDirtyRef.current) {
      setName(defaultValues.name);
    }
  }, [defaultValues?.name]);

  useEffect(() => {
    if (defaultValues?.niches?.length && !nichesDirtyRef.current) {
      setNiches(defaultValues.niches.slice(0, MAX_NICHES));
    }
  }, [defaultValues?.niches]);

  useEffect(() => {
    if (defaultValues?.experienceLevel) {
      setExperienceLevel(defaultValues.experienceLevel);
    }
  }, [defaultValues?.experienceLevel]);

  const has = (list: string[], s: string) =>
    list.some((x) => x.toLowerCase() === s.toLowerCase());

  const addTo = (list: string[], raw: string): string[] | null => {
    const s = raw.trim().replace(/\s+/g, " ").slice(0, 28);
    if (!s) return null;
    if (has(list, s)) {
      setHint(`"${s}" is already added.`);
      return null;
    }
    if (list.length >= MAX_NICHES) {
      setHint(`You can pick up to ${MAX_NICHES} niches.`);
      return null;
    }
    setHint("");
    setPendingDel(false);
    return [...list, s];
  };

  const addNiche = (raw: string) => {
    const next = addTo(niches, raw);
    if (next) {
      nichesDirtyRef.current = true;
      setNiches(next);
    }
    return Boolean(next);
  };

  const removeNiche = (s: string) => {
    nichesDirtyRef.current = true;
    setNiches((l) => l.filter((x) => x !== s));
    setPendingDel(false);
    setHint("");
  };

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if ((e.key === "Enter" || e.key === ",") && draft.trim()) {
      e.preventDefault();
      if (addNiche(draft)) setDraft("");
    } else if (e.key === "Enter") {
      e.preventDefault();
    } else if (e.key === "Backspace" && !draft && niches.length) {
      e.preventDefault();
      if (pendingDel) removeNiche(niches[niches.length - 1]);
      else setPendingDel(true);
    } else if (pendingDel) {
      setPendingDel(false);
    }
  };

  const onDraft = (v: string) => {
    if (!v.includes(",")) {
      setDraft(v);
      return;
    }
    const parts = v.split(",");
    let list = niches;
    parts.slice(0, -1).forEach((p) => {
      const next = addTo(list, p);
      if (next) list = next;
    });
    if (list !== niches) {
      nichesDirtyRef.current = true;
      setNiches(list);
    }
    setDraft(parts[parts.length - 1]);
  };

  const full = niches.length >= MAX_NICHES;
  const nicheHint =
    hint ||
    (niches.length < MIN_NICHES
      ? "Pick at least 1 niche to continue."
      : "Press Enter to add a custom niche, or tap a suggestion.");

  const valid = (st: 1 | 2) =>
    st === 1
      ? name.trim().length > 0 && niches.length >= MIN_NICHES
      : Boolean(experienceLevel);

  const go = (target: 1 | 2, direction: number) => {
    setDir(direction);
    setStep(target);
  };

  const handleNext = () => {
    if (!valid(step) || saving) return;
    if (step === 1) {
      go(2, 1);
      return;
    }
    void onComplete?.({
      name: name.trim(),
      niches,
      experienceLevel,
      subscriberCount:
        ytConnected && typeof ytSubscriberCount === "number"
          ? Math.max(0, Math.round(ytSubscriberCount))
          : null,
    });
  };

  const [title, sub] = COPY[step];
  const hasSyncedSubs = ytConnected && typeof ytSubscriberCount === "number";

  return (
    <div className={"eo" + (className ? " " + className : "")} style={style}>
      <style>{CSS}</style>
      <section className="card" role="dialog" aria-modal="true" aria-labelledby="eo-title">
        <div className="steps" role="tablist" aria-label="Onboarding steps">
          {([1, 2] as const).map((n, i) => (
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
          <span className="step-meta">
            <EncoreMark size={18} variant="monochrome" />
            <span>Step {step} of 2</span>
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
        </div>

        <h1 id="eo-title">{title}</h1>
        <p className="sub">{sub}</p>

        {error ? (
          <div className="err" role="alert">
            {error}
          </div>
        ) : null}

        <div className={"stage" + (dir < 0 ? " back" : "")} aria-live="polite">
          {/* Step 1: Channel name and niche */}
          <div className={"pane" + (step === 1 ? " on" : "")}>
            <div className="field">
              <label htmlFor="onb-name" className="lbl">
                <span>Channel or creator name</span>
              </label>
              <input
                id="onb-name"
                className="inp"
                value={name}
                placeholder="Your channel name"
                autoComplete="name"
                onChange={(e) => {
                  nameDirtyRef.current = true;
                  setName(e.target.value);
                }}
              />
              {ytConnected && ytChannelTitle && !nameDirtyRef.current ? (
                <span className="meta-note">
                  <Lock size={11} aria-hidden="true" />
                  Synced from YouTube
                </span>
              ) : null}
            </div>

            <div className="field">
              <div className="lbl">
                <label htmlFor="onb-niche">Niche</label>
                <span className="cnt">
                  {niches.length}/{MAX_NICHES}
                </span>
              </div>
              <div className="tags" onClick={() => inputRef.current?.focus()}>
                {niches.map((s, i) => (
                  <span
                    key={s}
                    className={
                      "tag" + (pendingDel && i === niches.length - 1 ? " pending" : "")
                    }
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
                      <X size={11} strokeWidth={2.4} aria-hidden="true" />
                    </button>
                  </span>
                ))}
                <input
                  id="onb-niche"
                  ref={inputRef}
                  autoComplete="off"
                  value={draft}
                  disabled={full}
                  placeholder={full ? "Limit reached" : "Type a niche..."}
                  onChange={(e) => onDraft(e.target.value)}
                  onKeyDown={onKey}
                  onBlur={() => {
                    if (draft.trim() && addNiche(draft)) setDraft("");
                  }}
                />
              </div>

              <div className="suggs">
                {NICHE_SUGGESTIONS.filter((s) => !has(niches, s)).map((s) => (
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
              </div>
              <div className="hint" aria-live="polite">
                {nicheHint}
              </div>
            </div>
          </div>

          {/* Step 2: Experience level and read-only YouTube subscribers */}
          <div className={"pane" + (step === 2 ? " on" : "")}>
            <div className="field">
              <span className="lbl">Experience level</span>
              <div className="exp-tabs" role="radiogroup" aria-label="Experience level">
                {EXPERIENCE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    role="radio"
                    aria-checked={experienceLevel === opt.id}
                    onClick={() => setExperienceLevel(opt.id)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="field">
              <span className="lbl">YouTube subscribers</span>
              <div className="yt-box" aria-readonly="true">
                {hasSyncedSubs ? (
                  <>
                    <div className="yt-row">
                      <div className="yt-main">
                        <span className="yt-count">
                          {ytSubscriberCount.toLocaleString()}
                        </span>
                        <span className="yt-channel">
                          {ytChannelTitle || "Connected YouTube channel"}
                        </span>
                      </div>
                      <span className="yt-lock-badge">
                        <Lock size={11} aria-hidden="true" />
                        Read-only
                      </span>
                    </div>
                    <span className="meta-note">
                      <Lock size={11} aria-hidden="true" />
                      Synced directly from your YouTube account and cannot be edited.
                    </span>
                  </>
                ) : (
                  <>
                    <div className="yt-row">
                      <div className="yt-main">
                        <span className="yt-count">0</span>
                        <span className="yt-channel">Not connected yet</span>
                      </div>
                      {onConnectYouTube ? (
                        <button
                          type="button"
                          className="yt-connect-btn"
                          disabled={connectingYt || saving || !ytOauthReady}
                          onClick={() =>
                            void onConnectYouTube({
                              name: name.trim(),
                              niches,
                            })
                          }
                        >
                          {connectingYt ? (
                            <>
                              <Spokes className="size-3.5" aria-hidden="true" />
                              Connecting
                            </>
                          ) : (
                            "Connect YouTube"
                          )}
                        </button>
                      ) : null}
                    </div>
                    <span className="meta-note">
                      <Lock size={11} aria-hidden="true" />
                      {ytOauthReady
                        ? "Pulled automatically from YouTube once connected. You can also connect later in Settings."
                        : "Synced automatically from YouTube once OAuth is configured."}
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>

        <div className="foot">
          <button
            type="button"
            className="btn"
            disabled={step === 1 || saving}
            onClick={() => {
              if (step === 2) go(1, -1);
            }}
          >
            Back
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!valid(step) || saving}
            onClick={handleNext}
          >
            {saving ? (
              <>
                <Spokes className="size-3.5" aria-hidden="true" />
                Saving
              </>
            ) : step === 1 ? (
              "Continue"
            ) : (
              "Enter Encore"
            )}
          </button>
        </div>
      </section>
    </div>
  );
}

export { CreatorOnboarding as ShopOnboarding };
