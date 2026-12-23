/** Gives the conversation's scroll box sizes, which the DOM of the tests has none of. */
import { mock } from "bun:test";

/** An observer of sizes that reports when the test says so. */
export function plantResizeObserver(): { readonly resized: () => void; readonly made: () => number; restore(): void } {
  const real = globalThis.ResizeObserver;
  const live = new Set<ResizeObserverCallback>();
  let made = 0;
  globalThis.ResizeObserver = class {
    constructor(private readonly report: ResizeObserverCallback) {
      made += 1;
      live.add(report);
    }
    observe = mock(() => {});
    unobserve = mock(() => {});
    disconnect(): void {
      live.delete(this.report);
    }
  } as unknown as typeof ResizeObserver;
  return {
    resized: () => {
      for (const report of live) report([], {} as ResizeObserver);
    },
    made: () => made,
    restore: () => {
      globalThis.ResizeObserver = real;
    },
  };
}

export function sizeOf(box: HTMLElement, sizes: { readonly text: number; readonly box: number }): void {
  Object.defineProperty(box, "scrollHeight", { configurable: true, value: sizes.text });
  Object.defineProperty(box, "clientHeight", { configurable: true, value: sizes.box });
  let top = box.scrollTop;
  Object.defineProperty(box, "scrollTop", {
    configurable: true,
    get: () => top,
    set: (value: number) => {
      top = Math.max(0, Math.min(value, sizes.text - sizes.box));
    },
  });
}
