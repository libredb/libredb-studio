/**
 * A link to another place of the page (src/components/admin/settings/PlaceLink.tsx). The browser's own way makes a
 * history entry the router does not know, and Back then changes the address and leaves the section that is shown.
 */
import "../../../setup-dom";

import { readFileSync } from "node:fs";
import path from "node:path";
import { Glob } from "bun";
import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, createEvent, fireEvent, render } from "@testing-library/react";
import { PlaceLink } from "@/components/admin/settings/PlaceLink";

afterEach(cleanup);

function shown() {
  const view = render(
    <>
      <PlaceLink place="files" className="text-brand">
        Go to File limits
      </PlaceLink>
      <h3 id="files" tabIndex={-1}>
        File limits
      </h3>
    </>,
  );
  const link = view.getByRole("link", { name: "Go to File limits" });
  const heading = view.getByRole("heading", { name: "File limits" });
  heading.scrollIntoView = mock(() => {});
  const click = (keys: MouseEventInit = {}) => {
    const event = createEvent.click(link, { button: 0, ...keys });
    fireEvent(link, event);
    return event;
  };
  return { link, heading, click };
}

test("brings the place into view with the keyboard on it, and leaves the browser's history alone", () => {
  const { link, heading, click } = shown();
  expect(link.getAttribute("href")).toBe("#files");
  expect(link.className).toBe("text-brand");
  expect(click().defaultPrevented).toBe(true);
  expect(heading.scrollIntoView).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(heading);
});

test("a click for a new tab or window stays the browser's", () => {
  const { heading, click } = shown();
  for (const keys of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }]) {
    expect(click(keys).defaultPrevented).toBe(false);
  }
  expect(heading.scrollIntoView).not.toHaveBeenCalled();
});

test("is the only way a file of Admin links to a place on its page", () => {
  const files = [...new Glob("src/{app,components}/admin/**/*.tsx").scanSync(".")].map((file) =>
    file.split(path.sep).join("/"),
  );
  expect(files.length).toBeGreaterThan(20);
  expect(files.filter((file) => /href=(\{[`"']|["'])#/.test(readFileSync(file, "utf8")))).toEqual([
    "src/components/admin/settings/PlaceLink.tsx",
  ]);
});
