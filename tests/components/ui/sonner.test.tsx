import "../../setup-dom";
import { mockToaster } from "../../helpers/mock-sonner";

import { afterEach, expect, spyOn, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { Toaster } from "@/components/ui/sonner";

const realMatchMedia = window.matchMedia;
let atWidth: ReturnType<typeof spyOn> | undefined;
afterEach(() => {
  cleanup();
  atWidth?.mockRestore();
  mockToaster.mockClear();
});

/** What sonner is given in a window under 768 px, or in a wider one. */
function given(isPhone: boolean): Record<string, unknown> {
  atWidth = spyOn(window, "matchMedia").mockImplementation((query) => {
    const list = realMatchMedia.call(window, query);
    Object.defineProperty(list, "matches", { value: isPhone });
    return list;
  });
  render(<Toaster />);
  return mockToaster.mock.lastCall![0];
}

/** The agent's question box and its Send are at the bottom right, and the tabs, RUN and the user menu at the top (#3892). */
test("beside a panel, toasts stand over the foot of the sidebar", () => {
  expect(given(false)).toMatchObject({ position: "bottom-left" });
});

/** sonner takes `mobileOffset` up to 600 px and `offset` above, and the phone's layout goes up to 767. */
test("on a phone they start below RUN and the sheet's New and Close, at every width of its layout", () => {
  expect(given(true)).toMatchObject({ position: "top-center", offset: { top: 92 }, mobileOffset: { top: 92 } });
});
