import * as React from "react";
import { cn } from "@/lib/utils";

const WORDMARK_VIEWBOX = "-21 -229 1326 259";
const WORDMARK_ASPECT = 1326 / 259;

export interface EncoreMarkProps {
  /** Pixel width and height of the square mark. */
  size?: number;
  /**
   * default: arcs inherit currentColor, center tally dot uses burnt orange (#CC5500).
   * monochrome: arcs and center tally dot both inherit currentColor.
   * badge: obsidian rounded square (#000000, hairline border) with white arcs and burnt orange dot.
   */
  variant?: "default" | "monochrome" | "badge";
  className?: string;
}

export function EncoreMark({
  size = 22,
  variant = "default",
  className,
}: EncoreMarkProps) {
  const isBadge = variant === "badge";
  const arcColor = isBadge ? "#FFFFFF" : "currentColor";
  const dotColor = variant === "monochrome" ? "currentColor" : "#CC5500";

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      width={size}
      height={size}
      fill="none"
      aria-hidden="true"
      className={cn("shrink-0", className)}
    >
      {isBadge ? (
        <rect
          x="1"
          y="1"
          width="62"
          height="62"
          rx="14"
          fill="#000000"
          stroke="#1F1F1F"
          strokeWidth="1.5"
        />
      ) : null}
      <path
        d="M 50.32 25.33 A 19.5 19.5 0 1 1 12.57 33.70"
        stroke={arcColor}
        strokeWidth="6.4"
        strokeLinecap="butt"
      />
      <path
        d="M 15.11 22.25 A 19.5 19.5 0 0 1 43.18 16.03"
        stroke={arcColor}
        strokeWidth="6.4"
        strokeLinecap="butt"
      />
      <circle cx="32" cy="32" r="6.2" fill={dotColor} />
    </svg>
  );
}

export interface EncoreWordmarkProps {
  /** Rendered height in pixels; width scales proportionally to preserve geometry. */
  height?: number;
  className?: string;
}

/** Monoline rounded lowercase "encore" wordmark derived from the footer rally glyphs. */
export function EncoreWordmark({
  height = 18,
  className,
}: EncoreWordmarkProps) {
  const width = Math.round(height * WORDMARK_ASPECT);

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={WORDMARK_VIEWBOX}
      width={width}
      height={height}
      fill="none"
      stroke="currentColor"
      strokeWidth={34}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={cn("shrink-0", className)}
    >
      <path d="M 19 -123 L 207.37 -66.01 A 106 106 0 1 0 159.0 -5.2" />
      <path d="M 256 -208 L 246 0" />
      <path d="M 251.89 -121.74 A 78 78 0 0 1 407.8 -118.0 L 410 0" />
      <path d="M 622.6 -164.28 A 100 100 0 1 0 622.6 -35.72" />
      <circle cx={766} cy={-100} r={106} />
      <path d="M 918 -208 L 908 0" />
      <path d="M 916.31 -125.15 A 82 82 0 0 1 1032.65 -192.32" />
      <path d="M 1086 -75 L 1282.23 -116.32 A 106 106 0 1 0 1269.8 -44.0" />
    </svg>
  );
}

const SIZE_MAP = {
  sm: { mark: 18, wordmark: 14 },
  md: { mark: 22, wordmark: 17 },
  lg: { mark: 30, wordmark: 22 },
} as const;

export interface EncoreLogoProps {
  size?: "sm" | "md" | "lg";
  variant?: "default" | "monochrome" | "badge";
  showWordmark?: boolean;
  className?: string;
  wordmarkClassName?: string;
}

export function EncoreLogo({
  size = "md",
  variant = "default",
  showWordmark = true,
  className,
  wordmarkClassName,
}: EncoreLogoProps) {
  const dims = SIZE_MAP[size];

  return (
    <span className={cn("inline-flex items-center gap-2 leading-none", className)}>
      <EncoreMark size={dims.mark} variant={variant} />
      {showWordmark ? (
        <>
          <EncoreWordmark height={dims.wordmark} className={wordmarkClassName} />
          <span className="sr-only">Encore</span>
        </>
      ) : null}
    </span>
  );
}

export default EncoreLogo;
