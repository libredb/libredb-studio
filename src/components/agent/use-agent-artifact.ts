"use client";

import { useCallback, useRef, useState } from "react";
import { useStableCallback } from "@/hooks/use-stable-callback";
import type { AgentArtifactHydration } from "./hydration";

/** A result on its way to the bottom panel, or why it cannot be shown. */
export type ReadArtifact = { readonly shown: AgentArtifactHydration } | { readonly refused: string };

export interface AgentArtifactHolder {
  /** What the panel shows, or null for the tab's own result. */
  readonly artifact: AgentArtifactHydration | null;
  /** Shows what `reading` brings, and answers whether it did. */
  readonly show: (reading: Promise<ReadArtifact>) => Promise<boolean>;
  readonly dismiss: () => void;
}

/**
 * The one result of an answer that the shell's bottom panel shows (#329 T11). Asking for another replaces it, and
 * dismissing leaves the tab as it was, because the tab's own result was never touched.
 */
export function useAgentArtifact(options: {
  /** Called once a result is shown, so that the caller can turn to its surface. */
  readonly onShown: (surface: AgentArtifactHydration["surface"]) => void;
  readonly onError: (message: string) => void;
}): AgentArtifactHolder {
  const [artifact, setArtifact] = useState<AgentArtifactHydration | null>(null);
  /** The result asked for last is the one shown, whichever answer comes last. A failure is said also when superseded. */
  const latestAsk = useRef(0);

  const show = useStableCallback(async (reading: Promise<ReadArtifact>): Promise<boolean> => {
    latestAsk.current += 1;
    const ask = latestAsk.current;
    const read = await reading;
    if ("refused" in read) {
      options.onError(read.refused);
      return false;
    }
    if (ask !== latestAsk.current) return false;
    setArtifact(read.shown);
    options.onShown(read.shown.surface);
    return true;
  });

  /*
    Dismissing also gives up what is still being read, which would otherwise come back after the person ran a query.
    Stable, because the shell dismisses from an effect: a new identity would take the result away as it arrives.
  */
  const dismiss = useCallback(() => {
    latestAsk.current += 1;
    setArtifact(null);
  }, []);

  return { artifact, show, dismiss };
}
