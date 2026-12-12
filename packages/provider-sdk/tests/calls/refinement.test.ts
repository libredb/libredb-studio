/**
 * A refinement `open` answers only narrows the manifest's calls, and any other refinement is refused by name, and a maintenance narrowing only withdraws what the session's engine
 * declares.
 *
 * The declared calls offer cancel and not endScope, honour both request fields and offer the objects tree, both
 * maintenance facets and both monitoring facets; each case asserts the exact refusal list, every pointer rooted at the refinement.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type CallRefusal,
  CallRefusalError,
  callRefusalSentence,
  checkRefinement,
  declaredExplainFormats,
  type EngineMaintenance,
  type MaintenanceAccepted,
  type Refinement,
  runsStatementsOnHostThread,
  sessionCalls,
  sessionExplainFormat,
  sessionMaintenance,
  sessionObjectModel,
} from "@libredb/provider-sdk/calls";
import type {
  ComposedCalls,
  ComposedMaintenanceSpec,
  ComposedObjectKind,
  ComposedObjectModel,
  MaintenanceOperation,
} from "@libredb/provider-sdk/manifest";

const DECLARED: ComposedCalls = Object.freeze({
  console: Object.freeze({
    execute: Object.freeze({ honours: Object.freeze(["params", "offset"] as const) }),
    cancel: "offered",
    endScope: "not-offered",
    transaction: "not-offered",
  }),
  objects: Object.freeze({ tree: "offered", source: "offered" }),
  maintenance: Object.freeze({ run: "offered", preview: "offered" }),
  monitoring: Object.freeze({ panel: "offered", poolStats: "offered" }),
});

/** Declared calls that honour only `params`. */
const PARAMS_ONLY: ComposedCalls = { ...DECLARED, console: { ...DECLARED.console, execute: { honours: ["params"] } } };

function refused(rule: CallRefusal["rule"], pointer: string, name?: string): CallRefusal {
  return name === undefined ? { rule, pointer } : { rule, pointer, name };
}

/** A session's spec of `operation`, composed, placed as `perEntity` and `global` say, with every other member stated. */
function spec(operation: MaintenanceOperation, perEntity: boolean, global: boolean): ComposedMaintenanceSpec {
  return {
    operation,
    label: `Run ${operation}`,
    perEntity,
    global,
    title: global ? `${operation} the database` : null,
    description: `What ${operation} does.`,
    confirmation: global ? "typed" : null,
    preview: false,
    kinds: perEntity ? ["table", "materialized_view"] : null,
  };
}

/** An engine's maintenance: vacuum both ways, analyze on a row only, kill placed nowhere. */
function engineMaintenance(): EngineMaintenance {
  return {
    maintenance: ["vacuum", "analyze", "kill"],
    maintenanceSpecs: [spec("vacuum", true, true), spec("analyze", true, false), spec("kill", false, false)],
  };
}

function accepted(operation: MaintenanceOperation, perEntity: boolean, global: boolean): MaintenanceAccepted {
  return { operation, perEntity, global };
}

/** What `run` threw; a run that does not throw fails the case. */
function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("The call was expected to throw, and it answered.");
}

/** Whether every object and array in `value` is frozen. */
function deepFrozen(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return true;
  return Object.isFrozen(value) && Object.values(value).every(deepFrozen);
}

describe("checkRefinement and sessionCalls", () => {
  test("a refinement that narrows the declared calls is admitted, and the session's calls are the narrowed ones", () => {
    const narrowing: Refinement = {
      calls: {
        console: { cancel: "not-offered", execute: { honours: ["params"] } },
        monitoring: { poolStats: "not-offered" },
      },
    };

    for (const refine of [undefined, {}, { calls: {} }, { calls: { console: {} } }, { calls: { objects: {} } }]) {
      expect(checkRefinement(DECLARED, refine)).toEqual([]);
      const calls = sessionCalls(DECLARED, refine);
      expect(calls).toEqual(DECLARED);
      expect(deepFrozen(calls)).toBe(true);
    }
    expect(checkRefinement(DECLARED, narrowing)).toEqual([]);
    const calls = sessionCalls(DECLARED, narrowing);
    expect(calls).toEqual({
      console: {
        execute: { honours: ["params"] },
        cancel: "not-offered",
        endScope: "not-offered",
        transaction: "not-offered",
      },
      objects: { tree: "offered", source: "offered" },
      maintenance: { run: "offered", preview: "offered" },
      monitoring: { panel: "offered", poolStats: "not-offered" },
    });
    expect(deepFrozen(calls)).toBe(true);
    expect(Object.isFrozen(calls.maintenance)).toBe(true);
    expect(Object.isFrozen(calls.monitoring)).toBe(true);
    expect(DECLARED.console.cancel).toBe("offered");
    expect(DECLARED.console.execute.honours).toEqual(["params", "offset"]);
    const unfrozen: ComposedCalls = {
      console: { execute: { honours: ["params"] }, cancel: "offered", endScope: "offered", transaction: "offered" },
      objects: { tree: "offered", source: "offered" },
      maintenance: { run: "offered", preview: "not-offered" },
      monitoring: { panel: "offered", poolStats: "not-offered" },
    };
    expect(deepFrozen(sessionCalls(unfrozen, { calls: { console: { endScope: "not-offered" } } }))).toBe(true);
    expect(Object.isFrozen(unfrozen.console.execute.honours)).toBe(false);
    expect(Object.isFrozen(unfrozen.objects)).toBe(false);
    expect(Object.isFrozen(unfrozen.maintenance)).toBe(false);
    expect(Object.isFrozen(unfrozen.monitoring)).toBe(false);
    const readOnly: ComposedCalls = {
      ...DECLARED,
      console: { ...DECLARED.console, execute: { honours: ["readOnly"] } },
    };
    const withdrawn = { calls: { console: { execute: { honours: [] } } } };
    expect(checkRefinement(readOnly, withdrawn)).toEqual([]);
    expect(sessionCalls(readOnly, withdrawn).console.execute.honours).toEqual([]);
    expect(checkRefinement(DECLARED, { calls: { console: { execute: { honours: ["readOnly"] } } } })).toEqual([
      refused("refinement-widens", "/calls/console/execute/honours/0"),
    ]);
  });

  test("a refinement that widens a declared value is refused as refinement-widens", () => {
    const endScope = { calls: { console: { endScope: "offered" } } };
    const offset = { calls: { console: { execute: { honours: ["offset"] } } } };

    expect(checkRefinement(DECLARED, endScope)).toEqual([refused("refinement-widens", "/calls/console/endScope")]);
    expect(checkRefinement(PARAMS_ONLY, offset)).toEqual([
      refused("refinement-widens", "/calls/console/execute/honours/0"),
    ]);
    let thrown: unknown;
    try {
      sessionCalls(DECLARED, endScope as Refinement);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(CallRefusalError);
    expect((thrown as CallRefusalError).refusals).toEqual([refused("refinement-widens", "/calls/console/endScope")]);
  });

  test("a refinement may withdraw console.transaction, and never offer it where the manifest does not", () => {
    const offering: ComposedCalls = { ...DECLARED, console: { ...DECLARED.console, transaction: "offered" } };
    const withdraw = { calls: { console: { transaction: "not-offered" } } };
    const offer = { calls: { console: { transaction: "offered" } } };
    let reads = 0;
    const accessor = Object.defineProperty({}, "transaction", {
      enumerable: true,
      get() {
        reads += 1;
        return "not-offered";
      },
    });

    expect(checkRefinement(offering, withdraw)).toEqual([]);
    expect(sessionCalls(offering, withdraw as Refinement).console.transaction).toBe("not-offered");
    expect(sessionCalls(offering, undefined).console.transaction).toBe("offered");
    expect(checkRefinement(offering, offer)).toEqual([]);
    expect(checkRefinement(DECLARED, withdraw)).toEqual([]);
    expect(checkRefinement(DECLARED, offer)).toEqual([refused("refinement-widens", "/calls/console/transaction")]);
    for (const value of ["maybe", true, null]) {
      expect(checkRefinement(offering, { calls: { console: { transaction: value } } })).toEqual([
        refused("refinement-unreadable", "/calls/console/transaction"),
      ]);
    }
    expect(checkRefinement(offering, { calls: { console: accessor } })).toEqual([
      refused("refinement-unreadable", "/calls/console/transaction"),
    ]);
    expect(reads).toBe(0);
  });

  test("a refinement may withdraw objects.tree, and never offer it where the manifest does not", () => {
    const notOffering: ComposedCalls = { ...DECLARED, objects: { tree: "not-offered", source: "offered" } };
    const withdraw = { calls: { objects: { tree: "not-offered" } } };
    const offer = { calls: { objects: { tree: "offered" } } };
    const both = { calls: { objects: { tree: "not-offered" }, console: { cancel: "not-offered" } } };
    let reads = 0;
    const accessor = Object.defineProperty({}, "tree", {
      enumerable: true,
      get() {
        reads += 1;
        return "not-offered";
      },
    });

    expect(checkRefinement(DECLARED, withdraw)).toEqual([]);
    const withdrawn = sessionCalls(DECLARED, withdraw as Refinement);
    expect(withdrawn.objects).toEqual({ tree: "not-offered", source: "offered" });
    expect(deepFrozen(withdrawn)).toBe(true);
    expect(DECLARED.objects.tree).toBe("offered");
    expect(sessionCalls(DECLARED, undefined).objects.tree).toBe("offered");
    expect(sessionCalls(DECLARED, { calls: { objects: {} } }).objects.tree).toBe("offered");
    expect(checkRefinement(DECLARED, offer)).toEqual([]);
    expect(checkRefinement(notOffering, withdraw)).toEqual([]);
    expect(checkRefinement(notOffering, offer)).toEqual([refused("refinement-widens", "/calls/objects/tree")]);
    expect(checkRefinement(DECLARED, both)).toEqual([]);
    expect(sessionCalls(DECLARED, both as Refinement)).toEqual({
      console: { ...DECLARED.console, cancel: "not-offered" },
      objects: { tree: "not-offered", source: "offered" },
      maintenance: DECLARED.maintenance,
      monitoring: DECLARED.monitoring,
    });
    expect(
      checkRefinement(notOffering, { calls: { objects: { tree: "offered" }, console: { endScope: "offered" } } }),
    ).toEqual([
      refused("refinement-widens", "/calls/objects/tree"),
      refused("refinement-widens", "/calls/console/endScope"),
    ]);
    for (const value of ["maybe", true, null]) {
      expect(checkRefinement(DECLARED, { calls: { objects: { tree: value } } })).toEqual([
        refused("refinement-unreadable", "/calls/objects/tree"),
      ]);
    }
    expect(checkRefinement(DECLARED, { calls: { objects: "tree" } })).toEqual([
      refused("refinement-unreadable", "/calls/objects"),
    ]);
    expect(checkRefinement(DECLARED, { calls: { objects: { notAFacet: "offered" } } })).toEqual([
      refused("refinement-key-unknown", "/calls/objects/notAFacet", "notAFacet"),
    ]);
    expect(checkRefinement(DECLARED, { calls: { objects: accessor } })).toEqual([
      refused("refinement-unreadable", "/calls/objects/tree"),
    ]);
    expect(
      checkRefinement(DECLARED, {
        calls: Object.defineProperty({}, "objects", {
          enumerable: true,
          get() {
            reads += 1;
            return {};
          },
        }),
      }),
    ).toEqual([refused("refinement-unreadable", "/calls/objects")]);
    expect(reads).toBe(0);
  });

  test("a refinement may withdraw objects.source, and never offer it where the manifest does not", () => {
    const notOffering: ComposedCalls = { ...DECLARED, objects: { tree: "offered", source: "not-offered" } };
    const withdraw = { calls: { objects: { source: "not-offered" } } };
    const offer = { calls: { objects: { source: "offered" } } };

    expect(checkRefinement(DECLARED, withdraw)).toEqual([]);
    const withdrawn = sessionCalls(DECLARED, withdraw as Refinement);
    expect(withdrawn.objects).toEqual({ tree: "offered", source: "not-offered" });
    expect(deepFrozen(withdrawn)).toBe(true);
    expect(DECLARED.objects.source).toBe("offered");
    expect(sessionCalls(DECLARED, undefined).objects.source).toBe("offered");
    expect(checkRefinement(DECLARED, offer)).toEqual([]);
    expect(checkRefinement(notOffering, withdraw)).toEqual([]);
    expect(checkRefinement(notOffering, offer)).toEqual([refused("refinement-widens", "/calls/objects/source")]);
    expect(checkRefinement(notOffering, { calls: { objects: { tree: "not-offered", source: "offered" } } })).toEqual([
      refused("refinement-widens", "/calls/objects/source"),
    ]);
    for (const value of ["maybe", true, null]) {
      expect(checkRefinement(DECLARED, { calls: { objects: { source: value } } })).toEqual([
        refused("refinement-unreadable", "/calls/objects/source"),
      ]);
    }
  });

  test("a refinement may withdraw objects.keyScan and never widen a manifest that leaves it out", () => {
    const walking: ComposedCalls = { ...DECLARED, objects: { ...DECLARED.objects, keyScan: "offered" } };
    const withdraw = { calls: { objects: { keyScan: "not-offered" } } };
    const offer = { calls: { objects: { keyScan: "offered" } } };

    expect(checkRefinement(walking, withdraw)).toEqual([]);
    const withdrawn = sessionCalls(walking, withdraw as Refinement);
    expect(withdrawn.objects).toEqual({ tree: "offered", source: "offered", keyScan: "not-offered" });
    expect(deepFrozen(withdrawn)).toBe(true);
    expect(sessionCalls(walking, undefined).objects.keyScan).toBe("offered");
    expect(sessionCalls(walking, { calls: { objects: {} } }).objects.keyScan).toBe("offered");
    expect(checkRefinement(walking, offer)).toEqual([]);
    // A manifest that leaves the facet out offers it to no session: a refinement may say so, and never offer it.
    expect(DECLARED.objects.keyScan).toBeUndefined();
    expect(checkRefinement(DECLARED, withdraw)).toEqual([]);
    expect(checkRefinement(DECLARED, offer)).toEqual([refused("refinement-widens", "/calls/objects/keyScan")]);
    expect(sessionCalls(DECLARED, undefined).objects).toEqual({ tree: "offered", source: "offered" });
    expect(sessionCalls(DECLARED, withdraw as Refinement).objects).toEqual({
      tree: "offered",
      source: "offered",
      keyScan: "not-offered",
    });
    for (const value of ["maybe", true, null]) {
      expect(checkRefinement(walking, { calls: { objects: { keyScan: value } } })).toEqual([
        refused("refinement-unreadable", "/calls/objects/keyScan"),
      ]);
    }
  });

  test("a refinement withdraws objects.edit and cannot add it", () => {
    const editing: ComposedCalls = { ...DECLARED, objects: { ...DECLARED.objects, edit: "offered" } };
    const withdraw = { calls: { objects: { edit: "not-offered" } } };
    const offer = { calls: { objects: { edit: "offered" } } };

    expect(checkRefinement(editing, withdraw)).toEqual([]);
    const withdrawn = sessionCalls(editing, withdraw as Refinement);
    expect(withdrawn.objects).toEqual({ tree: "offered", source: "offered", edit: "not-offered" });
    expect(deepFrozen(withdrawn)).toBe(true);
    expect(sessionCalls(editing, undefined).objects.edit).toBe("offered");
    expect(sessionCalls(editing, { calls: { objects: {} } }).objects.edit).toBe("offered");
    expect(checkRefinement(editing, offer)).toEqual([]);
    // A manifest that leaves the facet out offers it to no session: a refinement may say so, and never offer it.
    expect(DECLARED.objects.edit).toBeUndefined();
    expect(checkRefinement(DECLARED, withdraw)).toEqual([]);
    expect(checkRefinement(DECLARED, offer)).toEqual([refused("refinement-widens", "/calls/objects/edit")]);
    expect(sessionCalls(DECLARED, undefined).objects).toEqual({ tree: "offered", source: "offered" });
    expect(sessionCalls(DECLARED, withdraw as Refinement).objects).toEqual({
      tree: "offered",
      source: "offered",
      edit: "not-offered",
    });
    for (const value of ["maybe", true, null]) {
      expect(checkRefinement(editing, { calls: { objects: { edit: value } } })).toEqual([
        refused("refinement-unreadable", "/calls/objects/edit"),
      ]);
    }
  });

  test("a session's calls carry the statement sessions the manifest states, which no refinement names", () => {
    const readOnlyOnly: ComposedCalls = {
      ...DECLARED,
      console: { ...DECLARED.console, execute: { honours: ["params", "readOnly"], sessions: ["readOnly"] } },
    };
    const calls = sessionCalls(readOnlyOnly, undefined);
    expect(calls.console.execute).toEqual({ honours: ["params", "readOnly"], sessions: ["readOnly"] });
    expect(Object.isFrozen(calls.console.execute.sessions)).toBe(true);
    expect(calls.console.execute.sessions).not.toBe(readOnlyOnly.console.execute.sessions);
    // A refinement narrowing honours leaves the declared sessions as they are.
    const narrowed = sessionCalls(readOnlyOnly, { calls: { console: { execute: { honours: ["readOnly"] } } } });
    expect(narrowed.console.execute).toEqual({ honours: ["readOnly"], sessions: ["readOnly"] });
    // A manifest that leaves the member out answers no member, which reads as both sessions.
    expect(Object.hasOwn(sessionCalls(DECLARED, undefined).console.execute, "sessions")).toBe(false);
    // No refinement names it: execute's only refinable key is honours.
    expect(
      checkRefinement(readOnlyOnly, {
        calls: { console: { execute: { honours: ["readOnly"], sessions: ["readOnly"] } } },
      } as unknown as Refinement),
    ).toEqual([refused("refinement-key-unknown", "/calls/console/execute/sessions", "sessions")]);
  });

  test("a session's calls carry the declared Test Connection segment, which no refinement names", () => {
    const checking: ComposedCalls = { ...DECLARED, testConnection: { check: "offered" } };
    const calls = sessionCalls(checking, undefined);

    expect(calls.testConnection).toEqual({ check: "offered" });
    expect(Object.isFrozen(calls.testConnection)).toBe(true);
    expect(calls.testConnection).not.toBe(checking.testConnection);
    expect(sessionCalls({ ...DECLARED, testConnection: { check: "not-offered" } }, undefined).testConnection).toEqual({
      check: "not-offered",
    });
    // A refinement narrowing another segment leaves the declared check as it is.
    expect(sessionCalls(checking, { calls: { console: { cancel: "not-offered" } } }).testConnection).toEqual({
      check: "offered",
    });
    // A manifest that leaves the segment out answers calls of the same keys as before it existed.
    expect(Object.hasOwn(sessionCalls(DECLARED, undefined), "testConnection")).toBe(false);
    expect(Object.keys(sessionCalls(DECLARED, undefined))).toEqual(["console", "objects", "maintenance", "monitoring"]);
    // No refinement names the segment: a session cannot withdraw its check.
    for (const declared of [DECLARED, checking]) {
      expect(checkRefinement(declared, { calls: { testConnection: { check: "not-offered" } } })).toEqual([
        refused("refinement-key-unknown", "/calls/testConnection", "testConnection"),
      ]);
    }
  });

  test("a refinement may withdraw maintenance.run and maintenance.preview, and never offer one the manifest does not", () => {
    const notOffering: ComposedCalls = { ...DECLARED, maintenance: { run: "not-offered", preview: "not-offered" } };
    let reads = 0;
    const accessor = (key: string): object =>
      Object.defineProperty({}, key, {
        enumerable: true,
        get() {
          reads += 1;
          return "not-offered";
        },
      });

    for (const facet of ["run", "preview"] as const) {
      const other = facet === "run" ? "preview" : "run";
      const withdraw = { calls: { maintenance: { [facet]: "not-offered" } } };
      const offer = { calls: { maintenance: { [facet]: "offered" } } };
      const pointer = `/calls/maintenance/${facet}`;

      expect(checkRefinement(DECLARED, withdraw)).toEqual([]);
      const withdrawn = sessionCalls(DECLARED, withdraw as Refinement);
      expect(withdrawn.maintenance[facet]).toBe("not-offered");
      expect(withdrawn.maintenance[other]).toBe("offered");
      expect(deepFrozen(withdrawn)).toBe(true);
      expect(DECLARED.maintenance[facet]).toBe("offered");
      expect(checkRefinement(DECLARED, offer)).toEqual([]);
      expect(checkRefinement(notOffering, withdraw)).toEqual([]);
      expect(checkRefinement(notOffering, offer)).toEqual([refused("refinement-widens", pointer)]);
      for (const value of ["maybe", true, null]) {
        expect(checkRefinement(DECLARED, { calls: { maintenance: { [facet]: value } } })).toEqual([
          refused("refinement-unreadable", pointer),
        ]);
      }
      expect(checkRefinement(DECLARED, { calls: { maintenance: accessor(facet) } })).toEqual([
        refused("refinement-unreadable", pointer),
      ]);
    }
    expect(sessionCalls(DECLARED, undefined).maintenance).toEqual({ run: "offered", preview: "offered" });
    expect(sessionCalls(DECLARED, { calls: { maintenance: {} } }).maintenance).toEqual(DECLARED.maintenance);
    expect(checkRefinement(DECLARED, { calls: { maintenance: "run" } })).toEqual([
      refused("refinement-unreadable", "/calls/maintenance"),
    ]);
    expect(checkRefinement(DECLARED, { calls: { maintenance: { explain: "offered" } } })).toEqual([
      refused("refinement-key-unknown", "/calls/maintenance/explain", "explain"),
    ]);
    expect(reads).toBe(0);
  });

  test("a refinement may withdraw monitoring.panel and monitoring.poolStats, and never offer one the manifest does not", () => {
    const notOffering: ComposedCalls = { ...DECLARED, monitoring: { panel: "not-offered", poolStats: "not-offered" } };
    let reads = 0;
    const accessor = (key: string): object =>
      Object.defineProperty({}, key, {
        enumerable: true,
        get() {
          reads += 1;
          return "not-offered";
        },
      });

    for (const facet of ["panel", "poolStats"] as const) {
      const other = facet === "panel" ? "poolStats" : "panel";
      const withdraw = { calls: { monitoring: { [facet]: "not-offered" } } };
      const offer = { calls: { monitoring: { [facet]: "offered" } } };
      const pointer = `/calls/monitoring/${facet}`;

      expect(checkRefinement(DECLARED, withdraw)).toEqual([]);
      const withdrawn = sessionCalls(DECLARED, withdraw as Refinement);
      expect(withdrawn.monitoring[facet]).toBe("not-offered");
      expect(withdrawn.monitoring[other]).toBe("offered");
      expect(deepFrozen(withdrawn)).toBe(true);
      expect(DECLARED.monitoring[facet]).toBe("offered");
      expect(checkRefinement(DECLARED, offer)).toEqual([]);
      expect(checkRefinement(notOffering, withdraw)).toEqual([]);
      expect(checkRefinement(notOffering, offer)).toEqual([refused("refinement-widens", pointer)]);
      for (const value of ["maybe", true, null]) {
        expect(checkRefinement(DECLARED, { calls: { monitoring: { [facet]: value } } })).toEqual([
          refused("refinement-unreadable", pointer),
        ]);
      }
      expect(checkRefinement(DECLARED, { calls: { monitoring: accessor(facet) } })).toEqual([
        refused("refinement-unreadable", pointer),
      ]);
    }
    expect(sessionCalls(DECLARED, undefined).monitoring).toEqual({ panel: "offered", poolStats: "offered" });
    expect(sessionCalls(DECLARED, { calls: { monitoring: {} } }).monitoring).toEqual(DECLARED.monitoring);
    expect(checkRefinement(DECLARED, { calls: { monitoring: "panel" } })).toEqual([
      refused("refinement-unreadable", "/calls/monitoring"),
    ]);
    expect(checkRefinement(DECLARED, { calls: { monitoring: { sessions: "offered" } } })).toEqual([
      refused("refinement-key-unknown", "/calls/monitoring/sessions", "sessions"),
    ]);
    expect(reads).toBe(0);
  });

  test("an honours list longer than the declared one is refused as refinement-widens at the list, and no item is read", () => {
    let reads = 0;
    const counted = (items: unknown[]): unknown[] =>
      Object.defineProperty(items, "0", {
        enumerable: true,
        get() {
          reads += 1;
          return "params";
        },
      });
    const cases: [ComposedCalls, unknown[]][] = [
      [DECLARED, counted(["params", "offset", "params"])],
      [DECLARED, counted([7, 8, 9, 10])],
      [PARAMS_ONLY, ["params", "offset"]],
      [PARAMS_ONLY, ["offset", "offset"]],
    ];

    for (const [declared, honours] of cases) {
      expect(checkRefinement(declared, { calls: { console: { execute: { honours } } } })).toEqual([
        refused("refinement-widens", "/calls/console/execute/honours"),
      ]);
    }
    expect(reads).toBe(0);
  });

  test("a key a refinement cannot have is refused as refinement-key-unknown", () => {
    const cases: [unknown, CallRefusal][] = [
      [{ x: 1 }, refused("refinement-key-unknown", "/x", "x")],
      [{ calls: { x: 1 } }, refused("refinement-key-unknown", "/calls/x", "x")],
      [
        { calls: { console: { explain: "offered" } } },
        refused("refinement-key-unknown", "/calls/console/explain", "explain"),
      ],
      [
        { calls: { console: { execute: { honours: [], x: 1 } } } },
        refused("refinement-key-unknown", "/calls/console/execute/x", "x"),
      ],
      [{ "a/b": 1 }, refused("refinement-key-unknown", "/a~1b", "a/b")],
    ];

    for (const [refine, expected] of cases) expect(checkRefinement(DECLARED, refine)).toEqual([expected]);
  });

  test("a calls segment the contract does not define is refused by name, and never read as the objects segment", () => {
    for (const value of [{ tree: "offered" }, { tree: "maybe" }, "tree", null]) {
      expect(checkRefinement(DECLARED, { calls: { queries: value } })).toEqual([
        refused("refinement-key-unknown", "/calls/queries", "queries"),
      ]);
      expect(checkRefinement(DECLARED, { calls: { health: value } })).toEqual([
        refused("refinement-key-unknown", "/calls/health", "health"),
      ]);
    }
  });

  test("a refinement value of the wrong type, an accessor or a repeated field is refused as refinement-unreadable", () => {
    let calls = 0;
    const accessor = Object.defineProperty({}, "cancel", {
      enumerable: true,
      get() {
        calls += 1;
        return "not-offered";
      },
    });
    class Shape {
      calls = {};
    }
    const cases: [unknown, string][] = [
      [null, ""],
      [[], ""],
      ["refine", ""],
      [new Shape(), ""],
      [{ calls: null }, "/calls"],
      [{ calls: { console: [] } }, "/calls/console"],
      [{ calls: { console: { cancel: "maybe" } } }, "/calls/console/cancel"],
      [{ calls: { console: { execute: null } } }, "/calls/console/execute"],
      [{ calls: { console: { execute: { honours: "params" } } } }, "/calls/console/execute/honours"],
      [{ calls: { console: { execute: { honours: ["params", "params"] } } } }, "/calls/console/execute/honours/1"],
      [{ calls: { console: { execute: { honours: [7] } } } }, "/calls/console/execute/honours/0"],
      [{ calls: { console: { execute: {} } } }, "/calls/console/execute/honours"],
      [{ calls: { console: accessor } }, "/calls/console/cancel"],
      [{ calls: Object.defineProperty({}, "console", { enumerable: true, get: () => ({}) }) }, "/calls/console"],
      [
        {
          calls: {
            console: {
              execute: { honours: Object.defineProperty([], "0", { enumerable: true, get: () => "params" }) },
            },
          },
        },
        "/calls/console/execute/honours/0",
      ],
    ];

    for (const [refine, pointer] of cases) {
      expect(checkRefinement(DECLARED, refine)).toEqual([refused("refinement-unreadable", pointer)]);
    }
    expect(calls).toBe(0);
  });

  test("no refinement refusal carries a value of the refinement", () => {
    const planted = `planted-${randomUUID()}`;
    const refine = {
      calls: {
        console: { cancel: planted, endScope: planted, execute: { honours: [planted, planted] } },
      },
    };

    const refusals = checkRefinement(DECLARED, refine);

    expect(refusals).toEqual([
      refused("refinement-unreadable", "/calls/console/cancel"),
      refused("refinement-unreadable", "/calls/console/endScope"),
      refused("refinement-unreadable", "/calls/console/execute/honours/0"),
      refused("refinement-unreadable", "/calls/console/execute/honours/1"),
    ]);
    expect(JSON.stringify(refusals)).not.toContain(planted);
    for (const item of refusals) expect(callRefusalSentence(item)).not.toContain(planted);
  });

  test("the session's honours are the indexed items the check read, and an iterator the refinement plants is never called", () => {
    const planted: string[] = [];
    const iterator = function* () {
      planted.push("called");
      yield "params";
      yield "offset";
    };
    const ownIterator = ["params"];
    Object.defineProperty(ownIterator, Symbol.iterator, { value: iterator });
    const swappedPrototype = ["params"];
    Object.setPrototypeOf(swappedPrototype, Object.create(Array.prototype, { [Symbol.iterator]: { value: iterator } }));

    for (const honours of [ownIterator, swappedPrototype]) {
      const refine = { calls: { console: { execute: { honours } } } } as unknown as Refinement;
      expect(checkRefinement(PARAMS_ONLY, refine)).toEqual([]);
      const calls = sessionCalls(PARAMS_ONLY, refine);
      expect(calls.console.execute.honours).toEqual(["params"]);
      expect(Array.isArray(calls.console.execute.honours)).toBe(true);
      expect(Object.getPrototypeOf(calls.console.execute.honours)).toBe(Array.prototype);
      expect(deepFrozen(calls)).toBe(true);
    }
    expect(planted).toEqual([]);
  });

  test("a maintenance narrowing is a list of the placements the server accepts, each read as a closed record of its operation and two booleans", () => {
    let reads = 0;
    const getter = (key: string, value: unknown): object =>
      Object.defineProperty({}, key, {
        enumerable: true,
        get() {
          reads += 1;
          return value;
        },
      });
    const vacuum = accepted("vacuum", true, false);

    for (const maintenance of [[], [vacuum], [vacuum, accepted("kill", false, false)]]) {
      expect(checkRefinement(DECLARED, { maintenance })).toEqual([]);
      expect(checkRefinement(DECLARED, { calls: { objects: {} }, maintenance })).toEqual([]);
    }
    const cases: [unknown, CallRefusal[]][] = [
      ["vacuum", [refused("refinement-unreadable", "/maintenance")]],
      [{ 0: vacuum }, [refused("refinement-unreadable", "/maintenance")]],
      [[null], [refused("refinement-unreadable", "/maintenance/0")]],
      [[["vacuum", true, true]], [refused("refinement-unreadable", "/maintenance/0")]],
      [[{ perEntity: true, global: true }], [refused("refinement-unreadable", "/maintenance/0/operation")]],
      [
        [{ operation: "vacuum" }],
        [
          refused("refinement-unreadable", "/maintenance/0/perEntity"),
          refused("refinement-unreadable", "/maintenance/0/global"),
        ],
      ],
      [[{ ...vacuum, operation: "shrink" }], [refused("refinement-unreadable", "/maintenance/0/operation")]],
      [[vacuum, { ...vacuum }], [refused("refinement-unreadable", "/maintenance/1/operation")]],
      [
        [{ ...vacuum, perEntity: "yes", global: 1 }],
        [
          refused("refinement-unreadable", "/maintenance/0/perEntity"),
          refused("refinement-unreadable", "/maintenance/0/global"),
        ],
      ],
      [[{ ...vacuum, label: "Vacuum" }], [refused("refinement-key-unknown", "/maintenance/0/label", "label")]],
      [
        [Object.assign(getter("operation", "vacuum"), { perEntity: true, global: true })],
        [refused("refinement-unreadable", "/maintenance/0/operation")],
      ],
      [
        [getter("perEntity", true)],
        [
          refused("refinement-unreadable", "/maintenance/0/perEntity"),
          refused("refinement-unreadable", "/maintenance/0/operation"),
          refused("refinement-unreadable", "/maintenance/0/global"),
        ],
      ],
      [
        Object.defineProperty([], "0", { enumerable: true, get: () => vacuum }),
        [refused("refinement-unreadable", "/maintenance/0")],
      ],
    ];

    for (const [maintenance, expected] of cases) {
      expect([maintenance, checkRefinement(DECLARED, { maintenance })]).toEqual([maintenance, expected]);
    }
    expect(checkRefinement(DECLARED, getter("maintenance", []))).toEqual([
      refused("refinement-unreadable", "/maintenance"),
    ]);
    expect(checkRefinement(DECLARED, { maintenance: [vacuum], extra: 1 })).toEqual([
      refused("refinement-key-unknown", "/extra", "extra"),
    ]);
    expect(reads).toBe(0);
  });

  test("a maintenance narrowing longer than the operation vocabulary is refused as refinement-unreadable at the list, and no item is read", () => {
    let reads = 0;
    const operations: MaintenanceOperation[] = [
      "vacuum",
      "analyze",
      "reindex",
      "kill",
      "optimize",
      "check",
      "compact",
      "defragment",
      "disarm",
      "load",
      "release",
    ];
    const longest = operations.map((operation) => accepted(operation, true, true));
    const planted = Object.defineProperty([...longest, longest[0]], "0", {
      enumerable: true,
      get() {
        reads += 1;
        return longest[0];
      },
    });

    expect(checkRefinement(DECLARED, { maintenance: longest })).toEqual([]);
    expect(checkRefinement(DECLARED, { maintenance: planted })).toEqual([
      refused("refinement-unreadable", "/maintenance"),
    ]);
    expect(thrownBy(() => sessionMaintenance(engineMaintenance(), { maintenance: planted } as Refinement))).toEqual(
      new CallRefusalError([refused("refinement-unreadable", "/maintenance")]),
    );
    expect(reads).toBe(0);
  });

  test("sessionMaintenance refuses an operation the session's engine does not list as refinement-widens", () => {
    const declared = engineMaintenance();
    const widening: Refinement = {
      maintenance: [accepted("vacuum", true, true), accepted("compact", true, true), accepted("reindex", false, true)],
    };

    const error = thrownBy(() => sessionMaintenance(declared, widening));

    expect(error).toBeInstanceOf(CallRefusalError);
    expect((error as CallRefusalError).refusals).toEqual([
      refused("refinement-widens", "/maintenance/1/operation"),
      refused("refinement-widens", "/maintenance/2/operation"),
    ]);
    const shape = thrownBy(() =>
      sessionMaintenance(declared, { maintenance: [{ operation: "vacuum" }] } as unknown as Refinement),
    );
    expect((shape as CallRefusalError).refusals).toEqual([
      refused("refinement-unreadable", "/maintenance/0/perEntity"),
      refused("refinement-unreadable", "/maintenance/0/global"),
    ]);
    for (const refine of [null, "refine", [], { maintenance: "vacuum" }]) {
      const unreadable = thrownBy(() => sessionMaintenance(declared, refine as unknown as Refinement));
      expect([refine, (unreadable as CallRefusalError).refusals]).toEqual([
        refine,
        [
          refused(
            "refinement-unreadable",
            typeof refine === "object" && refine !== null && !Array.isArray(refine) ? "/maintenance" : "",
          ),
        ],
      ]);
    }
    let reads = 0;
    const accessor = Object.defineProperty({}, "maintenance", {
      enumerable: true,
      get() {
        reads += 1;
        return [];
      },
    });
    expect((thrownBy(() => sessionMaintenance(declared, accessor)) as CallRefusalError).refusals).toEqual([
      refused("refinement-unreadable", "/maintenance"),
    ]);
    expect(reads).toBe(0);
    expect(engineMaintenance()).toEqual(declared);
  });

  test("sessionMaintenance withdraws what the server refuses and adds nothing, as narrowMaintenance does", () => {
    const declared = engineMaintenance();
    const narrow = (...items: MaintenanceAccepted[]) => sessionMaintenance(declared, { maintenance: items });

    const globalOnly = narrow(accepted("vacuum", false, true));
    expect(globalOnly).toEqual({
      maintenance: ["vacuum", "analyze", "kill"],
      maintenanceSpecs: [
        { ...spec("vacuum", true, true), perEntity: false },
        spec("analyze", true, false),
        spec("kill", false, false),
      ],
    });
    expect(narrow(accepted("vacuum", false, false))).toEqual({
      maintenance: ["analyze", "kill"],
      maintenanceSpecs: [spec("analyze", true, false), spec("kill", false, false)],
    });
    expect(narrow(accepted("kill", false, false))).toEqual({
      maintenance: ["vacuum", "analyze"],
      maintenanceSpecs: [spec("vacuum", true, true), spec("analyze", true, false)],
    });
    expect(narrow(accepted("kill", true, true))).toEqual({
      maintenance: ["vacuum", "analyze"],
      maintenanceSpecs: [spec("vacuum", true, true), spec("analyze", true, false)],
    });
    expect(narrow(accepted("analyze", true, true))).toEqual(declared);
    expect(narrow()).toEqual(declared);
    for (const refine of [undefined, {}, { calls: {} }]) {
      const answer = sessionMaintenance(declared, refine);
      expect(answer).toEqual(declared);
      expect(answer).not.toBe(declared);
      expect(answer.maintenanceSpecs[0]).not.toBe(declared.maintenanceSpecs[0]);
      expect(deepFrozen(answer)).toBe(true);
    }
    expect(deepFrozen(globalOnly)).toBe(true);
    expect(globalOnly.maintenanceSpecs[0]?.kinds).not.toBe(declared.maintenanceSpecs[0]?.kinds);
    expect(Object.isFrozen(declared)).toBe(false);
    expect(Object.isFrozen(declared.maintenanceSpecs[0]?.kinds)).toBe(false);
    expect(declared).toEqual(engineMaintenance());
  });

  test("no maintenance narrowing refusal carries a value of the refinement", () => {
    const planted = `planted-${randomUUID()}`;
    const refine = { maintenance: [{ operation: planted, perEntity: planted, global: planted }] };

    const refusals = checkRefinement(DECLARED, refine);
    const error = thrownBy(() => sessionMaintenance(engineMaintenance(), refine as unknown as Refinement));

    expect(refusals).toEqual([
      refused("refinement-unreadable", "/maintenance/0/operation"),
      refused("refinement-unreadable", "/maintenance/0/perEntity"),
      refused("refinement-unreadable", "/maintenance/0/global"),
    ]);
    expect(JSON.stringify(refusals)).not.toContain(planted);
    for (const item of refusals) expect(callRefusalSentence(item)).not.toContain(planted);
    expect((error as CallRefusalError).message).not.toContain(planted);
  });
});

describe("runsStatementsOnHostThread", () => {
  test("an open may state that its statements run on the host's thread, and nothing else is read from the member", () => {
    const withdrawn: Refinement = { calls: { console: { cancel: "not-offered" } } };
    const admitted: Refinement[] = [
      { runsStatements: "on-host-thread" },
      { ...withdrawn, runsStatements: "on-host-thread" },
      { maintenance: [accepted("vacuum", true, false)], runsStatements: "on-host-thread" },
    ];
    for (const refine of admitted) {
      expect(checkRefinement(DECLARED, refine)).toEqual([]);
      expect(runsStatementsOnHostThread(refine)).toBe(true);
      const { runsStatements: _claim, ...narrowing } = refine;
      expect(sessionCalls(DECLARED, refine)).toEqual(sessionCalls(DECLARED, narrowing));
      expect(sessionMaintenance(engineMaintenance(), refine)).toEqual(
        sessionMaintenance(engineMaintenance(), narrowing),
      );
    }
    for (const refine of [undefined, {}, withdrawn]) expect(runsStatementsOnHostThread(refine)).toBe(false);

    let reads = 0;
    const accessor = Object.defineProperty({}, "runsStatements", {
      enumerable: true,
      get() {
        reads += 1;
        return "on-host-thread";
      },
    });
    const planted = `planted-${randomUUID()}`;
    const outside: unknown[] = [
      true,
      false,
      null,
      1,
      "",
      "on-host-thread ",
      ["on-host-thread"],
      {},
      undefined,
      planted,
    ];
    const refusals: CallRefusal[] = [];
    for (const value of outside) {
      const answer = checkRefinement(DECLARED, { runsStatements: value });
      expect(answer).toEqual([refused("refinement-unreadable", "/runsStatements")]);
      refusals.push(...answer);
    }
    expect(checkRefinement(DECLARED, accessor)).toEqual([refused("refinement-unreadable", "/runsStatements")]);
    expect(runsStatementsOnHostThread(accessor as Refinement)).toBe(false);
    expect(reads).toBe(0);
    expect(JSON.stringify(refusals)).not.toContain(planted);
    for (const item of refusals) expect(callRefusalSentence(item)).not.toContain(planted);
  });
});

describe("declaredExplainFormats", () => {
  test("an editor that leaves its explain format out declares no explain format", () => {
    // Absence is the explain format's only spelling of none (#3252): the session's refinement then states none it
    // measured, and Explain stays withdrawn.
    expect(declaredExplainFormats({})).toStrictEqual([]);
    expect(declaredExplainFormats({ explainFormat: "acme-json" })).toEqual(["acme-json"]);
    expect(declaredExplainFormats({ explainFormat: "acme-json", explainFormatAlternatives: ["acme-text"] })).toEqual([
      "acme-json",
      "acme-text",
    ]);
    expect(Object.isFrozen(declaredExplainFormats({}))).toBe(true);
  });
});

describe("sessionExplainFormat", () => {
  /** The explain formats an engine declares: its explain format, then its other formats. */
  const FORMATS = Object.freeze(["acme-json", "acme-text"]);

  test("a session states an explain format its engine declares, or withdraws Explain", () => {
    for (const format of FORMATS) {
      const refine: Refinement = { explain: format };
      expect(checkRefinement(DECLARED, refine)).toEqual([]);
      expect(sessionExplainFormat(FORMATS, refine)).toBe(format);
      const { explain: _format, ...narrowing } = refine;
      expect(sessionCalls(DECLARED, refine)).toEqual(sessionCalls(DECLARED, narrowing));
    }
    expect(checkRefinement(DECLARED, { explain: null })).toEqual([]);
    expect(sessionExplainFormat(FORMATS, { explain: null })).toBeNull();
    expect(sessionExplainFormat([], { explain: null })).toBeNull();
    for (const refine of [undefined, {}, { runsStatements: "on-host-thread" } as const]) {
      expect(sessionExplainFormat(FORMATS, refine)).toBeUndefined();
    }
  });

  test("a format the engine does not declare is refused as refinement-widens at the member, naming no value", () => {
    const planted = `acme-${randomUUID().replaceAll("-", "")}`.slice(0, 32);
    for (const [declared, refine] of [
      [FORMATS, { explain: planted }],
      [[], { explain: "acme-json" }],
    ] as const) {
      expect(checkRefinement(DECLARED, refine)).toEqual([]);
      const error = thrownBy(() => sessionExplainFormat(declared, refine));
      expect(error).toBeInstanceOf(CallRefusalError);
      expect((error as CallRefusalError).refusals).toEqual([refused("refinement-widens", "/explain")]);
      expect(JSON.stringify((error as CallRefusalError).refusals)).not.toContain(planted);
    }
  });

  test("an explain member that is no format text or null is refused as refinement-unreadable, and a getter is never called", () => {
    let reads = 0;
    const accessor = Object.defineProperty({}, "explain", {
      enumerable: true,
      get() {
        reads += 1;
        return "acme-json";
      },
    });
    const planted = `Planted ${randomUUID()}`;
    for (const value of [
      true,
      1,
      "",
      "Acme-Json",
      "acme--json",
      "a".repeat(33),
      ["acme-json"],
      {},
      undefined,
      planted,
    ]) {
      const answer = checkRefinement(DECLARED, { explain: value });
      expect(answer).toEqual([refused("refinement-unreadable", "/explain")]);
      expect(JSON.stringify(answer)).not.toContain(planted);
    }
    expect(checkRefinement(DECLARED, accessor)).toEqual([refused("refinement-unreadable", "/explain")]);
    expect(
      (thrownBy(() => sessionExplainFormat(FORMATS, accessor as Refinement)) as CallRefusalError).refusals,
    ).toEqual([refused("refinement-unreadable", "/explain")]);
    expect(reads).toBe(0);
  });
});

describe("sessionObjectModel", () => {
  /** A composed kind `id`, a relation with every member it may leave out at its none. */
  const composedKind = (id: string): ComposedObjectKind =>
    Object.freeze({
      id,
      role: "relation",
      label: id,
      labelPlural: `${id}s`,
      enumeratedBy: null,
      machineNames: null,
      hasSource: false,
      sourceLanguage: null,
      hasColumns: false,
      acceptsSourceEdits: false,
      childKinds: [],
      attachedTo: null,
      acceptsRowWrites: false,
      countIsListing: false,
      group: null,
    });
  /** A model every session serves `table` in, and `package` and `sequence` only where the open names them. */
  const MODEL: ComposedObjectModel = Object.freeze({
    containerLevels: [{ id: "schema", label: "Schema", labelPlural: "Schemas" }],
    containerPathShapes: "exact",
    containerNameSpelling: null,
    objectKinds: Object.freeze([composedKind("table")]),
    openNamedKinds: Object.freeze([composedKind("package"), composedKind("sequence")]),
    containersNameKinds: false,
    tablesAreDerivedGroupings: false,
    agentWalkScope: null,
    schemaDiffScope: null,
    rowActions: [],
    tablesNeedContainer: false,
    maskedNameKinds: [],
  } as ComposedObjectModel);

  test("a session serves the kinds its open names among the open-named ones, after every session's kinds, in declaration order", () => {
    // HATA-021: a MariaDB session names package and sequence, so its tree, search, counts and list serve them.
    const refine: Refinement = { objectKinds: ["sequence", "package"] };
    expect(checkRefinement(DECLARED, refine)).toEqual([]);
    const model = sessionObjectModel(MODEL, refine);
    expect(model?.objectKinds.map(({ id }) => id)).toEqual(["table", "package", "sequence"]);
    expect(model?.openNamedKinds).toEqual([]);
    expect(Object.isFrozen(model)).toBe(true);
    expect(Object.isFrozen(model?.objectKinds)).toBe(true);
    expect(sessionObjectModel(MODEL, { objectKinds: ["sequence"] })?.objectKinds.map(({ id }) => id)).toEqual([
      "table",
      "sequence",
    ]);
    // An open that names none, or answers no refinement, serves the kinds every session serves: a MySQL server's.
    for (const refine of [undefined, {}, { objectKinds: [] }, { explain: null }] as const) {
      expect(sessionObjectModel(MODEL, refine)?.objectKinds.map(({ id }) => id)).toEqual(["table"]);
    }
    expect(sessionObjectModel(undefined, undefined)).toBeUndefined();
    const { objectKinds: _kinds, ...narrowing } = refine;
    expect(sessionCalls(DECLARED, refine)).toEqual(sessionCalls(DECLARED, narrowing));
  });

  test("a kind that is no open-named kind of the model is refused as refinement-widens at its item, naming no value", () => {
    const planted = `k_${randomUUID().replaceAll("-", "")}`;
    for (const [model, refine, pointer] of [
      [MODEL, { objectKinds: ["package", planted] }, "/objectKinds/1"],
      [MODEL, { objectKinds: ["table"] }, "/objectKinds/0"],
      [undefined, { objectKinds: ["package"] }, "/objectKinds/0"],
    ] as const) {
      expect(checkRefinement(DECLARED, refine)).toEqual([]);
      const error = thrownBy(() => sessionObjectModel(model, refine));
      expect(error).toBeInstanceOf(CallRefusalError);
      expect((error as CallRefusalError).refusals).toEqual([refused("refinement-widens", pointer)]);
      expect(JSON.stringify((error as CallRefusalError).refusals)).not.toContain(planted);
    }
  });

  test("an objectKinds member that is no list of distinct kind ids is refused as refinement-unreadable, and a getter is never called", () => {
    let reads = 0;
    const accessor = Object.defineProperty({}, "objectKinds", {
      get: () => {
        reads += 1;
        return ["package"];
      },
      enumerable: true,
    });
    for (const [value, pointer] of [
      ["package", "/objectKinds"],
      [{ 0: "package" }, "/objectKinds"],
      [Array.from({ length: 65 }, (_, index) => `k${index}`), "/objectKinds"],
      [[7], "/objectKinds/0"],
      [["Package"], "/objectKinds/0"],
      [["package", "package"], "/objectKinds/1"],
    ] as const) {
      expect(checkRefinement(DECLARED, { objectKinds: value })).toEqual([refused("refinement-unreadable", pointer)]);
      expect(() => sessionObjectModel(MODEL, { objectKinds: value } as never)).toThrow(CallRefusalError);
    }
    expect(checkRefinement(DECLARED, accessor)).toEqual([refused("refinement-unreadable", "/objectKinds")]);
    expect(() => sessionObjectModel(MODEL, accessor as Refinement)).toThrow(CallRefusalError);
    expect(reads).toBe(0);
  });
});
