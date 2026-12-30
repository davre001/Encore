"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion } from "motion/react";
import {
  Check,
  ChevronDown,
  Clock,
  Film,
  Lightbulb,
  Loader2,
  Minus,
  Play,
  Sparkles,
  TriangleAlert,
} from "lucide-react";
import Reveal from "@/components/motion/Reveal";
import { Stagger, StaggerItem } from "@/components/motion/Stagger";
import { useReducedMotionSafe } from "@/components/motion/useReducedMotionSafe";
import { DUR, EASE } from "@/lib/motion";
import { ProjectLoadingOverlay } from "@/components/ui/project-loading-overlay";
import { Spokes } from "@/components/ui/spokes";
import * as api from "@/api/client";
import { useAuth } from "@/context/AuthContext";
import { loadAnalytics } from "@/lib/analyticsCache";
import { formatWhen, loadProjects, saveProjects, type Project } from "@/lib/mockProjects";
import type { AnalyticsData, FlopDiagnosis } from "@/types";
import {
  CATEGORY_LABEL,
  SORT_LABEL,
  buildHistory,
  diagnoseFlop,
  emptyOverrides,
  loadOverrides,
  saveOverrides,
  sortHistory,
  type HistoryFilter,
  type HistoryItem,
  type HistoryOverrides,
  type SortKey,
} from "@/lib/mockHistory";

const FILTERS: HistoryFilter[] = ["all", "hit", "mid", "flop", "pending", "draft"];
const SORTS: SortKey[] = ["recent", "views", "worst"];

const SKELETON_ROWS = [
  { name: "46%", meta: "30%" },
  { name: "38%", meta: "26%" },
  { name: "52%", meta: "34%" },
  { name: "34%", meta: "22%" },
  { name: "44%", meta: "28%" },
];

const VERDICT_ICON = {
  hit: Check,
  mid: Minus,
  flop: TriangleAlert,
  pending: Clock,
} as const;

function matches(item: HistoryItem, filter: HistoryFilter) {
  if (filter === "all") return true;
  if (filter === "draft") return item.category === "draft";
  return item.verdict === filter;
}

export default function History() {
  const { user } = useAuth();
  const router = useRouter();
  const reduced = useReducedMotionSafe();
  const [projects, setProjects] = useState<Project[]>([]);
  const [analytics, setAnalytics] = useState<AnalyticsData | null>(null);
  const [overrides, setOverrides] = useState<HistoryOverrides>(emptyOverrides);
  const [filter, setFilter] = useState<HistoryFilter>("all");
  const [sort, setSort] = useState<SortKey>("recent");
  const [openId, setOpenId] = useState<string | null>(null);
  const [menuId, setMenuId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [aiDiagnoses, setAiDiagnoses] = useState<Record<string, FlopDiagnosis>>({});
  const [diagnosingIds, setDiagnosingIds] = useState<Record<string, boolean>>({});
  const [openingProject, setOpeningProject] = useState<{ id: string; title: string } | null>(null);

  function openProject(item: HistoryItem) {
    if (openingProject) return;
    setMenuId(null);
    setOpeningProject({ id: item.id, title: item.title });
    router.push(`/editor?project=${item.id}`);
  }

  useEffect(() => {
    const tick = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => window.clearInterval(tick);
  }, []);

  useEffect(() => {
    setOverrides(loadOverrides());
    const cachedProjects = loadProjects();
    if (cachedProjects.length > 0) {
      setProjects(cachedProjects);
      setLoaded(true);
    }
    let cancelled = false;

    const loadProjectsList = (attempt: number) => {
      api
        .listProjects()
        .then((backendProjects) => {
          if (cancelled) return;
          const mapped: Project[] = (backendProjects ?? []).map((bp) => ({
            id: bp.id,
            name: bp.name,
            updatedAt: bp.updatedAt,
            clips:
              (bp.clips?.length || 0) +
              (bp.takeSegments?.length > 1 ? bp.takeSegments.length : 0),
            status: bp.postUrl ? bp.status : "draft",
            verdict: bp.postUrl ? (bp.verdict ?? undefined) : undefined,
            views: bp.postUrl ? (bp.views ?? undefined) : undefined,
            url: bp.postUrl ?? undefined,
            publishedAt: bp.postUrl ? (bp.createdAt ?? bp.updatedAt) : null,
          }));
          setProjects(mapped);
          try {
            saveProjects(mapped);
          } catch {
            /* ignore storage quota errors */
          }
          setLoaded(true);
        })
        .catch(() => {
          if (cancelled) return;
          if (attempt < 2) {
            window.setTimeout(() => loadProjectsList(attempt + 1), 2000 * (attempt + 1));
          } else {
            setLoaded(true);
          }
        });
    };
    let lastProjectsFetchAt = Date.now();
    loadProjectsList(0);

    const maybeRefreshProjects = (force = false) => {
      const now = Date.now();
      if (!force && now - lastProjectsFetchAt < 15_000) return;
      lastProjectsFetchAt = now;
      loadProjectsList(2);
    };

    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") maybeRefreshProjects(true);
    }, 45_000);
    const onFocus = () => maybeRefreshProjects(false);
    const onVisibility = () => {
      if (document.visibilityState === "visible") maybeRefreshProjects(false);
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);

    const cancelAnalytics = loadAnalytics(user?.id, setAnalytics);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
      cancelAnalytics();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  useEffect(() => {
    function close(e: MouseEvent) {
      const target = e.target as HTMLElement;
      if (!target.closest(".history-menu")) setMenuId(null);
    }
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, []);

  // Merge live YouTube views, verdicts, and 24h review timestamps from /api/analytics
  // into matching projects so History always agrees with Home and Analytics.
  const syncedProjects = useMemo(() => {
    if (!analytics?.posts?.length) return projects;
    const byUrl = new Map(
      analytics.posts.filter((p) => p.url).map((p) => [p.url as string, p]),
    );
    const byId = new Map(analytics.posts.map((p) => [p.id, p]));
    return projects.map((project) => {
      const live =
        (project.url ? byUrl.get(project.url) : undefined) ?? byId.get(project.id);
      if (!live) return project;
      return {
        ...project,
        name: live.title || project.name,
        updatedAt: live.publishedAt ?? project.updatedAt,
        views: live.views,
        verdict: live.verdict,
        publishedAt: live.publishedAt ?? project.publishedAt,
        reviewReadyAt: live.reviewReadyAt ?? null,
      };
    });
  }, [projects, analytics]);

  const reviewWindowHours = analytics?.summary?.reviewWindowHours ?? 24;

  const all = useMemo(
    () =>
      buildHistory(
        syncedProjects,
        overrides,
        analytics?.summary?.median,
        nowMs,
        analytics?.posts ?? [],
        reviewWindowHours,
      ),
    [syncedProjects, overrides, analytics?.summary?.median, nowMs, analytics?.posts, reviewWindowHours],
  );
  const shown = useMemo(
    () => sortHistory(all.filter((item) => matches(item, filter)), sort),
    [all, filter, sort],
  );

  const counts = useMemo(
    () =>
      FILTERS.reduce<Record<HistoryFilter, number>>(
        (acc, key) => {
          acc[key] = all.filter((item) => matches(item, key)).length;
          return acc;
        },
        { all: 0, hit: 0, mid: 0, flop: 0, pending: 0, draft: 0 },
      ),
    [all],
  );

  function toggleDiagnosis(item: HistoryItem) {
    if (openId === item.id) {
      setOpenId(null);
      return;
    }
    setOpenId(item.id);
    if (aiDiagnoses[item.id] || diagnosingIds[item.id]) return;

    setDiagnosingIds((prev) => ({ ...prev, [item.id]: true }));
    api
      .diagnoseProject(item.id)
      .then((res) => {
        setAiDiagnoses((prev) => ({ ...prev, [item.id]: res }));
      })
      .catch(() => {
        // Fallback diagnosis in render handles errors gracefully.
      })
      .finally(() => {
        setDiagnosingIds((prev) => ({ ...prev, [item.id]: false }));
      });
  }

  function persistProjects(next: Project[]) {
    setProjects(next);
    try {
      saveProjects(next);
    } catch {
      /* ignore storage quota errors */
    }
  }

  function persistOverrides(next: HistoryOverrides) {
    setOverrides(next);
    saveOverrides(next);
  }

  function startRename(item: HistoryItem) {
    setMenuId(null);
    setRenamingId(item.id);
    setDraftName(item.title);
  }

  function commitRename() {
    if (!renamingId) return;
    const name = draftName.trim();
    const item = all.find((entry) => entry.id === renamingId);

    if (name && item) {
      persistProjects(
        projects.map((project) =>
          project.id === item.id
            ? { ...project, name, updatedAt: Date.now() }
            : project,
        ),
      );
      api.updateProject(item.id, { name }).catch(() => {});
    }
    setRenamingId(null);
  }

  function remove(item: HistoryItem) {
    setMenuId(null);
    if (item.id.startsWith("proj_")) {
      persistProjects(projects.filter((project) => project.id !== item.id));
      api.deleteProject(item.id).catch(() => {});
    } else {
      persistOverrides({
        ...overrides,
        hidden: [...overrides.hidden, item.id],
      });
    }
    if (renamingId === item.id) setRenamingId(null);
    if (openId === item.id) setOpenId(null);
  }

  return (
    <main className="dash history">
      <Reveal as="header" className="dash__head">
        <div>
          <h1>History</h1>
          <p>
            Published YouTube Shorts and projects still in draft. Videos are
            reviewed {reviewWindowHours} hours after upload.
          </p>
        </div>
        <Link href="/editor" className="btn btn--primary">
          Open editor
        </Link>
      </Reveal>

      <motion.div
        className="hist__bar"
        initial={reduced ? false : { opacity: 0, y: 14 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: DUR.base, ease: EASE, delay: 0.1 }}
      >
        <div className="hist__filters" role="tablist" aria-label="Filter history">
          {FILTERS.map((key) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={filter === key}
              className={filter === key ? "chip is-on" : "chip"}
              onClick={() => setFilter(key)}
            >
              {CATEGORY_LABEL[key]}
              <em>{counts[key]}</em>
            </button>
          ))}
        </div>

        <label className="hist__sort">
          <span>Sort</span>
          <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
            {SORTS.map((key) => (
              <option key={key} value={key}>
                {SORT_LABEL[key]}
              </option>
            ))}
          </select>
        </label>
      </motion.div>

      {!loaded ? (
        <div className="hist__list" aria-hidden="true">
          {SKELETON_ROWS.map((row, index) => (
            <div key={index} className="hist__item hist__item--skeleton">
              <div className="hist__row">
                <span className="skeleton skeleton--icon" />
                <div className="row__body">
                  <span className="skeleton skeleton--line" style={{ width: row.name }} />
                  <span
                    className="skeleton skeleton--line skeleton--sm"
                    style={{ width: row.meta }}
                  />
                </div>
                <span className="skeleton skeleton--pill" />
              </div>
            </div>
          ))}
        </div>
      ) : shown.length === 0 ? (
        <section className="panel">
          <p className="panel__empty">
            Nothing here yet. Drop a long take in the editor and it will show up.
          </p>
        </section>
      ) : (
        <Stagger className="hist__list" stagger={0.04} inView={false}>
          <AnimatePresence initial={false}>
            {shown.map((item) => {
              const canDiagnose = item.verdict === "flop" || item.verdict === "mid";
              const aiDiag = aiDiagnoses[item.id];
              const isDiagnosing = Boolean(diagnosingIds[item.id]);
              const diagnosis = aiDiag ?? diagnoseFlop(item, all);
              const open = openId === item.id;
              const Icon = item.verdict ? VERDICT_ICON[item.verdict] : Film;
              const pillTone =
                item.verdict === "pending" ? "draft" : (item.verdict ?? item.category);
              const pillLabel =
                item.verdict === "pending" && filter !== "pending"
                  ? "reviewing"
                  : item.status;

              return (
                <StaggerItem
                  as="article"
                  key={item.id}
                  className={`hist__item${open ? " is-open" : ""}`}
                  exit={{ opacity: 0, x: -14, transition: { duration: DUR.fast, ease: EASE } }}
                >
                  <div className={filter === "pending" ? "hist__row hist__row--reviewing" : "hist__row"}>
                    <span
                      className={`row__icon is-${pillTone}`}
                      aria-hidden="true"
                    >
                      <Icon />
                    </span>

                    <div className="row__body">
                      {renamingId === item.id ? (
                        <input
                          value={draftName}
                          autoFocus
                          onChange={(e) => setDraftName(e.target.value)}
                          onBlur={commitRename}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") commitRename();
                            if (e.key === "Escape") setRenamingId(null);
                          }}
                        />
                      ) : (
                        <p className="row__name">{item.title}</p>
                      )}
                      <p className="row__meta">
                        {item.source}
                        {item.range ? ` · ${item.range}` : ""} · {formatWhen(item.updatedAt)}
                      </p>
                      {canDiagnose ? (
                        <button
                          type="button"
                          className={open ? "hist__why-toggle is-on" : "hist__why-toggle"}
                          aria-expanded={open}
                          onClick={() => toggleDiagnosis(item)}
                        >
                          What went wrong
                          <ChevronDown className={open ? "hist__caret is-up" : "hist__caret"} />
                        </button>
                      ) : null}
                    </div>

                    {item.views != null ? (
                      <div className="hist__views">
                        <strong>{item.views.toLocaleString()}</strong>
                        <span>views</span>
                      </div>
                    ) : (
                      <div className="hist__views" aria-hidden="true" />
                    )}

                    <span className={`pill is-${pillTone}`}>
                      {pillLabel}
                    </span>

                    <div className="hist__actions">
                      {item.category === "draft" ? (
                        <button
                          type="button"
                          className="btn btn--primary hist__resume"
                          disabled={Boolean(openingProject)}
                          onClick={() => openProject(item)}
                        >
                          {openingProject?.id === item.id ? (
                            <>
                              <Spokes className="size-3.5" aria-hidden="true" /> Opening...
                            </>
                          ) : (
                            <>
                              <Play /> Continue
                            </>
                          )}
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="btn btn--ghost hist__resume"
                          disabled={Boolean(openingProject)}
                          onClick={() => openProject(item)}
                        >
                          {openingProject?.id === item.id ? (
                            <>
                              <Spokes className="size-3.5" aria-hidden="true" /> Opening...
                            </>
                          ) : (
                            <>
                              <Play /> Resume
                            </>
                          )}
                        </button>
                      )}

                      <div className="history-menu">
                        <button
                          type="button"
                          className="history-menu__dot"
                          aria-haspopup="menu"
                          aria-expanded={menuId === item.id}
                          aria-label={`Actions for ${item.title}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            setMenuId((current) => (current === item.id ? null : item.id));
                          }}
                        >
                          <span />
                          <span />
                          <span />
                        </button>

                        <AnimatePresence>
                          {menuId === item.id ? (
                            <motion.div
                              className="history-menu__list"
                              role="menu"
                              initial={{ opacity: 0, y: -6, scale: 0.96 }}
                              animate={{ opacity: 1, y: 0, scale: 1 }}
                              exit={{ opacity: 0, y: -6, scale: 0.96 }}
                              transition={{ duration: DUR.fast, ease: EASE }}
                            >
                              {item.url ? (
                                <a
                                  role="menuitem"
                                  href={item.url}
                                  target="_blank"
                                  rel="noreferrer"
                                  onClick={() => setMenuId(null)}
                                >
                                  Visit YouTube
                                </a>
                              ) : null}
                              <button
                                type="button"
                                role="menuitem"
                                disabled={Boolean(openingProject)}
                                onClick={() => openProject(item)}
                              >
                                Resume
                              </button>
                              <button
                                type="button"
                                role="menuitem"
                                onClick={() => startRename(item)}
                              >
                                Rename
                              </button>
                              <button
                                type="button"
                                role="menuitem"
                                className="is-danger"
                                onClick={() => remove(item)}
                              >
                                Delete
                              </button>
                            </motion.div>
                          ) : null}
                        </AnimatePresence>
                      </div>
                    </div>
                  </div>

                  <AnimatePresence initial={false}>
                    {open && canDiagnose ? (
                      <motion.div
                        className="hist__why"
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: "auto", opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: DUR.base, ease: EASE }}
                      >
                        {isDiagnosing ? (
                          <div
                            className="hist__why-inner"
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: "0.65rem",
                              color: "var(--mute)",
                              fontSize: "0.88rem",
                            }}
                          >
                            <Loader2
                              size={16}
                              style={{ animation: "spin 1s linear infinite" }}
                              aria-hidden="true"
                            />
                            <span>
                              Watching the video and reviewing edit, videography,
                              lighting, scripting, and YouTube analytics…
                            </span>
                          </div>
                        ) : diagnosis ? (
                          <div className="hist__why-inner">
                            <section>
                              <h3>
                                <TriangleAlert /> What went wrong
                              </h3>
                              <ul>
                                {diagnosis.reasons.map((reason) => (
                                  <li key={reason}>{reason}</li>
                                ))}
                              </ul>
                            </section>

                            <section>
                              <h3>
                                <Lightbulb /> Possible solutions
                              </h3>
                              <ul>
                                {diagnosis.suggestions.map((suggestion) => (
                                  <li key={suggestion}>{suggestion}</li>
                                ))}
                              </ul>
                              {aiDiag?.aiImprovements && aiDiag.aiImprovements.length > 0 ? (
                                <div
                                  style={{
                                    marginTop: "0.7rem",
                                    padding: "0.55rem 0.7rem",
                                    borderRadius: "8px",
                                    background: "rgba(255, 255, 255, 0.04)",
                                    border: "1px solid var(--line)",
                                    fontSize: "0.82rem",
                                  }}
                                >
                                  <strong
                                    style={{
                                      display: "inline-flex",
                                      alignItems: "center",
                                      gap: "0.35rem",
                                      marginBottom: "0.3rem",
                                    }}
                                  >
                                    <Sparkles size={13} aria-hidden="true" />
                                    Noted by AI for future videos
                                  </strong>
                                  <ul style={{ margin: 0, paddingLeft: "1.1rem" }}>
                                    {aiDiag.aiImprovements.map((note) => (
                                      <li key={note}>{note}</li>
                                    ))}
                                  </ul>
                                </div>
                              ) : null}
                              <div
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  gap: "0.75rem",
                                  marginTop: "0.65rem",
                                }}
                              >
                                <button
                                  type="button"
                                  className="btn btn--primary btn--small"
                                  disabled={Boolean(openingProject)}
                                  onClick={() => openProject(item)}
                                >
                                  {openingProject?.id === item.id ? (
                                    <>
                                      <Spokes className="size-3.5" aria-hidden="true" /> Opening...
                                    </>
                                  ) : (
                                    <>
                                      <Play /> Resume
                                    </>
                                  )}
                                </button>
                                {aiDiag?.watchedVideo ? (
                                  <span
                                    style={{
                                      display: "inline-flex",
                                      alignItems: "center",
                                      gap: "0.3rem",
                                      fontSize: "0.75rem",
                                      color: "var(--mute)",
                                    }}
                                  >
                                    <Sparkles size={13} aria-hidden="true" />
                                    AI watched video &amp; analytics
                                  </span>
                                ) : null}
                              </div>
                            </section>
                          </div>
                        ) : null}
                      </motion.div>
                    ) : null}
                  </AnimatePresence>
                </StaggerItem>
              );
            })}
          </AnimatePresence>
        </Stagger>
      )}
      {openingProject ? (
        <ProjectLoadingOverlay title={openingProject.title} />
      ) : null}
    </main>
  );
}
