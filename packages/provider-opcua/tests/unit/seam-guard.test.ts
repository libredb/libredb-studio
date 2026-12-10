/**
 * The client seam carries no service that writes (#1677 O-S1).
 *
 * THIS IS THE WHOLE READ-ONLY GUARANTEE, ASSERTED STRUCTURALLY. A behavioural test would check that
 * the provider happens not to write today; this checks that no code in the provider can name a
 * service that writes, which is the claim the documentation makes.
 *
 * The lesson is borrowed, at cost. The MQTT provider's own docblock claimed its decoder's writer was
 * never in the build while the code imported the package root that re-exports it, and three separate
 * reviewers had to load the module by hand before anyone saw it. A sentence in a comment is not a
 * guarantee. This is.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { boundedAgentClient } from "../../src/agent-read";
import type { OpcuaReadOnlyClient } from "../../src/client";
import { OPCUA_READ_ATTRIBUTES, OPCUA_WALK_ATTRIBUTES } from "../../src/constants";
import { OpcuaTimeBudgetRefusal } from "../../src/errors";

const PROVIDER = path.join(import.meta.dir, "..", "..", "src");

/** Source with comments stripped: a docblock naming a rule is not a call site. */
function code(file: string): string {
  return readFileSync(path.join(PROVIDER, file), "utf8")
    .replaceAll(/\/\*[\s\S]*?\*\//g, "")
    .replaceAll(/\/\/.*$/gm, "");
}

const SOURCES = readdirSync(PROVIDER).filter((name) => name.endsWith(".ts"));

/** One import a module states: its specifier, its form, and whether it names types alone, which no runtime loads. */
interface StatedImport {
  readonly specifier: string;
  readonly form: "from" | "side-effect" | "import()" | "require()";
  readonly typeOnly: boolean;
}

/**
 * Every import `source` states, in source order, comments already stripped: an `import` or `export` with `from`, a
 * side-effect `import "x"`, a literal `import("x")` and a literal `require("x")`. An `import type` or `export type`, or
 * a braced list whose every name is marked `type`, names types alone.
 */
function importsOf(source: string): StatedImport[] {
  const found: { at: number; stated: StatedImport }[] = [];
  const fromForm = /\b(import|export)\s+(type\s+)?([^;"'`]*?)\s+from\s+["']([^"']+)["']/g;
  for (const match of source.matchAll(fromForm)) {
    const clause = (match[3] ?? "").trim();
    const braced = /^\{([\s\S]*)\}$/.exec(clause);
    const names =
      braced === null
        ? []
        : (braced[1] ?? "")
            .split(",")
            .map((name) => name.trim())
            .filter((name) => name !== "");
    const allTypes = names.length > 0 && names.every((name) => name.startsWith("type "));
    found.push({
      at: match.index ?? 0,
      stated: { specifier: match[4] ?? "", form: "from", typeOnly: match[2] !== undefined || allTypes },
    });
  }
  for (const match of source.matchAll(/(?:^|[;\n])\s*import\s+["']([^"']+)["']/g)) {
    found.push({ at: match.index ?? 0, stated: { specifier: match[1] ?? "", form: "side-effect", typeOnly: false } });
  }
  for (const match of source.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)) {
    found.push({ at: match.index ?? 0, stated: { specifier: match[1] ?? "", form: "import()", typeOnly: false } });
  }
  for (const match of source.matchAll(/\brequire\(\s*["']([^"']+)["']\s*\)/g)) {
    found.push({ at: match.index ?? 0, stated: { specifier: match[1] ?? "", form: "require()", typeOnly: false } });
  }
  return found.sort((a, b) => a.at - b.at).map(({ stated }) => stated);
}

/** The modules whose code value-imports `module` (`./name`), each with the forms it uses. */
function valueImporters(module: string): string[] {
  return SOURCES.flatMap((file) =>
    importsOf(code(file))
      .filter(({ specifier, typeOnly }) => !typeOnly && specifier === module)
      .map(({ form }) => `${file} (${form})`),
  );
}

/**
 * The modules that reach the wire, the driver chunk's entry: the record alone, which loads it when it opens the first
 * session. Each other importer is a reviewed change to this list, and only by one literal `import()`.
 */
const WIRE_IMPORTERS: readonly string[] = ["provider.ts"];

/**
 * The services OPC UA defines that change something, by their names in the specification and in
 * `node-opcua-client`'s own session (Part 4 5.11.4, 5.12.2, 5.13.2, and Part 4 5.7 node management).
 */
const WRITING_SERVICES = [
  "write",
  "call",
  "callMethod",
  "historyUpdate",
  "addNodes",
  "deleteNodes",
  "addReferences",
  "deleteReferences",
  "createSubscription",
  "createSubscription2",
  "createMonitoredItems",
  "monitorItem",
  // Named after the live review: each is a write or a state change on the server, and each is a
  // method the library's own session carries beside the eight reads.
  "registerNodes",
  "unregisterNodes",
  "writeSingleNode",
  "setMonitoringMode",
  "setTriggering",
  "transferSubscriptions",
  "deleteSubscriptions",
] as const;

describe("the client seam", () => {
  test("the sweep covers every module, so a service added in a new file is seen", () => {
    expect(SOURCES.length).toBeGreaterThan(8);
    expect(SOURCES).toContain("client.ts");
  });

  /**
   * Every module, not only the seam. A `session.write(...)` in `history.ts` would be just as much a
   * write, and a sweep of one file would miss it: the MQTT provider's equivalent test read one file
   * until an audit pointed that out.
   */
  for (const service of WRITING_SERVICES) {
    test(`no module names ${service} as a call`, () => {
      const named: string[] = [];
      for (const file of SOURCES) {
        // `.service(`, `service(` or `["service"](` as a call, not as part of a longer identifier.
        //
        // THE DOT HAD TO COME OUT OF THE CLASS. The first version of this pattern excluded `.` from
        // the character before the name, so `session.write(` never matched and the one form a write
        // would really take walked through: measured, `danger.write(nodeId)` inserted into a copy of
        // `history.ts` left this file at 15 pass, 0 fail. A property access is now what it looks
        // for, and a bracketed one too, because `client["write"](x)` is the same call.
        const calls = new RegExp(
          String.raw`(?:^|[^A-Za-z0-9_$])\.?${service}\s*\(|\[\s*["']${service}["']\s*\]\s*\(`,
          "m",
        );
        if (calls.test(code(file))) named.push(file);
      }
      if (named.length > 0) throw new Error(`${service} is named as a call in: ${named.join(", ")}`);
      expect(named).toEqual([]);
    });
  }

  /**
   * The positive half: the eight services the seam DOES declare. A guarantee that only forbids is
   * one deletion away from forbidding nothing, so the shape is pinned too.
   */
  test("the seam declares exactly the ten members, and nothing else", () => {
    const seam = code("client.ts");
    const declared = [
      "endpoints",
      "limits",
      "browse",
      "browseNext",
      "releaseBrowseContinuationPoints",
      "read",
      "historyRead",
      "historyReadNext",
      "releaseHistoryContinuationPoint",
      "close",
    ];
    // The interface body, so a method name in a comment or in another type is not counted.
    const body = seam.slice(seam.indexOf("export interface OpcuaReadOnlyClient {"));
    const members = [...body.slice(0, body.indexOf("\n}")).matchAll(/^\s{2}([A-Za-z][A-Za-z0-9_]*)\s*\(/gm)].map(
      (match) => match[1],
    );
    // EXACTLY, in both directions: a guarantee that only lists what must be there is one addition
    // away from allowing anything, and `toContain` could not see a `write` added beside them.
    expect(members.sort()).toEqual([...declared].sort());
    // Ten members, eight services: three of them are one service with a field set (BrowseNext with
    // and without release, HistoryRead for a page, a continuation and a release).
    expect(members).toHaveLength(10);
  });

  /**
   * And the interface is the only way to the server. A module that imported `node-opcua-client`
   * directly would have the full session, with `write` on it, whatever this file asserts.
   */
  test("only the library module may import the client library", () => {
    const importers = SOURCES.filter((file) =>
      importsOf(code(file)).some(
        ({ specifier }) => specifier === "node-opcua-client" || specifier === "node-opcua-certificate-manager",
      ),
    );
    // `library.ts` is the bridge; `session.ts` states the rules over it and must stay clean, so a
    // test of those rules can run with the library outside its import graph (#1677).
    expect(importers).toEqual(["library.ts"]);
    // And no module names any other package of the library: the transport's package is the egress transport's alone.
    const others = SOURCES.flatMap((file) =>
      importsOf(code(file))
        .filter(({ specifier }) => specifier.startsWith("node-opcua"))
        .filter(
          ({ specifier }) =>
            !["node-opcua-client", "node-opcua-certificate-manager", "node-opcua-transport"].includes(specifier),
        )
        .map(({ specifier }) => `${file}: ${specifier}`),
    );
    expect(others).toEqual([]);
  });

  test("only the egress transport imports node-opcua-transport", () => {
    // Every socket the library opens is the transport's, so no other module may build one.
    const importers = SOURCES.filter((file) =>
      importsOf(code(file)).some(({ specifier }) => specifier === "node-opcua-transport"),
    );
    expect(importers).toEqual(["transport.ts"]);
  });
});

/**
 * No request field chooses an attribute: a value read asks for the ten attributes the console shows, and the read
 * roots walk for the four facts it decides membership on, both fixed lists in `constants.ts` that `session.ts` sends.
 */
describe("the two fixed attribute lists", () => {
  test("a value read's ten and the walk's four, and no other list", () => {
    expect([...OPCUA_READ_ATTRIBUTES]).toEqual([13, 2, 14, 15, 16, 17, 18, 20, 5, 4]);
    expect([...OPCUA_WALK_ATTRIBUTES]).toEqual([2, 14, 3, 4]);
    expect(Object.isFrozen(OPCUA_READ_ATTRIBUTES)).toBe(true);
    expect(Object.isFrozen(OPCUA_WALK_ATTRIBUTES)).toBe(true);
    const session = code("session.ts");
    expect(session.match(/attributeId/g)?.length).toBe(2);
  });
});

/**
 * The boot budget rule (G10), held on the sources: the library loads only in the chunk the first open imports, so no
 * module may reach it by a static import. The build holds the same rule on the bundle (build-steps.mjs); this holds it
 * where a reviewer reads it, and before any build.
 */
describe("the lazy boundary", () => {
  test("every import form is read: from, a side-effect import, import() and require()", () => {
    const sample = [
      'import { a } from "./a";',
      'import type { B } from "./b";',
      'import { type C, type D } from "./c";',
      'import { type E, f } from "./e";',
      'export { g } from "./g";',
      'export type { H } from "./h";',
      'import "./side";',
      'const w = await import("./wire");',
      'const r = require("./required");',
    ].join("\n");
    expect(importsOf(sample)).toEqual([
      { specifier: "./a", form: "from", typeOnly: false },
      { specifier: "./b", form: "from", typeOnly: true },
      { specifier: "./c", form: "from", typeOnly: true },
      { specifier: "./e", form: "from", typeOnly: false },
      { specifier: "./g", form: "from", typeOnly: false },
      { specifier: "./h", form: "from", typeOnly: true },
      { specifier: "./side", form: "side-effect", typeOnly: false },
      { specifier: "./wire", form: "import()", typeOnly: false },
      { specifier: "./required", form: "require()", typeOnly: false },
    ]);
  });

  test("only the record reaches the wire, by one literal import, and no module imports it statically", () => {
    const importers = valueImporters("./wire");
    expect(importers).toEqual(WIRE_IMPORTERS.map((file) => `${file} (import())`));
    // And each importer reaches it once.
    for (const file of WIRE_IMPORTERS) {
      expect(importsOf(code(file)).filter(({ specifier }) => specifier === "./wire")).toHaveLength(1);
    }
  });

  test("only the wire value-imports the library bridge", () => {
    expect(valueImporters("./library")).toEqual(["wire.ts (from)"]);
  });

  test("the wire's first import is the hostname guard", () => {
    // ES modules evaluate in import order, so the guard is installed before the library resolves this host's name.
    const [first, ...rest] = importsOf(code("wire.ts"));
    expect(first).toEqual({ specifier: "./hostname-guard", form: "side-effect", typeOnly: false });
    expect(rest.map(({ specifier }) => specifier)).toEqual(["./library"]);
    // The guard is the wire's to install: the bridge itself does not import it, so the order above is what holds.
    expect(valueImporters("./hostname-guard")).toEqual(["wire.ts (side-effect)"]);
  });
});

/**
 * The agent's client is narrower still. An agent read reaches the server only through `boundedAgentClient`, which holds
 * the read members of the seam and nothing else: no GetEndpoints and no CloseSession of its own, and, since the seam has
 * none, no Write, Call, AddNodes, DeleteNodes, AddReferences, DeleteReferences, HistoryUpdate, RegisterNodes,
 * TranslateBrowsePathsToNodeIds, TransferSubscriptions or CreateSubscription.
 */
describe("the agent's client", () => {
  test("holds exactly the read members an answer needs, its request count and the walk's client", () => {
    const session = new Proxy({} as OpcuaReadOnlyClient, {
      get: () => () => {
        throw new Error("not called");
      },
    });
    const client = boundedAgentClient(session, {
      deadlineAt: Number.POSITIVE_INFINITY,
      timeoutMs: 1,
      now: () => 0,
      signal: new AbortController().signal,
    });
    expect(Object.keys(client).sort()).toEqual(
      [
        "historyRead",
        "historyReadNext",
        "limits",
        "read",
        "releaseHistoryContinuationPoint",
        "requests",
        "walk",
      ].sort(),
    );
    expect(Object.isFrozen(client)).toBe(true);
    // The read roots walk's client: forward Browse, BrowseNext, the facts Read and the release of a browse point.
    expect(Object.keys(client.walk).sort()).toEqual([
      "browse",
      "browseNext",
      "read",
      "releaseBrowseContinuationPoints",
    ]);
    expect(Object.isFrozen(client.walk)).toBe(true);
  });

  test("refuses a request at or past its deadline before the session is asked anything but a release", async () => {
    const asked: string[] = [];
    const session = new Proxy({} as OpcuaReadOnlyClient, {
      get: (_target, member) => async () => {
        asked.push(String(member));
        return [];
      },
    });
    let now = 0;
    const client = boundedAgentClient(session, {
      deadlineAt: 10,
      timeoutMs: 10,
      now: () => now,
      signal: new AbortController().signal,
    });
    await client.limits();
    now = 10;
    const error = await client.read(["i=2256"]).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect((error as Error).message).toStartWith(
      "Read-only execution exceeded the time budget: the read did not finish within 10ms",
    );
    expect(error).toBeInstanceOf(OpcuaTimeBudgetRefusal);
    expect((error as OpcuaTimeBudgetRefusal).kind).toBe("time-budget-refusal");
    expect(asked).toEqual(["limits"]);
    expect(client.requests()).toBe(1);
    // The walk meets the same deadline and is not counted against the answer's bound.
    now = 0;
    await client.walk.browse(["ns=3;s=A"]);
    await client.walk.browseNext([new Uint8Array([1])]);
    await client.walk.read(["ns=3;s=A"]);
    await client.walk.releaseBrowseContinuationPoints([new Uint8Array([1])]);
    expect(asked).toEqual(["limits", "browse", "browseNext", "read", "releaseBrowseContinuationPoints"]);
    expect(client.requests()).toBe(1);
    asked.length = 0;
    now = 10;
    await expect(client.walk.read(["ns=3;s=A"])).rejects.toThrow("Read-only execution exceeded the time budget");
    await expect(client.walk.browse(["ns=3;s=A"])).rejects.toThrow("Read-only execution exceeded the time budget");
    await expect(client.walk.browseNext([new Uint8Array([1])])).rejects.toThrow(
      "Read-only execution exceeded the time budget",
    );
    // The one thing the deadline still sends is the release of the point a stopped BrowseNext held.
    expect(asked).toEqual(["releaseBrowseContinuationPoints"]);
  });

  test("asks the walk's Read for the facts list and Browse forward only, with no direction", async () => {
    const asked: unknown[][] = [];
    const session = new Proxy({} as OpcuaReadOnlyClient, {
      get:
        () =>
        async (...args: unknown[]) => {
          asked.push(args);
          return [];
        },
    });
    const client = boundedAgentClient(session, {
      deadlineAt: Number.POSITIVE_INFINITY,
      timeoutMs: 1,
      now: () => 0,
      signal: new AbortController().signal,
    });
    await client.walk.read(["ns=3;s=A"]);
    await client.walk.browse(["ns=3;s=A"]);
    await client.read(["ns=3;s=A"]);
    await client.read(["ns=3;s=A"], "facts");
    expect(asked).toEqual([[["ns=3;s=A"], "facts"], [["ns=3;s=A"]], [["ns=3;s=A"]], [["ns=3;s=A"], "facts"]]);
  });
});
