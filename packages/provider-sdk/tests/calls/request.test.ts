/**
 * The host refuses, before the call, a request field the session does not honour (docs/providers/CONTRACT.md, clause
 * C-9).
 *
 * Each case holds a request to the session's calls, the manifest's `calls` or the narrowed ones a refinement leaves,
 * and asserts the exact refusal list: a pointer into the request, the field's name, and never a value of the request.
 * A statement sent inside a transaction goes only to a session that offers `console.transaction`, and never with a
 * scope. A read-only execute goes only to a session opened under the read-only policy to be sent statements, and such
 * a session takes no other execute (clause C-78). A console facet call goes only to a session that offers the facet,
 * and an object facet call only to one that offers the object facet, a maintenance facet call only to one that offers
 * the maintenance facet, and a monitoring facet call only to one that offers the monitoring facet (clause C-17).
 * A maintenance run or preview request is held to the session's maintenance: an operation it lists, a placement its
 * spec offers, a preview its spec declares on a row, and no empty text where the request names something. A monitoring
 * panel request is held to the panels the session's engine offers (clause C-71). A tree request is held to the
 * session's object model: a container path its levels and path shapes admit, and a kind it states (clause M-89). A
 * source request is held to it too: a kind it states with source, and a path of at least one segment no deeper than
 * its levels admit for the kind (clauses C-17 and C-115). A key scan request is held to the engine's declared key scan
 * shape: a cursor in its spelling, a count from 1 to its maxCount and no empty pattern (clauses C-17 and C-117).
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type AgentReadingRequest,
  ANSWER_LIST_MAX,
  CALL_REFUSAL_RULES,
  type CallRefusal,
  CallRefusalError,
  callRefusalSentence,
  checkAgentFacet,
  checkAgentReadingRequest,
  checkAgentReadingSession,
  checkConsoleFacet,
  checkEditRequest,
  checkExecuteRequest,
  checkKeyScanRequest,
  checkMaintenanceFacet,
  checkMaintenancePreviewRequest,
  checkMaintenanceRunRequest,
  checkMonitoringFacet,
  checkMonitoringPanelRequest,
  checkObjectsFacet,
  checkReadOnlyRequest,
  checkSourceRequest,
  checkTestConnectionFacet,
  checkTreeRequest,
  type EditRequest,
  type EngineMaintenance,
  KEY_SCAN_OPAQUE_CURSOR_MAX_LENGTH,
  type KeyScanRequest,
  type ExecuteRequest,
  type MaintenancePreviewRequest,
  type MaintenanceRunRequest,
  type MonitoringPanelRequest,
  sessionCalls,
  sessionMaintenance,
  type SourceRequest,
  type TreeRequest,
} from "@libredb/provider-sdk/calls";
import {
  type AgentCuratedReading,
  type ComposedCalls,
  type ComposedObjectModel,
  composeObjectModel,
  type KeyScanShape,
  type ComposedMaintenanceSpec,
  type MaintenanceOperation,
  type MonitoringPanels,
  type ObjectKind,
  type ObjectModel,
} from "@libredb/provider-sdk/manifest";
import { plantedReading } from "../helpers/planted-reading";

/** The calls of a package that honours nothing and offers no facet. */
const NOTHING: ComposedCalls = {
  console: { execute: { honours: [] }, cancel: "not-offered", endScope: "not-offered", transaction: "not-offered" },
  objects: { tree: "not-offered", source: "not-offered" },
  maintenance: { run: "not-offered", preview: "not-offered" },
  monitoring: { panel: "not-offered", poolStats: "not-offered" },
};

/** The calls of a package that honours every field and offers every facet. */
const EVERYTHING: ComposedCalls = {
  console: {
    execute: { honours: ["params", "offset", "readOnly"] },
    cancel: "offered",
    endScope: "offered",
    transaction: "offered",
  },
  objects: { tree: "offered", source: "offered" },
  maintenance: { run: "offered", preview: "offered" },
  monitoring: { panel: "offered", poolStats: "offered" },
};

const statement = `select ${randomUUID()}`;
const firstPage: ExecuteRequest = { statement, page: { limit: 500, offset: 0 } };
const withParams: ExecuteRequest = { ...firstPage, params: [1] };
const withEmptyParams: ExecuteRequest = { ...firstPage, params: [] };
const laterPage: ExecuteRequest = { statement, page: { limit: 500, offset: 500 } };
const scoped: ExecuteRequest = { ...firstPage, scope: "s" };
const unlimited: ExecuteRequest = { statement, page: { unlimited: true } };
const allThree: ExecuteRequest = { statement, params: [1], page: { limit: 500, offset: 500 }, scope: "s" };

const PARAMS: CallRefusal = { rule: "request-field-not-honoured", pointer: "/params", name: "params" };
const OFFSET: CallRefusal = { rule: "request-field-not-honoured", pointer: "/page/offset", name: "offset" };
const SCOPE: CallRefusal = { rule: "request-scope-not-offered", pointer: "/scope" };
const TRANSACTION: CallRefusal = { rule: "request-transaction-not-offered", pointer: "/transaction" };
const SCOPE_IN_TRANSACTION: CallRefusal = { rule: "request-scope-in-transaction", pointer: "/scope" };
const inTransaction: ExecuteRequest = { ...firstPage, transaction: true };
const readOnly: ExecuteRequest = {
  statement,
  page: { unlimited: true },
  readOnly: { budget: { maxRows: 200, maxBytes: 262144 } },
};
const READ_ONLY: CallRefusal = { rule: "request-field-not-honoured", pointer: "/readOnly", name: "readOnly" };
const NOT_OPENED: CallRefusal = { rule: "request-read-only-not-opened", pointer: "/readOnly" };
const MISSING: CallRefusal = { rule: "request-read-only-missing", pointer: "/readOnly" };

describe("checkExecuteRequest", () => {
  test("a request field the session does not honour is refused before the call", () => {
    expect(checkExecuteRequest(NOTHING, firstPage)).toEqual([]);
    expect(checkExecuteRequest(NOTHING, withParams)).toEqual([PARAMS]);
    expect(checkExecuteRequest(NOTHING, withEmptyParams)).toEqual([PARAMS]);
    expect(checkExecuteRequest(NOTHING, laterPage)).toEqual([OFFSET]);
    expect(checkExecuteRequest(NOTHING, scoped)).toEqual([SCOPE]);
    expect(checkExecuteRequest(NOTHING, allThree)).toEqual([PARAMS, OFFSET, SCOPE]);
    expect(checkExecuteRequest(NOTHING, unlimited)).toEqual([]);
    expect(checkExecuteRequest(NOTHING, readOnly)).toEqual([READ_ONLY]);
    expect(checkExecuteRequest(NOTHING, { ...readOnly, params: [1] })).toEqual([PARAMS, READ_ONLY]);
    expect(callRefusalSentence(READ_ONLY)).toBe(
      'The request carries the field "readOnly" at "/readOnly", which the session\'s execute does not honour, so the call was not made.',
    );
  });

  test("a plan request is sent only to a session whose execute honours plan", () => {
    const planned: ExecuteRequest = { ...unlimited, plan: true };
    const PLAN: CallRefusal = { rule: "request-field-not-honoured", pointer: "/plan", name: "plan" };
    const honoursPlan: ComposedCalls = { ...NOTHING, console: { ...NOTHING.console, execute: { honours: ["plan"] } } };

    expect(checkExecuteRequest(NOTHING, planned)).toEqual([PLAN]);
    expect(checkExecuteRequest(NOTHING, { ...planned, params: [1] })).toEqual([PARAMS, PLAN]);
    expect(checkExecuteRequest(honoursPlan, planned)).toEqual([]);
    expect(checkExecuteRequest(EVERYTHING, planned)).toEqual([PLAN]);
    expect(callRefusalSentence(PLAN)).toBe(
      'The request carries the field "plan" at "/plan", which the session\'s execute does not honour, so the call was not made.',
    );
  });

  test("a session that honours every field and offers endScope takes each", () => {
    for (const request of [firstPage, withParams, withEmptyParams, laterPage, scoped, unlimited, allThree, readOnly]) {
      expect(checkExecuteRequest(EVERYTHING, request)).toEqual([]);
    }
  });

  test("a request on a refined session is held to the narrowed calls", () => {
    const narrowed = sessionCalls(EVERYTHING, {
      calls: { console: { execute: { honours: ["params"] }, endScope: "not-offered" } },
    });

    expect(checkExecuteRequest(narrowed, withParams)).toEqual([]);
    expect(checkExecuteRequest(narrowed, laterPage)).toEqual([OFFSET]);
    expect(checkExecuteRequest(narrowed, scoped)).toEqual([SCOPE]);
    expect(checkExecuteRequest(sessionCalls(EVERYTHING, undefined), allThree)).toEqual([]);
  });

  test("a statement sent inside a transaction to a session without console.transaction is refused before the call", () => {
    const withdrawn = sessionCalls(EVERYTHING, { calls: { console: { transaction: "not-offered" } } });

    expect(checkExecuteRequest(NOTHING, inTransaction)).toEqual([TRANSACTION]);
    expect(checkExecuteRequest(withdrawn, inTransaction)).toEqual([TRANSACTION]);
    expect(checkExecuteRequest(NOTHING, { ...withParams, transaction: true })).toEqual([PARAMS, TRANSACTION]);
    expect(callRefusalSentence(TRANSACTION)).toBe(
      'The request is sent inside a transaction at "/transaction", and the session does not offer console.transaction, so the call was not made.',
    );
  });

  test("a statement sent inside a transaction never carries a scope", () => {
    const scopedInTransaction: ExecuteRequest = { ...inTransaction, scope: "s" };

    expect(checkExecuteRequest(EVERYTHING, scopedInTransaction)).toEqual([SCOPE_IN_TRANSACTION]);
    expect(checkExecuteRequest(NOTHING, scopedInTransaction)).toEqual([SCOPE, SCOPE_IN_TRANSACTION, TRANSACTION]);
    expect(callRefusalSentence(SCOPE_IN_TRANSACTION)).toBe(
      'The request carries a scope at "/scope" on a statement sent inside a transaction, which runs on the transaction\'s own session, so the call was not made.',
    );
  });

  test("a session that offers console.transaction takes a statement inside its transaction with its params and offset", () => {
    const narrowed = sessionCalls(EVERYTHING, {
      calls: { console: { endScope: "not-offered", cancel: "not-offered" } },
    });

    for (const calls of [EVERYTHING, narrowed]) {
      expect(checkExecuteRequest(calls, inTransaction)).toEqual([]);
      expect(checkExecuteRequest(calls, { ...withParams, transaction: true })).toEqual([]);
      expect(checkExecuteRequest(calls, { ...laterPage, params: [1], transaction: true })).toEqual([]);
    }
  });
});

describe("checkReadOnlyRequest", () => {
  test("a read-only execute goes only to a session opened under the read-only policy to be sent statements, and such a session takes no other execute", () => {
    const estimating: ExecuteRequest = { ...readOnly, readOnly: { ...readOnly.readOnly!, mode: "estimate-plan" } };

    expect(checkReadOnlyRequest(false, readOnly)).toEqual([NOT_OPENED]);
    expect(checkReadOnlyRequest(false, estimating)).toEqual([NOT_OPENED]);
    expect(checkReadOnlyRequest(true, unlimited)).toEqual([MISSING]);
    expect(checkReadOnlyRequest(true, firstPage)).toEqual([MISSING]);
    expect(checkReadOnlyRequest(true, readOnly)).toEqual([]);
    expect(checkReadOnlyRequest(true, estimating)).toEqual([]);
    expect(checkReadOnlyRequest(false, firstPage)).toEqual([]);
    expect(checkReadOnlyRequest(false, allThree)).toEqual([]);
    expect(callRefusalSentence(NOT_OPENED)).toBe(
      'The request carries a read-only execute at "/readOnly", and the session was not opened under the read-only policy to be sent statements, so the call was not made.',
    );
    expect(callRefusalSentence(MISSING)).toBe(
      'The request carries no read-only execute at "/readOnly", and the session was opened under the read-only policy to be sent statements, which takes no other execute, so the call was not made.',
    );
    for (const refusal of [...checkReadOnlyRequest(false, readOnly), ...checkReadOnlyRequest(true, firstPage)]) {
      expect(callRefusalSentence(refusal)).not.toContain(statement);
    }
  });
});

describe("checkConsoleFacet", () => {
  test("a console facet the session does not offer is refused before the call", () => {
    const declaredOnly = sessionCalls(NOTHING, undefined);
    const narrowed = sessionCalls(EVERYTHING, { calls: { console: { endScope: "not-offered" } } });
    const cancel: CallRefusal = { rule: "facet-not-offered", pointer: "/console/cancel", name: "console.cancel" };
    const endScope: CallRefusal = { rule: "facet-not-offered", pointer: "/console/endScope", name: "console.endScope" };

    expect(checkConsoleFacet(declaredOnly, "cancel")).toEqual([cancel]);
    expect(checkConsoleFacet(declaredOnly, "endScope")).toEqual([endScope]);
    expect(checkConsoleFacet(narrowed, "endScope")).toEqual([endScope]);
    expect(callRefusalSentence(cancel)).toBe(
      'The session does not offer the facet "console.cancel" at "/console/cancel", so the call was not made.',
    );
  });

  test("the transaction facet is refused by name to a session that does not offer it", () => {
    const withdrawn = sessionCalls(EVERYTHING, { calls: { console: { transaction: "not-offered" } } });
    const transaction: CallRefusal = {
      rule: "facet-not-offered",
      pointer: "/console/transaction",
      name: "console.transaction",
    };

    expect(checkConsoleFacet(NOTHING, "transaction")).toEqual([transaction]);
    expect(checkConsoleFacet(withdrawn, "transaction")).toEqual([transaction]);
    expect(checkConsoleFacet(EVERYTHING, "transaction")).toEqual([]);
    expect(callRefusalSentence(transaction)).toBe(
      'The session does not offer the facet "console.transaction" at "/console/transaction", so the call was not made.',
    );
  });

  test("a console facet the session offers is called", () => {
    const narrowed = sessionCalls(EVERYTHING, { calls: { console: { endScope: "not-offered" } } });

    expect(checkConsoleFacet(EVERYTHING, "cancel")).toEqual([]);
    expect(checkConsoleFacet(EVERYTHING, "endScope")).toEqual([]);
    expect(checkConsoleFacet(narrowed, "cancel")).toEqual([]);
  });
});

describe("checkObjectsFacet", () => {
  test("the objects tree facet is refused by name to a session that does not offer it", () => {
    const withdrawn = sessionCalls(EVERYTHING, { calls: { objects: { tree: "not-offered" } } });
    const tree: CallRefusal = { rule: "facet-not-offered", pointer: "/objects/tree", name: "objects.tree" };

    expect(checkObjectsFacet(NOTHING, "tree")).toEqual([tree]);
    expect(checkObjectsFacet(sessionCalls(NOTHING, undefined), "tree")).toEqual([tree]);
    expect(checkObjectsFacet(withdrawn, "tree")).toEqual([tree]);
    expect(callRefusalSentence(tree)).toBe(
      'The session does not offer the facet "objects.tree" at "/objects/tree", so the call was not made.',
    );
  });

  test("the objects source facet is refused by name to a session that does not offer it", () => {
    const withdrawn = sessionCalls(EVERYTHING, { calls: { objects: { source: "not-offered" } } });
    const source: CallRefusal = { rule: "facet-not-offered", pointer: "/objects/source", name: "objects.source" };

    expect(checkObjectsFacet(NOTHING, "source")).toEqual([source]);
    expect(checkObjectsFacet(withdrawn, "source")).toEqual([source]);
    expect(checkObjectsFacet(withdrawn, "tree")).toEqual([]);
    expect(checkObjectsFacet(EVERYTHING, "source")).toEqual([]);
  });

  test("a session that offers objects.tree is called", () => {
    const consoleNarrowed = sessionCalls(EVERYTHING, { calls: { console: { cancel: "not-offered" } } });

    expect(checkObjectsFacet(EVERYTHING, "tree")).toEqual([]);
    expect(checkObjectsFacet(sessionCalls(EVERYTHING, undefined), "tree")).toEqual([]);
    expect(checkObjectsFacet(consoleNarrowed, "tree")).toEqual([]);
  });
});

describe("checkMaintenanceFacet", () => {
  test("the maintenance facets are refused by name to a session that does not offer them", () => {
    for (const facet of ["run", "preview"] as const) {
      const withdrawn = sessionCalls(EVERYTHING, { calls: { maintenance: { [facet]: "not-offered" } } });
      const refused: CallRefusal = {
        rule: "facet-not-offered",
        pointer: `/maintenance/${facet}`,
        name: `maintenance.${facet}`,
      };

      expect(checkMaintenanceFacet(NOTHING, facet)).toEqual([refused]);
      expect(checkMaintenanceFacet(sessionCalls(NOTHING, undefined), facet)).toEqual([refused]);
      expect(checkMaintenanceFacet(withdrawn, facet)).toEqual([refused]);
      expect(callRefusalSentence(refused)).toBe(
        `The session does not offer the facet "maintenance.${facet}" at "/maintenance/${facet}", so the call was not made.`,
      );
    }
  });

  test("a session that offers maintenance.run and maintenance.preview is called", () => {
    const previewWithdrawn = sessionCalls(EVERYTHING, { calls: { maintenance: { preview: "not-offered" } } });

    for (const facet of ["run", "preview"] as const) {
      expect(checkMaintenanceFacet(EVERYTHING, facet)).toEqual([]);
      expect(checkMaintenanceFacet(sessionCalls(EVERYTHING, undefined), facet)).toEqual([]);
    }
    expect(checkMaintenanceFacet(previewWithdrawn, "run")).toEqual([]);
  });
});

describe("checkMonitoringFacet", () => {
  test("the monitoring facets are refused by name to a session that does not offer them", () => {
    for (const facet of ["panel", "poolStats"] as const) {
      const withdrawn = sessionCalls(EVERYTHING, { calls: { monitoring: { [facet]: "not-offered" } } });
      const refused: CallRefusal = {
        rule: "facet-not-offered",
        pointer: `/monitoring/${facet}`,
        name: `monitoring.${facet}`,
      };

      expect(checkMonitoringFacet(NOTHING, facet)).toEqual([refused]);
      expect(checkMonitoringFacet(sessionCalls(NOTHING, undefined), facet)).toEqual([refused]);
      expect(checkMonitoringFacet(withdrawn, facet)).toEqual([refused]);
      expect(callRefusalSentence(refused)).toBe(
        `The session does not offer the facet "monitoring.${facet}" at "/monitoring/${facet}", so the call was not made.`,
      );
    }
  });

  test("a session that offers monitoring.panel and monitoring.poolStats is called", () => {
    const poolStatsWithdrawn = sessionCalls(EVERYTHING, { calls: { monitoring: { poolStats: "not-offered" } } });

    for (const facet of ["panel", "poolStats"] as const) {
      expect(checkMonitoringFacet(EVERYTHING, facet)).toEqual([]);
      expect(checkMonitoringFacet(sessionCalls(EVERYTHING, undefined), facet)).toEqual([]);
    }
    expect(checkMonitoringFacet(poolStatsWithdrawn, "panel")).toEqual([]);
  });
});

describe("checkTestConnectionFacet", () => {
  test("a call of the Test Connection check is refused on a session that does not offer it", () => {
    const refused: CallRefusal = {
      rule: "facet-not-offered",
      pointer: "/testConnection/check",
      name: "testConnection.check",
    };

    // A session whose manifest leaves the segment out, or declares the check not-offered, does not offer it.
    expect(checkTestConnectionFacet(NOTHING, "check")).toEqual([refused]);
    expect(checkTestConnectionFacet(sessionCalls(EVERYTHING, undefined), "check")).toEqual([refused]);
    expect(checkTestConnectionFacet({ ...EVERYTHING, testConnection: { check: "not-offered" } }, "check")).toEqual([
      refused,
    ]);
    expect(callRefusalSentence(refused)).toBe(
      'The session does not offer the facet "testConnection.check" at "/testConnection/check", so the call was not made.',
    );
    // A session that offers it is called.
    const checking: ComposedCalls = { ...EVERYTHING, testConnection: { check: "offered" } };
    expect(checkTestConnectionFacet(checking, "check")).toEqual([]);
    expect(checkTestConnectionFacet(sessionCalls(checking, undefined), "check")).toEqual([]);
  });
});

/** An engine that offers the overview, the slow queries and the table statistics, and no other panel. */
const SOME_PANELS: MonitoringPanels = {
  overview: "offered",
  performance: "not-offered",
  slowQueries: "offered",
  activeSessions: "not-offered",
  tables: "offered",
  indexes: "not-offered",
  storage: "not-offered",
};

const PANEL_NOT_OFFERED: CallRefusal = { rule: "request-panel-not-offered", pointer: "/panel" };

describe("checkMonitoringPanelRequest", () => {
  test("a monitoring panel request is held to the panels the session's engine offers", () => {
    const offered: MonitoringPanelRequest[] = [
      { panel: "overview" },
      { panel: "slowQueries", limit: 10 },
      { panel: "tables" },
      { panel: "tables", schema: "public" },
    ];
    const notOffered: MonitoringPanelRequest[] = [
      { panel: "performance" },
      { panel: "activeSessions", limit: 50 },
      { panel: "indexes", schema: "public" },
      { panel: "storage" },
    ];
    // Requests no host builds: no panel, a key every object inherits, and no text.
    const malformed = [{}, { panel: "__proto__" }, { panel: "constructor" }, { panel: "toString" }, { panel: 1 }].map(
      (request) => request as unknown as MonitoringPanelRequest,
    );

    for (const request of offered) expect(checkMonitoringPanelRequest(SOME_PANELS, request)).toEqual([]);
    for (const request of [...notOffered, ...malformed]) {
      expect(checkMonitoringPanelRequest(SOME_PANELS, request)).toEqual([PANEL_NOT_OFFERED]);
    }
    expect(callRefusalSentence(PANEL_NOT_OFFERED)).toBe(
      'The request names at "/panel" a monitoring panel the session\'s engine does not offer, so the call was not made.',
    );
  });

  test("a slow queries or active sessions request's limit is held to a whole number from 1 to its list's ANSWER_LIST_MAX bound", () => {
    const panels: MonitoringPanels = { ...SOME_PANELS, activeSessions: "offered" };
    const limitRefused: CallRefusal = { rule: "request-limit-out-of-range", pointer: "/limit", name: "limit" };
    const getter = (panel: "slowQueries" | "activeSessions") =>
      Object.defineProperty({ panel }, "limit", { get: () => 10, enumerable: true }) as MonitoringPanelRequest;
    for (const panel of ["slowQueries", "activeSessions"] as const) {
      const bound = ANSWER_LIST_MAX[panel];
      for (const limit of [1, 10, bound]) {
        expect(checkMonitoringPanelRequest(panels, { panel, limit })).toEqual([]);
      }
      const refused = [
        ...[0, -1, 1.5, bound + 1, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53, "10", null].map(
          (limit) => ({ panel, limit }) as unknown as MonitoringPanelRequest,
        ),
        { panel } as unknown as MonitoringPanelRequest,
        getter(panel),
      ];
      for (const request of refused) expect(checkMonitoringPanelRequest(panels, request)).toEqual([limitRefused]);
    }
    // A panel the engine does not offer is refused for that alone; another panel's limit is not read.
    expect(checkMonitoringPanelRequest(SOME_PANELS, { panel: "activeSessions", limit: Number.NaN })).toEqual([
      PANEL_NOT_OFFERED,
    ]);
    expect(
      checkMonitoringPanelRequest(SOME_PANELS, { panel: "overview", limit: Number.NaN } as MonitoringPanelRequest),
    ).toEqual([]);
    expect(callRefusalSentence(limitRefused)).toBe(
      'The request carries the field "limit" at "/limit" that is not a whole number from 1 to the bound of the list it limits, so the call was not made.',
    );
  });

  test("no monitoring request refusal carries a value of the request", () => {
    const schema = randomUUID();
    const unknownPanel = randomUUID();
    const refusals = [
      ...checkMonitoringPanelRequest(SOME_PANELS, { panel: "indexes", schema }),
      ...checkMonitoringPanelRequest(SOME_PANELS, { panel: unknownPanel } as unknown as MonitoringPanelRequest),
    ];
    const text = JSON.stringify(refusals) + new CallRefusalError(refusals).message;

    expect(refusals).toEqual([PANEL_NOT_OFFERED, PANEL_NOT_OFFERED]);
    expect(text).not.toContain(schema);
    expect(text).not.toContain(unknownPanel);
  });
});

/** An object kind `id`, a relation with columns, stating only the members a declaration must and its columns. */
function kindOf(id: string): ObjectKind {
  return { id, role: "relation", label: id, labelPlural: id, hasColumns: true, enumeratedBy: null, machineNames: null };
}

/**
 * An object model of `levels` container levels, the outer a catalog, addressed by `shapes`, stating the kinds given, as
 * a declaration states it.
 */
function authoredModelOf(
  levels: 0 | 1 | 2,
  shapes: ObjectModel["containerPathShapes"],
  kinds: readonly string[],
): ObjectModel {
  const schema = { id: "schema", label: "Folder", labelPlural: "Folders" } as const;
  const catalog = { id: "catalog", label: "Shelf", labelPlural: "Shelves" } as const;
  return {
    containerLevels: levels === 0 ? [] : levels === 1 ? [schema] : [catalog, schema],
    containerPathShapes: shapes,
    containerNameSpelling: null,
    objectKinds: kinds.map((id) => kindOf(id)),
    containersNameKinds: false,
    tablesAreDerivedGroupings: false,
    agentWalkScope: null,
    schemaDiffScope: null,
  };
}

/** `authoredModelOf`'s model composed, as a session holds it and its request checks read it. */
function modelOf(
  levels: 0 | 1 | 2,
  shapes: ObjectModel["containerPathShapes"],
  kinds: readonly string[],
): ComposedObjectModel {
  return composeObjectModel(authoredModelOf(levels, shapes, kinds));
}

const LEVEL_AT_PARENT: CallRefusal = { rule: "request-level-not-stated", pointer: "/parent" };
const LEVEL_AT_CONTAINER: CallRefusal = { rule: "request-level-not-stated", pointer: "/container" };
const KIND_AT_KIND: CallRefusal = { rule: "request-kind-not-stated", pointer: "/kind" };

/** A path of `length` segments. */
const pathOf = (length: number): string[] => Array.from({ length }, (_, index) => `segment${index}`);

describe("checkTreeRequest", () => {
  const twoExact = modelOf(2, "exact", ["item", "entry"]);

  test("a containers parent deeper than the object model's levels is refused as request-level-not-stated at its pointer", () => {
    const parents = [undefined, [], pathOf(1), pathOf(2)];

    for (const parent of parents) {
      const request: TreeRequest = parent === undefined ? { action: "containers" } : { action: "containers", parent };
      expect(checkTreeRequest(twoExact, request)).toEqual([]);
    }
    expect(checkTreeRequest(twoExact, { action: "containers", parent: pathOf(3) })).toEqual([LEVEL_AT_PARENT]);
    expect(checkTreeRequest(modelOf(0, "exact", []), { action: "containers", parent: pathOf(1) })).toEqual([
      LEVEL_AT_PARENT,
    ]);
    expect(checkTreeRequest(modelOf(0, "exact", []), { action: "containers" })).toEqual([]);
    expect(callRefusalSentence(LEVEL_AT_PARENT)).toBe(
      'The request names at "/parent" a container path whose levels the engine\'s object model does not state, so the call was not made.',
    );
  });

  test("a container no path shape of the object model's levels admits is refused at its pointer, under exact and prefixes alike", () => {
    /** The container lengths of 0 to 3 segments a count, a list and a describeMany over `model` admit. */
    const admitted = (model: ComposedObjectModel): number[][] =>
      (["count", "list", "describeMany"] as const).map((action) =>
        [0, 1, 2, 3].filter((length) => {
          const container = pathOf(length);
          const request: TreeRequest = action === "count" ? { action, container } : { action, container, kind: "item" };
          const refusals = checkTreeRequest(model, request);
          if (refusals.length > 0) expect(refusals).toEqual([LEVEL_AT_CONTAINER]);
          return refusals.length === 0;
        }),
      );

    expect(admitted(twoExact)).toEqual([[2], [2], [2]]);
    expect(admitted(modelOf(2, "prefixes", ["item"]))).toEqual([
      [1, 2],
      [1, 2],
      [1, 2],
    ]);
    expect(admitted(modelOf(1, "exact", ["item"]))).toEqual([[1], [1], [1]]);
    expect(admitted(modelOf(1, "prefixes", ["item"]))).toEqual([[1], [1], [1]]);
    // No level: exact admits only the empty path, and prefixes admits nothing, since no prefix of no level is a shape.
    expect(admitted(modelOf(0, "exact", ["item"]))).toEqual([[0], [0], [0]]);
    expect(admitted(modelOf(0, "prefixes", ["item"]))).toEqual([[], [], []]);
  });

  test("a kind the object model does not state is refused as request-kind-not-stated at its pointer, an inherited name included, without throwing", () => {
    const container = pathOf(2);
    const kinds = ["missing", "constructor", "__proto__", "toString", "hasOwnProperty", "", "ITEM"];

    for (const kind of ["item", "entry"]) {
      expect(checkTreeRequest(twoExact, { action: "list", container, kind })).toEqual([]);
      expect(checkTreeRequest(twoExact, { action: "describe", path: pathOf(3), kind })).toEqual([]);
      expect(checkTreeRequest(twoExact, { action: "describeMany", container, kind, limit: 5 })).toEqual([]);
    }
    for (const kind of kinds) {
      expect(checkTreeRequest(twoExact, { action: "list", container, kind })).toEqual([KIND_AT_KIND]);
      expect(checkTreeRequest(twoExact, { action: "describe", path: pathOf(3), kind })).toEqual([KIND_AT_KIND]);
      expect(checkTreeRequest(twoExact, { action: "describeMany", container, kind })).toEqual([KIND_AT_KIND]);
    }
    // A kind only the key browser enumerates is stated, so the request reaches the provider, which refuses listing it.
    const keyed = composeObjectModel({
      ...authoredModelOf(2, "exact", []),
      objectKinds: [{ ...kindOf("key"), enumeratedBy: "key-browser" }],
    });
    expect(checkTreeRequest(keyed, { action: "list", container, kind: "key" })).toEqual([]);
    // Both refusals of one request, container first.
    expect(checkTreeRequest(twoExact, { action: "list", container: pathOf(1), kind: "missing" })).toEqual([
      LEVEL_AT_CONTAINER,
      KIND_AT_KIND,
    ]);
    expect(callRefusalSentence(KIND_AT_KIND)).toBe(
      'The request names at "/kind" an object kind the engine\'s object model does not state, so the call was not made.',
    );
  });

  test("a describe's path is not read, and every refusal names a pointer and never a value of the request", () => {
    for (const length of [0, 1, 2, 3, 4, 7]) {
      expect(checkTreeRequest(twoExact, { action: "describe", path: pathOf(length), kind: "item" })).toEqual([]);
    }
    // Requests no host builds: an action outside the vocabulary, and a parent or container that is no list, are left to
    // the request frame's reading, which refuses them by name; nothing throws.
    const malformed = [
      { action: "search" },
      { action: "containers", parent: "segment" },
      { action: "count", container: "segment" },
      { action: "list", container: { length: 2 }, kind: "item" },
    ].map((request) => request as unknown as TreeRequest);
    for (const request of malformed) expect(checkTreeRequest(twoExact, request)).toEqual([]);
    const segment = randomUUID();
    const kind = randomUUID();
    const refusals = [
      ...checkTreeRequest(twoExact, { action: "containers", parent: [segment, segment, segment] }),
      ...checkTreeRequest(twoExact, { action: "count", container: [segment] }),
      ...checkTreeRequest(twoExact, { action: "list", container: [segment], kind }),
      ...checkTreeRequest(twoExact, { action: "describe", path: [segment], kind }),
      ...checkTreeRequest(twoExact, { action: "describeMany", container: [segment, segment, segment], kind }),
    ];
    const text = JSON.stringify(refusals) + new CallRefusalError(refusals).message;

    expect(refusals).toEqual([
      LEVEL_AT_PARENT,
      LEVEL_AT_CONTAINER,
      LEVEL_AT_CONTAINER,
      KIND_AT_KIND,
      KIND_AT_KIND,
      LEVEL_AT_CONTAINER,
      KIND_AT_KIND,
    ]);
    for (const refusal of refusals) expect(Object.keys(refusal)).toEqual(["rule", "pointer"]);
    expect(text).not.toContain(segment);
    expect(text).not.toContain(kind);
  });
});

/** An object kind `id` with source, as a declaration states one, attached to `attachedTo` and enumerated by `enumeratedBy`. */
function sourceKindOf(
  id: string,
  attachedTo: string | null = null,
  enumeratedBy: ObjectKind["enumeratedBy"] = null,
): ObjectKind {
  return {
    ...kindOf(id),
    role: "routine",
    sourceLanguage: "sql",
    ...(attachedTo === null ? {} : { attachedTo }),
    enumeratedBy,
  };
}

const SOURCE_KIND_AT_KIND: CallRefusal = { rule: "request-source-not-stated", pointer: "/kind" };
const PATH_EMPTY: CallRefusal = { rule: "request-field-empty", pointer: "/path", name: "path" };
const PATH_NOT_ADMITTED: CallRefusal = { rule: "request-path-not-admitted", pointer: "/path" };

describe("checkSourceRequest", () => {
  /** A model of `levels` levels under `shapes`, stating a relation, a routine, a trigger on the relation and a key. */
  const sourceModel = (levels: 0 | 1 | 2, shapes: ObjectModel["containerPathShapes"]): ComposedObjectModel =>
    composeObjectModel({
      ...authoredModelOf(levels, shapes, ["item"]),
      objectKinds: [
        kindOf("item"),
        sourceKindOf("routine"),
        sourceKindOf("trigger", "item"),
        sourceKindOf("key", null, "key-browser"),
      ],
    });

  /** The path lengths of 0 to 9 segments a source request of `kind` over `model` is admitted at. */
  const admitted = (model: ComposedObjectModel, kind: string): number[] =>
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].filter((length) => {
      const refusals = checkSourceRequest(model, { path: pathOf(length), kind });
      if (refusals.length > 0) expect(refusals).toEqual([length === 0 ? PATH_EMPTY : PATH_NOT_ADMITTED]);
      return refusals.length === 0;
    });

  test("a source request naming a kind the object model does not state or states without source, a path of no segment, or a path deeper than the model admits for its kind is refused at its pointer, and an empty segment is a name", () => {
    const twoExact = sourceModel(2, "exact");

    // The kind: unstated, an inherited name included, or stated without source; nothing throws.
    for (const kind of ["missing", "constructor", "__proto__", "toString", "", "ROUTINE"]) {
      expect(checkSourceRequest(twoExact, { path: pathOf(3), kind })).toEqual([KIND_AT_KIND]);
    }
    expect(checkSourceRequest(twoExact, { path: pathOf(3), kind: "item" })).toEqual([SOURCE_KIND_AT_KIND]);
    // The path: at least one segment, at most the deepest container path the levels admit plus the name, plus the
    // parent for an attached kind; a kind only the key browser enumerates takes a path of any depth.
    expect(admitted(twoExact, "routine")).toEqual([1, 2, 3]);
    expect(admitted(twoExact, "trigger")).toEqual([1, 2, 3, 4]);
    expect(admitted(twoExact, "key")).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(admitted(sourceModel(2, "prefixes"), "routine")).toEqual([1, 2, 3]);
    expect(admitted(sourceModel(1, "exact"), "routine")).toEqual([1, 2]);
    expect(admitted(sourceModel(0, "exact"), "routine")).toEqual([1]);
    expect(admitted(sourceModel(0, "prefixes"), "trigger")).toEqual([1, 2]);
    expect(admitted(sourceModel(0, "exact"), "key")).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    // An empty segment is a name, as an engine's default object can be named by the empty string.
    expect(checkSourceRequest(twoExact, { path: ["", "", ""], kind: "routine" })).toEqual([]);
    expect(checkSourceRequest(twoExact, { path: [""], kind: "routine" })).toEqual([]);
    // An unstated kind reads no path bound but the empty path; both refusals of one request, path first.
    expect(checkSourceRequest(twoExact, { path: pathOf(9), kind: "missing" })).toEqual([KIND_AT_KIND]);
    expect(checkSourceRequest(twoExact, { path: [], kind: "missing" })).toEqual([PATH_EMPTY, KIND_AT_KIND]);
    expect(checkSourceRequest(twoExact, { path: pathOf(4), kind: "item" })).toEqual([
      PATH_NOT_ADMITTED,
      SOURCE_KIND_AT_KIND,
    ]);
    // A path that is no list is not a request of this shape: the request frame's reading refuses it by name.
    const notAList = { path: "segment", kind: "routine" } as unknown as SourceRequest;
    expect(checkSourceRequest(twoExact, notAList)).toEqual([]);
    expect(callRefusalSentence(SOURCE_KIND_AT_KIND)).toBe(
      'The request names at "/kind" an object kind whose source the engine\'s object model does not state, so the call was not made.',
    );
    expect(callRefusalSentence(PATH_NOT_ADMITTED)).toBe(
      'The request names at "/path" an object path deeper than the engine\'s object model admits for its kind, so the call was not made.',
    );
  });

  test("a source read of a kind attached to no other is refused one segment deeper, whatever the kind's authored form leaves out", () => {
    // The kind states only what a declaration must, so every member it may leave out is absent from its authored form;
    // the session's model is the composed one, so the check reads each such member at its absent reading.
    const authored = sourceKindOf("routine");
    expect(Object.hasOwn(authored, "group")).toBe(false);
    // A kind that leaves attachedTo out hangs off its container, so its path is no deeper than its container's.
    expect(Object.hasOwn(authored, "attachedTo")).toBe(false);
    const model = composeObjectModel({ ...authoredModelOf(1, "exact", []), objectKinds: [authored] });

    expect(model.objectKinds[0]?.attachedTo).toBeNull();
    expect(admitted(model, "routine")).toEqual([1, 2]);
    expect(checkSourceRequest(model, { path: pathOf(3), kind: "routine" })).toEqual([PATH_NOT_ADMITTED]);
  });

  test("no source request refusal carries a value of the request", () => {
    const twoExact = sourceModel(2, "exact");
    const segment = randomUUID();
    const kind = randomUUID();
    const refusals = [
      ...checkSourceRequest(twoExact, { path: [segment, segment, segment, segment], kind: "routine" }),
      ...checkSourceRequest(twoExact, { path: [segment], kind }),
      ...checkSourceRequest(twoExact, { path: [], kind: "item" }),
    ];
    const text = JSON.stringify(refusals) + new CallRefusalError(refusals).message;

    expect(refusals).toEqual([PATH_NOT_ADMITTED, KIND_AT_KIND, PATH_EMPTY, SOURCE_KIND_AT_KIND]);
    expect(text).not.toContain(segment);
    expect(text).not.toContain(kind);
  });
});

describe("checkEditRequest", () => {
  /** A model of two exact levels stating a relation, a routine that takes no edit, and an editable routine. */
  const editModel = composeObjectModel({
    ...authoredModelOf(2, "exact", ["item"]),
    objectKinds: [kindOf("item"), sourceKindOf("routine"), { ...sourceKindOf("procedure"), acceptsSourceEdits: true }],
  });
  const EDIT_KIND_AT_KIND: CallRefusal = { rule: "request-edit-not-stated", pointer: "/kind" };
  const requests = (path: readonly string[], kind: string): readonly EditRequest[] => [
    { action: "plan", path, kind, partId: "definition", text: randomUUID() },
    { action: "current", path, kind, partId: "definition" },
    {
      action: "apply",
      path,
      kind,
      partId: "definition",
      strategy: "replace-in-place-command",
      unit: {
        medium: "command",
        name: "SET",
        arguments: [],
        payload: { text: "", language: "plaintext", segments: [{ from: "user", start: 0, end: 0 }] },
      },
      session: [],
      revision: { check: "unavailable" },
      consequences: [],
    },
  ];

  test("an edit request is held to the object model: an unstated kind, a kind that takes no edit, an empty path, a path too deep", () => {
    for (const request of requests(pathOf(3), "procedure")) expect(checkEditRequest(editModel, request)).toEqual([]);
    for (const request of requests(pathOf(3), "missing")) {
      expect(checkEditRequest(editModel, request)).toEqual([KIND_AT_KIND]);
    }
    // A kind the model states without an edit is refused whether or not it has source.
    for (const kind of ["routine", "item"]) {
      for (const request of requests(pathOf(3), kind)) {
        expect(checkEditRequest(editModel, request)).toEqual([EDIT_KIND_AT_KIND]);
      }
    }
    for (const request of requests([], "procedure")) expect(checkEditRequest(editModel, request)).toEqual([PATH_EMPTY]);
    for (const request of requests(pathOf(4), "procedure")) {
      expect(checkEditRequest(editModel, request)).toEqual([PATH_NOT_ADMITTED]);
    }
    expect(checkEditRequest(editModel, requests([], "routine")[0] as EditRequest)).toEqual([
      PATH_EMPTY,
      EDIT_KIND_AT_KIND,
    ]);
    expect(callRefusalSentence(EDIT_KIND_AT_KIND)).toBe(
      'The request names at "/kind" an object kind the engine\'s object model does not state accepts source edits, so the call was not made.',
    );
    expect(CALL_REFUSAL_RULES).toContain("request-edit-not-stated");
  });

  test("an edit of a kind that leaves acceptsSourceEdits out is refused, and a source read of a kind that states no language is refused", () => {
    // Each kind states only the members a declaration must, and the source kind its language.
    const bare = { id: "routine", role: "routine", label: "Routine", labelPlural: "Routines" } as const;
    const stated = { ...bare, enumeratedBy: null, machineNames: null } as ObjectKind;
    const sourced = { ...stated, sourceLanguage: "sql" } as ObjectKind;
    const model = (kind: ObjectKind) => composeObjectModel({ ...authoredModelOf(1, "exact", []), objectKinds: [kind] });

    for (const request of requests(pathOf(2), "routine")) {
      expect(checkEditRequest(model(sourced), request)).toEqual([EDIT_KIND_AT_KIND]);
    }
    expect(checkSourceRequest(model(sourced), { path: pathOf(2), kind: "routine" })).toEqual([]);
    expect(checkSourceRequest(model(stated), { path: pathOf(2), kind: "routine" })).toEqual([SOURCE_KIND_AT_KIND]);
  });
});

describe("checkKeyScanRequest", () => {
  /** A walk of pages of up to 10,000 keys under a `/` separator, a decimal cursor, a prefix pattern and no total. */
  const SHAPE: KeyScanShape = {
    defaultCount: 1_000,
    maxCount: 10_000,
    separator: "/",
    cursor: "decimal",
    pattern: "prefix",
    totalScope: "none",
  };
  const CURSOR: CallRefusal = { rule: "request-cursor-unreadable", pointer: "/cursor" };
  const COUNT: CallRefusal = { rule: "request-limit-out-of-range", pointer: "/count", name: "count" };
  const PATTERN: CallRefusal = { rule: "request-field-empty", pointer: "/pattern", name: "pattern" };
  const LEVEL: CallRefusal = { rule: "request-key-scan-level-not-stated", pointer: "/level" };
  const DATABASE: CallRefusal = { rule: "request-key-scan-database-not-stated", pointer: "/database" };

  test("a key scan request is checked against its declared shape", () => {
    expect(checkKeyScanRequest(SHAPE, { cursor: "0", count: 1 })).toEqual([]);
    expect(checkKeyScanRequest(SHAPE, { cursor: "12", pattern: "plant/", count: 10_000 })).toEqual([]);
    // The cursor in the shape's spelling: decimal is one or more ASCII digits.
    for (const cursor of ["", "a", "-1", "1.5", " 1", "1 ", "١", 1 as unknown as string]) {
      expect(checkKeyScanRequest(SHAPE, { cursor, count: 10 })).toEqual([CURSOR]);
    }
    // The count a whole number from 1 to the shape's maxCount.
    for (const count of [0, 1.5, 10_001, -1, Number.NaN, Number.POSITIVE_INFINITY, "10" as unknown as number]) {
      expect(checkKeyScanRequest(SHAPE, { cursor: "0", count })).toEqual([COUNT]);
    }
    expect(checkKeyScanRequest({ ...SHAPE, maxCount: 5 }, { cursor: "0", count: 6 })).toEqual([COUNT]);
    // An empty pattern, or one that is no text, names nothing; an absent one walks every key, and none is trimmed.
    expect(checkKeyScanRequest(SHAPE, { cursor: "0", pattern: "", count: 10 })).toEqual([PATTERN]);
    expect(checkKeyScanRequest(SHAPE, { cursor: "0", pattern: " ", count: 10 })).toEqual([]);
    expect(checkKeyScanRequest(SHAPE, { cursor: "0", pattern: 7 as unknown as string, count: 10 })).toEqual([PATTERN]);
    // Every refusal of one request, in request order, none carrying a value, and nothing thrown on a revoked Proxy.
    const cursor = randomUUID();
    const refusals = checkKeyScanRequest(SHAPE, { cursor, pattern: "", count: 0 });
    expect(refusals).toEqual([CURSOR, PATTERN, COUNT]);
    expect(JSON.stringify(refusals) + new CallRefusalError(refusals).message).not.toContain(cursor);
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    expect(checkKeyScanRequest(SHAPE, proxy as never)).toEqual([CURSOR, PATTERN, COUNT, LEVEL, DATABASE]);
    expect(callRefusalSentence(CURSOR)).toBe(
      'The request carries at "/cursor" a cursor that is not in the spelling the engine\'s key scan shape states, so the call was not made.',
    );
  });

  test("an opaque cursor is held to its length and its characters, and read no further", () => {
    const OPAQUE: KeyScanShape = { ...SHAPE, cursor: "opaque" };
    const longest = "a".repeat(KEY_SCAN_OPAQUE_CURSOR_MAX_LENGTH);
    const written = `k:${Buffer.from(randomUUID()).toString("base64url")}:h`;
    // Any text of the closed set, up to the bound: Studio never parses it, so a decimal or the start reads the same.
    for (const cursor of ["0", "12", "k::n", written, longest]) {
      expect(checkKeyScanRequest(OPAQUE, { cursor, count: 10 })).toEqual([]);
    }
    // Empty, one character over the bound, a character outside A-Z a-z 0-9 _ - :, or no text at all.
    for (const cursor of [
      "",
      `${longest}a`,
      "k: :n",
      "k:/:n",
      "k:=:n",
      "k:+:n",
      "k:.:n",
      "k:\u0000:n",
      "k:\u202e:n",
      "k:\u00e9:n",
      7 as unknown as string,
    ]) {
      expect(checkKeyScanRequest(OPAQUE, { cursor, count: 10 })).toEqual([CURSOR]);
    }
    // The decimal spelling is unchanged: an opaque cursor is not one.
    expect(checkKeyScanRequest(SHAPE, { cursor: written, count: 10 })).toEqual([CURSOR]);
  });

  test("a level is asked only of a shape that states levels, and only as the literal true", () => {
    const LEVELS: KeyScanShape = { ...SHAPE, levels: true };
    // A walk of keys is asked of either shape; a level only of the one that states levels.
    expect(checkKeyScanRequest(LEVELS, { cursor: "0", count: 10 })).toEqual([]);
    expect(checkKeyScanRequest(LEVELS, { cursor: "0", pattern: "plant/", count: 10, level: true })).toEqual([]);
    expect(checkKeyScanRequest(SHAPE, { cursor: "0", count: 10, level: true })).toEqual([LEVEL]);
    // Anything but the literal true is no level, under either shape.
    for (const level of [false, 1, "true", null, {}] as unknown as true[]) {
      expect(checkKeyScanRequest(LEVELS, { cursor: "0", count: 10, level })).toEqual([LEVEL]);
      expect(checkKeyScanRequest(SHAPE, { cursor: "0", count: 10, level })).toEqual([LEVEL]);
    }
    // A getter is never called, and a reading that throws is refused at the member.
    let called = false;
    const getter = Object.defineProperty({ cursor: "0", count: 10 }, "level", {
      get: () => {
        called = true;
        return true;
      },
      enumerable: true,
    }) as KeyScanRequest;
    expect(checkKeyScanRequest(LEVELS, getter)).toEqual([LEVEL]);
    expect(called).toBe(false);
    const thrown = new Proxy(
      { cursor: "0", count: 10 },
      {
        getOwnPropertyDescriptor: (target, key) => {
          if (key === "level") throw new Error(randomUUID());
          return Reflect.getOwnPropertyDescriptor(target, key);
        },
      },
    );
    expect(checkKeyScanRequest(LEVELS, thrown as never)).toEqual([LEVEL]);
    // In request order, after the count.
    expect(checkKeyScanRequest(SHAPE, { cursor: "", count: 0, level: true })).toEqual([CURSOR, COUNT, LEVEL]);
    expect(callRefusalSentence(LEVEL)).toBe(
      'The request asks at "/level" for one level of the key space, which the engine\'s key scan shape does not state, so the call was not made.',
    );
  });

  test("a level is asked of a shape that names its root kind as of one that states levels true", () => {
    const ROOTED: KeyScanShape = { ...SHAPE, levels: { rootKind: "item" } };
    expect(checkKeyScanRequest(ROOTED, { cursor: "0", count: 10 })).toEqual([]);
    expect(checkKeyScanRequest(ROOTED, { cursor: "0", count: 10, level: true })).toEqual([]);
    expect(checkKeyScanRequest(ROOTED, { cursor: "0", pattern: "plant/", count: 10, level: true })).toEqual([]);
    // Anything but the literal true is still no level.
    for (const level of [false, 1, "true", null, {}] as unknown as true[]) {
      expect(checkKeyScanRequest(ROOTED, { cursor: "0", count: 10, level })).toEqual([LEVEL]);
    }
  });

  test("a request names a numbered database only as a non-negative safe integer, and only to a shape that states one", () => {
    const NUMBERED: KeyScanShape = { ...SHAPE, pattern: "glob", totalScope: "database", database: "numbered" };
    // A database is named to the shape that states one; a request that names none walks the session's, under either.
    expect(checkKeyScanRequest(NUMBERED, { cursor: "0", count: 10, database: 0 })).toEqual([]);
    expect(checkKeyScanRequest(NUMBERED, { cursor: "0", pattern: "app:*", count: 10, database: 3 })).toEqual([]);
    expect(checkKeyScanRequest(NUMBERED, { cursor: "0", count: 10, database: Number.MAX_SAFE_INTEGER })).toEqual([]);
    expect(checkKeyScanRequest(NUMBERED, { cursor: "0", count: 10 })).toEqual([]);
    expect(checkKeyScanRequest(SHAPE, { cursor: "0", count: 10 })).toEqual([]);
    expect(checkKeyScanRequest(NUMBERED, { cursor: "0", count: 10, database: undefined })).toEqual([]);
    // Any database to a shape that states none, and anything but a non-negative safe integer to one that does.
    expect(checkKeyScanRequest(SHAPE, { cursor: "0", count: 10, database: 0 })).toEqual([DATABASE]);
    expect(checkKeyScanRequest(SHAPE, { cursor: "0", count: 10, database: 3 })).toEqual([DATABASE]);
    for (const database of [
      -1,
      1.5,
      Number.MAX_SAFE_INTEGER + 1,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      "3",
      null,
      true,
      {},
    ] as unknown as number[]) {
      expect(checkKeyScanRequest(NUMBERED, { cursor: "0", count: 10, database })).toEqual([DATABASE]);
      expect(checkKeyScanRequest(SHAPE, { cursor: "0", count: 10, database })).toEqual([DATABASE]);
    }
    // A getter is never called, and a reading that throws is refused at the member.
    let called = false;
    const getter = Object.defineProperty({ cursor: "0", count: 10 }, "database", {
      get: () => {
        called = true;
        return 3;
      },
      enumerable: true,
    }) as KeyScanRequest;
    expect(checkKeyScanRequest(NUMBERED, getter)).toEqual([DATABASE]);
    expect(called).toBe(false);
    const thrown = new Proxy(
      { cursor: "0", count: 10 },
      {
        getOwnPropertyDescriptor: (target, key) => {
          if (key === "database") throw new Error(randomUUID());
          return Reflect.getOwnPropertyDescriptor(target, key);
        },
      },
    );
    expect(checkKeyScanRequest(NUMBERED, thrown as never)).toEqual([DATABASE]);
    // In request order, after the level.
    expect(checkKeyScanRequest(SHAPE, { cursor: "", count: 0, level: true, database: 3 })).toEqual([
      CURSOR,
      COUNT,
      LEVEL,
      DATABASE,
    ]);
    expect(callRefusalSentence(DATABASE)).toBe(
      'The request names at "/database" a numbered database, which the engine\'s key scan shape does not state or which is not a non-negative whole number, so the call was not made.',
    );
  });

  test("objects.keyScan left out of the calls is not offered, and a session that offers it is called", () => {
    const keyScan: CallRefusal = { rule: "facet-not-offered", pointer: "/objects/keyScan", name: "objects.keyScan" };
    const walking: ComposedCalls = { ...EVERYTHING, objects: { ...EVERYTHING.objects, keyScan: "offered" } };

    expect(checkObjectsFacet(EVERYTHING, "keyScan")).toEqual([keyScan]);
    expect(checkObjectsFacet(sessionCalls(EVERYTHING, undefined), "keyScan")).toEqual([keyScan]);
    expect(checkObjectsFacet(walking, "keyScan")).toEqual([]);
    expect(checkObjectsFacet(sessionCalls(walking, undefined), "keyScan")).toEqual([]);
  });
});

/** One session's maintenance spec, composed, placed as given, with every other member at its none. */
function specOf(
  operation: MaintenanceOperation,
  perEntity: boolean,
  global: boolean,
  preview = false,
): ComposedMaintenanceSpec {
  return {
    operation,
    label: operation,
    perEntity,
    global,
    title: null,
    description: null,
    confirmation: null,
    preview,
    kinds: null,
  };
}

/** A PostgreSQL-shaped maintenance: vacuum, analyze and reindex on a row and over the whole database, kill on neither. */
const POSTGRES_LIKE: EngineMaintenance = {
  maintenance: ["vacuum", "analyze", "reindex", "kill"],
  maintenanceSpecs: [
    specOf("vacuum", true, true),
    specOf("analyze", true, true),
    specOf("reindex", true, true),
    specOf("kill", false, false),
  ],
};

/** The same maintenance narrowed as a server that runs vacuum only over the whole database and no reindex narrows it. */
const NARROWED = sessionMaintenance(POSTGRES_LIKE, {
  maintenance: [
    { operation: "vacuum", perEntity: false, global: true },
    { operation: "reindex", perEntity: false, global: false },
  ],
});

/** A maintenance with a row-only preview, a row-only operation that previews nothing, and one listed with no spec. */
const PREVIEWING: EngineMaintenance = {
  maintenance: ["release", "load", "optimize", "check"],
  maintenanceSpecs: [
    specOf("release", true, false, true),
    specOf("load", true, false),
    specOf("optimize", false, true, true),
  ],
};

const OPERATION_NOT_OFFERED: CallRefusal = { rule: "request-operation-not-offered", pointer: "/operation" };
const PLACEMENT_NOT_OFFERED: CallRefusal = { rule: "request-placement-not-offered", pointer: "/target" };
const PREVIEW_NOT_OFFERED: CallRefusal = { rule: "request-preview-not-offered", pointer: "/operation" };

describe("checkMaintenanceRunRequest and checkMaintenancePreviewRequest", () => {
  test("a maintenance run is held to the operations and placements the session's maintenance offers, kill placed nowhere", () => {
    const target = randomUUID();
    const container = randomUUID();
    const taken: MaintenanceRunRequest[] = [
      { operation: "vacuum", target, container },
      { operation: "vacuum" },
      { operation: "analyze", target },
      { operation: "kill", target },
      { operation: "kill" },
    ];
    for (const request of taken) {
      expect(checkMaintenanceRunRequest(POSTGRES_LIKE, request)).toEqual([]);
    }

    expect(checkMaintenanceRunRequest(POSTGRES_LIKE, { operation: "optimize", target })).toEqual([
      OPERATION_NOT_OFFERED,
    ]);
    expect(checkMaintenanceRunRequest(NARROWED, { operation: "reindex" })).toEqual([OPERATION_NOT_OFFERED]);
    expect(checkMaintenanceRunRequest(NARROWED, { operation: "vacuum", target, container })).toEqual([
      PLACEMENT_NOT_OFFERED,
    ]);
    expect(checkMaintenanceRunRequest(NARROWED, { operation: "vacuum" })).toEqual([]);
    expect(checkMaintenanceRunRequest(NARROWED, { operation: "kill", target })).toEqual([]);
    expect(checkMaintenanceRunRequest(PREVIEWING, { operation: "release" })).toEqual([PLACEMENT_NOT_OFFERED]);
    expect(checkMaintenanceRunRequest(PREVIEWING, { operation: "release", target })).toEqual([]);
    // An operation the maintenance lists with no spec is placed nowhere, so no placement is refused.
    expect(checkMaintenanceRunRequest(PREVIEWING, { operation: "check" })).toEqual([]);
    expect(checkMaintenanceRunRequest(PREVIEWING, { operation: "check", target })).toEqual([]);
    expect(callRefusalSentence(OPERATION_NOT_OFFERED)).toBe(
      'The request names at "/operation" an operation the session\'s maintenance does not list, so the call was not made.',
    );
    expect(callRefusalSentence(PLACEMENT_NOT_OFFERED)).toBe(
      "The request asks at \"/target\" for a placement the operation's spec in the session's maintenance does not offer, so the call was not made.",
    );
  });

  test("a maintenance preview is held to an operation whose spec previews on a row", () => {
    const path = [randomUUID(), randomUUID()];

    expect(checkMaintenancePreviewRequest(PREVIEWING, { operation: "release", path })).toEqual([]);
    expect(checkMaintenancePreviewRequest(PREVIEWING, { operation: "release", path: [randomUUID()] })).toEqual([]);
    expect(checkMaintenancePreviewRequest(PREVIEWING, { operation: "vacuum", path })).toEqual([OPERATION_NOT_OFFERED]);
    expect(checkMaintenancePreviewRequest(PREVIEWING, { operation: "load", path })).toEqual([PREVIEW_NOT_OFFERED]);
    // A spec that declares a preview but offers no row has no per-row dialog to show it in.
    expect(checkMaintenancePreviewRequest(PREVIEWING, { operation: "optimize", path })).toEqual([PREVIEW_NOT_OFFERED]);
    expect(checkMaintenancePreviewRequest(PREVIEWING, { operation: "check", path })).toEqual([PREVIEW_NOT_OFFERED]);
    expect(checkMaintenancePreviewRequest(POSTGRES_LIKE, { operation: "vacuum", path })).toEqual([PREVIEW_NOT_OFFERED]);
    // A request with no path list is not of this shape: the check does not read it, and the request's frame refuses it.
    const noPath = { operation: "release" } as unknown as MaintenancePreviewRequest;
    expect(checkMaintenancePreviewRequest(PREVIEWING, noPath)).toEqual([]);
    expect(checkMaintenancePreviewRequest(POSTGRES_LIKE, { ...noPath, operation: "vacuum" })).toEqual([
      PREVIEW_NOT_OFFERED,
    ]);
    expect(callRefusalSentence(PREVIEW_NOT_OFFERED)).toBe(
      'The request at "/operation" names an operation whose spec in the session\'s maintenance declares no preview on a row, so the call was not made.',
    );
  });

  test("a maintenance request with empty text where it names something is refused by the field", () => {
    const target: CallRefusal = { rule: "request-field-empty", pointer: "/target", name: "target" };
    const container: CallRefusal = { rule: "request-field-empty", pointer: "/container", name: "container" };
    const path: CallRefusal = { rule: "request-field-empty", pointer: "/path", name: "path" };
    const item = (index: number): CallRefusal => ({
      rule: "request-field-empty",
      pointer: `/path/${index}`,
      name: "path",
    });

    expect(checkMaintenanceRunRequest(POSTGRES_LIKE, { operation: "vacuum", target: "" })).toEqual([target]);
    expect(checkMaintenanceRunRequest(POSTGRES_LIKE, { operation: "vacuum", container: "" })).toEqual([container]);
    expect(checkMaintenanceRunRequest(POSTGRES_LIKE, { operation: "vacuum", target: "", container: "" })).toEqual([
      target,
      container,
    ]);
    // An empty target is refused as empty, never also read as a placement.
    expect(checkMaintenanceRunRequest(NARROWED, { operation: "vacuum", target: "" })).toEqual([target]);
    expect(checkMaintenancePreviewRequest(PREVIEWING, { operation: "release", path: [] })).toEqual([path]);
    expect(checkMaintenancePreviewRequest(PREVIEWING, { operation: "release", path: ["", randomUUID(), ""] })).toEqual([
      item(0),
      item(2),
    ]);
    expect(callRefusalSentence(target)).toBe(
      'The request carries the field "target" at "/target" empty, so it names nothing and the call was not made.',
    );
  });

  test("no maintenance request refusal carries a value of the request", () => {
    const values = [randomUUID(), randomUUID(), randomUUID()];
    const unlisted = randomUUID() as MaintenanceOperation;
    const run: MaintenanceRunRequest = { operation: unlisted, target: values[0], container: values[1] };
    const preview: MaintenancePreviewRequest = { operation: unlisted, path: [values[2] as string, ""] };
    const placed: MaintenanceRunRequest = { operation: "vacuum", target: values[0], container: "" };

    const refusals = [
      ...checkMaintenanceRunRequest(POSTGRES_LIKE, run),
      ...checkMaintenancePreviewRequest(POSTGRES_LIKE, preview),
      ...checkMaintenanceRunRequest(NARROWED, placed),
    ];
    const text = JSON.stringify(refusals) + new CallRefusalError(refusals).message;

    expect(refusals.map((refusal) => refusal.rule)).toEqual([
      "request-operation-not-offered",
      "request-operation-not-offered",
      "request-field-empty",
      "request-placement-not-offered",
      "request-field-empty",
    ]);
    for (const value of [unlisted, ...values]) expect(text).not.toContain(value);
  });
});

describe("CallRefusalError", () => {
  test("a CallRefusalError carries every refusal and words each", () => {
    const refusals = checkExecuteRequest(NOTHING, allThree);
    const error = new CallRefusalError(refusals);

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("CallRefusalError");
    expect(error.refusals).toEqual([PARAMS, OFFSET, SCOPE]);
    expect(error.refusals).not.toBe(refusals);
    expect(Object.isFrozen(error.refusals)).toBe(true);
    expect(error.message).toBe(refusals.map(callRefusalSentence).join(" "));
    expect(callRefusalSentence(PARAMS)).toBe(
      'The request carries the field "params" at "/params", which the session\'s execute does not honour, so the call was not made.',
    );
    expect(callRefusalSentence(SCOPE)).toBe(
      'The request carries a scope at "/scope", and the session does not offer console.endScope, so the call was not made.',
    );
    expect(error.message).not.toContain(statement);
    const policy = new CallRefusalError([
      ...checkReadOnlyRequest(false, readOnly),
      ...checkReadOnlyRequest(true, firstPage),
    ]);
    expect(policy.refusals).toEqual([NOT_OPENED, MISSING]);
    expect(policy.message).toBe([NOT_OPENED, MISSING].map(callRefusalSentence).join(" "));
    expect(CALL_REFUSAL_RULES).toContain("request-read-only-not-opened");
    expect(CALL_REFUSAL_RULES).toContain("request-read-only-missing");
  });

  test("every call refusal rule is worded in one sentence", () => {
    for (const rule of CALL_REFUSAL_RULES) {
      const forms: CallRefusal[] = [
        { rule, pointer: "" },
        { rule, pointer: "/a\nb", name: 'a"\nb', limit: 1048576, size: 1048577 },
      ];
      for (const item of forms) {
        const sentence = callRefusalSentence(item);

        expect(sentence).toMatch(/^[A-Z][^\n]*\.$/);
        expect(sentence).not.toMatch(/\. [A-Z]/);
      }
      expect(callRefusalSentence(forms[0])).toContain("the top level");
      expect(callRefusalSentence(forms[1])).toContain('"/a\\nb"');
    }
  });
});

describe("checkAgentFacet and checkAgentReadingRequest", () => {
  test("a call of the agent reading is refused on a session that does not offer it", () => {
    const refused: CallRefusal = { rule: "facet-not-offered", pointer: "/agent/reading", name: "agent.reading" };
    // A session whose manifest leaves the segment out, or declares the call not-offered, does not offer it.
    expect(checkAgentFacet(NOTHING, "reading")).toEqual([refused]);
    expect(checkAgentFacet(sessionCalls(EVERYTHING, undefined), "reading")).toEqual([refused]);
    expect(checkAgentFacet({ ...EVERYTHING, agent: { reading: "not-offered" } }, "reading")).toEqual([refused]);
    // A session that offers it is called, and no refinement withdraws it.
    const reading: ComposedCalls = { ...EVERYTHING, agent: { reading: "offered" } };
    expect(checkAgentFacet(reading, "reading")).toEqual([]);
    expect(sessionCalls(reading, undefined).agent).toEqual({ reading: "offered" });
    expect(Object.isFrozen(sessionCalls(reading, undefined).agent)).toBe(true);
    expect(
      checkAgentFacet(sessionCalls(reading, { calls: { monitoring: { panel: "not-offered" } } }), "reading"),
    ).toEqual([]);
    expect(() => sessionCalls(reading, { calls: { agent: { reading: "not-offered" } } } as never)).toThrow(
      CallRefusalError,
    );
  });

  test("an agent reading asked on a session not opened read-only to be sent statements is refused by its own rule, and one opened so is not", () => {
    // The model's input reaches the engine, so the reading runs only on the read-only statement session.
    const refused: CallRefusal = { rule: "request-reading-session-not-read-only", pointer: "" };
    expect(checkAgentReadingSession(false)).toEqual([refused]);
    expect(checkAgentReadingSession(true)).toEqual([]);
    expect(CALL_REFUSAL_RULES).toContain("request-reading-session-not-read-only");
    expect(callRefusalSentence(refused)).toBe(
      "The request at the top level asks for an agent reading on a session not opened under the read-only policy to be sent statements, so the call was not made.",
    );
  });

  test("a request field takes a request of up to 65,536 code units that may span lines, and no blank one", () => {
    const reading: AgentCuratedReading = {
      ...plantedReading(),
      input: [{ name: "command", kind: "request", required: true }],
    };
    const sent = (command: unknown): AgentReadingRequest => ({
      reading: "sample",
      input: { command } as never,
      maxRows: 50,
      maxBytes: 262_144,
    });
    const refused: CallRefusal[] = [{ rule: "request-input-value-refused", pointer: "/input/command" }];
    // The language's form and its reader are Studio's admission before the call; the call's floor needs no form.
    expect(checkAgentReadingRequest([reading], sent('{\n  "collection": "orders"\n}'))).toEqual([]);
    expect(checkAgentReadingRequest([reading], sent("x".repeat(65_536)))).toEqual([]);
    expect(checkAgentReadingRequest([reading], sent("x".repeat(65_537)))).toEqual(refused);
    expect(checkAgentReadingRequest([reading], sent(" \n "))).toEqual(refused);
    expect(checkAgentReadingRequest([reading], sent(""))).toEqual(refused);
    expect(checkAgentReadingRequest([reading], sent(7))).toEqual(refused);
  });

  test("an agent reading request outside its stated input is refused by rule", () => {
    const readings = [plantedReading()];
    const value = randomUUID().replaceAll("-", "");
    const request = (change: Partial<AgentReadingRequest> = {}): AgentReadingRequest => ({
      reading: "sample",
      input: { space: `s${value}`.slice(0, 63) },
      maxRows: 50,
      maxBytes: 262_144,
      ...change,
    });
    const input = (pointer: string): CallRefusal => ({ rule: "request-input-value-refused", pointer });
    const limit = (name: string): CallRefusal => ({ rule: "request-limit-out-of-range", pointer: `/${name}`, name });
    let called = false;
    const accessor = Object.defineProperty({}, "space", {
      enumerable: true,
      get: () => {
        called = true;
        return "a";
      },
    });
    const cases: [string, AgentReadingRequest, CallRefusal[]][] = [
      ["a label and a text within their bounds", request({ input: { space: "a-1", filter: "x".repeat(256) } }), []],
      ["the longest label", request({ input: { space: "a".repeat(63) } }), []],
      ["a ceiling's worth of rows", request({ maxRows: 1 }), []],
      [
        "an undeclared reading",
        request({ reading: "gauge" }),
        [{ rule: "request-reading-not-stated", pointer: "/reading" }],
      ],
      [
        "an inherited reading",
        request({ reading: "__proto__" }),
        [{ rule: "request-reading-not-stated", pointer: "/reading" }],
      ],
      [
        "an input key the reading does not state",
        request({ input: { space: "a", [value]: "x" } }),
        [{ rule: "request-input-key-not-stated", pointer: `/input/${value}`, name: value }],
      ],
      ["a required field absent", request({ input: { filter: "x" } }), [input("/input/space")]],
      ["a label with an upper-case letter", request({ input: { space: "Bad_Label" } }), [input("/input/space")]],
      ["a label of 64 characters", request({ input: { space: "a".repeat(64) } }), [input("/input/space")]],
      ["an empty label", request({ input: { space: "" } }), [input("/input/space")]],
      ["a label ending in a hyphen", request({ input: { space: "a-" } }), [input("/input/space")]],
      ["a blank text", request({ input: { space: "a", filter: "   " } }), [input("/input/filter")]],
      ["an empty text", request({ input: { space: "a", filter: "" } }), [input("/input/filter")]],
      ["a text past its bound", request({ input: { space: "a", filter: "x".repeat(257) } }), [input("/input/filter")]],
      ["a value that is no text", request({ input: { space: 5 } as never }), [input("/input/space")]],
      ["a value behind an accessor", request({ input: accessor }), [input("/input/space")]],
      ["an input that is no record", request({ input: ["a"] as never }), [input("/input")]],
      ["rows past the ceiling", request({ maxRows: 51 }), [limit("maxRows")]],
      ["no rows", request({ maxRows: 0 }), [limit("maxRows")]],
      ["a fraction of a row", request({ maxRows: 1.5 }), [limit("maxRows")]],
      ["no bytes", request({ maxBytes: 0 }), [limit("maxBytes")]],
      ["an endless budget", request({ maxBytes: Number.POSITIVE_INFINITY }), [limit("maxBytes")]],
    ];
    expect(cases.map(([name, sent]) => [name, checkAgentReadingRequest(readings, sent)])).toEqual(
      cases.map(([name, , refusals]) => [name, refusals]),
    );
    expect(called).toBe(false);
    // An engine that states no reading takes none.
    expect(checkAgentReadingRequest(undefined, request())).toEqual([
      { rule: "request-reading-not-stated", pointer: "/reading" },
    ]);
    // No refusal carries a value of the request.
    for (const [, sent] of cases) {
      const refusals = checkAgentReadingRequest(readings, sent);
      expect(new CallRefusalError(refusals).message).not.toContain(`s${value}`.slice(0, 63));
    }
    expect(callRefusalSentence({ rule: "request-input-value-refused", pointer: "/input/space" })).toBe(
      'The request\'s input at "/input/space" is missing where the reading requires it, an accessor, or not a value of the kind and the bound the reading states for it, so the call was not made.',
    );
  });

  test("a text value holding a control, separator or bidi format character is refused by its own rule, never repeating the value", () => {
    // The value is stored in the reading's evidence event and filled into the timeline's texts, so a character that
    // breaks a line or reorders the text around it never reaches the package.
    const readings = [plantedReading()];
    const value = randomUUID();
    const request = (filter: string): AgentReadingRequest => ({
      reading: "sample",
      input: { space: "a", filter },
      maxRows: 50,
      maxBytes: 262_144,
    });
    const refused: CallRefusal[] = [{ rule: "request-input-character-refused", pointer: "/input/filter" }];
    const cases: [string, string][] = [
      ["a C0 control character", `${value}\u000a${value}`],
      ["the delete character", `${value}\u007f`],
      ["a C1 control character", `\u0085${value}`],
      ["a line separator", `${value}\u2028${value}`],
      ["a bidi format character", `${value}\u202e${value}`],
    ];
    expect(cases.map(([name, filter]) => [name, checkAgentReadingRequest(readings, request(filter))])).toEqual(
      cases.map(([name]) => [name, refused]),
    );
    // Every refused code point, each range's ends included, and none of its neighbours.
    const refusedPoints = [
      [0x00, 0x1f],
      [0x7f, 0x9f],
      [0x061c, 0x061c],
      [0x200e, 0x200f],
      [0x2028, 0x2029],
      [0x202a, 0x202e],
      [0x2066, 0x2069],
    ].flatMap(([from, to]) => Array.from({ length: to - from + 1 }, (_, offset) => from + offset));
    for (const point of refusedPoints) {
      expect([point, checkAgentReadingRequest(readings, request(`a${String.fromCharCode(point)}b`))]).toEqual([
        point,
        refused,
      ]);
    }
    for (const point of [0x20, 0x7e, 0xa0, 0x061b, 0x061d, 0x200d, 0x2010, 0x2027, 0x202f, 0x2065, 0x206a]) {
      expect([point, checkAgentReadingRequest(readings, request(`a${String.fromCharCode(point)}b`))]).toEqual([
        point,
        [],
      ]);
    }
    for (const [, filter] of cases) {
      const message = new CallRefusalError(checkAgentReadingRequest(readings, request(filter))).message;
      expect(message).not.toContain(value);
    }
    expect(callRefusalSentence(refused[0])).toBe(
      "The request's input at \"/input/filter\" holds a control character, a line or paragraph separator or a bidi format character, which a reading's text field takes none of, so the call was not made.",
    );
  });

  test("a text field that states no maxLength is a host defect naming the field, never a silent refusal", () => {
    const reading = plantedReading();
    const unbounded = { ...reading, input: [reading.input[0], { name: "filter", kind: "text", required: false }] };
    const request: AgentReadingRequest = {
      reading: "sample",
      input: { space: "a", filter: "x" },
      maxRows: 50,
      maxBytes: 262_144,
    };
    expect(() => checkAgentReadingRequest([unbounded as AgentCuratedReading], request)).toThrow(
      'The text field "filter" of the curated reading "sample" states no maxLength',
    );
  });
});
