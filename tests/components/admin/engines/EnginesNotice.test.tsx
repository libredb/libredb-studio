import "../../../setup-dom";
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { EnginesNotice } from "@/components/admin/engines/EnginesNotice";
import { engineRow, enginesAnswer, savedVersion } from "../../../helpers/engines-page-ui";
import { mockGlobalFetch, restoreGlobalFetch } from "../../../helpers/mock-fetch";

const NOBODY_CHOSE = enginesAnswer([engineRow("kafka")]);
const TEXT = "Every engine is in use on this server. You can keep only the ones you need.";

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  restoreGlobalFetch();
});

async function open(answer: Parameters<typeof mockGlobalFetch>[0][string]) {
  const asked = mockGlobalFetch({ "/api/admin/engines": answer });
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(<EnginesNotice />);
  });
  return { view, asked };
}

test("leads to Engines, and once dismissed it neither shows nor asks again in this browser", async () => {
  const { view, asked } = await open({ json: NOBODY_CHOSE });
  expect(view.getByRole("region", { name: "Engines in use" }).textContent).toContain(TEXT);
  expect(view.getByRole("link", { name: "Choose engines" }).getAttribute("href")).toBe("/admin/providers");
  fireEvent.click(view.getByRole("button", { name: "Dismiss" }));
  expect(view.container.innerHTML).toBe("");
  expect(asked).toHaveBeenCalledTimes(1);
  cleanup();
  const again = await open({ json: NOBODY_CHOSE });
  expect(again.view.container.innerHTML).toBe("");
  expect(again.asked).not.toHaveBeenCalled();
});

test.each([
  ["somebody chose", { json: enginesAnswer([engineRow("kafka")], savedVersion(1)) }],
  ["the server refuses", { status: 403, json: { error: "no" } }],
])("says nothing where %s", async (_when, answer) => {
  expect((await open(answer)).view.container.innerHTML).toBe("");
});

test("a browser that keeps nothing still lets go of it", async () => {
  const { view } = await open({ json: NOBODY_CHOSE });
  const denied = (["getItem", "setItem"] as const).map((method) =>
    spyOn(localStorage, method).mockImplementation(() => {
      throw new Error("denied");
    }),
  );
  try {
    fireEvent.click(view.getByRole("button", { name: "Dismiss" }));
    expect(view.container.innerHTML).toBe("");
    cleanup();
    expect((await open({ json: NOBODY_CHOSE })).view.container.textContent).toContain(TEXT);
  } finally {
    for (const spy of denied) spy.mockRestore();
  }
});
