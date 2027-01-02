/** What Admin, Engines draws and writes, worked out without a store or a server (src/lib/provider-install/engines-view.ts). */
import { describe, expect, test } from "bun:test";
import type { EngineChoice } from "@/lib/provider-host/engine-choice";
import type { ProviderPackageState } from "@/lib/provider-host/package-states";
import {
  engineCopies,
  engineHistory,
  engineRows,
  newestContent,
  type ReadVersion,
  readVersion,
  savedChoice,
  wayBack,
} from "@/lib/provider-install/engines-view";
import type { EngineEntry } from "@/lib/provider-install/set";
import type { ProviderSetVersion, StoredReplica } from "@/lib/storage/types";
import { choiceVersion, integrity, setVersion } from "../../../helpers/provider-install-screen";

const pkg = (
  name: string,
  engines: string[],
  state: ProviderPackageState["state"] = "admitted",
  directory: ProviderPackageState["directory"] = "bundled",
): ProviderPackageState => ({
  directory,
  name,
  version: "1.0.0",
  engines,
  digest: null,
  state,
  refusal: null,
  source: "local",
  grantSource: "manifest",
  loosenedClaims: [],
  reservedWithoutLine: [],
  nativeAddon: false,
});

const PAIR = pkg("@x/pair", ["left", "right"]);
const ALONE = pkg("@x/alone", ["alone"]);
const OTHER = pkg("@x/other", ["other"]);
const OWN = pkg("@acme/own", ["own"], "admitted", "operator");
const SERVER = [PAIR, ALONE, OTHER, OWN];
const named = (ids: string[]) =>
  new Map(ids.map((id) => [id, { name: id[0]?.toUpperCase() + id.slice(1), products: [`${id}wire`] }] as const));
const on = (...names: string[]): EngineEntry[] =>
  ["@acme/own", "@x/alone", "@x/other", "@x/pair"].map((name) => ({ package: name, inUse: names.includes(name) }));
const FACTS = {
  states: SERVER,
  served: named(["left", "right", "alone", "other", "own"]),
  unused: named([]),
  choice: null,
  connected: new Set<string>(),
  sampled: new Set<string>(),
};

describe("engineRows", () => {
  test("one row for each package, by the names of its engines, with what each engine is", () => {
    const rows = engineRows({
      ...FACTS,
      states: [PAIR, { ...ALONE, state: "not-in-use" }, OWN],
      // The variable can name one engine of two.
      served: named(["left", "own"]),
      unused: named(["right", "alone"]),
    });
    expect(rows.map((row) => row.package)).toEqual(["@x/alone", "@x/pair", "@acme/own"]);
    expect(rows[1]).toEqual({
      package: "@x/pair",
      engines: [
        { id: "left", name: "Left", products: ["leftwire"], inUse: true },
        { id: "right", name: "Right", products: ["rightwire"], inUse: false },
      ],
      origin: "studio",
      state: "admitted",
      saved: null,
      proposed: false,
      samples: false,
    });
  });

  test("proposes an engine with a connection or a listed sample, and every package of the operator", () => {
    const rows = engineRows({ ...FACTS, connected: new Set(["right"]), sampled: new Set(["alone"]) });
    expect(Object.fromEntries(rows.map((row) => [row.package, row.proposed]))).toEqual({
      "@x/alone": true,
      "@x/other": false,
      "@x/pair": true,
      "@acme/own": true,
    });
    expect(rows.filter((row) => row.samples).map((row) => row.package)).toEqual(["@x/alone"]);
  });

  test("gives each package its entry of the newest version, and null without one", () => {
    const rows = engineRows({ ...FACTS, choice: [{ package: "@x/pair", inUse: false }] });
    expect(rows.filter((row) => row.saved === null)).toHaveLength(3);
    expect(rows.find((row) => row.package === "@x/pair")?.saved).toBe(false);
  });

  test("an engine of a refused package has its id for a name and is not in use, whoever else serves it", () => {
    const stranger = pkg("@acme/stranger", ["left"], "refused", "operator");
    const copy = pkg("@x/alone", ["alone"], "refused", "operator");
    const rows = engineRows({ ...FACTS, states: [PAIR, ALONE, stranger, copy] });
    expect(rows.find((row) => row.package === "@acme/stranger")?.engines).toEqual([
      { id: "left", name: "left", products: [], inUse: false },
    ]);
    // The operator's package of a bundled name is never served: the bundled one's row stands for the name.
    const alone = rows.filter((row) => row.package === "@x/alone");
    expect(alone.map((row) => [row.origin, row.state])).toEqual([["studio", "admitted"]]);
  });
});

const read = (...rows: ProviderSetVersion[]): ReadVersion[] =>
  rows.toReversed().map((row) => readVersion({ version: row.version, row }));
const packages = SERVER;
const nameOf = (id: string) => id.toUpperCase();
const history = (versions: ReadVersion[], running: string[] = [], on: readonly ProviderPackageState[] = packages) =>
  engineHistory({ versions, areAll: true, packages: on, nameOf, running });
const PIN = [{ name: "@libredb/provider-redis", version: "0.1.4", integrity: integrity("R") }];

describe("engineHistory", () => {
  test("compares each version with the one below, and the first with every engine", () => {
    const lines = history(read(choiceVersion(1, on("@x/alone")), choiceVersion(2, on("@x/alone", "@x/pair"))));
    expect(lines).toMatchObject([
      { version: 2, engines: 3, added: ["LEFT", "RIGHT"], removed: [], from: null, back: { comes: [], goes: [] } },
      {
        version: 1,
        engines: 1,
        added: [],
        removed: ["LEFT", "RIGHT", "OTHER", "OWN"],
        back: { comes: [], goes: ["left", "right"] },
      },
    ]);
  });

  test("names a package that is not on this server by its package name, and counts only engines of this server", () => {
    const gone = [...on("@x/alone"), { package: "@z/gone", inUse: true }];
    const [line] = history(read(choiceVersion(1, on("@x/alone")), choiceVersion(2, gone)));
    expect(line).toMatchObject({ engines: 1, added: ["@z/gone"] });
  });

  test("leaves out a version of the install screen that changed no engine", () => {
    const pinned = [...on("@x/alone"), { package: PIN[0]?.name as string, inUse: true }];
    const rows = read(
      choiceVersion(1, on("@x/alone")),
      { ...choiceVersion(2, on("@x/alone")), action: "upgrade" },
      { ...choiceVersion(3, pinned, PIN), action: "install" },
    );
    expect(history(rows).map((line) => line.version)).toEqual([3, 1]);
    // A set of the first form leaves every engine in use.
    expect(history(read(setVersion(1, PIN)))).toEqual([]);
  });

  test("only compares with the last version read where more are below it, and with every engine where none is", () => {
    const versions = read(choiceVersion(1, on("@x/alone")), choiceVersion(2, on("@x/other")));
    const lines = engineHistory({ versions, areAll: false, packages, nameOf, running: [] });
    expect(lines).toMatchObject([{ version: 2, added: ["OTHER"], removed: ["ALONE"] }]);
    expect(history(versions)).toMatchObject([
      { version: 2 },
      { version: 1, removed: ["LEFT", "RIGHT", "OTHER", "OWN"] },
    ]);
  });

  test("a package that is not here counts only between two choices: without one every engine was in use", () => {
    const pinned = [...on("@x/alone"), { package: PIN[0]?.name as string, inUse: true }];
    // The set installed it before anybody chose, and the choice keeps it.
    expect(history(read(setVersion(1, PIN), choiceVersion(2, pinned, PIN)))[0]).toMatchObject({
      version: 2,
      added: [],
      removed: ["LEFT", "RIGHT", "OTHER", "OWN"],
    });
    // The operator took a package away after the first choice.
    const gone = [...on("@x/alone"), { package: "@acme/gone", inUse: true }];
    expect(history(read(choiceVersion(1, gone)))[0]).toMatchObject({ added: [] });
    expect(history(read(choiceVersion(1, on("@x/alone")), choiceVersion(2, pinned, PIN)))[0]).toMatchObject({
      added: [PIN[0]?.name],
    });
  });

  test("a way back brings no engine of a refused package into use", () => {
    const states = [PAIR, ALONE, { ...OTHER, state: "refused" as const }, OWN];
    const versions = read(choiceVersion(1, on("@x/alone", "@x/other")), choiceVersion(2, on("@x/alone", "@x/pair")));
    expect(history(versions, [], states)[1]).toMatchObject({
      version: 1,
      engines: 2,
      back: { comes: [], goes: ["left", "right"] },
    });
  });

  test("reads the version a way back went to from its subject, 0 for before the first", () => {
    const from = (subject: string, action: ProviderSetVersion["action"] = "choose") => {
      const [line] = history(read({ ...choiceVersion(4, on("@x/alone")), subject, action }));
      return (line as { from: number | null }).from;
    };
    expect(from("from version 3")).toBe(3);
    expect(from("from before version 1")).toBe(0);
    expect(from("1 of 5 engines")).toBeNull();
    expect(from("from version 3", "begin")).toBeNull();
  });

  test("names a version that cannot be read, and says of the one above it nothing nobody knows", () => {
    const damaged = { ...choiceVersion(2, on("@x/other")), digest: "0".repeat(64) };
    const lines = history([...read(choiceVersion(3, on("@x/alone"))), ...read(damaged), { version: 1, content: null }]);
    expect(lines).toMatchObject([
      { version: 3, engines: 1, added: [], removed: [] },
      { version: 2, unreadable: true },
      { version: 1, unreadable: true },
    ]);
  });

  test("compares a way back with what runs where the newest version cannot be read", () => {
    const lines = history([{ version: 2, content: null }, ...read(choiceVersion(1, on("@x/alone")))], ["other"]);
    expect(lines[1]).toMatchObject({ back: { comes: ["alone"], goes: ["other"] } });
  });

  test("a way back over a version that cannot be read keeps what the newest readable one says of other packages", () => {
    const only = (name: string) => [{ package: name, inUse: true }];
    const versions = [
      { version: 3, content: null },
      ...read(choiceVersion(1, only("@x/alone")), choiceVersion(2, on("@x/other"))),
    ];
    expect(history(versions, ["other"])[2]).toMatchObject({ version: 1, back: { comes: ["alone"], goes: [] } });
  });
});

const NOW = new Date("2027-01-02T10:00:00.000Z");
const replica = (name: string, extra: Partial<StoredReplica> = {}): StoredReplica => ({
  replica: name,
  runningVersion: null,
  runningDigest: null,
  state: "serving",
  detail: null,
  bootedAt: "2027-01-02T09:00:00.000Z",
  seenAt: "2027-01-02T09:59:40.000Z",
  ...extra,
});
const failed = (rule: string, failedDigest: string | null = null) => ({
  state: "install-failed" as const,
  detail: JSON.stringify({ failedDigest, refusals: [{ rule, sentence: "It did." }], serving: "bundled" }),
});
const stored = (version: number, types: string[]): EngineChoice => ({
  source: "stored",
  version,
  digest: "",
  types,
  newEngines: [],
  absent: [],
});

describe("engineCopies", () => {
  const one = choiceVersion(1, on("@x/alone"));
  const two = choiceVersion(2, on("@x/alone", "@x/other"));
  const copies = (
    replicas: StoredReplica[],
    versions = read(one, two),
    choice: EngineChoice = stored(2, ["other", "alone"]),
    on: readonly ProviderPackageState[] = packages,
  ) => engineCopies({ replicas, versions, packages: on, own: { name: "b", choice, installFailed: false }, now: NOW });

  test("a copy on an earlier choice waits, one on the newest does not, and this process is always there", () => {
    const rows = [
      replica("a", { runningVersion: 1, runningDigest: one.digest }),
      replica("c", { runningVersion: 2, runningDigest: two.digest }),
    ];
    expect(copies(rows)).toEqual([
      { name: "a", version: 1, waits: true, problem: null, seenAt: "2027-01-02T09:59:40.000Z" },
      { name: "b", version: 2, waits: false, problem: null, seenAt: NOW.toISOString() },
      { name: "c", version: 2, waits: false, problem: null, seenAt: "2027-01-02T09:59:40.000Z" },
    ]);
  });

  test("leaves out a stopped copy and one unseen for more than ten minutes, and says this process once", () => {
    const rows = [
      replica("a", { state: "stopped" }),
      replica("b", { runningVersion: 1, runningDigest: one.digest }),
      replica("c", { seenAt: "2027-01-02T09:49:59.000Z" }),
    ];
    expect(copies(rows)).toEqual([expect.objectContaining({ name: "b", version: 2 })]);
  });

  test("a version with the same engines is nothing to wait for", () => {
    const again = { ...choiceVersion(3, on("@x/alone", "@x/other"), []), action: "upgrade" as const };
    const rows = [replica("a", { runningVersion: 2, runningDigest: two.digest })];
    expect(copies(rows, read(two, again)).map((copy) => copy.waits)).toEqual([false, false]);
    // Nobody chose: every engine is wanted, and a copy without a version has every engine.
    expect(copies([replica("a")], [], { source: "none" }).map((copy) => copy.waits)).toEqual([false, false]);
  });

  test("an engine of a refused package is nothing to wait for, since no restart brings it", () => {
    const states = [PAIR, ALONE, { ...OTHER, state: "refused" as const }, OWN];
    const all = choiceVersion(1, on("@x/alone", "@x/pair", "@acme/own"));
    const waits = (versions: ReadVersion[], choice: EngineChoice) =>
      copies([replica("a")], versions, choice, states).map((copy) => copy.waits);
    // Every engine that can be used is ticked, while this server and the copy still run without a choice.
    expect(waits(read(all), { source: "none" })).toEqual([false, false]);
    expect(waits([], stored(1, ["left", "right", "alone", "own"]))).toEqual([false, false]);
    expect(waits(read(all), stored(1, ["left", "right", "alone", "own", "other"]))).toEqual([false, false]);
    expect(waits(read(choiceVersion(1, on("@x/alone"))), { source: "none" })).toEqual([true, true]);
  });

  test("a copy that follows a version this server cannot read waits for the newest, unless it follows that one", () => {
    const rows = (version: number) => [replica("a", { runningVersion: version, runningDigest: "9".repeat(64) })];
    const versions = [...read(two), { version: 1, content: null }];
    expect(copies(rows(1), versions)[0]).toMatchObject({ name: "a", version: 1, waits: true });
    expect(copies(rows(2), versions)[0]).toMatchObject({ name: "a", version: 2, waits: false });
  });

  test("says what kept a copy from the newest version", () => {
    const rows = [
      replica("a", failed("install-store-unreadable")),
      replica("c", failed("set-digest")),
      replica("d", failed("install-registry", two.digest)),
    ];
    expect(copies(rows).map(({ name, version, waits, problem }) => [name, version, waits, problem])).toEqual([
      ["a", null, true, "store"],
      ["b", 2, false, null],
      ["c", null, true, "choice"],
      // A choice applies also where the packages of its version could not be installed.
      ["d", 2, false, "install"],
    ]);
  });

  test("says what kept this process from it", () => {
    const own = (choice: EngineChoice, installFailed = false) =>
      engineCopies({
        replicas: [],
        versions: read(one),
        packages,
        own: { name: "b", choice, installFailed },
        now: NOW,
      });
    expect(own({ source: "store-unreadable", sentence: "", attempts: 1 })).toMatchObject([
      { problem: "store", waits: true },
    ]);
    expect(own({ source: "choice-unreadable", version: 1, digest: null, refusals: [] })).toMatchObject([
      { problem: "choice", version: null },
    ]);
    expect(own(stored(1, ["alone"]), true)).toMatchObject([{ problem: "install", waits: false }]);
  });

  test("nobody waits for a version that cannot be read", () => {
    const rows = [replica("a", { runningVersion: 1, runningDigest: one.digest })];
    expect(copies(rows, [{ version: 3, content: null }, ...read(one)]).map((copy) => copy.waits)).toEqual([
      false,
      false,
    ]);
  });
});

describe("savedChoice", () => {
  const rowsOver = (choice: EngineEntry[] | null, states = SERVER) => engineRows({ ...FACTS, states, choice });

  test("writes an entry for each package, and no catalog where nothing is installed", () => {
    expect(savedChoice(new Set(["@x/alone"]), rowsOver(null), null)).toEqual({
      catalog: null,
      packages: [],
      choice: expect.arrayContaining(on("@x/alone")),
    });
  });

  test("keeps what is installed, in use where the version said nothing of it", () => {
    const [line] = read(setVersion(1, PIN));
    const content = savedChoice(new Set(["@x/alone"]), rowsOver(null), line?.content ?? null);
    expect(content.packages.map(({ name }) => name)).toEqual(["@libredb/provider-redis"]);
    expect(content.catalog?.version).toBe("1.3.0");
    expect(content.choice).toContainEqual({ package: "@libredb/provider-redis", inUse: true });
  });

  test("keeps the entries of packages that are not on this server", () => {
    const [line] = read(choiceVersion(1, [...on("@x/alone"), { package: "@z/gone", inUse: true }]));
    const content = savedChoice(new Set(["@z/gone"]), rowsOver(null), line?.content ?? null);
    expect(content.choice).toContainEqual({ package: "@z/gone", inUse: true });
    expect(content.choice).toContainEqual({ package: "@x/alone", inUse: false });
  });

  test("leaves a refused package as it is, or as proposed where nobody said", () => {
    const states = [ALONE, { ...OTHER, state: "refused" as const }, { ...OWN, state: "refused" as const }];
    const entry = (choice: EngineEntry[] | null, ticks: string[], name: string) =>
      savedChoice(new Set(ticks), rowsOver(choice, states), null).choice.find((item) => item.package === name)?.inUse;
    expect(entry(on("@x/other"), [], "@x/other")).toBe(true);
    expect(entry(on("@x/alone"), ["@x/other"], "@x/other")).toBe(false);
    expect(entry(null, ["@x/other"], "@x/other")).toBe(false);
    expect(entry(null, [], "@acme/own")).toBe(true);
  });
});

test("the newest content is that of the newest version that can be read, or none", () => {
  const two = read(choiceVersion(1, on("@x/alone")), choiceVersion(2, on("@x/other")));
  expect(newestContent(two)).toBe(two[0]?.content ?? null);
  expect(newestContent([{ version: 3, content: null }, ...two])).toBe(two[0]?.content ?? null);
  expect(newestContent([{ version: 1, content: null }])).toBeNull();
  expect(newestContent([])).toBeNull();
});

describe("wayBack", () => {
  const contentOf = (row: ProviderSetVersion) => read(row)[0]?.content ?? null;
  const inUse = (content: { choice: readonly EngineEntry[] }) =>
    content.choice
      .filter((entry) => entry.inUse)
      .map((entry) => entry.package)
      .toSorted();

  test("brings the entries of a choice, and keeps the newest one of a package it does not name", () => {
    const old = contentOf(choiceVersion(1, [{ package: "@x/alone", inUse: true }]));
    const newest = contentOf(choiceVersion(2, on("@x/other", "@acme/own"), []));
    expect(inUse(wayBack(1, old, newest, packages))).toEqual(["@acme/own", "@x/alone", "@x/other"]);
  });

  test("brings every package into use before the first choice, and for a set without one", () => {
    const newest = contentOf(choiceVersion(2, [...on("@x/alone"), { package: "@z/gone", inUse: false }]));
    const every = ["@acme/own", "@x/alone", "@x/other", "@x/pair"];
    expect(inUse(wayBack(0, null, newest, packages))).toEqual(every);
    expect(inUse(wayBack(1, contentOf(setVersion(1, [])), newest, packages))).toEqual(every);
  });

  test("keeps what the newest version that can be read installs, or takes that of the older one where none can", () => {
    const old = contentOf(
      choiceVersion(1, on("@x/alone").concat({ package: PIN[0]?.name as string, inUse: false }), PIN),
    );
    expect(wayBack(1, old, contentOf(choiceVersion(2, on("@x/other"))), packages)).toMatchObject({
      packages: [],
      catalog: null,
    });
    expect(wayBack(1, old, null, packages)).toMatchObject({
      packages: [{ version: "0.1.4" }],
      catalog: { version: "1.3.0" },
    });
    expect(wayBack(0, null, null, packages)).toMatchObject({ packages: [], catalog: null });
  });
});
