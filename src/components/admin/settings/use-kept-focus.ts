import { useLayoutEffect, useRef } from "react";

/** Whether nothing on the page has the keyboard, or only something that was closed since. */
export function isFocusLost(): boolean {
  const { activeElement } = document;
  return activeElement === null || activeElement === document.body || activeElement.matches(":disabled");
}

const OPEN_DIALOG = ["dialog-content", "alert-dialog-content"]
  .map((slot) => `[data-slot="${slot}"][data-state="open"]`)
  .join(", ");

/** Gives the keyboard to `element`, but to nothing behind a dialog while that is open. */
export function giveFocus(element: HTMLElement | null | undefined): void {
  const dialog = document.querySelector(OPEN_DIALOG);
  if (dialog === null || dialog.contains(element ?? null)) element?.focus();
}

/**
 * Keeps the keyboard where the person was when the button of a request goes away or is closed with its answer: once the
 * request has ended, the first of the elements named to the returned function that takes the focus gets it. Over an open
 * dialog none of them does, and the dialog keeps the keyboard itself.
 */
export function useKeptFocus(running: boolean): (...ids: readonly string[]) => void {
  const targets = useRef<readonly string[]>([]);
  // As part of the drawing: a later effect of the drawing before a click would run after it, and take its targets away.
  useLayoutEffect(() => {
    if (running || targets.current.length === 0) return;
    for (const id of targets.current) {
      if (!isFocusLost()) break;
      giveFocus(document.getElementById(id));
    }
    targets.current = [];
  });
  return (...ids) => {
    targets.current = ids;
  };
}
