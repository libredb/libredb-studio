import { useEffect, useEffectEvent } from "react";

/** Calls `onShown` each time the person comes back to this tab. */
export function useShownAgain(onShown: () => void): void {
  const shown = useEffectEvent(onShown);
  useEffect(() => {
    const look = () => {
      if (document.visibilityState === "visible") shown();
    };
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, []);
}
