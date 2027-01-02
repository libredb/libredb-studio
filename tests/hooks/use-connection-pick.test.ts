/**
 * Picking a saved connection whose engine is not in use (src/hooks/use-connection-pick.ts): an administrator's browser
 * asks the server what can be done for the engine and says that in one notice; everybody else gets the notice they had.
 */
import "../setup-dom";
import { mockToastError } from "../helpers/mock-sonner";

import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { waitFor } from "@testing-library/react";
import { useConnectionPick } from "@/hooks/use-connection-pick";
import type { EnginesAnswer } from "@/lib/provider-install/engines-answer-types";
import type { DatabaseConnection } from "@/lib/types";
import { renderHookWithEngineCatalog } from "../helpers/engine-catalog";
import { IDLE, IDLE_SENTENCE, IDLE_TITLE, withNotInUse } from "../helpers/engine-not-in-use";
import { engineOfRow, engineRow, enginesAnswer, savedVersion, unusedRow } from "../helpers/engines-page-ui";
import { plantedClientCatalog } from "../helpers/planted-client-catalog";
import { jsonResponse } from "../helpers/provider-install-screen-ui";

const CATALOG = withNotInUse(plantedClientCatalog(["acmeview"]).client);
const connection = (type: string, name = "Events") =>
  ({ id: "c", name, type, createdAt: new Date(0) }) as DatabaseConnection;
const FACT = "Acme Idle is on this server and not in use.";

const idleRow = (saved: boolean) =>
  unusedRow(IDLE.id, { saved, engines: [engineOfRow(IDLE.id, { name: IDLE.name, inUse: false })] });
const withRows = (rows: EnginesAnswer["rows"], extra: Partial<EnginesAnswer> = {}) =>
  enginesAnswer(rows, { ...savedVersion(3), ...extra });

const realFetch = globalThis.fetch;
const realTimeout = AbortSignal.timeout;
const asked = mock<(url: string, init?: RequestInit) => Promise<Response>>(async () => jsonResponse(500, {}));
const select = mock<(picked: DatabaseConnection) => boolean>(() => true);
const onAddEngine = mock((_name: string) => {});

beforeEach(() => {
  for (const each of [asked, select, onAddEngine, mockToastError]) each.mockClear();
  globalThis.fetch = asked as unknown as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  AbortSignal.timeout = realTimeout;
});

interface Notice {
  readonly description: string;
  readonly id: string;
  readonly action?: { readonly label: string; readonly onClick: (event: { currentTarget: HTMLElement }) => void };
}
const notices = () => mockToastError.mock.calls.map((call) => call as unknown as [string, Notice]);

/** The pick of the lists of one page. */
function picker({ isAdmin = true, canConnect = true } = {}) {
  const { result } = renderHookWithEngineCatalog(
    () => useConnectionPick({ select, isAdmin, onAddEngine: canConnect ? onAddEngine : undefined }),
    { catalog: CATALOG },
  );
  return (type: string, name?: string) => result.current(connection(type, name));
}
const pick = (type: string, options = {}) => picker(options)(type);

/** The one notice of an administrator's pick, where the server answers `response`. */
async function noticeFor(
  response: Response | EnginesAnswer,
  { title: expected = IDLE_TITLE, ...options }: { title?: string; canConnect?: boolean } = {},
): Promise<Notice> {
  asked.mockImplementationOnce(async () => (response instanceof Response ? response : jsonResponse(200, response)));
  expect(pick(IDLE.id, options)).toBe(false);
  await waitFor(() => expect(mockToastError).toHaveBeenCalledTimes(1));
  const [[title, notice]] = notices() as [[string, Notice]];
  expect(title).toBe(expected);
  expect(select).not.toHaveBeenCalled();
  return notice;
}

describe("whose pick goes the way it did", () => {
  test("a user's, and one of an engine in use or of none this server has", () => {
    expect(pick(IDLE.id, { isAdmin: false })).toBe(true);
    expect(pick("acmeview")).toBe(true);
    expect(pick("acmefoo")).toBe(true);
    expect(select.mock.calls).toEqual([[connection(IDLE.id)], [connection("acmeview")], [connection("acmefoo")]]);
    expect(asked).not.toHaveBeenCalled();
    expect(mockToastError).not.toHaveBeenCalled();
  });
});

describe("an administrator's pick of an engine not in use", () => {
  test("offers to add it, which opens the dialog at its name", async () => {
    const { description, action } = await noticeFor(withRows([idleRow(false)]));
    expect(description).toBe(`Events: ${FACT}`);
    // The text names the engine: a long name on the button too would leave the text no room.
    expect(action?.label).toBe("Add engine");
    action?.onClick({ currentTarget: document.createElement("button") });
    expect(onAddEngine.mock.calls).toEqual([[IDLE.name]]);
  });

  test("says that it waits for the restart", async () => {
    const { description, action } = await noticeFor(withRows([idleRow(true)]));
    expect(description).toBe("Events: Restart Studio to use Acme Idle.");
    expect(action).toBeUndefined();
  });

  test("says that it is in use by now, and that the page is the older one", async () => {
    const row = engineRow(IDLE.id, { saved: true });
    const { description, action } = await noticeFor(withRows([row]), { title: "This page is out of date" });
    expect(description).toBe("Events: Acme Idle is in use now. Load this page again to use it.");
    expect(action).toBeUndefined();
  });

  test("says what decides where the choice is read-only", async () => {
    const access = { writable: false, reason: "variable", savesWithout: true } as const;
    const { description, action } = await noticeFor(withRows([idleRow(false)], { access }));
    expect(description).toBe(
      `Events: ${FACT} LIBREDB_ENABLED_PROVIDERS decides which engines are in use. Change it in the environment of the server and restart Studio.`,
    );
    expect(action).toBeUndefined();
  });

  test("says what the page knows where the server refuses, or has no such engine, or no connection can be made", async () => {
    const today = `Events: ${IDLE_SENTENCE}`;
    for (const [response, options] of [
      [jsonResponse(403, { error: "Unauthorized. Admin access required." }), {}],
      [withRows([]), {}],
      [withRows([idleRow(false)]), { canConnect: false }],
    ] as const) {
      mockToastError.mockClear();
      const { description, action } = await noticeFor(response, options);
      expect(description).toBe(today);
      expect(action).toBeUndefined();
    }
  });

  test("waits two seconds for the server and no longer", async () => {
    const waited: number[] = [];
    const controller = new AbortController();
    AbortSignal.timeout = (ms) => {
      waited.push(ms);
      return controller.signal;
    };
    asked.mockImplementationOnce(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("The operation timed out.")));
        }),
    );
    expect(pick(IDLE.id)).toBe(false);
    expect(mockToastError).not.toHaveBeenCalled();
    controller.abort();
    await waitFor(() => expect(mockToastError).toHaveBeenCalledTimes(1));
    expect(waited).toEqual([2_000]);
    expect(notices()[0]?.[1].description).toBe(`Events: ${IDLE_SENTENCE}`);
  });

  test("replaces the notice of the pick before it", async () => {
    asked.mockImplementation(async () => jsonResponse(200, withRows([idleRow(false)])));
    const pickIn = picker();
    for (const count of [1, 2]) {
      pickIn(IDLE.id);
      await waitFor(() => expect(mockToastError).toHaveBeenCalledTimes(count));
    }
    const ids = notices().map(([, { id }]) => id);
    expect(ids[0]).toBeTruthy();
    expect(new Set(ids).size).toBe(1);
  });

  test("whose answer comes after another pick says nothing", async () => {
    const answers: Array<() => void> = [];
    asked.mockImplementation(
      () => new Promise((resolve) => answers.push(() => resolve(jsonResponse(200, withRows([idleRow(false)]))))),
    );
    const pickIn = picker();
    pickIn(IDLE.id, "First");
    pickIn(IDLE.id, "Second");
    await waitFor(() => expect(answers).toHaveLength(2));
    answers[1]?.();
    await waitFor(() => expect(mockToastError).toHaveBeenCalledTimes(1));
    answers[0]?.();
    await Bun.sleep(20);
    expect(notices().map(([, { description }]) => description)).toEqual([`Second: ${FACT}`]);

    // One that opened meanwhile is what the person looks at by then.
    pickIn(IDLE.id, "Third");
    await waitFor(() => expect(answers).toHaveLength(3));
    expect(pickIn("acmeview")).toBe(true);
    answers[2]?.();
    await Bun.sleep(20);
    expect(mockToastError).toHaveBeenCalledTimes(1);
  });
});
