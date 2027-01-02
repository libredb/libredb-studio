/** Admin, Engines: the choice, the earlier choices and the provider packages on one page (src/components/admin/tabs/EnginesTab.tsx). */
import "../../setup-dom";
import "../../helpers/mock-navigation";

import { afterEach, expect, setSystemTime, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { EngineTicksProvider } from "@/components/admin/engines/EngineTicks";
import { EnginesTab } from "@/components/admin/tabs/EnginesTab";
import { AT, copy, engineRow, enginesAnswer, savedVersion, unusedRow } from "../../helpers/engines-page-ui";
import {
  BEFORE_PLAN_EXPIRY,
  DIGEST_TWO,
  jsonResponse,
  mockScreenFetch,
  planAnswer,
  version,
} from "../../helpers/provider-install-screen-ui";

const ROWS = [engineRow("kafka", { saved: true }), unusedRow("hive", { saved: false })];
const LINE = {
  version: 4,
  action: "choose",
  author: "ann",
  createdAt: AT,
  engines: 1,
  added: [],
  removed: ["Hive"],
  from: null,
  back: { comes: [], goes: [] },
} as const;
const ANSWER = enginesAnswer(ROWS, { ...savedVersion(4), copies: [copy("a", { version: 4 })], history: [LINE] });
const PACKAGES = {
  packages: [],
  choice: { source: "none" },
  install: {
    mode: "store",
    desired: version(2),
    served: { version: 2, digest: DIGEST_TWO },
    failure: null,
    desiredIsEmpty: false,
    bundledInSet: [],
  },
};

let stub: ReturnType<typeof mockScreenFetch>;
async function open() {
  stub = mockScreenFetch();
  stub.route("GET /api/admin/engines", () => jsonResponse(200, ANSWER));
  stub.route("GET /api/admin/providers", () => jsonResponse(200, PACKAGES));
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(<EnginesTab />, { wrapper: EngineTicksProvider });
  });
  await view.findByRole("heading", { name: "Provider set" });
  return { view, reads: (path: string) => stub.calls.filter((call) => `${call.method} ${call.path}` === path).length };
}

afterEach(() => {
  cleanup();
  stub.restore();
  setSystemTime();
});

test("draws the choice first, then the earlier ones, then the packages", async () => {
  const { view } = await open();
  expect(view.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent)).toEqual([
    "Engines",
    "Earlier choices",
    "Provider packages",
    "Provider set",
  ]);
});

test("a saved choice is a version of the set, so the packages are read again", async () => {
  const { view, reads } = await open();
  stub.route("POST /api/admin/engines", () => jsonResponse(200, { ...ANSWER, ...savedVersion(5) }));
  fireEvent.click(view.getByRole("checkbox", { name: "Hive" }));
  await act(async () => fireEvent.click(view.getByRole("button", { name: "Save" })));
  await waitFor(() => expect(reads("GET /api/admin/providers")).toBe(2));
  // At the opening and before the save.
  expect(reads("GET /api/admin/engines")).toBe(2);
});

test("an applied plan is a version a save has to start from, so the choice is read again and the ticks stay", async () => {
  // The plan dialog reads the wall clock against the plan's fixed expiry.
  setSystemTime(new Date(BEFORE_PLAN_EXPIRY));
  const { view, reads } = await open();
  stub.route("POST /api/admin/providers/plans", () => jsonResponse(201, planAnswer()));
  stub.route("POST /api/admin/providers/plans/00000000000000000000000000000001/apply", () =>
    jsonResponse(200, version(5)),
  );
  fireEvent.click(view.getByRole("checkbox", { name: "Hive" }));
  fireEvent.click(await view.findByRole("button", { name: "Install @libredb/provider-redis 0.1.4" }));
  const dialog = await view.findByRole("dialog");
  stub.route("GET /api/admin/engines", () => jsonResponse(200, { ...ANSWER, ...savedVersion(5) }));
  await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Apply the plan" })));
  await waitFor(() => expect(reads("GET /api/admin/engines")).toBe(2));
  await waitFor(() => expect(view.getByText("2 of 2 engines ticked. 1 comes into use.")).not.toBeNull());
  expect(view.queryByText(/^Not saved/)).toBeNull();
});
