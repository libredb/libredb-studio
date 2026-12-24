import { useEffect, useRef } from "react";

/**
 * Keeps the keyboard where the person was when the button of a request goes away with its answer: once the request has
 * ended, the first of the elements named to the returned function that takes the focus gets it.
 */
export function useKeptFocus(running: boolean): (...ids: readonly string[]) => void {
  const targets = useRef<readonly string[]>([]);
  useEffect(() => {
    if (running || targets.current.length === 0) return;
    for (const id of targets.current) {
      if (document.activeElement !== document.body) break;
      document.getElementById(id)?.focus({ preventScroll: true });
    }
    targets.current = [];
  });
  return (...ids) => {
    targets.current = ids;
  };
}
