import { type RefObject, useCallback, useMemo, useRef, useState } from "react";
import { AGENT_HIDDEN_KEY } from "@/lib/storage/local-storage";

/** The panel beside the editor, at 768 px and up: open, or hidden down to a strip at the edge of the window. */
export interface AgentSide {
  readonly isHidden: boolean;
  readonly onHiddenChange: (isHidden: boolean) => void;
  /** The button that is there now: the one that hides the panel, or the strip that shows it. */
  readonly toggle: RefObject<HTMLButtonElement | null>;
}

function rememberedHidden(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return localStorage.getItem(AGENT_HIDDEN_KEY) !== null;
  } catch {
    return false;
  }
}

/** A browser that refuses costs the memory and nothing else. */
function rememberHidden(isHidden: boolean): void {
  try {
    if (isHidden) localStorage.setItem(AGENT_HIDDEN_KEY, "true");
    else localStorage.removeItem(AGENT_HIDDEN_KEY);
  } catch {
    // Storage is blocked or full: the panel is hidden for this page.
  }
}

/**
 * Whether the panel is hidden. This browser remembers it. While the server lacks a model the panel holds nothing but
 * what an administrator has to set, so it begins hidden on every page, and opening it then is not remembered: the
 * panel that comes with the model is open unless somebody hid that one.
 */
export function useAgentSide(lacksModel: boolean): AgentSide {
  const [isPanelHidden, setPanelHidden] = useState(rememberedHidden);
  const [isSetupHidden, setSetupHidden] = useState(true);
  const toggle = useRef<HTMLButtonElement>(null);
  const onHiddenChange = useCallback(
    (isHidden: boolean) => {
      if (lacksModel) return setSetupHidden(isHidden);
      setPanelHidden(isHidden);
      rememberHidden(isHidden);
    },
    [lacksModel],
  );
  const isHidden = lacksModel ? isSetupHidden : isPanelHidden;
  return useMemo(() => ({ isHidden, onHiddenChange, toggle }), [isHidden, onHiddenChange]);
}
