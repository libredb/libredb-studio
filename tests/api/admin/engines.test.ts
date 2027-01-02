/**
 * GET /api/admin/engines, what Admin, Engines draws, over the in-memory provider set store (tests/helpers/engines-page.ts).
 * The server's own dependencies are held by tests/integration/engines-page-route.test.ts over a real store.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { logger } from "@/lib/logger";
import type { EngineChoice } from "@/lib/provider-host/engine-choice";
import type { EnginesAnswer } from "@/lib/provider-install/engines-answer-types";
import { ProviderSetRowError } from "@/lib/storage/types";
import {
  ALONE,
  ENGINES_NOW,
  engineNames,
  enginesDependencies,
  entries,
  mockEnginesRoute,
  OTHER,
  OWN,
  packageOnServer,
  PAIR,
} from "../../helpers/engines-page";
import { auditLines, choiceVersion, FakeProviderSetStore, setVersion } from "../../helpers/provider-install-screen";

const harness = mockEnginesRoute();
const { GET } = await import("@/app/api/admin/engines/route");

const KEYS = ["GOVERNANCE_SOURCE", "STORAGE_PROVIDER"] as const;
const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
let store = new FakeProviderSetStore();
let log: ReturnType<typeof spyOn>;
let failures: ReturnType<typeof spyOn>;

beforeEach(() => {
  clearRateLimitState();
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

const ask = () => GET(new Request("http://localhost:3000/api/admin/engines"));

async function answer(): Promise<EnginesAnswer> {
  const response = await ask();
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return (await response.json()) as EnginesAnswer;
}

const stored = (version: number, types: string[]): EngineChoice => ({
  source: "stored",
  version,
  digest: "",
  types,
  newEngines: [],
  absent: [],
});

describe("GET /api/admin/engines: who may ask", () => {
  test("refuses a user and writes it to the audit log, without a read of the store", async () => {
    harness.session = { role: "user", username: "bob" };
    harness.deps = enginesDependencies(null, {
      store: async () => {
        throw new Error("asked");
      },
    });
    const response = await ask();
    expect(response.status).toBe(403);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(auditLines(log)).toEqual([
      expect.objectContaining({ event: "permission_denied", reason: "insufficient_role", actor: "bob" }),
    ]);
  });

  test("refuses a request without a session", async () => {
    harness.session = null;
    const response = await ask();
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});

describe("GET /api/admin/engines: what decides the engines", () => {
  test("nobody chose: a choice can be saved, and every engine is in use", async () => {
    const body = await answer();
    expect(body).toMatchObject({ access: { writable: true }, running: { source: "none", version: null }, newest: 0 });
    expect(body.saved).toBeNull();
    expect(body.rows.map((row) => row.package)).toEqual([ALONE, PAIR, OTHER, OWN].map(({ name }) => name));
    expect(body.rows.flatMap((row) => row.engines).every((engine) => engine.inUse)).toBe(true);
    expect(body.copies).toEqual([
      { name: "studio-0", version: null, waits: false, problem: null, seenAt: ENGINES_NOW.toISOString() },
    ]);
    expect(body.history).toEqual([]);
  });

  test("a saved choice: its version, the entries of the packages and those that are gone", async () => {
    store.versions.push(choiceVersion(1, [...entries("@x/alone"), { package: "@z/gone", inUse: true }]));
    harness.deps = enginesDependencies(store, {
      choice: () => stored(1, ["alone"]),
      packageStates: () => [ALONE, ...[PAIR, OTHER, OWN].map((pkg) => ({ ...pkg, state: "not-in-use" as const }))],
      served: () => engineNames(["alone"]),
      unused: () => engineNames(["left", "right", "other", "own"]),
    });
    const body = await answer();
    expect(body).toMatchObject({
      access: { writable: true },
      running: { source: "stored", version: 1 },
      newest: 1,
      saved: { version: 1, author: "alice" },
      absent: ["@z/gone"],
    });
    expect(body.rows.filter((row) => row.saved).map((row) => row.package)).toEqual(["@x/alone"]);
    expect(body.rows.find((row) => row.package === "@x/pair")?.engines).toEqual([
      { id: "left", name: "Left", products: ["leftwire"], inUse: false },
      { id: "right", name: "Right", products: ["rightwire"], inUse: false },
    ]);
  });

  test.each([
    ["sqlite", undefined, true],
    ["local", undefined, false],
    ["sqlite", "postgres", false],
  ])(
    "the variable, with %s storage and governance %p: a choice could be saved without it: %p",
    async (storage, source, savesWithout) => {
      process.env.STORAGE_PROVIDER = storage;
      if (source !== undefined) process.env.GOVERNANCE_SOURCE = source;
      store.versions.push(choiceVersion(4, entries("@x/other")));
      harness.deps = enginesDependencies(store, {
        choice: () => ({ source: "variable", types: ["alone", "other"], unknown: ["typo"] }),
        served: () => engineNames(["alone"]),
      });
      expect(await answer()).toMatchObject({
        access: { writable: false, reason: "variable", savesWithout },
        running: { source: "variable", version: null },
        unknownNames: ["typo"],
        refusedNames: ["other"],
        saved: { version: 4 },
        copies: [],
      });
    },
  );

  test("governance reads no source of the operator, and browser storage has no store", async () => {
    process.env.GOVERNANCE_SOURCE = "postgres";
    harness.deps = enginesDependencies(store, {
      choice: () => ({ source: "governance" }),
      seeded: async () => {
        throw new Error("asked");
      },
    });
    expect(await answer()).toMatchObject({ access: { writable: false, reason: "governance" }, copies: [] });
    delete process.env.GOVERNANCE_SOURCE;
    harness.deps = enginesDependencies(null, { choice: () => ({ source: "browser-storage" }) });
    expect(await answer()).toMatchObject({
      access: { writable: false, reason: "browser-storage" },
      newest: 0,
      copies: [],
      history: [],
    });
  });

  test("a newest version that cannot be read keeps a save away and leaves the earlier ones to go back to", async () => {
    const damaged = { ...choiceVersion(2, entries("@x/other")), digest: "0".repeat(64) };
    store.versions.push(choiceVersion(1, entries("@x/alone")), damaged);
    expect(await answer()).toMatchObject({
      access: { writable: false, reason: "choice-unreadable" },
      newest: 2,
      saved: null,
      history: [{ version: 2, unreadable: true }, { version: 1 }],
      copies: [{ waits: false }],
    });
  });

  test("a start that met a silent store leaves the page writable and says what happened", async () => {
    store.versions.push(choiceVersion(1, entries("@x/alone")));
    harness.deps = enginesDependencies(store, {
      choice: () => ({ source: "store-unreadable", sentence: "", attempts: 6 }),
      generatedSecrets: () => "JWT_SECRET was generated.",
    });
    expect(await answer()).toMatchObject({
      access: { writable: true },
      running: { source: "store-unreadable", version: null },
      copies: [{ name: "studio-0", waits: true, problem: "store" }],
      generatedSecrets: "JWT_SECRET was generated.",
    });
  });
});

describe("GET /api/admin/engines: the running copies", () => {
  const report = (replica: string, runningVersion: number, runningDigest: string) =>
    store.reportReplica({
      replica,
      runningVersion,
      runningDigest,
      state: "serving",
      detail: null,
      bootedAt: ENGINES_NOW.toISOString(),
      seenAt: ENGINES_NOW.toISOString(),
    });

  test("one of two restarted: the other waits on the earlier choice", async () => {
    const one = choiceVersion(1, entries("@x/alone"));
    store.versions.push(one, choiceVersion(2, entries("@x/other")));
    await report("studio-1", 1, one.digest);
    harness.deps = enginesDependencies(store, { choice: () => stored(2, ["other"]) });
    expect((await answer()).copies).toMatchObject([
      { name: "studio-0", version: 2, waits: false },
      { name: "studio-1", version: 1, waits: true },
    ]);
  });

  test("a copy on a version older than the history is compared with what that version holds", async () => {
    const first = choiceVersion(1, entries("@x/alone"));
    store.versions.push(first);
    for (let version = 2; version <= 30; version++) {
      store.versions.push(choiceVersion(version, entries(version % 2 === 0 ? "@x/alone" : "@x/other")));
    }
    await report("studio-1", 1, first.digest);
    expect((await answer()).copies).toMatchObject([
      { name: "studio-0" },
      { name: "studio-1", version: 1, waits: false },
    ]);
    // The row can have been damaged since: what it held is not known, only that it is another version.
    await report("studio-1", 1, "f".repeat(64));
    store.readProviderSetVersion = async (version) => {
      throw new ProviderSetRowError(version, "the row holds an unknown action");
    };
    expect((await answer()).copies).toMatchObject([
      { name: "studio-0" },
      { name: "studio-1", version: 1, waits: true },
    ]);
  });

  test("a store that does not answer with the version a copy runs is a 503", async () => {
    for (let version = 1; version <= 30; version++) {
      store.versions.push(choiceVersion(version, entries(version % 2 === 0 ? "@x/alone" : "@x/other")));
    }
    await report("studio-1", 1, store.versions[0].digest);
    store.readProviderSetVersion = async () => {
      throw new Error("connect ECONNREFUSED db.internal:5432");
    };
    const response = await ask();
    expect(response.status).toBe(503);
  });
});

describe("GET /api/admin/engines: the history", () => {
  const upgrade = (version: number, names = ["@x/alone"]) => ({
    ...choiceVersion(version, entries(...names)),
    action: "upgrade" as const,
  });
  const versionsOf = async () => (await answer()).history.map(({ version }) => version);

  test("lists twenty lines, the last of them compared with the version below it", async () => {
    for (let version = 1; version <= 21; version++) {
      store.versions.push(choiceVersion(version, entries(version % 2 === 0 ? "@x/other" : "@x/alone")));
    }
    const { history } = await answer();
    expect(history.map(({ version }) => version)).toEqual(Array.from({ length: 20 }, (_, index) => 21 - index));
    expect(history.at(-1)).toMatchObject({ version: 2, added: ["Other"], removed: ["Alone"] });
  });

  test("reads on over versions that changed no engine, until there are twenty lines or no version is left", async () => {
    store.versions.push(choiceVersion(1, entries("@x/other")), choiceVersion(2, entries("@x/alone")));
    for (let version = 3; version <= 130; version++) store.versions.push(upgrade(version));
    expect(await versionsOf()).toEqual([2, 1]);
    for (let version = 131; version <= 149; version++) store.versions.push(choiceVersion(version, entries("@x/alone")));
    // Nineteen of the newest and the second version: the first is one line too many.
    expect(await versionsOf()).toEqual([...Array.from({ length: 19 }, (_, index) => 149 - index), 2]);
  });

  test("is empty where nobody ever chose, however many versions the install screen wrote", async () => {
    for (let version = 1; version <= 40; version++) store.versions.push(setVersion(version, []));
    expect(await versionsOf()).toEqual([]);
  });
});

test("an engine a refused package names too has the name of the one that can be used", async () => {
  const stranger = packageOnServer("@acme/stranger", ["alone"], { directory: "operator", state: "refused" });
  store.versions.push(choiceVersion(1, entries("@x/pair")));
  harness.deps = enginesDependencies(store, {
    packageStates: () => [PAIR, ALONE, stranger],
    // Its row stands above the one of the refused package, which has the id for a name.
    served: () => new Map([["alone", { name: "A Lone", products: [] }]]),
  });
  const [line] = (await answer()).history;
  expect(line).toMatchObject({ removed: ["A Lone"] });
});

describe("GET /api/admin/engines: the connections", () => {
  test("names a stored connection by owner, id, name and engine, and nothing else of it", async () => {
    store.connections = {
      connections: [
        { owner: "ann", id: "c1", name: "Orders", type: "left" },
        { owner: "ann", id: null, name: null, type: null },
      ],
      unreadable: [{ owner: "bob", reason: "not-json" }],
    };
    harness.deps = enginesDependencies(store, {
      seeded: async () => ({
        engines: [{ id: "seed-1", name: "Shared", type: "own" }],
        unreadable: ["caprover-discovery"],
      }),
      sampled: () => ["other"],
    });
    const body = await answer();
    expect(body.connections).toEqual({
      stored: [{ owner: "ann", id: "c1", name: "Orders", engine: "left" }],
      unreadable: ["bob"],
      seeded: [{ id: "seed-1", name: "Shared", engine: "own" }],
      unreadableSources: ["caprover-discovery"],
    });
    expect(body.rows.map((row) => [row.package, row.proposed, row.samples])).toEqual([
      ["@x/alone", false, false],
      ["@x/pair", true, false],
      ["@x/other", true, true],
      ["@acme/own", true, false],
    ]);
  });
});

describe("GET /api/admin/engines: a store that does not answer", () => {
  test.each(["store", "readProviderSetHistory", "listConnectionEngines", "listReplicas"] as const)(
    "answers 503 where %s fails, and keeps the driver's text for the log",
    async (member) => {
      const fail = async () => {
        throw new Error("connect ECONNREFUSED db.internal:5432");
      };
      if (member === "store") harness.deps = enginesDependencies(store, { store: fail });
      else store[member] = fail;
      const response = await ask();
      expect(response.status).toBe(503);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual({
        error: "The server store did not answer.",
        reason: "engines-store-unavailable",
      });
      expect(String(failures.mock.calls[0]?.[1])).toContain("ECONNREFUSED");
    },
  );

  test("an error that is not the store's is answered as any route's", async () => {
    harness.deps = enginesDependencies(store, {
      packageStates: () => {
        throw new Error("not recorded");
      },
    });
    const response = await ask();
    expect(response.status).toBe(500);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  test("a set of the first form is a version, and no choice", async () => {
    store.versions.push(setVersion(1, []));
    expect(await answer()).toMatchObject({ access: { writable: true }, newest: 1, saved: null, history: [] });
  });
});
