/**
 * A key typed on Admin, Settings while the environment of the server changes with a restart, which leaves the version
 * of the store as it is: the page over the real routes and a store in memory. The key goes only to the provider and the
 * address the card shows, and what cannot be told decides nothing about it.
 *
 * Only getSession and the network are replaced. tests/api/admin/settings-key-place.test.ts holds the comparison.
 */
import "../../../setup-dom";
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { useState } from "react";
import { SettingsDraftsProvider } from "@/components/admin/settings/SettingsDrafts";
import { SettingsTab } from "@/components/admin/tabs/SettingsTab";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import * as realAuth from "@/lib/auth";
import type { SettingsSave } from "@/lib/settings/answer";
import { SETTINGS } from "@/lib/settings/definitions";
import type { SettingsDocument } from "@/lib/settings/document";
import { createStoredSettings, installStoredSettings } from "@/lib/settings/stored";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import * as factory from "@/lib/storage/factory";
import type { SealedStorageProvider } from "@/lib/storage/types";
import { captureConsole } from "../../../helpers/console-lines";
import { setEgressFlag } from "../../../helpers/egress-flag";
import { FakeSettingsStore } from "../../../helpers/fake-settings-store";
import { changedOutsideStudio, settingsRecord } from "../../../helpers/settings-record";

const session = async (): Promise<realAuth.UserPayload> => ({
  role: "admin",
  username: "admin",
  signedInAt: Math.floor(Date.now() / 1000),
});
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: session,
  readSession: async () => ({ kind: "authenticated", session: await session() }),
}));
const settings = await import("@/app/api/admin/settings/route");
const modelTest = await import("@/app/api/admin/settings/model-test/route");

const K = "LLM_API_KEY";
const P = "LLM_PROVIDER";
const U = "LLM_API_URL";
const M = "LLM_MODEL";
const AAA = "http://aaa.test/v1";
const ENV = "http://env.test/v1";
const CUSTOM = { [P]: "custom", [U]: AAA, [M]: "m" };
const NOW_ANOTHER = "Studio's environment now gives the AI model another provider or address than the page showed.";
const TAKEN_OUT = "The key you typed was taken out, because the provider or the address changed.";

const environment = { ...process.env };
const network = globalThis.fetch;
let store: FakeSettingsStore;
let logged: ReturnType<typeof captureConsole>;
let opened: { mockRestore(): void };
/** What was asked outside Studio: the address and the key it was given. */
let asked: { readonly url: string; readonly key: string | null }[];
/** The bodies the page posted, by the last part of their path. */
let posted: { readonly path: string; readonly body: SettingsSave }[];
let running = 0;
/** What the service counts the time between two checks of the store by. */
let clock = 0;

/** Studio started again over the same store, with these variables changed. */
function restart(variables: Readonly<Record<string, string | undefined>> = {}): void {
  for (const [name, text] of Object.entries(variables)) {
    if (text === undefined) delete process.env[name];
    else process.env[name] = text;
  }
  installStoredSettings(createStoredSettings({ open: async () => store, waitMs: 40, elapsed: () => clock }));
}

async function answer(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const request = new Request(input instanceof Request ? input : new URL(input, "http://localhost:3000"), init);
  const url = new URL(request.url);
  if (url.host !== "localhost:3000") {
    asked.push({ url: request.url, key: request.headers.get("authorization")?.replace("Bearer ", "") ?? null });
    return new Response("{}", { status: 401 });
  }
  const path = url.pathname.split("/").at(-1) ?? "";
  if (request.method === "POST") posted.push({ path, body: (await request.clone().json()) as SettingsSave });
  if (path === "model-test") return modelTest.POST(request);
  return request.method === "POST" ? settings.POST(request) : settings.GET(request);
}

beforeEach(() => {
  for (const { name } of SETTINGS) delete process.env[name];
  setEgressFlag(undefined);
  process.env.STORAGE_PROVIDER = "sqlite";
  process.env.STORAGE_ENCRYPTION_KEY = randomUUID();
  resetStorageEncryptionKey();
  clearRateLimitState();
  store = new FakeSettingsStore();
  opened = spyOn(factory, "getStorageProvider").mockImplementation(
    async () => store as unknown as SealedStorageProvider,
  );
  asked = [];
  posted = [];
  logged = captureConsole();
  restart();
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    running += 1;
    try {
      return await answer(input, init);
    } finally {
      running -= 1;
    }
  }) as typeof fetch;
});

afterEach(() => {
  cleanup();
  logged.restore();
  opened.mockRestore();
  installStoredSettings(null);
  globalThis.fetch = network;
  process.env = { ...environment };
  setEgressFlag(process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS);
  resetStorageEncryptionKey();
});

/** Lets every request that runs, and what the page makes of it, come to its end. */
async function settled(): Promise<void> {
  for (let idle = 0; idle < 5; idle += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one turn of the event loop after the other.
    await act(() => new Promise<void>((resolve) => setImmediate(resolve)));
    if (running > 0) idle = 0;
  }
}

/** The store answers again, and it is time to ask it. */
function recovered(): void {
  store.failWith(null);
  clock += 10_000;
}

const stores = (values: Readonly<Record<string, string>>) => {
  store.rows = [settingsRecord(1, { values })];
};

/** Settings, and another section that can take its place. */
function Sections() {
  const [isHere, setIsHere] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setIsHere(!isHere)}>
        {isHere ? "Leave" : "Come back"}
      </button>
      {isHere && <SettingsTab />}
    </>
  );
}

/** Admin with Settings open. */
async function admin() {
  const view = render(<Sections />, { wrapper: SettingsDraftsProvider });
  await settled();
  const card = () => within(view.getByRole("form", { name: "AI model" }));
  const field = (label: string) => card().getByLabelText<HTMLInputElement>(label);
  return {
    card,
    field,
    text: () => view.getByRole("form", { name: "AI model" }).textContent ?? "",
    type: async (label: string, value: string) => {
      fireEvent.change(field(label), { target: { value } });
      await settled();
    },
    press: async (name: string) => {
      fireEvent.click(card().getByRole("button", { name }));
      await settled();
    },
    /** Leaves for another section and comes back, which reads the settings again. */
    comeBack: async () => {
      fireEvent.click(view.getByRole("button", { name: "Leave" }));
      await settled();
      fireEvent.click(view.getByRole("button", { name: "Come back" }));
      await settled();
    },
  };
}

const aKey = () => `sk-${randomUUID()}`;
const newest = () => JSON.parse(store.rows[store.rows.length - 1].document) as SettingsDocument;

describe("a restart with another environment under a page with a typed key", () => {
  const RESTARTS = [
    { title: "a variable comes with another address", before: {}, after: { [U]: ENV }, shown: AAA, now: ENV },
    { title: "the variable goes", before: { [U]: ENV }, after: { [U]: undefined }, shown: ENV, now: AAA },
  ];

  test.each(RESTARTS)("$title: a test sends the key nowhere", async ({ before, after, shown, now }) => {
    stores(CUSTOM);
    restart(before);
    const page = await admin();
    const key = aKey();
    await page.type("API key", key);
    restart(after);
    await page.press("Test connection");
    expect(posted.map(({ body }) => body.keyFor)).toEqual([{ provider: "custom", address: shown }]);
    expect(asked).toEqual([]);
    expect(page.text()).toContain(`Nothing was tested: ${NOW_ANOTHER}`);

    await page.press("Load again");
    expect(page.field("API address").value).toBe(now);
    expect(page.field("API key").value).toBe("");
    expect(page.text()).toContain(TAKEN_OUT);

    await page.type("API key", key);
    await page.press("Test connection");
    expect(asked).toEqual([{ url: `${now}/chat/completions`, key }]);
  });

  test.each(RESTARTS)("$title: a save stores no key", async ({ before, after, shown, now }) => {
    stores(CUSTOM);
    restart(before);
    const page = await admin();
    await page.type("API key", aKey());
    restart(after);
    await page.press("Save AI model");
    expect(posted.map(({ body }) => body.keyFor)).toEqual([{ provider: "custom", address: shown }]);
    expect([store.rows.length, store.sealed]).toEqual([1, {}]);
    // Nobody saved, so nothing says that somebody did.
    expect(page.text()).toContain(`Nothing was saved: ${NOW_ANOTHER}`);
    expect(page.text()).not.toContain("was saved by");
    expect(page.text()).not.toContain("Your text is still here");
    expect(page.field("API address").value).toBe(now);
    expect(page.field("API key").value).toBe("");
    expect(page.text()).toContain(TAKEN_OUT);

    await page.press("Test connection");
    expect(asked).toEqual([{ url: `${now}/chat/completions`, key: null }]);
  });

  test("what else was typed stays, and the notice says so", async () => {
    stores(CUSTOM);
    const page = await admin();
    await page.type("Model", "typed-model");
    await page.type("API key", aKey());
    restart({ [U]: ENV });
    await page.press("Save AI model");
    expect(page.text()).toContain(`${NOW_ANOTHER} Your text is still here.`);
    expect(page.field("Model").value).toBe("typed-model");
  });

  test("the same address in another spelling takes the key", async () => {
    stores(CUSTOM);
    const page = await admin();
    await page.type("API key", aKey());
    restart({ [U]: "HTTP://aaa.test:80/v1/" });
    await page.press("Save AI model");
    expect(page.text()).toContain("Saved. Version 2 is in force.");
    expect(Object.keys(newest().secrets)).toEqual([K]);
  });

  test("an address typed with the key is saved with it, in whatever form", async () => {
    stores(CUSTOM);
    const page = await admin();
    await page.type("API address", "HTTP://bbb.test/v1/?");
    await page.type("API key", aKey());
    await page.press("Save AI model");
    expect(page.text()).toContain("Saved. Version 2 is in force.");
    expect(newest().values[U]).toBe("http://bbb.test/v1");
  });
});

describe("an address that is not shown", () => {
  const hidden = (host: string) => `http://ada:${randomUUID()}@${host}/v1`;
  const OPENAI = { [P]: "openai", [M]: "m" };
  const MOVES: readonly [string, string | undefined, string | undefined, boolean][] = [
    ["from hidden to none", hidden("one.test"), undefined, false],
    ["from hidden to shown", hidden("one.test"), ENV, false],
    ["from none to hidden", undefined, hidden("one.test"), false],
    ["from shown to hidden", ENV, hidden("one.test"), false],
    ["from hidden to another hidden one", hidden("one.test"), hidden("two.test"), true],
  ];

  test.each(MOVES)("%s", async (_title, before, after, stays) => {
    stores(OPENAI);
    restart({ [U]: before });
    const page = await admin();
    const key = aKey();
    await page.type("API key", key);
    restart({ [U]: after });
    await page.comeBack();
    expect(page.field("API key").value).toBe(stays ? key : "");
    expect(page.text().includes(TAKEN_OUT)).toBe(!stays);
  });

  test("a key typed over it is saved for it", async () => {
    stores(OPENAI);
    restart({ [U]: hidden("one.test") });
    const page = await admin();
    await page.type("API key", aKey());
    await page.press("Save AI model");
    expect(posted[0].body.keyFor).toEqual({ provider: "openai", address: null });
    expect(Object.keys(newest().secrets)).toEqual([K]);
  });
});

test("a saved address behind another variable is named, so the card shows whom a key is for", async () => {
  const address = "https://proxy.test/v1";
  stores({ [P]: "openai", [U]: address });
  setEgressFlag("true");
  const page = await admin();
  expect(page.field("API address").value).toBe("");
  expect(page.text()).toContain(`"${address}" is saved here. It is used once DB_HTTP_BLOCK_PRIVATE_HOSTS is off.`);
  await page.type("API key", aKey());
  await page.press("Save AI model");
  expect(posted[0].body.keyFor).toEqual({ provider: "openai", address });
  expect(Object.keys(newest().secrets)).toEqual([K]);
});

describe("an answer that does not say what is in force", () => {
  /** A page with a typed key whose server starts again over a store that does not answer. */
  async function silent(variables: Readonly<Record<string, string | undefined>> = {}) {
    stores(CUSTOM);
    const page = await admin();
    const key = aKey();
    await page.type("API key", key);
    restart(variables);
    store.failWith(new Error("down"));
    await page.press("Save AI model");
    expect(page.field("API key").value).toBe(key);
    expect(page.text()).not.toContain(TAKEN_OUT);
    return { page, key };
  }

  test("leaves the key, which no test and no save takes until the store answers", async () => {
    const { page, key } = await silent();
    posted = [];
    expect(page.card().getByRole("button", { name: "Save AI model" })).toHaveProperty("disabled", true);
    await page.press("Test connection");
    expect(posted.map(({ body }) => [body.set, body.keyFor])).toEqual([[{}, undefined]]);
    expect(asked.filter((one) => one.key !== null)).toEqual([]);

    recovered();
    await page.press("Load again");
    expect(page.field("API key").value).toBe(key);
    expect(page.text()).not.toContain(TAKEN_OUT);
    await page.press("Save AI model");
    expect(Object.keys(newest().secrets)).toEqual([K]);
  });

  test("the first one that says it takes the key out where the address is another", async () => {
    const { page } = await silent();
    recovered();
    store.rows = [...store.rows, settingsRecord(2, { values: { ...CUSTOM, [U]: ENV } })];
    await page.press("Load again");
    expect(page.field("API address").value).toBe(ENV);
    expect(page.field("API key").value).toBe("");
    expect(page.text()).toContain(TAKEN_OUT);
  });

  test("another address in a variable is shown at once, and the key goes with the first answer that says it", async () => {
    const { page } = await silent({ [U]: ENV });
    expect(page.field("API address").value).toBe(ENV);
    recovered();
    await page.press("Load again");
    expect(page.field("API key").value).toBe("");
  });

  test("an emptied address stays emptied, so the key is still for the provider's own", async () => {
    stores({ [P]: "openai", [U]: AAA });
    const page = await admin();
    await page.type("API address", "");
    const key = aKey();
    await page.type("API key", key);
    restart();
    store.failWith(new Error("down"));
    await page.press("Save AI model");
    recovered();
    await page.press("Load again");
    expect([page.field("API address").value, page.field("API key").value]).toEqual(["", key]);
    posted = [];
    await page.press("Save AI model");
    expect(posted[0].body).toMatchObject({ unset: [U], keyFor: { provider: "openai", address: "" } });
  });

  test("a refused record leaves it as well, also over another section", async () => {
    stores(CUSTOM);
    const page = await admin();
    const key = aKey();
    await page.type("API key", key);
    const [row] = store.rows;
    store.rows = [changedOutsideStudio(row, "aaa.test", "ccc.test")];
    restart();
    await page.comeBack();
    expect(page.field("API key").value).toBe(key);
    expect(page.text()).not.toContain(TAKEN_OUT);
    posted = [];
    await page.press("Test connection");
    expect(posted.map(({ body }) => body.set)).toEqual([{}]);

    store.rows = [row];
    restart();
    await page.comeBack();
    expect(page.field("API key").value).toBe(key);
  });
});

test("a text that is saved and in force is not called unsaved once the record is refused", async () => {
  stores(CUSTOM);
  const page = await admin();
  await page.type("Model", "m2");
  await page.type("Context window", "20000");
  // Somebody saves the same model, Studio reads it, and then the record is changed outside Studio.
  const saved = settingsRecord(2, { values: { ...CUSTOM, [M]: "m2" } });
  store.rows = [...store.rows, saved];
  clock += 10_000;
  await fetch("/api/admin/settings");
  store.rows = [...store.rows, changedOutsideStudio({ ...saved, version: 3 }, "aaa.test", "ccc.test")];
  clock += 10_000;
  await page.comeBack();
  expect(page.field("Model").value).toBe("m2");
  const lines = (label: string) =>
    page
      .field(label)
      .getAttribute("aria-describedby")!
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent);
  expect(lines("Model")).not.toContain("Not saved yet.");
  expect(lines("Context window")).toContain("Not saved yet.");
});

test("a key typed before a refused record goes with the decision that puts another address in force", async () => {
  stores(CUSTOM);
  const page = await admin();
  await page.type("API key", aKey());
  store.rows = [changedOutsideStudio(store.rows[0], "aaa.test", "ccc.test")];
  restart();
  await page.comeBack();
  expect(page.field("API key").value).not.toBe("");
  // Another administrator discards it meanwhile.
  store.rows = [...store.rows, settingsRecord(2, { action: "discard" })];
  restart();
  await page.comeBack();
  expect(page.field("API key").value).toBe("");
  expect(page.text()).toContain(TAKEN_OUT);
});

test("where a variable holds the key, nobody is asked to type it again", async () => {
  stores(CUSTOM);
  const page = await admin();
  await page.type("API key", aKey());
  restart({ [K]: aKey() });
  await page.comeBack();
  expect(page.field("API key").disabled).toBe(true);
  expect(page.text()).toContain(TAKEN_OUT);
  expect(page.text()).not.toContain("Type it again");
});
