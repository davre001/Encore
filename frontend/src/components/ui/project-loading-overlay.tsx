"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Spokes } from "@/components/ui/spokes";

export interface ProjectLoadingOverlayProps {
  title?: string;
  message?: string;
}

export function ProjectLoadingOverlay({
  title,
  message = "Restoring your video, clips, and timeline...",
}: ProjectLoadingOverlayProps) {
  const [mounted, setMounted] = useState(false);
  const subtitle = title ? `Opening "${title}"...` : message;

  useEffect(() => {
    setMounted(true);
  }, []);

  if (!mounted) return null;

  return createPortal(
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      className="fixed inset-0 z-[120] flex h-dvh w-screen items-center justify-center bg-black/55 p-4 backdrop-blur-sm"
    >
      <div className="w-full max-w-xs rounded-2xl border border-white/15 bg-black/82 px-6 py-7 text-center text-white backdrop-blur-[24px] backdrop-saturate-[150%]">
        <Spokes className="mx-auto size-8 text-[#e07a38]" aria-hidden="true" />
        <p className="mt-4 text-base font-medium tracking-tight text-white">
          Loading project
        </p>
        <p className="mt-1.5 text-sm text-white/60 [overflow-wrap:anywhere]">
          {subtitle}
        </p>
      </div>
    </div>,
    document.body,
  );
}

export default ProjectLoadingOverlay;
