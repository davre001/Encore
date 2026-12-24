"use client";

import { useEffect, useRef } from "react";

/** Keep browser Back in the editor until the creator chooses how to leave. */
export function useEditorBack(onBack: () => void) {
  const callback = useRef(onBack);
  const editorUrl = useRef("");
  const editorState = useRef<Record<string, unknown>>({});
  callback.current = onBack;

  // Next.js updates its history state during the commit. Capture it afterward,
  // so returning from Home preserves the editor's router tree.
  useEffect(() => {
    editorUrl.current = window.location.href;
    editorState.current = { ...window.history.state, encoreEditorGuard: true };
  });

  useEffect(() => {
    if (!window.history.state?.encoreEditorGuard) {
      window.history.pushState(editorState.current, "", editorUrl.current);
    }
    function onPopState(event: PopStateEvent) {
      event.stopImmediatePropagation();
      window.history.pushState(editorState.current, "", editorUrl.current);
      callback.current();
    }
    window.addEventListener("popstate", onPopState, true);
    return () => window.removeEventListener("popstate", onPopState, true);
  }, []);
}
