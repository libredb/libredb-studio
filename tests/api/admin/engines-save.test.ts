/**
 * POST /api/admin/engines, the save of Admin, Engines: who may save, every refusal with its text and its audit event,
 * what a save, an added package and a way back write, and what is known when the store fails. Two saves from one version
 * through the real SQLite store are in tests/integration/engines-page-route.test.ts.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { getServerAuditBuffer } from "@/lib/audit";
import { logger } from "@/lib/logger";
import type { EnginesAnswer } from "@/lib/provider-install/engines-answer-types";
import { ENGINES_BODY_MAX_BYTES } from "@/lib/provider-install/engines-change";
import { readStoredSet } from "@/lib/provider-install/stored-set";
import { ProviderSetRowError } from "@/lib/storage/types";
import {
  ALONE,
  ENGINES_NOW,
  enginesDependencies,
  entries,
  mockEnginesRoute,
  OTHER,
  packageOnServer,
  PAIR,
} from "../../helpers/engines-page";
import {
  auditLines,
  choiceVersion,
  FakeProviderSetStore,
  REDIS,
  integrity,
  setVersion,
} from "../../helpers/provider-install-screen";

const harness = mockEnginesRoute();
const { POST } = await import("@/app/api/admin/engines/route");

const ROUTE = "POST /api/admin/engines";
const KEYS = ["GOVERNANCE_SOURCE", "STORAGE_PROVIDER"] as const;
const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
let store = new FakeProviderSetStore();
let log: ReturnType<typeof spyOn>;
let failures: ReturnType<typeof spyOn>;

beforeEach(() => {
  clearRateLimitState();
  getServerAuditBuffer().clear();
  delete process.env.GOVERNANCE_SOURCE;
  process.env.STORAGE_PROVIDER = "sqlite";
  store = new FakeProviderSetStore();
  harness.session = { role: "admin", username: "admin" };
  harness.deps = enginesDependencies(store);
  log = spyOn(console, "log").mockImplementation(() => {});
  failures = spyOn(logger, "error").mockImplementation(() => {});
});

afterEach(() => {
  log.mockRestore();
  failures.mockRestore();
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

const send = (body: unknown) =>
  POST(
    new Request("http://localhost:3000/api/admin/engines", {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );

/** A save that is carried out, and its answer. */
async function save(body: unknown): Promise<EnginesAnswer> {
  const response = await send(body);
  const text = await response.text();
  expect(response.status, text).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return JSON.parse(text) as EnginesAnswer;
}

/** A save that is refused: its status and body, with the reason of its one audit event. */
async function refused(body: unknown): Promise<Record<string, unknown>> {
  const before = store.versions.length;
  log.mockClear();
  const response = await send(body);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(store.versions.length).toBe(before);
  const [event, ...more] = auditLines(log);
  expect(more).toEqual([]);
  expect(event).toMatchObject({
    event: "provider_set",
    action: "choose",
    route: ROUTE,
    actor: "admin",
    outcome: "failure",
  });
  return { status: response.status, audit: event?.reason, ...((await response.json()) as Record<string, unknown>) };
}

/** What the newest version holds. */
function newest() {
  const row = store.versions.at(-1);
  if (row === undefined) throw new Error("nothing was saved");
  const read = readStoredSet(row);
  if (Array.isArray(read)) throw new Error("the saved document is refused");
  const inUse = read.set.choice?.filter((entry) => entry.inUse).map((entry) => entry.package);
  return { row, set: read.set, inUse };
}

describe("POST /api/admin/engines: who may save", () => {
  test("the role is decided before the body is read", async () => {
    harness.session = { role: "user", username: "bob" };
    const request = new Request("http://localhost:3000/api/admin/engines", { method: "POST", body: "{}" });
    Object.defineProperty(request, "body", {
      get: () => {
        throw new Error("read");
      },
    });
    const response = await POST(request);
    expect(response.status).toBe(403);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(auditLines(log)).toEqual([
      expect.objectContaining({ event: "permission_denied", actor: "bob", route: ROUTE }),
    ]);
    harness.session = null;
    expect((await send({ from: 0, inUse: ["@x/alone"] })).status).toBe(401);
    expect(store.versions).toEqual([]);
  });
});

describe("POST /api/admin/engines: a save", () => {
  test("over nothing writes the first version, answers as GET and leaves one audit event", async () => {
    store.connections = { connections: [{ owner: "ann", id: "c1", name: "Payroll", type: "left" }], unreadable: [] };
    const body = await save({ from: 0, inUse: ["@x/alone", "@x/other"] });
    expect(body).toMatchObject({
      newest: 1,
      saved: { version: 1, author: "admin", createdAt: ENGINES_NOW.toISOString() },
    });
    expect(body.copies).toMatchObject([{ version: null, waits: true }]);
    const { row, inUse, set } = newest();
    expect(row).toMatchObject({ version: 1, action: "choose", subject: "2 of 5 engines", author: "admin" });
    expect(inUse).toEqual(["@x/alone", "@x/other"]);
    expect(set).toMatchObject({ catalog: null, packages: [] });
    const events = getServerAuditBuffer().getAll();
    expect(auditLines(log)).toEqual([expect.objectContaining({ event: "provider_set", outcome: "success" })]);
    expect(events).toEqual([
      expect.objectContaining({
        type: "provider_set",
        action: "choose",
        user: "admin",
        target: "2 of 5 engines",
        result: "success",
        details: `version 1 digest ${row.digest} added 0 removed 3`,
      }),
    ]);
    expect(JSON.stringify(events)).not.toContain("Payroll");
  });

  test("over a set that installs packages keeps them, in use, and over one without packages writes none", async () => {
    store.versions.push(setVersion(1, [{ name: REDIS, version: "0.1.4", integrity: integrity("R") }]));
    await save({ from: 1, inUse: ["@x/alone"] });
    expect(newest().set).toMatchObject({
      catalog: { version: "1.3.0" },
      packages: [{ name: REDIS, version: "0.1.4" }],
    });
    expect(newest().inUse).toEqual([REDIS, "@x/alone"]);
    store.versions.splice(0, 2, setVersion(1, []));
    await save({ from: 1, inUse: ["@x/alone"] });
    expect(newest().set).toMatchObject({ catalog: null, packages: [] });
  });

  test("keeps the entries of packages that are not here, and that of a refused package", async () => {
    store.versions.push(choiceVersion(1, [...entries("@x/alone", "@x/other"), { package: "@z/gone", inUse: true }]));
    harness.deps = enginesDependencies(store, {
      packageStates: () => [PAIR, ALONE, { ...OTHER, state: "refused" }],
    });
    await save({ from: 1, inUse: ["@x/pair"] });
    expect(newest().inUse).toEqual(["@x/other", "@x/pair", "@z/gone"]);
    expect(newest().row.subject).toBe("3 of 4 engines");
  });

  test("the second of two saves from one version is refused, with who saved the newer one and when", async () => {
    await save({ from: 0, inUse: ["@x/alone"] });
    harness.session = { role: "admin", username: "carol" };
    await save({ from: 1, inUse: ["@x/other"] });
    harness.session = { role: "admin", username: "admin" };
    expect(await refused({ from: 1, inUse: ["@x/pair"] })).toEqual({
      status: 409,
      audit: "engine_choice_conflict",
      reason: "choice-moved",
      error: "Version 2 was saved after this page was read.",
      newest: { version: 2, author: "carol", createdAt: ENGINES_NOW.toISOString() },
    });
  });

  test("a save another one overtakes in the store is refused the same way", async () => {
    const save0 = store.saveProviderSet.bind(store);
    store.saveProviderSet = async (row) => {
      store.versions.push(choiceVersion(1, entries("@x/other")));
      return save0(row);
    };
    const response = await send({ from: 0, inUse: ["@x/alone"] });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ reason: "choice-moved", newest: { version: 1, author: "alice" } });
    expect(store.versions).toHaveLength(1);
  });
});

describe("POST /api/admin/engines: one engine more", () => {
  test("adds a package to the newest choice and keeps every other entry", async () => {
    store.versions.push(
      choiceVersion(1, [
        { package: "@x/alone", inUse: true },
        { package: "@x/other", inUse: false },
        { package: "@z/gone", inUse: true },
      ]),
    );
    const body = await save({ from: 1, add: "@x/pair" });
    expect(body).toMatchObject({ newest: 2, saved: { version: 2, author: "admin" } });
    expect(body.rows.find((row) => row.package === "@x/pair")).toMatchObject({ saved: true });
    const { row, set } = newest();
    expect(set.choice).toEqual([
      { package: "@x/alone", inUse: true },
      { package: "@x/other", inUse: false },
      { package: "@x/pair", inUse: true },
      { package: "@z/gone", inUse: true },
    ]);
    // The operator's own package has no entry, so it is in use and counted: alone, own, left and right.
    expect(row).toMatchObject({ version: 2, action: "choose", subject: "4 of 5 engines", author: "admin" });
    expect(auditLines(log)).toEqual([expect.objectContaining({ event: "provider_set", outcome: "success" })]);
    expect(getServerAuditBuffer().getAll()).toEqual([
      expect.objectContaining({
        action: "choose",
        target: "4 of 5 engines",
        details: `version 2 digest ${row.digest} added 2 removed 0`,
      }),
    ]);
  });

  test("gives a package the choice does not name no entry", async () => {
    store.versions.push(choiceVersion(1, [{ package: "@x/alone", inUse: true }]));
    await save({ from: 1, add: "@x/pair" });
    expect(newest().set.choice?.map((entry) => entry.package)).toEqual(["@x/alone", "@x/pair"]);
  });

  test("keeps the packages to install and their catalog", async () => {
    const pin = { name: REDIS, version: "0.1.4", integrity: integrity("R") };
    store.versions.push(choiceVersion(1, [...entries("@x/alone"), { package: REDIS, inUse: false }], [pin]));
    await save({ from: 1, add: "@x/other" });
    expect(newest().set).toMatchObject({ catalog: { version: "1.3.0" }, packages: [pin] });
    expect(newest().inUse).toEqual(["@x/alone", "@x/other"]);
  });

  test("over no version, and over one without a choice, it is refused and nothing is saved", async () => {
    const inUse = {
      status: 400,
      audit: "engine_choice_invalid",
      reason: "choice-unchanged",
      error: "Every engine is in use already.",
    };
    expect(await refused({ from: 0, add: "@x/alone" })).toEqual(inUse);
    store.versions.push(setVersion(1, [{ name: REDIS, version: "0.1.4", integrity: integrity("R") }]));
    expect(await refused({ from: 1, add: "@x/alone" })).toEqual(inUse);
  });

  test("refuses a name nobody knows, a refused package and one already in use", async () => {
    store.versions.push(choiceVersion(1, [...entries("@x/alone"), { package: "@z/gone", inUse: false }]));
    harness.deps = enginesDependencies(store, {
      packageStates: () => [PAIR, ALONE, { ...OTHER, state: "refused" }],
    });
    for (const name of ["@x/typo", "@x/other", "@z/gone"]) {
      expect(await refused({ from: 1, add: name })).toEqual({
        status: 400,
        audit: "engine_choice_invalid",
        reason: "choice-unknown",
        error: `No provider package that can be added has the name ${name}.`,
      });
    }
    expect(await refused({ from: 1, add: "@x/alone" })).toMatchObject({
      status: 400,
      reason: "choice-unchanged",
      error: "Version 1 already has these engines in use.",
    });
  });

  test("writes nothing for a package of the operator's without an entry, which is in use already", async () => {
    store.versions.push(choiceVersion(1, [{ package: "@x/alone", inUse: true }]));
    expect(await refused({ from: 1, add: "@acme/own" })).toMatchObject({
      status: 400,
      reason: "choice-unchanged",
      error: "Version 1 already has these engines in use.",
    });
    store.versions.push(
      choiceVersion(2, [
        { package: "@x/alone", inUse: true },
        { package: "@acme/own", inUse: false },
      ]),
    );
    await save({ from: 2, add: "@acme/own" });
    expect(newest().inUse).toEqual(["@acme/own", "@x/alone"]);
  });

  test("is refused over a version that moved", async () => {
    store.versions.push(choiceVersion(1, entries("@x/alone")), choiceVersion(2, entries("@x/other")));
    expect(await refused({ from: 1, add: "@x/pair" })).toMatchObject({
      status: 409,
      audit: "engine_choice_conflict",
      reason: "choice-moved",
      newest: { version: 2, author: "alice" },
    });
  });
});

describe("POST /api/admin/engines: a way back", () => {
  beforeEach(() => {
    store.versions.push(choiceVersion(1, entries("@x/alone")), choiceVersion(2, entries("@x/alone", "@x/other")));
  });

  test("to an earlier choice, to a set without one and to before the first version", async () => {
    await save({ from: 2, restore: 1 });
    expect(newest()).toMatchObject({ inUse: ["@x/alone"], row: { version: 3, subject: "from version 1" } });
    expect(auditLines(log)[0]).toMatchObject({ route: "1 of 5 engines" });
    await save({ from: 3, restore: 0 });
    const every = ["@acme/own", "@x/alone", "@x/other", "@x/pair"];
    expect(newest()).toMatchObject({ inUse: every, row: { version: 4, subject: "from before version 1" } });
    store.versions.splice(0, 1, setVersion(1, []));
    await save({ from: 4, restore: 2 });
    await save({ from: 5, restore: 1 });
    expect(newest().inUse).toEqual(every);
  });

  test("to a version that is not among the newest", async () => {
    for (let version = 3; version <= 30; version++) store.versions.push(choiceVersion(version, entries("@x/pair")));
    await save({ from: 30, restore: 1 });
    expect(newest().inUse).toEqual(["@x/alone"]);
    store.readProviderSetVersion = async (version) => {
      throw new ProviderSetRowError(version, "the row holds an unknown action");
    };
    expect(await refused({ from: 31, restore: 2 })).toMatchObject({
      status: 409,
      audit: "engine_choice_read_only",
      reason: "choice-read-only",
      error: "Version 2 cannot be read, so Studio cannot go back to it.",
    });
  });

  test("is the one change over a newest version that cannot be read", async () => {
    store.versions.push({ ...choiceVersion(3, entries("@x/other")), digest: "0".repeat(64) });
    expect(await refused({ from: 3, inUse: ["@x/alone"] })).toMatchObject({
      status: 409,
      audit: "engine_choice_read_only",
      reason: "choice-read-only",
      error:
        "Version 3 of the choice cannot be read, so every engine is in use. A newer Studio wrote it, or it was changed by hand. Go back to an earlier version below.",
    });
    expect(await refused({ from: 3, add: "@x/alone" })).toMatchObject({ status: 409, reason: "choice-read-only" });
    expect(await refused({ from: 2, inUse: ["@x/alone"] })).toMatchObject({
      reason: "choice-moved",
      newest: { version: 3, author: null, createdAt: null },
    });
    expect(await refused({ from: 3, restore: 3 })).toMatchObject({ status: 409, reason: "choice-read-only" });
    await save({ from: 3, restore: 2 });
    expect(newest()).toMatchObject({ inUse: ["@x/alone", "@x/other"], row: { version: 4 } });
  });

  test("over versions that cannot be read keeps the packages and entries of the newest one that can", async () => {
    const pin = { name: REDIS, version: "0.1.4", integrity: integrity("R") };
    const installed = [...entries("@x/alone", "@x/other"), { package: REDIS, inUse: true }];
    store.versions.push({ ...choiceVersion(3, installed, [pin]), action: "install" });
    const packages = [{ name: REDIS, version: "0.1.4" }];
    const damaged = (version: number) => ({ ...choiceVersion(version, entries("@x/other")), digest: "0".repeat(64) });
    store.versions.push(damaged(4));
    const body = await save({ from: 4, restore: 1 });
    expect(newest()).toMatchObject({ inUse: [REDIS, "@x/alone"], set: { packages }, row: { version: 5 } });
    expect(body.saved).toMatchObject({ version: 5 });
    // A newer Studio can have written many of them.
    for (let version = 6; version <= 40; version++) store.versions.push(damaged(version));
    await save({ from: 40, restore: 0 });
    expect(newest()).toMatchObject({ set: { packages }, row: { version: 41, subject: "from before version 1" } });
    expect(newest().inUse).toContain(REDIS);
  });

  test("over none that can be read takes those of the version gone back to", async () => {
    store.versions.splice(0, 2, { ...choiceVersion(1, entries("@x/alone")), digest: "0".repeat(64) });
    await save({ from: 1, restore: 0 });
    expect(newest()).toMatchObject({ set: { packages: [], catalog: null }, row: { version: 2 } });
  });

  test("says that a version is not there, or has no engine this server can use", async () => {
    expect(await refused({ from: 2, restore: 9 })).toMatchObject({
      status: 404,
      audit: "engine_choice_invalid",
      reason: "choice-version",
      error: "There is no version 9.",
    });
    harness.deps = enginesDependencies(store, { packageStates: () => [PAIR] });
    expect(await refused({ from: 2, restore: 1 })).toMatchObject({
      status: 400,
      reason: "choice-empty",
      error: "No engine of version 1 can be used on this server.",
    });
  });
});

describe("POST /api/admin/engines: what it does not take", () => {
  const INVALID = {
    status: 400,
    audit: "engine_choice_invalid",
    reason: "invalid-body",
    error: "The body must be { from, inUse }, { from, add } or { from, restore }, as API_DOCS states.",
  };

  test.each([
    ["no JSON", "{"],
    ["a list", []],
    ["no from", { inUse: ["@x/alone"] }],
    ["another member", { from: 0, inUse: ["@x/alone"], note: "x" }],
    ["both", { from: 0, inUse: ["@x/alone"], restore: 1 }],
    ["add and inUse", { from: 0, add: "@x/alone", inUse: ["@x/alone"] }],
    ["an add that is no text", { from: 0, add: ["@x/alone"] }],
    ["neither", { from: 0, other: 1 }],
    ["a from below 0", { from: -1, inUse: ["@x/alone"] }],
    ["a from that is no whole number", { from: 0.5, inUse: ["@x/alone"] }],
    ["a name twice", { from: 0, inUse: ["@x/alone", "@x/alone"] }],
    ["a name that is no text", { from: 0, inUse: [1] }],
    ["too many names", { from: 0, inUse: Array.from({ length: 513 }, (_, index) => `@x/${index}`) }],
    ["a restore that is no version", { from: 0, restore: "1" }],
  ])("%s", async (_what, body) => {
    expect(await refused(body)).toEqual(INVALID);
  });

  test("a body over the limit", async () => {
    expect(await refused("x".repeat(ENGINES_BODY_MAX_BYTES + 1))).toEqual({ ...INVALID, status: 413 });
  });

  test("a name nobody knows, no engine at all, only a refused one, and the choice that is saved", async () => {
    const audit = "engine_choice_invalid";
    expect(await refused({ from: 0, inUse: ["@x/typo"] })).toEqual({
      status: 400,
      audit,
      reason: "choice-unknown",
      error: "No provider package of this server or of the saved choice has the name @x/typo.",
    });
    const empty = { status: 400, audit, reason: "choice-empty", error: "Tick at least one engine that can be used." };
    expect(await refused({ from: 0, inUse: [] })).toEqual(empty);
    harness.deps = enginesDependencies(store, {
      packageStates: () => [ALONE, packageOnServer("@x/other", ["other"], { state: "refused" })],
      sampled: () => ["other"],
    });
    expect(await refused({ from: 0, inUse: ["@x/other"] })).toEqual(empty);
    harness.deps = enginesDependencies(store);
    await save({ from: 0, inUse: ["@x/alone"] });
    expect(await refused({ from: 1, inUse: ["@x/alone"] })).toEqual({
      status: 400,
      audit,
      reason: "choice-unchanged",
      error: "Version 1 already has these engines in use.",
    });
  });
});

describe("POST /api/admin/engines: a server that decides otherwise", () => {
  /** The sentence a save is refused with, which a way back and an addition are refused with too. */
  const sentence = async () => {
    const [saving, goingBack] = [
      await refused({ from: 0, inUse: ["@x/alone"] }),
      await refused({ from: 0, restore: 0 }),
    ];
    expect(goingBack).toEqual(saving);
    const { error, ...rest } = saving;
    expect(rest).toEqual({ status: 409, audit: "engine_choice_read_only", reason: "choice-read-only" });
    expect(await refused({ from: 0, add: "@x/alone" })).toEqual({ ...rest, error });
    return error;
  };

  test("the variable, governance, browser storage and no store", async () => {
    harness.deps = enginesDependencies(store, {
      choice: () => ({ source: "variable", types: ["alone"], unknown: [] }),
      served: () => new Map([["alone", { name: "Alone", products: [] }]]),
    });
    expect(await sentence()).toBe(
      "LIBREDB_ENABLED_PROVIDERS decides which engines are in use: 1 of 5. To choose them here, remove it from the environment of the server and restart Studio.",
    );
    process.env.STORAGE_PROVIDER = "local";
    expect(await sentence()).toBe(
      "LIBREDB_ENABLED_PROVIDERS decides which engines are in use: 1 of 5. To use others, change it in the environment of the server and restart Studio.",
    );
    harness.deps = enginesDependencies(store, { choice: () => ({ source: "governance" }) });
    expect(await sentence()).toStartWith("Every engine is in use, because GOVERNANCE_SOURCE is set");
    const local = "Every engine is in use. This server keeps connections in each person's browser";
    harness.deps = enginesDependencies(null, { choice: () => ({ source: "browser-storage" }) });
    expect(await sentence()).toStartWith(local);
    harness.deps = enginesDependencies(null);
    expect(await sentence()).toStartWith(local);
  });
});

describe("POST /api/admin/engines: a store that fails", () => {
  const fail = async () => {
    throw new Error("connect ECONNREFUSED db.internal:5432");
  };
  const body = { from: 0, inUse: ["@x/alone"] };
  const unavailable = { status: 503, audit: "engine_choice_unavailable", reason: "engines-store-unavailable" };

  test("before the save nothing was saved, and the driver's text is in the log alone", async () => {
    store.readProviderSetHistory = fail;
    expect(await refused(body)).toEqual({
      ...unavailable,
      error: "The server store did not answer, so nothing was saved.",
      nothingSaved: true,
    });
    expect(String(failures.mock.calls[0]?.[1])).toContain("ECONNREFUSED");
  });

  test("and the same where the version to go back to is not read", async () => {
    for (let version = 1; version <= 30; version++) {
      store.versions.push(choiceVersion(version, entries(version % 2 === 0 ? "@x/alone" : "@x/other")));
    }
    store.readProviderSetVersion = fail;
    expect(await refused({ from: 30, restore: 2 })).toMatchObject({ ...unavailable, nothingSaved: true });
  });

  test("at the save nobody knows", async () => {
    store.saveProviderSet = fail;
    expect(await refused(body)).toEqual({
      ...unavailable,
      error: "The server store did not confirm the save. Load the page again to see whether it was saved.",
    });
  });

  test("after the save it is saved all the same", async () => {
    const write = store.saveProviderSet.bind(store);
    store.saveProviderSet = async (row) => {
      const written = await write(row);
      store.readProviderSetHistory = fail;
      return written;
    };
    const response = await send(body);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: "The choice is saved, and the server store did not answer after that. Load the page again.",
      reason: "engines-store-unavailable",
    });
    expect(auditLines(log)).toEqual([expect.objectContaining({ outcome: "success" })]);
    expect(store.versions).toHaveLength(1);
  });

  test("an error that is not the store's, and a document the next start would refuse, store nothing", async () => {
    harness.deps = enginesDependencies(store, {
      packageStates: () => [ALONE, packageOnServer("no package name", ["x"])],
    });
    expect((await send(body)).status).toBe(500);
    harness.deps = enginesDependencies(store, {
      choice: () => {
        throw new Error("not recorded");
      },
    });
    expect((await send(body)).status).toBe(500);
    harness.deps = enginesDependencies(store);
    let isSaved = false;
    const write = store.saveProviderSet.bind(store);
    store.saveProviderSet = async (row) => {
      isSaved = true;
      return write(row);
    };
    harness.deps = enginesDependencies(store, {
      now: () => {
        if (isSaved) throw new Error("no clock");
        return ENGINES_NOW;
      },
    });
    expect((await send(body)).status).toBe(500);
    expect(store.versions).toHaveLength(1);
  });
});
