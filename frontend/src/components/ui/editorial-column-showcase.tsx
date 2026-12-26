'use client';

import * as React from 'react';
import { ArrowDownRight } from 'lucide-react';
import { useReducedMotion } from 'motion/react';
import { cn } from '@/lib/utils';

export interface ShowcaseSection {
  id: string;
  labelTop: string;
  labelBottom: string;
  description: string;
  backgroundVideo: string;
  thumbnailVideo: string;
  objectPosition?: string;
}

export interface EditorialColumnShowcaseProps
  extends Omit<React.HTMLAttributes<HTMLElement>, 'onChange'> {
  brandName?: string;
  taglineTop?: string;
  taglineBottom?: string;
  headlineTop?: string;
  headlineBottom?: string;
  ctaLabel?: string;
  scrollHintLabel?: string;
  sections?: ShowcaseSection[];
  activeId?: string | null;
  defaultActiveId?: string | null;
  onActiveChange?: (id: string | null) => void;
  showCustomCursor?: boolean;
  theme?: 'auto' | 'light' | 'dark';
}

export const DEFAULT_SHOWCASE_SECTIONS: ShowcaseSection[] = [
  {
    id: 'moments',
    labelTop: '01',
    labelBottom: 'MOMENTS',
    description:
      'Encore watches your full take and surfaces the standout hooks, punchlines, and story beats an editor would stop on.',
    backgroundVideo: 'https://assets.mixkit.co/videos/2948/2948-720.mp4',
    thumbnailVideo: 'https://assets.mixkit.co/videos/2963/2963-720.mp4',
    objectPosition: 'center center',
  },
  {
    id: 'cut-room',
    labelTop: '02',
    labelBottom: 'CUT ROOM',
    description:
      'Reframe 16:9 studio footage into vertical 9:16 Shorts, trim beats cleanly, and polish every cut in one workspace.',
    backgroundVideo: 'https://assets.mixkit.co/videos/50610/50610-720.mp4',
    thumbnailVideo: 'https://assets.mixkit.co/videos/50605/50605-720.mp4',
    objectPosition: 'center center',
  },
  {
    id: 'captions',
    labelTop: '03',
    labelBottom: 'CAPTIONS',
    description:
      'Word-synced captions highlight every spoken beat, sized to your frame so mobile viewers stay locked in.',
    backgroundVideo: 'https://assets.mixkit.co/videos/44049/44049-720.mp4',
    thumbnailVideo: 'https://assets.mixkit.co/videos/32389/32389-720.mp4',
    objectPosition: 'center center',
  },
  {
    id: 'memory',
    labelTop: '04',
    labelBottom: 'MEMORY',
    description:
      'After your review window, Encore grades each Short against your channel median and learns what actually lands.',
    backgroundVideo: 'https://assets.mixkit.co/videos/44062/44062-720.mp4',
    thumbnailVideo: 'https://assets.mixkit.co/videos/5381/5381-720.mp4',
    objectPosition: 'center center',
  },
];

function AsteriskCursorSvg({
  className,
  style,
}: {
  className?: string;
  style?: React.CSSProperties;
}) {
  return (
    <svg
      viewBox="0 0 28 28"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      style={style}
      aria-hidden="true"
    >
      <g fill="currentColor">
        <rect x="12.1" y="2.5" width="3.8" height="23" rx="0.4" />
        <rect
          x="12.1"
          y="2.5"
          width="3.8"
          height="23"
          rx="0.4"
          transform="rotate(60 14 14)"
        />
        <rect
          x="12.1"
          y="2.5"
          width="3.8"
          height="23"
          rx="0.4"
          transform="rotate(120 14 14)"
        />
      </g>
    </svg>
  );
}

export const EditorialColumnShowcase = React.forwardRef<
  HTMLElement,
  EditorialColumnShowcaseProps
>(function EditorialColumnShowcase(
  {
    brandName = 'Encore',
    taglineTop = 'Every long take',
    taglineBottom = 'hides a hit',
    headlineTop = 'SHORTS THAT',
    headlineBottom = 'ACTUALLY LAND',
    ctaLabel = 'EXPLORE FEATURES',
    scrollHintLabel = 'Next feature',
    sections = DEFAULT_SHOWCASE_SECTIONS,
    activeId: controlledActiveId,
    defaultActiveId = null,
    onActiveChange,
    showCustomCursor = true,
    theme = 'dark',
    className,
    ...rest
  },
  forwardedRef
) {
  const prefersReducedMotion = useReducedMotion();
  const rawId = React.useId();
  const scopeId = React.useMemo(() => rawId.replace(/:/g, ''), [rawId]);

  const [mounted, setMounted] = React.useState(false);
  const [uncontrolledActiveId, setUncontrolledActiveId] = React.useState<string | null>(
    defaultActiveId
  );
  const [hoveredId, setHoveredId] = React.useState<string | null>(null);
  const [leavingId, setLeavingId] = React.useState<string | null>(null);
  const [cursorPos, setCursorPos] = React.useState({ x: -100, y: -100, visible: false });
  const [cursorPressed, setCursorPressed] = React.useState(false);

  const stageRef = React.useRef<HTMLElement | null>(null);
  const leaveTimerRef = React.useRef<number | null>(null);

  const setMergedRef = React.useCallback(
    (node: HTMLElement | null) => {
      stageRef.current = node;
      if (typeof forwardedRef === 'function') {
        forwardedRef(node);
      } else if (forwardedRef) {
        forwardedRef.current = node;
      }
    },
    [forwardedRef]
  );

  const activeId =
    controlledActiveId !== undefined ? controlledActiveId : uncontrolledActiveId;

  const updateActiveId = React.useCallback(
    (nextId: string | null) => {
      if (controlledActiveId === undefined) {
        setUncontrolledActiveId(nextId);
      }
      onActiveChange?.(nextId);
    },
    [controlledActiveId, onActiveChange]
  );

  React.useEffect(() => {
    const raf = requestAnimationFrame(() => setMounted(true));
    return () => cancelAnimationFrame(raf);
  }, []);

  React.useEffect(() => {
    return () => {
      if (leaveTimerRef.current !== null) {
        window.clearTimeout(leaveTimerRef.current);
      }
    };
  }, []);

  const safeSections = sections.length > 0 ? sections : DEFAULT_SHOWCASE_SECTIONS;
  const colCount = safeSections.length;
  const activeIndex = safeSections.findIndex((s) => s.id === activeId);
  const activeSection = activeIndex >= 0 ? safeSections[activeIndex] : null;
  const isExpanded = activeSection !== null;

  const getNextSectionId = React.useCallback(
    (currentIdx: number) => safeSections[(currentIdx + 1) % colCount].id,
    [safeSections, colCount]
  );

  const handleColumnEnter = React.useCallback(
    (id: string) => {
      if (isExpanded) return;
      if (leaveTimerRef.current !== null) {
        window.clearTimeout(leaveTimerRef.current);
      }
      if (hoveredId && hoveredId !== id) {
        setLeavingId(hoveredId);
        leaveTimerRef.current = window.setTimeout(() => {
          setLeavingId(null);
        }, 620);
      }
      setHoveredId(id);
    },
    [isExpanded, hoveredId]
  );

  const handleGridLeave = React.useCallback(() => {
    if (isExpanded) return;
    if (hoveredId) {
      setLeavingId(hoveredId);
      if (leaveTimerRef.current !== null) {
        window.clearTimeout(leaveTimerRef.current);
      }
      leaveTimerRef.current = window.setTimeout(() => {
        setLeavingId(null);
      }, 620);
    }
    setHoveredId(null);
  }, [isExpanded, hoveredId]);

  const handleSelectSection = React.useCallback(
    (id: string) => {
      updateActiveId(id);
      setHoveredId(id);
      setLeavingId(null);
    },
    [updateActiveId]
  );

  const handleCollapse = React.useCallback(() => {
    updateActiveId(null);
  }, [updateActiveId]);

  const handleExploreClick = React.useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      if (!activeSection) {
        handleSelectSection(safeSections[0].id);
      } else {
        handleSelectSection(getNextSectionId(activeIndex));
      }
    },
    [activeSection, activeIndex, safeSections, handleSelectSection, getNextSectionId]
  );

  const handleNextStory = React.useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      if (activeIndex >= 0) {
        handleSelectSection(getNextSectionId(activeIndex));
      }
    },
    [activeIndex, handleSelectSection, getNextSectionId]
  );

  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!isExpanded) return;
      if (e.key === 'Escape') {
        updateActiveId(null);
      } else if (e.key === 'ArrowRight') {
        handleSelectSection(getNextSectionId(activeIndex));
      } else if (e.key === 'ArrowLeft') {
        const prevIdx = (activeIndex + colCount - 1) % colCount;
        handleSelectSection(safeSections[prevIdx].id);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    isExpanded,
    activeIndex,
    colCount,
    safeSections,
    updateActiveId,
    handleSelectSection,
    getNextSectionId,
  ]);

  const handlePointerMove = React.useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      if (!showCustomCursor || e.pointerType !== 'mouse' || !stageRef.current) return;
      const rect = stageRef.current.getBoundingClientRect();
      setCursorPos({
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
        visible: true,
      });
    },
    [showCustomCursor]
  );

  const handlePointerLeave = React.useCallback(() => {
    setCursorPos((prev) => ({ ...prev, visible: false }));
    setCursorPressed(false);
    handleGridLeave();
  }, [handleGridLeave]);

  const getClipPath = (idx: number, id: string): string => {
    const colWidth = 100 / colCount;
    const leftPct = idx * colWidth;
    const rightPct = (colCount - 1 - idx) * colWidth;

    if (activeId === id) {
      return 'inset(0% 0% 0% 0%)';
    }
    if (activeId && activeId !== id) {
      return `inset(100% ${rightPct}% 0% ${leftPct}%)`;
    }
    if (hoveredId === id) {
      return `inset(0% ${rightPct}% 0% ${leftPct}%)`;
    }
    if (leavingId === id) {
      return `inset(0% ${rightPct}% 100% ${leftPct}%)`;
    }
    return `inset(100% ${rightPct}% 0% ${leftPct}%)`;
  };

  const themeSurfaceClasses =
    theme === 'dark'
      ? 'bg-zinc-950 text-white'
      : theme === 'light'
      ? 'bg-white text-zinc-950'
      : 'bg-white text-zinc-950 dark:bg-zinc-950 dark:text-white';

  const dividerClasses =
    theme === 'dark'
      ? 'bg-white/10'
      : theme === 'light'
      ? 'bg-zinc-200'
      : 'bg-zinc-200 dark:bg-white/10';

  const pillIdleClasses =
    theme === 'dark'
      ? 'border-white/40 text-white hover:bg-white hover:border-white hover:text-black'
      : theme === 'light'
      ? 'border-zinc-800 text-zinc-950 hover:bg-zinc-950 hover:border-zinc-950 hover:text-white'
      : 'border-zinc-800 text-zinc-950 hover:bg-zinc-950 hover:border-zinc-950 hover:text-white dark:border-white/40 dark:text-white dark:hover:bg-white dark:hover:border-white dark:hover:text-black';

  const titleIdleClasses =
    theme === 'dark'
      ? 'text-white'
      : theme === 'light'
      ? 'text-zinc-950'
      : 'text-zinc-950 dark:text-white';

  const cursorColorClasses =
    theme === 'dark'
      ? 'text-white'
      : theme === 'light'
      ? 'text-zinc-950'
      : 'text-zinc-950 dark:text-white';

  const dur = prefersReducedMotion ? '0.01ms' : undefined;

  return (
    <section
      ref={setMergedRef}
      data-scope={scopeId}
      className={cn(
        'relative w-full aspect-[648/407] overflow-hidden select-none',
        themeSurfaceClasses,
        showCustomCursor && 'md:cursor-none',
        className
      )}
      style={{
        containerType: 'inline-size',
        fontFamily: 'var(--font-sans)',
      }}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      onPointerDown={() => setCursorPressed(true)}
      onPointerUp={() => setCursorPressed(false)}
      aria-label={`${brandName} interactive feature showcase`}
      {...rest}
    >
      {/* Full-bleed Clipped Video Layers */}
      {safeSections.map((section, idx) => {
        const isActive = activeId === section.id;
        const isHovered = !isExpanded && hoveredId === section.id;
        return (
          <div
            key={section.id}
            aria-hidden="true"
            className={cn(
              'pointer-events-none absolute inset-0 overflow-hidden will-change-[clip-path]',
              isActive ? 'z-[3]' : isHovered ? 'z-[2]' : 'z-[1]'
            )}
            style={{
              clipPath: getClipPath(idx, section.id),
              transition: `clip-path ${dur ?? '720ms'} cubic-bezier(0.76, 0, 0.24, 1)`,
            }}
          >
            <video
              src={section.backgroundVideo}
              muted
              loop
              playsInline
              autoPlay={!prefersReducedMotion}
              preload="metadata"
              className="block h-full w-full object-cover"
              style={{
                objectPosition: section.objectPosition ?? 'center center',
                transform: isActive ? 'scale(1)' : 'scale(1.03)',
                transition: `transform ${dur ?? '900ms'} cubic-bezier(0.22, 1, 0.36, 1)`,
              }}
            />
          </div>
        );
      })}

      {/* Editorial Legibility Scrim */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-[4]"
        style={{
          background:
            'linear-gradient(180deg, rgba(8,8,10,0.52) 0%, rgba(8,8,10,0.22) 45%, rgba(8,8,10,0.78) 100%)',
          opacity: isExpanded ? 1 : 0,
          transition: `opacity ${dur ?? '550ms'} ease`,
        }}
      />

      {/* Vertical Grid Dividers */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-[5]"
        style={{
          opacity: isExpanded ? 0 : 1,
          transition: `opacity ${dur ?? '420ms'} ease`,
        }}
      >
        {safeSections.slice(1).map((section, i) => (
          <div
            key={section.id}
            className={cn('absolute top-0 bottom-0 w-px', dividerClasses)}
            style={{ left: `${((i + 1) * 100) / colCount}%` }}
          />
        ))}
      </div>

      {/* 4 Interactive Column Hit Areas */}
      {!isExpanded && (
        <div
          className="absolute inset-0 z-[10] grid"
          style={{ gridTemplateColumns: `repeat(${colCount}, minmax(0, 1fr))` }}
          role="list"
        >
          {safeSections.map((section) => (
            <button
              key={section.id}
              type="button"
              onMouseEnter={() => handleColumnEnter(section.id)}
              onFocus={() => handleColumnEnter(section.id)}
              onClick={() => handleSelectSection(section.id)}
              aria-label={`${section.labelTop} ${section.labelBottom}`}
              className="relative h-full w-full cursor-inherit border-0 bg-transparent text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white"
            />
          ))}
        </div>
      )}

      {/* Expanded Backdrop Click-to-Collapse */}
      {isExpanded && (
        <button
          type="button"
          onClick={handleCollapse}
          aria-label="Return to column overview"
          className="absolute inset-0 z-[18] cursor-inherit border-0 bg-transparent p-0"
        />
      )}

      {/* Top Chrome Overlay */}
      <header
        className={cn(
          'pointer-events-none absolute inset-0 z-[20] transition-colors duration-500',
          isExpanded && 'text-white'
        )}
      >
        {/* Brand Lockup */}
        <button
          type="button"
          onClick={handleCollapse}
          aria-label={`${brandName} overview`}
          className="pointer-events-auto absolute inline-flex cursor-inherit items-center border-0 bg-transparent p-0 text-current"
          style={{
            left: '2.78%',
            top: '4.18%',
            gap: '0.65cqw',
            opacity: mounted ? 1 : 0,
            transform: mounted ? 'translateY(0)' : 'translateY(6px)',
            transition: `opacity ${dur ?? '600ms'} ease 80ms, transform ${
              dur ?? '600ms'
            } cubic-bezier(0.22, 1, 0.36, 1) 80ms`,
          }}
        >
          <span
            aria-hidden="true"
            className="shrink-0 rounded-full bg-white"
            style={{ width: '0.95cqw', height: '0.95cqw' }}
          />
          <span
            style={{
              fontSize: '1.46cqw',
              fontWeight: 600,
              letterSpacing: '-0.02em',
              lineHeight: 1,
            }}
          >
            {brandName}
          </span>
        </button>

        {/* Tagline (Col 2) */}
        <p
          className="absolute m-0 text-white/80"
          style={{
            left: '27.01%',
            top: '4.18%',
            fontSize: '1.32cqw',
            fontWeight: 400,
            lineHeight: 1.28,
            letterSpacing: '-0.005em',
            opacity: mounted ? 1 : 0,
            transform: mounted ? 'translateY(0)' : 'translateY(6px)',
            transition: `opacity ${dur ?? '600ms'} ease 140ms, transform ${
              dur ?? '600ms'
            } cubic-bezier(0.22, 1, 0.36, 1) 140ms`,
          }}
        >
          {taglineTop}
          <br />
          {taglineBottom}
        </p>

        {/* Editorial Headline (Col 3-4) */}
        <div
          className="absolute"
          style={{ left: '52.78%', top: '5.41%', width: '44%' }}
        >
          <h2
            className="m-0 uppercase text-white"
            style={{
              fontSize: '3.92cqw',
              fontWeight: 600,
              lineHeight: 1.08,
              letterSpacing: '-0.02em',
            }}
          >
            <span className="block overflow-hidden">
              <span
                className="block"
                style={{
                  opacity: mounted ? 1 : 0,
                  transform: mounted ? 'translateY(0)' : 'translateY(24%)',
                  transition: `opacity ${dur ?? '700ms'} ease 120ms, transform ${
                    dur ?? '750ms'
                  } cubic-bezier(0.22, 1, 0.36, 1) 120ms`,
                }}
              >
                {headlineTop}
              </span>
            </span>
            <span className="block overflow-hidden">
              <span
                className="block"
                style={{
                  opacity: mounted ? 1 : 0,
                  transform: mounted ? 'translateY(0)' : 'translateY(24%)',
                  transition: `opacity ${dur ?? '700ms'} ease 240ms, transform ${
                    dur ?? '750ms'
                  } cubic-bezier(0.22, 1, 0.36, 1) 240ms`,
                }}
              >
                {headlineBottom}
              </span>
            </span>
          </h2>
        </div>

        {/* Pill CTA Button */}
        <button
          type="button"
          onClick={handleExploreClick}
          className={cn(
            'pointer-events-auto absolute inline-flex cursor-inherit items-center justify-center whitespace-nowrap rounded-full border uppercase transition-colors duration-300',
            isExpanded
              ? 'border-white bg-white text-black hover:border-zinc-200 hover:bg-zinc-200'
              : cn('bg-transparent', pillIdleClasses)
          )}
          style={{
            left: '52.62%',
            top: '23.59%',
            height: '2.95cqw',
            minWidth: '14.55cqw',
            padding: '0 1.45cqw',
            fontSize: '0.98cqw',
            fontWeight: 500,
            letterSpacing: '0.03em',
            opacity: mounted ? 1 : 0,
            transform: mounted ? 'scaleX(1)' : 'scaleX(0.45)',
            transformOrigin: 'left center',
            transition: `background-color 350ms ease, border-color 350ms ease, color 350ms ease, opacity ${
              dur ?? '550ms'
            } ease 320ms, transform ${dur ?? '650ms'} cubic-bezier(0.22, 1, 0.36, 1) 320ms`,
          }}
        >
          {ctaLabel}
        </button>
      </header>

      {/* Idle 4-Column Bottom Titles */}
      <div
        className="pointer-events-none absolute inset-0 z-[15]"
        aria-hidden={isExpanded}
      >
        {safeSections.map((section, idx) => (
          <div
            key={section.id}
            className={cn('absolute uppercase', titleIdleClasses)}
            style={{
              left: `${(idx * 100) / colCount + 2.78}%`,
              bottom: '6.14%',
              fontSize: '2.68cqw',
              fontWeight: 600,
              lineHeight: 1.12,
              letterSpacing: '-0.015em',
              opacity: mounted && !isExpanded ? 1 : 0,
              transform: mounted && !isExpanded ? 'translateY(0)' : 'translateY(14px)',
              transition: `opacity ${dur ?? '500ms'} ease ${
                isExpanded ? 0 : 180 + idx * 70
              }ms, transform ${dur ?? '620ms'} cubic-bezier(0.22, 1, 0.36, 1) ${
                isExpanded ? 0 : 180 + idx * 70
              }ms`,
            }}
          >
            <div>{section.labelTop}</div>
            <div>{section.labelBottom}</div>
          </div>
        ))}
      </div>

      {/* Expanded Active Title (Bottom-Left) */}
      <div
        aria-live="polite"
        className="pointer-events-none absolute z-[22] uppercase text-white"
        style={{
          left: '2.78%',
          bottom: '6.14%',
          fontSize: '3.02cqw',
          fontWeight: 600,
          lineHeight: 1.1,
          letterSpacing: '-0.015em',
          opacity: isExpanded ? 1 : 0,
          transform: isExpanded ? 'translateY(0)' : 'translateY(16px)',
          transition: `opacity ${dur ?? '550ms'} ease 160ms, transform ${
            dur ?? '650ms'
          } cubic-bezier(0.22, 1, 0.36, 1) 160ms`,
        }}
      >
        {activeSection && (
          <>
            <div>{activeSection.labelTop}</div>
            <div>{activeSection.labelBottom}</div>
          </>
        )}
      </div>

      {/* Expanded Narrative Description (Col 3 Bottom) */}
      <p
        className="pointer-events-none absolute z-[22] m-0 text-white/95"
        style={{
          left: '52.1%',
          bottom: '6.4%',
          width: '24.5%',
          fontSize: '1.24cqw',
          fontWeight: 400,
          lineHeight: 1.45,
          letterSpacing: '-0.005em',
          opacity: isExpanded ? 1 : 0,
          transform: isExpanded ? 'translateY(0)' : 'translateY(14px)',
          transition: `opacity ${dur ?? '550ms'} ease 220ms, transform ${
            dur ?? '650ms'
          } cubic-bezier(0.22, 1, 0.36, 1) 220ms`,
        }}
      >
        {activeSection ? activeSection.description : ''}
      </p>

      {/* Expanded Circular Video Preview Bubble */}
      <button
        type="button"
        onClick={handleNextStory}
        tabIndex={isExpanded ? 0 : -1}
        aria-label={
          activeSection
            ? `Next feature: ${
                safeSections[(activeIndex + 1) % colCount].labelTop
              } ${safeSections[(activeIndex + 1) % colCount].labelBottom}`
            : 'Next feature'
        }
        className={cn(
          'group absolute z-[25] cursor-inherit rounded-full border-0 bg-transparent p-0',
          isExpanded ? 'pointer-events-auto' : 'pointer-events-none'
        )}
        style={{
          left: '69.5%',
          top: '39.2%',
          width: '17.8cqw',
          height: '17.8cqw',
          opacity: isExpanded ? 1 : 0,
          transform: isExpanded ? 'scale(1)' : 'scale(0.76)',
          transition: `opacity ${dur ?? '520ms'} ease 180ms, transform ${
            dur ?? '680ms'
          } cubic-bezier(0.22, 1, 0.36, 1) 180ms`,
        }}
      >
        <div className="h-full w-full overflow-hidden rounded-full bg-zinc-900 shadow-[0_12px_32px_rgba(0,0,0,0.45)]">
          {activeSection && (
            <video
              key={activeSection.id}
              src={activeSection.thumbnailVideo}
              muted
              loop
              playsInline
              autoPlay={!prefersReducedMotion}
              preload="metadata"
              aria-label={`${activeSection.labelTop} ${activeSection.labelBottom} video preview`}
              className="block h-full w-full object-cover transition-transform duration-500 ease-out group-hover:scale-105"
            />
          )}
        </div>
        <span
          aria-hidden="true"
          className="absolute right-[1%] bottom-[2%] flex items-center justify-center rounded-full bg-white text-black shadow-md transition-transform duration-300 ease-out group-hover:translate-x-0.5 group-hover:translate-y-0.5 group-hover:scale-105"
          style={{ width: '4.35cqw', height: '4.35cqw' }}
        >
          <ArrowDownRight style={{ width: '1.75cqw', height: '1.75cqw' }} />
        </span>
      </button>

      {/* Expanded Next Feature Hint CTA (Bottom-Right) */}
      <button
        type="button"
        onClick={handleNextStory}
        tabIndex={isExpanded ? 0 : -1}
        className={cn(
          'group absolute z-[25] inline-flex cursor-inherit items-center border-0 bg-transparent p-0 text-white/95',
          isExpanded ? 'pointer-events-auto' : 'pointer-events-none'
        )}
        style={{
          right: '2.78%',
          bottom: '6.4%',
          gap: '0.45cqw',
          fontSize: '1.24cqw',
          fontWeight: 400,
          letterSpacing: '0.005em',
          opacity: isExpanded ? 1 : 0,
          transform: isExpanded ? 'translateY(0)' : 'translateY(10px)',
          transition: `opacity ${dur ?? '500ms'} ease 260ms, transform ${
            dur ?? '600ms'
          } cubic-bezier(0.22, 1, 0.36, 1) 260ms`,
        }}
      >
        <span>{scrollHintLabel}</span>
        <ArrowDownRight
          className="transition-transform duration-300 group-hover:translate-x-0.5 group-hover:translate-y-0.5"
          style={{ width: '1.25cqw', height: '1.25cqw' }}
        />
      </button>

      {/* Custom Geometric Asterisk Cursor */}
      {showCustomCursor && (
        <div
          aria-hidden="true"
          className={cn(
            'pointer-events-none absolute top-0 left-0 z-[50] hidden will-change-transform md:block',
            isExpanded ? 'text-white' : cursorColorClasses
          )}
          style={{
            width: '2.95cqw',
            height: '2.95cqw',
            opacity: cursorPos.visible ? 1 : 0,
            transform: `translate3d(${cursorPos.x}px, ${cursorPos.y}px, 0) translate(-50%, -50%)`,
            transition: 'opacity 180ms ease',
          }}
        >
          <div
            className="h-full w-full"
            style={{
              transform: cursorPressed
                ? 'scale(0.84) rotate(60deg)'
                : hoveredId || isExpanded
                ? 'scale(1.04) rotate(30deg)'
                : 'scale(1) rotate(0deg)',
              transition: `transform ${dur ?? '280ms'} cubic-bezier(0.22, 1, 0.36, 1)`,
            }}
          >
            <AsteriskCursorSvg className="h-full w-full" />
          </div>
        </div>
      )}
    </section>
  );
});

export const component = EditorialColumnShowcase;
export const Component = EditorialColumnShowcase;
export default EditorialColumnShowcase;
