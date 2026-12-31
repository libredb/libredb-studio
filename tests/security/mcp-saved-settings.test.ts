/**
 * An MCP that an administrator set up on Admin, Settings (#246): the settings are saved through the route of the page
 * into the real service over a store in memory, and every token is made and judged by the code that serves it.
 * mcp-gate.test.ts and mcp-auth.test.ts hold the same answers over a stand-in for the service.
 *
 * Only getSession is replaced, spread over the real @/lib/auth, and the look at the owner's account, since the store in
 * memory keeps none; tests/security/mcp-auth.test.ts holds that one.
 */
import { afterEach, beforeEach, describe, expect, mock, setDefaultTimeout, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import * as realAuth from "@/lib/auth";
import { SETTINGS } from "@/lib/settings/definitions";
import type { RevertPreview } from "@/lib/settings/answer";
import type { SettingsDocument } from "@/lib/settings/document";
import * as accountCheck from "@/lib/mcp/account-check";
import { createStoredSettings, installStoredSettings } from "@/lib/settings/stored";
import { MCP_DEFAULT_URL_ENV, settingsUpToDate } from "@/lib/settings/values";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import * as factory from "@/lib/storage/factory";
import type { SealedStorageProvider } from "@/lib/storage/types";
import { FakeSettingsStore } from "../helpers/fake-settings-store";
import { pinMcpTestEnvironment } from "../helpers/mcp-fixtures";
import { connectClient, MCP_TEST_URL } from "../helpers/mcp-harness";
import { platformTimeoutMs } from "../helpers/platform-timeout";
import { changedOutsideStudio, settingsRecord } from "../helpers/settings-record";
import { mcpRequest, originHostRequest, permissionDeniedLines } from "./helpers/mcp-requests";

const mockGetSession = mock(async (): Promise<realAuth.UserPayload | null> => null);
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mockGetSession,
  readSession: mock(async () => ({ kind: "authenticated", session: await mockGetSession() })),
}));

const { POST: saveRoute } = await import("@/app/api/admin/settings/route");
const { POST: copyRoute } = await import("@/app/api/admin/settings/copy/route");
const { GET: previewRoute, POST: revertRoute } = await import("@/app/api/admin/settings/revert/route");
const { mintMcpToken, verifyMcpToken } = await import("@/lib/mcp/token");
const { mcpAnswer } = await import("./helpers/mcp-gate");

setDefaultTimeout(platformTimeoutMs(40_000));

const ENABLED = "LIBREDB_MCP_ENABLED";
const ADDRESS = "LIBREDB_MCP_URL";
const LABEL = "LIBREDB_MCP_TOKEN_LABEL";
const REFUSED = { error: "invalid_token", error_description: "The MCP token is invalid, expired or revoked" };
const MISSING = { error: "invalid_token", error_description: "Missing Authorization header" };

type Texts = Readonly<Record<string, string>>;
interface Change {
  readonly set?: Texts;
  readonly unset?: readonly string[];
  readonly startOver?: boolean;
}

const environment = { ...process.env };
let store: FakeSettingsStore;
let spies: { mockRestore(): void }[];
let log: ReturnType<typeof spyOn<Console, "log">>;

/** A Studio that holds nothing yet, over the same store. */
function restart(): void {
  installStoredSettings(createStoredSettings({ open: async () => store }));
}

beforeEach(() => {
  for (const { name } of SETTINGS) delete process.env[name];
  delete process.env[MCP_DEFAULT_URL_ENV];
  process.env.JWT_SECRET = randomUUID();
  pinMcpTestEnvironment();
  process.env.STORAGE_PROVIDER = "sqlite";
  process.env.STORAGE_ENCRYPTION_KEY = randomUUID();
  resetStorageEncryptionKey();
  clearRateLimitState();
  const signedInAt = Math.floor(Date.now() / 1000);
  mockGetSession.mockImplementation(async () => ({ role: "admin", username: "admin", signedInAt }));
  store = new FakeSettingsStore();
  spies = [
    spyOn(factory, "getStorageProvider").mockImplementation(async () => store as unknown as SealedStorageProvider),
    spyOn(accountCheck, "mcpTokenOwnerAllowed").mockResolvedValue(true),
  ];
  log = spyOn(console, "log").mockImplementation(() => {});
  restart();
});

afterEach(() => {
  log.mockRestore();
  for (const spy of spies) spy.mockRestore();
  installStoredSettings(null);
  process.env = { ...environment };
  resetStorageEncryptionKey();
  clearRateLimitState();
});

async function save(change: Change): Promise<void> {
  clearRateLimitState();
  const body = JSON.stringify({ baseVersion: store.rows.at(-1)?.version ?? 0, ...change });
  const response = await saveRoute(new Request("http://localhost:3000/api/admin/settings", { method: "POST", body }));
  expect(response.status, await response.clone().text()).toBe(200);
}

const SETTINGS_URL = "http://localhost:3000/api/admin/settings";

/** Copies the variables of `names` into the store. */
async function copy(...names: string[]): Promise<void> {
  clearRateLimitState();
  const body = JSON.stringify({ baseVersion: store.rows.at(-1)?.version ?? 0, names });
  const response = await copyRoute(new Request(`${SETTINGS_URL}/copy`, { method: "POST", body }));
  expect(response.status, await response.clone().text()).toBe(200);
}

async function preview(version: number): Promise<RevertPreview> {
  clearRateLimitState();
  const asked = await previewRoute(new Request(`${SETTINGS_URL}/revert?version=${version}`));
  expect(asked.status, await asked.clone().text()).toBe(200);
  return (await asked.json()) as RevertPreview;
}

/** Goes back to `version` as its preview says. */
async function goBack(version: number): Promise<void> {
  const { base, at, key, mcpLabel } = await preview(version);
  const body = JSON.stringify({ baseVersion: base, version, at, key, mcpLabel });
  const response = await revertRoute(new Request(`${SETTINGS_URL}/revert`, { method: "POST", body }));
  expect(response.status, await response.clone().text()).toBe(200);
}

const storedValues = (): Texts =>
  store.rows.length === 0 ? {} : (JSON.parse(store.rows[store.rows.length - 1].document) as SettingsDocument).values;

/** What a record says that was changed outside Studio. */
const OUTSIDE = '"by":"x';

/** Puts a record nobody signed into the place of the newest one. */
function changeOutside(): void {
  const row = store.rows[store.rows.length - 1];
  store.rows = [...store.rows.slice(0, -1), changedOutsideStudio(row, '"by":"', OUTSIDE)];
}

/** A new token, made as its route makes one: once the stored settings were read. */
async function tokenOf(): Promise<string> {
  await settingsUpToDate();
  return (await mintMcpToken({ username: "alice", role: "admin" })).token;
}

async function observed(request: NextRequest) {
  clearRateLimitState();
  log.mockClear();
  const { by, response } = await mcpAnswer(request);
  const reasons = permissionDeniedLines(log).map((line) => line.reason);
  return { by, status: response.status, body: await response.json(), reasons };
}

const withToken = (token: string) => observed(mcpRequest("GET", { authorization: `Bearer ${token}` }));

const SET_UP = { [ENABLED]: "true", [ADDRESS]: MCP_TEST_URL, [LABEL]: "team-a" };

describe("control 0.3, 1.3, 1.4: MCP as the page saved it", () => {
  test("nothing serves a client before the save, and a real client lists the tools after it", async () => {
    expect(await observed(mcpRequest("GET"))).toMatchObject({ status: 401, body: MISSING });
    await save({ set: SET_UP });
    const serve = async (request: Request) => (await mcpAnswer(new NextRequest(request))).response;
    const { client, close } = await connectClient(serve, { token: await tokenOf() });
    try {
      expect((await client.listTools()).tools.map(({ name }) => name)).toContain("list_connections");
    } finally {
      await close();
    }
  });

  test("the gate answers as it does for an address and a label of the environment", async () => {
    await save({ set: SET_UP });
    for (const method of ["POST", "GET", "DELETE"]) {
      const answer = { by: "route" as const, status: 401, body: MISSING, reasons: ["mcp_token_invalid"] };
      expect(await observed(mcpRequest(method)), method).toEqual(answer);
    }
    for (const method of ["OPTIONS", "PUT"]) {
      const answer = { by: "proxy" as const, status: 401, body: MISSING, reasons: ["mcp_token_invalid"] };
      expect(await observed(mcpRequest(method)), method).toEqual(answer);
    }
    const forged = { by: "route" as const, status: 401, body: REFUSED, reasons: ["mcp_token_invalid"] };
    expect(await withToken("forged-token-written-in-words")).toEqual(forged);
    expect(await observed(originHostRequest("GET", { host: "evil.example" }))).toMatchObject({
      by: "route",
      status: 403,
      reasons: ["mcp_host_not_allowed"],
    });
    expect(
      await observed(originHostRequest("GET", { origin: "http://evil.example", host: "localhost:3000" })),
    ).toMatchObject({ by: "proxy", status: 403, reasons: ["origin_mismatch"] });
  });

  test.each<[string, Change]>([
    ["another label", { set: { [LABEL]: "team-b" } }],
    ["another address", { set: { [ADDRESS]: "https://two.test/api/mcp" } }],
    ["no address", { unset: [ADDRESS] }],
    ["no label", { unset: [LABEL] }],
  ])(
    "a saved change to %s ends the tokens made before, and the old address does not bring them back",
    async (_name, change) => {
      await save({ set: SET_UP });
      const token = await tokenOf();
      // 405 is the SDK's own answer to a GET, behind every check.
      expect(await withToken(token)).toMatchObject({ status: 405, reasons: [] });
      await save(change);
      expect(await withToken(token)).toMatchObject({ status: 401, body: REFUSED });
      if (storedValues()[LABEL] === undefined) return;
      await save({ set: { [ADDRESS]: MCP_TEST_URL } });
      expect(await withToken(token)).toMatchObject({ status: 401, body: REFUSED });
      expect(await withToken(await tokenOf())).toMatchObject({ status: 405, reasons: [] });
    },
  );

  test("turning MCP off answers 404 to a token, and turning it on again accepts it", async () => {
    await save({ set: SET_UP });
    const token = await tokenOf();
    await save({ set: { [ENABLED]: "false" } });
    expect(await withToken(token)).toMatchObject({ status: 404 });
    await save({ set: { [ENABLED]: "true" } });
    expect(await withToken(token)).toMatchObject({ status: 405 });
  });

  test("starting over with the address and label of an earlier time accepts no token of that time", async () => {
    await save({ set: SET_UP });
    const token = await tokenOf();
    await save({ set: { [LABEL]: "team-b" } });
    changeOutside();
    await save({ startOver: true, set: SET_UP });
    expect(await withToken(token)).toMatchObject({ status: 401, body: REFUSED });
    expect(await withToken(await tokenOf())).toMatchObject({ status: 405 });
  });
});

describe("control 1.4: a token over a copy of the variables it was made with", () => {
  test("works before and after the copy, and once the variables are gone", async () => {
    Object.assign(process.env, SET_UP);
    const token = await tokenOf();
    await copy(ENABLED, ADDRESS, LABEL);
    expect(storedValues()).toEqual(SET_UP);
    expect(await withToken(token)).toMatchObject({ status: 405, reasons: [] });
    for (const name of Object.keys(SET_UP)) delete process.env[name];
    restart();
    expect(await withToken(token)).toMatchObject({ status: 405, reasons: [] });
  });

  test("works after a copy of each variable alone, in either order", async () => {
    for (const order of [
      [ADDRESS, LABEL],
      [LABEL, ADDRESS],
    ]) {
      store = new FakeSettingsStore();
      restart();
      Object.assign(process.env, SET_UP);
      const token = await tokenOf();
      for (const name of [...order, ENABLED]) {
        await copy(name);
        delete process.env[name];
        restart();
        expect(await withToken(token), name).toMatchObject({ status: 405, reasons: [] });
      }
    }
  });

  test("works after a copy of the address alone, with a label that is stored", async () => {
    await save({ set: { [ENABLED]: "true", [LABEL]: "team-a" } });
    process.env[ADDRESS] = MCP_TEST_URL;
    const token = await tokenOf();
    await copy(ADDRESS);
    delete process.env[ADDRESS];
    restart();
    expect(storedValues()).toEqual(SET_UP);
    expect(await withToken(token)).toMatchObject({ status: 405, reasons: [] });
  });
});

describe("control 1.4: a token over going back to an earlier version", () => {
  const UPLOADS = "OBJECT_UPLOAD_MAX_BYTES";

  test.each<[string, Texts]>([
    ["label", { [LABEL]: "team-b" }],
    ["address", { [ADDRESS]: "https://two.test/api/mcp" }],
    ["address and label", { [ADDRESS]: "https://two.test/api/mcp", [LABEL]: "team-b" }],
  ])("one of the older version stays refused after another %s", async (_name, set) => {
    await save({ set: SET_UP });
    const older = await tokenOf();
    await save({ set });
    expect(await withToken(older)).toMatchObject({ status: 401, body: REFUSED });
    await goBack(1);
    expect(storedValues()).toMatchObject({ [ENABLED]: "true", [ADDRESS]: MCP_TEST_URL });
    expect(await withToken(older)).toMatchObject({ status: 401, body: REFUSED });
    expect(await withToken(await tokenOf())).toMatchObject({ status: 405, reasons: [] });
  });

  test("one of now works on after going back over another label, and one of the older version stays refused", async () => {
    await save({ set: { ...SET_UP, [UPLOADS]: "5" } });
    const older = await tokenOf();
    await save({ set: { [LABEL]: "team-b", [UPLOADS]: "6" } });
    const token = await tokenOf();
    expect(await preview(1)).toMatchObject({ mcpLabel: "kept", needsRecentSignIn: false });
    await goBack(1);
    expect(storedValues()).toEqual({ ...SET_UP, [LABEL]: "team-b", [UPLOADS]: "5" });
    expect(await withToken(token)).toMatchObject({ status: 405, reasons: [] });
    expect(await withToken(older)).toMatchObject({ status: 401, body: REFUSED });
  });

  test("one of the older version stays refused also over a record that is not in force", async () => {
    await save({ set: SET_UP });
    const older = await tokenOf();
    await save({ set: { [LABEL]: "team-b" } });
    changeOutside();
    restart();
    await goBack(1);
    expect(await withToken(older)).toMatchObject({ status: 401, body: REFUSED });
  });

  test("one of now works on where the version differs only in something else", async () => {
    await save({ set: { ...SET_UP, [UPLOADS]: "5" } });
    await save({ set: { [UPLOADS]: "6" } });
    const token = await tokenOf();
    await goBack(1);
    expect(storedValues()).toEqual({ ...SET_UP, [UPLOADS]: "5" });
    expect(await withToken(token)).toMatchObject({ status: 405, reasons: [] });
  });
});

describe("control 1.4: a token of the label this Studio holds, over a record it refuses", () => {
  /** Another Studio replaced the label, in a record the one here cannot read or that was damaged before it did. */
  const REFUSED_RECORDS: [string, () => void][] = [
    [
      "a newer Studio's",
      () =>
        void store.rows.push(settingsRecord(2, { v: 2, values: { ...SET_UP, [LABEL]: "team-b" }, changed: [LABEL] })),
    ],
    [
      "a damaged one",
      () => {
        store.rows.push(settingsRecord(2, { values: { ...SET_UP, [LABEL]: "team-b" }, changed: [LABEL] }));
        store.rows = [...store.rows.slice(0, -1), changedOutsideStudio(store.rows.at(-1)!, '"by":"', OUTSIDE)];
      },
    ],
  ];
  const WAYS: [string, () => Promise<void>][] = [
    ["starting over with the held values", () => save({ startOver: true, set: SET_UP })],
    [
      "going back to the held version",
      async () => {
        expect((await preview(1)).changes).toMatchObject([{ name: LABEL, after: null, renewed: true }]);
        await goBack(1);
      },
    ],
  ];

  test.each(REFUSED_RECORDS.flatMap(([record, put]) => WAYS.map(([way, go]) => [record, way, put, go] as const)))(
    "%s: %s accepts none on a Studio that starts afterwards",
    async (_record, _way, put, go) => {
      await save({ set: SET_UP });
      const token = await tokenOf();
      put();
      await go();
      expect(storedValues()).toMatchObject({ [ADDRESS]: MCP_TEST_URL });
      restart();
      expect(await withToken(token)).toMatchObject({ status: 401, body: REFUSED });
      expect(await withToken(await tokenOf())).toMatchObject({ status: 405 });
    },
  );

  test("works on where the refused record shows the same label with spaces around it, which no reader counts", async () => {
    await save({ set: SET_UP });
    const token = await tokenOf();
    store.rows = [store.rows[0], settingsRecord(2, { values: { ...SET_UP, [LABEL]: " team-a " }, changed: [LABEL] })];
    store.rows = [store.rows[0], changedOutsideStudio(store.rows[1], '"by":"', OUTSIDE)];
    await save({ startOver: true, set: SET_UP });
    restart();
    expect(await withToken(token)).toMatchObject({ status: 405, reasons: [] });
  });

  test("works on where the refused record shows the same label", async () => {
    await save({ set: SET_UP });
    const token = await tokenOf();
    changeOutside();
    await save({ startOver: true, set: SET_UP });
    restart();
    expect(await withToken(token)).toMatchObject({ status: 405, reasons: [] });
  });
});

/** A small generator with a fixed start, so that a walk that fails can be walked again. */
function numbers(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return Math.floor((state / 4_294_967_296) * below);
  };
}

/** A token of the walk. */
interface Made {
  readonly token: string;
  readonly label: string;
  /** Whether it was accepted after the last change. */
  works: boolean;
  /** Whether a save or a start over ended it. */
  ended: boolean;
}

describe("control 1.4: a walk over saves, copies, going back, starts over, restarts and changes of the environment", () => {
  /** Starts whose walks meet every order of changes the rule of the label is there for. */
  const SEEDS = [4, 5, 10, 22, 26];
  const ADDRESSES = ["https://one.test/api/mcp", "https://two.test/api/mcp"];
  const LABELS = ["team-a", "team-b"];
  const KINDS = [
    ...["save", "save", "unset", "start-over", "start-over"],
    ...["environment", "environment", "restart", "copy", "go-back", "go-back"],
  ];
  const LABEL_IN_ENVIRONMENT = "of-the-environment";

  const accepted = async ({ token }: Made): Promise<boolean> => {
    try {
      await verifyMcpToken(token);
      return true;
    } catch {
      return false;
    }
  };

  test.each(SEEDS)("no change accepts a token again that one before it ended, walk %d", async (seed) => {
    const upTo = numbers(seed);
    const one = <T>(of: readonly T[]): T => of[upTo(of.length)];
    const made: Made[] = [];
    const steps: string[] = [];
    let ends = 0;

    for (let step = 0; step < 150; step += 1) {
      const kind = one(KINDS);
      const set: Record<string, string> = {};
      let byPage = true;
      if (kind === "save") {
        if (process.env[ADDRESS] === undefined && upTo(4) > 0) set[ADDRESS] = one(ADDRESSES);
        if (process.env[LABEL] === undefined && upTo(4) === 0) set[LABEL] = one(LABELS);
        set.OBJECT_UPLOAD_MAX_BYTES = String(step + 1);
        await save({ set });
      } else if (kind === "unset") {
        await save({ unset: [upTo(6) === 0 ? LABEL : ADDRESS] });
      } else if (kind === "copy") {
        const names = [ADDRESS, LABEL].filter((name) => process.env[name] !== undefined);
        if (names.length === 0) continue;
        await copy(...names.slice(upTo(names.length)));
      } else if (kind === "go-back") {
        const genuine = store.rows.filter(({ document }) => !document.includes(OUTSIDE));
        if (genuine.length === 0) continue;
        await goBack(one(genuine).version);
      } else if (kind === "start-over") {
        if (store.rows.length === 0) continue;
        // What the page offers: the values of the record, or others a client sends.
        const values: Record<string, string> = {
          ...storedValues(),
          ...(upTo(2) === 0 ? { [ADDRESS]: one(ADDRESSES) } : {}),
        };
        if (upTo(3) === 0) values[LABEL] = one([...LABELS, ...made.map(({ label }) => label)]);
        changeOutside();
        if (upTo(3) === 0) restart();
        await save({ startOver: true, set: values });
      } else {
        byPage = false;
        if (kind === "restart") restart();
        else {
          const [name, value] = one([
            [ADDRESS, one(ADDRESSES)],
            [MCP_DEFAULT_URL_ENV, one(ADDRESSES)],
            [LABEL, LABEL_IN_ENVIRONMENT],
          ]);
          if (process.env[name] === undefined) process.env[name] = value;
          else delete process.env[name];
        }
        await save({ set: { OBJECT_DOWNLOAD_MAX_BYTES: String(step + 1) } });
      }
      steps.push(`${kind} ${JSON.stringify(set)} -> ${JSON.stringify(storedValues())}`);

      for (const token of made) {
        const now = await accepted(token);
        // The two exceptions: a person types a label that was used before, or the environment has the label.
        const typed = kind === "save" && set[LABEL] === token.label;
        const ofTheEnvironment = token.label === LABEL_IN_ENVIRONMENT;
        if (typed) token.ended = false;
        if (byPage && !typed && !ofTheEnvironment) {
          expect(now && !token.works, `a save accepts a token again:\n${steps.join("\n")}`).toBe(false);
        }
        if (token.ended && !ofTheEnvironment) {
          expect(now, `an ended token is accepted:\n${steps.join("\n")}`).toBe(false);
        }
        if (byPage && token.works && !now) {
          token.ended = true;
          ends += 1;
        }
        token.works = now;
      }
      const label = process.env[LABEL] ?? storedValues()[LABEL];
      const address = process.env[ADDRESS] ?? storedValues()[ADDRESS] ?? process.env[MCP_DEFAULT_URL_ENV];
      if (label !== undefined && address !== undefined) {
        made.push({ token: await tokenOf(), label, works: true, ended: false });
        if (made.length > 40) made.splice(upTo(made.length), 1);
      }
    }
    // The control: there were tokens to accept again.
    expect(ends).toBeGreaterThan(5);
  });
});
