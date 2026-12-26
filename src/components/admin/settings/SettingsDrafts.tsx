"use client";

import { createContext, type ReactNode, useContext, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";
import { onSessionEnded } from "@/lib/config/base-path";
import type { SettingsAnswer } from "@/lib/settings/answer";
import { saysWhatIsInForce, type SettingTexts } from "./setting-texts";

export interface SettingsDrafts {
  /** What was typed on Admin, Settings and is not saved. */
  readonly drafts: SettingTexts;
  /** The same at this moment, for a function that has waited for an answer. */
  readonly latest: () => SettingTexts;
  readonly change: (next: (typed: SettingTexts) => SettingTexts) => void;
  /** The answer the texts stand over, also while another section is shown; null before the first one. */
  readonly answered: () => SettingsAnswer | null;
  /** The last answer that said what is in force; null before the first one. */
  readonly lastInForce: () => SettingsAnswer | null;
  readonly keepAnswer: (answer: SettingsAnswer) => void;
  /** Whether a typed key was taken out of its field and none was typed or saved since. */
  readonly isKeyTakenOut: boolean;
  readonly tellKeyTakenOut: (isTakenOut: boolean) => void;
  /** Lets go of all of it at once, when the page is left: the browser asks about it no more and cannot bring it back. */
  readonly discard: () => void;
  /** Keeps `request` until it has ended: it goes on when the section is left. */
  readonly hold: (request: Promise<void>) => void;
  /** The request that runs, or null. */
  readonly held: () => Promise<void> | null;
  /** Has the section say itself, while it is shown, that the session has ended. */
  readonly listen: (onEnded: () => void) => () => void;
}

const ENDED_TOAST = "settings-drafts-session-ended";
const ENDED_ELSEWHERE =
  "Your session has ended. What you typed on Settings is still here: sign in again in a new tab, then come back.";

const SettingsDraftsContext = createContext<SettingsDrafts | null>(null);

/**
 * Keeps what is typed on Admin, Settings for as long as Admin is open, also while another section is shown, and with it
 * what guards it: the browser asks before the page is closed, and an ended session leaves the page where it is. The
 * texts are in the memory of the page alone.
 */
export function SettingsDraftsProvider({ children }: { children: ReactNode }) {
  const [drafts, setDrafts] = useState<SettingTexts>({});
  const [isKeyTakenOut, tellKeyTakenOut] = useState(false);
  const typed = useRef<SettingTexts>({});
  const answered = useRef<SettingsAnswer | null>(null);
  const lastInForce = useRef<SettingsAnswer | null>(null);
  const request = useRef<Promise<void> | null>(null);
  const section = useRef<(() => void) | null>(null);

  const actions = useMemo(() => {
    const change = (next: (typed: SettingTexts) => SettingTexts) => {
      typed.current = next(typed.current);
      setDrafts(typed.current);
    };
    return {
      latest: () => typed.current,
      change,
      answered: () => answered.current,
      lastInForce: () => lastInForce.current,
      keepAnswer: (answer: SettingsAnswer) => {
        answered.current = answer;
        if (saysWhatIsInForce(answer)) lastInForce.current = answer;
      },
      tellKeyTakenOut,
      discard: () =>
        flushSync(() => {
          change(() => ({}));
          tellKeyTakenOut(false);
        }),
      hold: (running: Promise<void>) => {
        request.current = running;
        void running.finally(() => {
          request.current = null;
        });
      },
      held: () => request.current,
      listen: (onEnded: () => void) => {
        section.current = onEnded;
        toast.dismiss(ENDED_TOAST);
        return () => {
          if (section.current === onEnded) section.current = null;
        };
      },
    };
  }, []);

  const hasDrafts = Object.keys(drafts).length > 0;
  useEffect(() => {
    if (!hasDrafts) return;
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", ask);
    // The browser can keep the page as it was and show it again on Back.
    window.addEventListener("pagehide", actions.discard);
    const unregister = onSessionEnded(() => {
      if (section.current !== null) section.current();
      // It stands until it is closed: the person may be in another tab when it appears.
      else toast.error(ENDED_ELSEWHERE, { id: ENDED_TOAST, duration: Number.POSITIVE_INFINITY, closeButton: true });
      return true;
    });
    return () => {
      window.removeEventListener("beforeunload", ask);
      window.removeEventListener("pagehide", actions.discard);
      unregister();
      toast.dismiss(ENDED_TOAST);
    };
  }, [hasDrafts, actions]);

  const value = useMemo(() => ({ drafts, isKeyTakenOut, ...actions }), [drafts, isKeyTakenOut, actions]);
  return <SettingsDraftsContext.Provider value={value}>{children}</SettingsDraftsContext.Provider>;
}

/** What is typed on Admin, Settings; only below `SettingsDraftsProvider`, which `AdminDashboard` renders. */
export function useSettingsDrafts(): SettingsDrafts {
  const drafts = useContext(SettingsDraftsContext);
  if (drafts === null) throw new Error("useSettingsDrafts was called outside SettingsDraftsProvider.");
  return drafts;
}
