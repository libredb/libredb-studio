import { useLayoutEffect, useRef } from "react";

/** Whether nothing on the page has the keyboard, or only something that was closed since. */
export function isFocusLost(): boolean {
  const { activeElement } = document;
  return activeElement === null || activeElement === document.body || activeElement.matches(":disabled");
}

/**
 * Keeps the keyboard where the person was when the button of a request goes away or is closed with its answer: once the
 * request has ended, the first of the elements named to the returned function that takes the focus gets it.
 */
export function useKeptFocus(running: boolean): (...ids: readonly string[]) => void {
  const targets = useRef<readonly string[]>([]);
  // As part of the drawing: a later effect of the drawing before a click would run after it, and take its targets away.
  useLayoutEffect(() => {
    if (running || targets.current.length === 0) return;
    for (const id of targets.current) {
      if (!isFocusLost()) break;
      document.getElementById(id)?.focus();
    }
    targets.current = [];
  });
  return (...ids) => {
    targets.current = ids;
  };
}
