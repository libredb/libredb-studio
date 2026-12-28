/**
 * A planted provider package whose engine reaches a whole server when its server level's field is empty
 * (`connection.serverLevel`), for the tests of Studio's server and catalog sessions (src/lib/db/factory.ts,
 * src/lib/db/catalog-scope.ts): its manifest is the session fixture's (tests/helpers/package-session-fixture.ts) with
 * the tree offered, an object model of one schema level, a connection string accepted, and the server level requested,
 * `DATABASE_SERVER_LEVEL` unless a case states another; a case grants the request
 * with `SERVER_LEVEL_ROW` or withholds it by granting no row.
 *
 * `serverLevelHooks` sets the package's hooks: each open records the context it was handed and answers a handle of its
 * own, each close marks that open closed, and a tree read answers the server's databases where the session was opened
 * with `serverLevel`, or one schema of the session's own database otherwise. The names no engine of Studio's.
 */
import { randomUUID } from "node:crypto";
import type { OpenContext, TreeRequest } from "@libredb/provider-sdk/calls";
import type { ObjectModel, ServerLevel } from "@libredb/provider-sdk/manifest";
import type { RegisterGrants } from "@/lib/grant-register";
import { type EditableEngine, withDeclaredFields } from "./package-catalog";
import { type SessionPackage, setHooks } from "./package-session-fixture";

/** The declared object model: one schema level, addressed exactly, holding the one kind `item`. */
export const SCHEMA_MODEL: ObjectModel = Object.freeze({
  containerLevels: [{ id: "schema", label: "Folder", labelPlural: "Folders" }],
  containerPathShapes: "exact",
  containerNameSpelling: null,
  objectKinds: [
    {
      id: "item",
      role: "relation",
      label: "Item",
      labelPlural: "Items",
      hasColumns: true,
      enumeratedBy: null,
      machineNames: null,
    },
  ],
  containersNameKinds: false,
  tablesAreDerivedGroupings: false,
  agentWalkScope: null,
  schemaDiffScope: null,
}) as ObjectModel;

/** The register row that grants the server level the package requests. */
export const SERVER_LEVEL_ROW: Partial<RegisterGrants> = Object.freeze({ serverLevelWithoutDatabase: true });

/** The server level PostgreSQL states: its databases, each selected by the field `database`. */
export const DATABASE_SERVER_LEVEL: ServerLevel = Object.freeze({
  field: "database",
  label: "Database",
  labelPlural: "Databases",
});

/**
 * The package `name` serving `engine`, offering the tree and requesting the server level `level`, its field declared
 * by the engine for itself behind Advanced (`dialog.advanced`), where the minimal manifest's fields do not hold it, and
 * each other field the level says names a database (`alsoNamedBy`) declared the same way, inside the server fingerprint.
 */
export function serverLevelPackage(
  name: string,
  engine: string,
  level: ServerLevel = DATABASE_SERVER_LEVEL,
): SessionPackage {
  return {
    name,
    engine,
    offered: ["objects.tree"],
    edit: (declared: EditableEngine) => {
      declared.objects = structuredClone(SCHEMA_MODEL) as never;
      declared.connection.serverLevel = { ...level };
      const taken = declared.connection.fields as readonly string[];
      const missing = [level.field, ...(level.alsoNamedBy ?? [])].filter((field) => !taken.includes(field));
      if (missing.length > 0) {
        // The level's field names a database on the server: the engine's agent identity, outside its server
        // fingerprint. Another field that names one may be part of it. Each is drawn behind Advanced.
        withDeclaredFields(
          missing.map((name) => ({
            name,
            class: "identity" as const,
            cacheKey: false,
            fingerprint: name !== level.field,
            agentIdentity: true,
            dialog: { control: { kind: "text", typing: "free" }, save: "nonEmpty", advanced: true },
          })),
        )(declared);
      }
    },
  };
}

/** One open of the package: the context it was handed, the handle it answered, and whether that handle was closed. */
export interface PlantedOpen {
  readonly ctx: OpenContext;
  readonly handle: { readonly id: string };
  closed: boolean;
}

/** Whether `open` is a server session's: opened with `serverLevel`. */
export function isServerOpen(open: PlantedOpen): boolean {
  return open.ctx.serverLevel === true;
}

/** The database `open` was handed, or undefined where it was handed none. */
export function openedDatabase(open: PlantedOpen): unknown {
  return open.ctx.connection.database;
}

/** The value of the connection field `field` `open` was handed, or undefined where it was handed none. */
export function openedField(open: PlantedOpen, field: string): unknown {
  return (open.ctx.connection as Readonly<Record<string, unknown>>)[field];
}

/**
 * Sets `engine`'s hooks and answers the list of its opens, in order. A server session's top-level containers read
 * answers `databases`, each at level 0; every other session's answers the schema `public` of its own database.
 */
export function serverLevelHooks(engine: string, databases: readonly string[]): PlantedOpen[] {
  const opens: PlantedOpen[] = [];
  setHooks(engine, {
    open: async (...args: unknown[]) => {
      const open: PlantedOpen = { ctx: args[0] as OpenContext, handle: { id: randomUUID() }, closed: false };
      opens.push(open);
      return { handle: open.handle };
    },
    close: async (...args: unknown[]) => {
      const handle = args[0] as { readonly id: string };
      const open = opens.find((candidate) => candidate.handle.id === handle.id);
      if (open !== undefined) open.closed = true;
    },
    tree: async (...args: unknown[]) => {
      const handle = args[0] as { readonly id: string };
      const request = args[1] as TreeRequest;
      const open = opens.find((candidate) => candidate.handle.id === handle.id);
      if (request.action !== "containers") throw new Error(`no case reads ${request.action} here`);
      if (open !== undefined && isServerOpen(open)) {
        return { containers: databases.map((name) => ({ path: [name], name, level: 0 })) };
      }
      return { containers: [{ path: ["public"], name: "public", level: 0, isSessionDefault: true }] };
    },
  });
  return opens;
}

/** A connection of `engine` with its own id and a generated secret, naming no database unless `fields` names one. */
export function serverConnection(engine: string, fields: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: `conn-${randomUUID()}`,
    name: "Server",
    type: engine,
    host: "server.local",
    password: randomUUID(),
    ...fields,
  };
}

/** `SCHEMA_MODEL` whose kind `item` states a source in SQL, which an object edit may replace. */
const ROUTED_MODEL: ObjectModel = Object.freeze({
  ...SCHEMA_MODEL,
  objectKinds: SCHEMA_MODEL.objectKinds.map((kind) =>
    Object.assign({}, kind, { sourceLanguage: "sql", acceptsSourceEdits: true }),
  ),
}) as ObjectModel;

/**
 * The package `name` serving `engine` as `serverLevelPackage` does, its kind `item` stating a source (`ROUTED_MODEL`),
 * and offering besides the tree every call a catalog's requests reach: the source read, the object edit, the
 * transaction, the cancel, the monitoring panels and pool statistics, and maintenance runs of a whole-database `vacuum`
 * and a session's `kill`.
 */
export function routedServerPackage(name: string, engine: string): SessionPackage {
  const base = serverLevelPackage(name, engine);
  return {
    ...base,
    offered: [
      "objects.tree",
      "objects.source",
      "objects.edit",
      "console.transaction",
      "console.cancel",
      "monitoring.panel",
      "monitoring.poolStats",
      "maintenance.run",
    ],
    edit: (declared: EditableEngine) => {
      base.edit?.(declared);
      declared.objects = structuredClone(ROUTED_MODEL) as never;
      const facets = declared.facets as Record<string, unknown>;
      facets.maintenance = ["vacuum", "kill"];
      // Vacuum over the whole database alone, kill placed nowhere; each member a spec has none of is left out.
      facets.maintenanceSpecs = ["vacuum", "kill"].map((operation) => ({
        operation,
        label: operation,
        ...(operation === "vacuum" ? { global: true } : {}),
        confirmation: null,
        preview: false,
        kinds: null,
      }));
    },
  };
}

/** What a routed package's session in no database of its own answers a statement with. */
const NO_DATABASE_CHOSEN = "No database was chosen for this statement";

/** One call a routed package received: its name, the open whose handle it was called on, and its request. */
export interface RoutedCall {
  readonly name: string;
  readonly open: PlantedOpen | undefined;
  readonly request: unknown;
}

/** A result source of one column `database`, answering one row: the database its session was opened in. */
function databaseRows(open: PlantedOpen) {
  let done = false;
  return {
    columns: [{ name: "database" }],
    next: () => {
      const rows = done ? [] : [[String(openedDatabase(open))]];
      done = true;
      return Promise.resolve({ rows, done: true });
    },
    close: () => Promise.resolve(),
  };
}

/**
 * Sets `engine`'s hooks for a routed package and answers its opens and the calls it received, in order. A server
 * session's top-level containers read answers `databases`; every other session's tree answers the schema `public` of
 * its own database, one object `thing` in it, and the paths the request named. A source read answers a document of one
 * editable part, an edit plan a plan replacing the part, an execute one row naming the session's database, or a
 * refusal (`NO_DATABASE_CHOSEN`) on a session in no database of its own, and each session holds one transaction of
 * its own. Each execute records its run id under its session's handle in `runs`, and a cancel answers `cancelled: true`
 * only for a run id recorded under the handle it was sent to. Monitoring reads and maintenance runs answer the SDK's
 * smallest forms.
 */
export function routedServerHooks(
  engine: string,
  databases: readonly string[],
): {
  readonly opens: PlantedOpen[];
  readonly calls: RoutedCall[];
  readonly runs: Map<string, Set<string>>;
} {
  const opens: PlantedOpen[] = [];
  const calls: RoutedCall[] = [];
  const runs = new Map<string, Set<string>>();
  const states = new Map<string, string>();
  const openOf = (handle: unknown) =>
    opens.find((candidate) => candidate.handle.id === (handle as { readonly id: string }).id);
  const call =
    (name: string, answer: (open: PlantedOpen | undefined, request: never) => unknown) =>
    async (...args: unknown[]) => {
      const open = openOf(args[0]);
      calls.push({ name, open, request: args[1] });
      return answer(open, args[1] as never);
    };
  setHooks(engine, {
    open: async (...args: unknown[]) => {
      const open: PlantedOpen = { ctx: args[0] as OpenContext, handle: { id: randomUUID() }, closed: false };
      opens.push(open);
      return { handle: open.handle };
    },
    close: async (...args: unknown[]) => {
      const open = openOf(args[0]);
      if (open !== undefined) open.closed = true;
    },
    tree: call("tree", (open, request: TreeRequest) => {
      if (open !== undefined && isServerOpen(open)) {
        if (request.action !== "containers") throw new Error(`a server session was asked ${request.action}`);
        return { containers: databases.map((name) => ({ path: [name], name, level: 0 })) };
      }
      switch (request.action) {
        case "containers":
          return { containers: [{ path: ["public"], name: "public", level: 0, isSessionDefault: true }] };
        case "count":
          return { counts: { item: { count: 1 } } };
        case "list":
          return { objects: [{ path: [...request.container, "thing"], name: "thing", kind: "item" }] };
        case "describe":
          return { detail: { path: request.path, columns: [], indexes: [], foreignKeys: [] } };
        case "describeMany":
          return {
            details: [{ path: [...request.container, "thing"], columns: [], indexes: [], foreignKeys: [] }],
          };
      }
    }),
    source: call("source", (_open, request: { readonly path: readonly string[]; readonly kind: string }) => ({
      path: request.path,
      kind: request.kind,
      parts: [
        {
          id: "definition",
          label: "Definition",
          text: "SELECT 1",
          language: "sql",
          form: "complete",
          origin: "stored",
          edit: { offered: true },
        },
      ],
    })),
    edit: call("edit", (_open, request: { readonly text?: string }) => ({
      built: true,
      strategy: "replace-in-place-command",
      unit: {
        medium: "command",
        name: "REPLACE",
        arguments: ["thing"],
        payload: {
          text: request.text ?? "",
          language: "sql",
          segments: [{ from: "user", start: 0, end: (request.text ?? "").length }],
        },
        payloadLabel: "definition",
      },
      session: [],
      revision: { check: "compared", token: `rev-${randomUUID()}`, basis: "the definition's digest", scope: "server" },
      consequences: [],
      preimage: { text: "SELECT 1", language: "sql" },
    })),
    execute: call("execute", (open, request: { readonly transaction?: boolean; readonly runId?: string }) => {
      // A session in no database of its own refuses a statement, as a server-level engine's maintenance session does.
      if (open === undefined || openedDatabase(open) === undefined) throw new Error(NO_DATABASE_CHOSEN);
      if (request.runId !== undefined)
        runs.set(open.handle.id, new Set([...(runs.get(open.handle.id) ?? []), request.runId]));
      return {
        ...(request.transaction === true ? { sessionState: states.get(open.handle.id) ?? "not-in-transaction" } : {}),
        results: [databaseRows(open)],
        warnings: [],
        executionTimeMs: 1,
        pageApplied: false,
      };
    }),
    transaction: call("transaction", (open, request: { readonly action: string }) => {
      const id = open?.handle.id ?? "";
      if (request.action === "begin") states.set(id, "in-transaction");
      if (request.action === "commit" || request.action === "rollback") states.set(id, "not-in-transaction");
      return { sessionState: states.get(id) ?? "not-in-transaction" };
    }),
    cancel: call("cancel", (open, request: { readonly runId: string }) => ({
      cancelled: open !== undefined && runs.get(open.handle.id)?.has(request.runId) === true,
    })),
    health: call("health", () => ({
      activeConnections: 1,
      databaseSize: "1 MB",
      cacheHitRatio: "99%",
      slowQueries: [],
      activeSessions: [],
    })),
    panel: call("panel", () => ({
      overview: {
        version: "1",
        uptime: "1 day",
        maxConnections: 10,
        databaseSize: "1 MB",
        tableCount: 1,
        indexCount: 0,
      },
    })),
    poolStats: call("poolStats", () => ({ total: 3, idle: 1, active: 2, waiting: 0 })),
    run: call("run", () => ({ success: true, executionTime: 1, message: "done" })),
  });
  return { opens, calls, runs };
}
