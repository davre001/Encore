"use client";

import { useRouter } from "next/navigation";
import { ShinyButton } from "@/components/ui/shiny-button";
import { cn } from "@/lib/utils";

interface StartProjectButtonProps {
  href?: string;
  label?: string;
  size?: "sm" | "lg";
  className?: string;
}

/**
 * Landing "Start new project" CTA rendered with ShinyButton using a burnt orange accent.
 */
export default function StartProjectButton({
  href = "/signup",
  label = "Start new project",
  size = "lg",
  className,
}: StartProjectButtonProps) {
  const router = useRouter();

  return (
    <ShinyButton
      label={label}
      onClick={() => router.push(href)}
      fillColor="rgba(0, 0, 0, 0.78)"
      labelColor="#ffffff"
      accentColor="#cc5500"
      accentSoftColor="#e07a38"
      shineColor="#e07a38"
      insetColor="#0a0a0a"
      fontWeight={300}
      fontSize="1.114rem"
      padding="1.5rem 3rem"
      cornerRadius={38}
      outerBorderColor="rgba(255, 255, 255, 0.5)"
      backdropBlur={20}
      showSpeckle={false}
      className={cn(
        size === "sm" && "!px-6 !py-3 !text-sm",
        className,
      )}
    />
  );
}
