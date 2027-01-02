"use client";

import { createContext, type ReactNode, useContext, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { EnginesContext, useEnginesState } from "@/hooks/use-engines";
import { onSessionEnded, reportSessionEnded } from "@/lib/config/base-path";
import type { HeldTicks } from "./engines-model";

export interface EngineTicks {
  /** What was ticked or unticked under Admin, Engines and is not saved, or null. */
  readonly held: HeldTicks | null;
  /** The same at this moment, for a function that has waited for an answer. */
  readonly latest: () => HeldTicks | null;
  readonly hold: (held: HeldTicks | null) => void;
  /** Lets go of them at once, when the page is left: the browser asks about them no more and cannot bring them back. */
  readonly discard: () => void;
}

const EngineTicksContext = createContext<EngineTicks | null>(null);

/**
 * Keeps the ticks of Admin, Engines and what the page reads and saves (`useEngines`) for as long as Admin is open, also
 * while another section is shown, and has the browser ask before the page is closed over the ticks. They are quickly made
 * again, so an ended session drops them and goes to sign in.
 */
export function EngineTicksProvider({ children }: { children: ReactNode }) {
  const [held, setHeld] = useState<HeldTicks | null>(null);
  const current = useRef<HeldTicks | null>(null);

  const actions = useMemo(() => {
    const hold = (next: HeldTicks | null) => {
      current.current = next;
      setHeld(next);
    };
    return { latest: () => current.current, hold, discard: () => flushSync(() => hold(null)) };
  }, []);

  const hasTicks = held !== null;
  useEffect(() => {
    if (!hasTicks) return;
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", ask);
    window.addEventListener("pagehide", actions.discard);
    const unregister = onSessionEnded(() => {
      // Only the handler registered last is called, so this one goes before it hands on.
      unregister();
      actions.discard();
      return reportSessionEnded();
    });
    return () => {
      window.removeEventListener("beforeunload", ask);
      window.removeEventListener("pagehide", actions.discard);
      unregister();
    };
  }, [hasTicks, actions]);

  const ticks = useMemo(() => ({ held, ...actions }), [held, actions]);
  const engines = useEnginesState(ticks);
  return (
    <EngineTicksContext.Provider value={ticks}>
      <EnginesContext.Provider value={engines}>{children}</EnginesContext.Provider>
    </EngineTicksContext.Provider>
  );
}

/** What is ticked under Admin, Engines; only below `EngineTicksProvider`, which `AdminDashboard` renders. */
export function useEngineTicks(): EngineTicks {
  const ticks = useContext(EngineTicksContext);
  if (ticks === null) throw new Error("useEngineTicks was called outside EngineTicksProvider.");
  return ticks;
}
