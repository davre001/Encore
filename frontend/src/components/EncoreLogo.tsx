import * as React from "react";
import { cn } from "@/lib/utils";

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

const SIZE_MAP = {
  sm: { mark: 18, text: "text-[1rem]" },
  md: { mark: 22, text: "text-[1.28rem]" },
  lg: { mark: 30, text: "text-[1.65rem]" },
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
    <span
      className={cn(
        "inline-flex items-center gap-2 font-extrabold leading-none tracking-[-0.035em]",
        className,
      )}
    >
      <EncoreMark size={dims.mark} variant={variant} />
      {showWordmark ? (
        <span className={cn(dims.text, wordmarkClassName)}>Encore</span>
      ) : null}
    </span>
  );
}

export default EncoreLogo;
