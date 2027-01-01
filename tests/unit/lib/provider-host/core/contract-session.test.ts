/**
 * The open of a session on an admitted provider package (src/lib/provider-host/core/contract-session.ts):
 * the answer becomes a session whose members are the calls it offers, its refinement narrows it or is refused with the
 * handle closed, an answer the host cannot read throws by name, a late answer is closed and never admitted, and the
 * host core's own calls run on the session unchanged.
 *
 * The implementation is written here by hand and records every call; no timer is awaited, and every wait settles on a
 * promise a case resolves itself.
 */
// oxlint-disable no-await-in-loop -- each open of a case runs after the one before, so its log reads one open.
import { describe, expect, jest, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  type AgentReadingRequest,
  type CallContext,
  CallRefusalError,
  CLEANUP_DEADLINE_MS,
  deadlineSignal,
  defineProvider,
  type EngineMaintenance,
  envReader,
  type ExecuteRequest,
  type HealthInfo,
  type MonitoringPanelAnswer,
  type OpenContext,
  PAGE_MAX_BYTES,
  BATCH_MAX_BYTES,
  type ProviderImpl,
  rowsSource,
  type SocketEgress,
  type SourceRequest,
  type TreeRequest,
} from "@libredb/provider-sdk/calls";
import {
  type ComposedCalls,
  type Caution,
  type ComposedObjectModel,
  composeCalls,
  composeMaintenance,
  composeObjectModel,
  type MonitoringPanels,
} from "@libredb/provider-sdk/manifest";
import { serve } from "@libredb/provider-sdk/testing";
import {
  type ContractSession,
  openContractSession,
  teardownContractSession,
} from "@/lib/provider-host/core/contract-session";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { acmereadReading, acmereadReadingData } from "../../../../helpers/declared-agent-language";
import { sdkFixtureFile } from "../../../../helpers/sdk-files";

const NOT = "not-offered" as const;
const OFFERED = "offered" as const;

/** Calls offering exactly `offered`, by their contract names, and honouring `honours`. */
function callsOf(offered: readonly string[] = [], honours: readonly string[] = []): ComposedCalls {
  const offer = (name: string) => (offered.includes(name) ? OFFERED : NOT);
  return {
    console: {
      execute: { honours: honours as ComposedCalls["console"]["execute"]["honours"] },
      cancel: offer("console.cancel"),
      endScope: offer("console.endScope"),
      transaction: offer("console.transaction"),
    },
    objects: { tree: offer("objects.tree"), source: offer("objects.source"), keyScan: offer("objects.keyScan") },
    maintenance: { run: offer("maintenance.run"), preview: offer("maintenance.preview") },
    monitoring: { panel: offer("monitoring.panel"), poolStats: offer("monitoring.poolStats") },
  };
}

const MAINTENANCE: EngineMaintenance = { maintenance: [], maintenanceSpecs: [] };
const PANELS: MonitoringPanels = {
  overview: OFFERED,
  performance: NOT,
  slowQueries: NOT,
  activeSessions: NOT,
  tables: NOT,
  indexes: NOT,
  storage: NOT,
};
/** A panel answer of its panel's form, which the host core reads once and then passes by reference. */
const OVERVIEW: MonitoringPanelAnswer = {
  overview: { version: "1", uptime: "0", maxConnections: 0, databaseSize: "0", tableCount: 0, indexCount: 0 },
};
const HEALTH: HealthInfo = { databaseSize: "1 MB", cacheHitRatio: "99%", slowQueries: [], activeSessions: [] };
const NO_ENV = envReader([], () => undefined);

/** One recorded call: its name, whether `this` was the object holding the function, and its arguments. */
interface Recorded {
  readonly name: string;
  readonly self: boolean;
  readonly args: readonly unknown[];
}

/** A hand-built implementation whose open answers `answer()`, recording every call into `log`. */
function implOf(
  answer: () => Promise<unknown>,
  log: Recorded[],
  execute?: ProviderImpl<unknown>["console"]["execute"],
  close?: () => Promise<void>,
) {
  const record = (name: string, holder: () => object) =>
    function (this: unknown, ...args: unknown[]) {
      log.push({ name, self: this === holder(), args });
      return Promise.resolve(name === "health" ? HEALTH : name === "cancel" ? { cancelled: true } : {});
    };
  const impl: ProviderImpl<unknown> = {
    open(this: unknown, ctx: OpenContext) {
      log.push({ name: "open", self: this === impl, args: [ctx] });
      return answer() as Promise<never>;
    },
    close: function (this: unknown, ...args: unknown[]) {
      log.push({ name: "close", self: this === impl, args });
      return close === undefined ? Promise.resolve() : close();
    },
    health: record("health", () => impl) as unknown as ProviderImpl<unknown>["health"],
    console: {
      execute:
        execute ??
        function (this: unknown, ...args: unknown[]) {
          log.push({ name: "execute", self: this === impl.console, args });
          return Promise.resolve({
            results: [
              rowsSource(
                [{ name: "k" }, { name: "v" }],
                [
                  ["a", 1],
                  ["b", 2],
                  ["c", 3],
                ],
              ),
            ],
            warnings: [],
            executionTimeMs: 4,
            pageApplied: false,
          });
        },
      cancel: record("cancel", () => impl.console) as never,
      transaction: function (this: unknown, ...args: unknown[]) {
        log.push({ name: "transaction", self: this === impl.console, args });
        return Promise.resolve({ sessionState: "unknown" });
      } as never,
      endScope: function (this: unknown, ...args: unknown[]) {
        log.push({ name: "endScope", self: this === impl.console, args });
        return Promise.resolve({ openTransaction: "none" });
      } as never,
    },
    objects: {
      // An empty answer of the form each request's action answers, which the host core holds it to.
      tree: function (this: unknown, ...args: unknown[]) {
        log.push({ name: "tree", self: this === impl.objects, args });
        const { action } = args[1] as TreeRequest;
        return Promise.resolve(action === "containers" ? { containers: [] } : { objects: [] });
      } as never,
      // The request's own path and kind with one readable part, the closed document the host core holds it to.
      source: function (this: unknown, ...args: unknown[]) {
        log.push({ name: "source", self: this === impl.objects, args });
        const { path, kind } = args[1] as SourceRequest;
        const part = { id: "body", label: "Body", text: "body", language: "sql", form: "complete", origin: "stored" };
        return Promise.resolve({ path, kind, parts: [part] });
      } as never,
      keyScan: function (this: unknown, ...args: unknown[]) {
        log.push({ name: "keyScan", self: this === impl.objects, args });
        return Promise.resolve({ keys: [], cursor: "0", types: {}, total: 0 });
      } as never,
      edit: function (this: unknown, ...args: unknown[]) {
        log.push({ name: "edit", self: this === impl.objects, args });
        return Promise.resolve({ current: { text: "", language: "sql" } });
      } as never,
      content: function (this: unknown, ...args: unknown[]) {
        log.push({ name: "content", self: this === impl.objects, args });
        return Promise.resolve({ unavailable: "none" });
      } as never,
      upload: function (this: unknown, ...args: unknown[]) {
        log.push({ name: "upload", self: this === impl.objects, args });
        return Promise.resolve({ there: null });
      } as never,
    },
    maintenance: {
      run: record("run", () => impl.maintenance as object) as never,
      preview: record("preview", () => impl.maintenance as object) as never,
    },
    monitoring: {
      panel: function (this: unknown, ...args: unknown[]) {
        log.push({ name: "panel", self: this === impl.monitoring, args });
        return Promise.resolve(OVERVIEW);
      } as never,
      poolStats: function (this: unknown, ...args: unknown[]) {
        log.push({ name: "poolStats", self: this === impl.monitoring, args });
        return Promise.resolve({ total: 1, idle: 1, active: 0, waiting: 0 });
      } as never,
    },
  };
  return impl;
}

/** An open context of its own, with a deadline a minute ahead unless a case passes a signal. */
function contextOf(signal?: AbortSignal): OpenContext {
  const deadline = Date.now() + 60_000;
  return {
    engine: "acmecs",
    connectionId: "conn-cs",
    connection: {},
    egress: { blocksPrivateHosts: true, source: "default" },
    trust: { certificates: [] },
    policy: {
      readOnly: false,
      sendsStatements: false,
      allowExternalFileAccess: false,
      refuseWrites: false,
      managed: false,
      literalSeedFile: false,
    },
    deadline,
    signal: signal ?? deadlineSignal(deadline),
    env: NO_ENV,
  };
}

/** A fresh call context a minute ahead. */
function callContext(signal?: AbortSignal): CallContext {
  const deadline = Date.now() + 60_000;
  return { deadline, signal: signal ?? deadlineSignal(deadline), env: NO_ENV };
}

/**
 * The engine's object model, composed as a declared session holds it: one container level, addressed exactly, holding
 * the one kind `item`.
 */
const MODEL: ComposedObjectModel = composeObjectModel({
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
});

const declared = (calls: ComposedCalls) => ({ calls, maintenance: MAINTENANCE, panels: PANELS, objectModel: MODEL });
const late: unknown[] = [];
const onLate = (error: unknown) => late.push(error);

/** The session an open of `impl` answered. */
async function sessionOf(impl: ProviderImpl<unknown>, calls: ComposedCalls): Promise<ContractSession> {
  const record = await openContractSession(impl, contextOf(), declared(calls), onLate);
  if (record.kind !== "opened") throw new Error(`the open answered ${record.kind}`);
  return record.session;
}

describe("a session opened on a provider package", () => {
  test("an open answer becomes a session whose members are exactly the calls it offers, each calling the package with its handle first", async () => {
    const handle = { session: randomUUID() };
    const log: Recorded[] = [];
    const impl = implOf(async () => ({ handle, serverVersion: "9.1", engineUser: "reader" }), log);
    const ctx = contextOf();
    const record = await openContractSession(impl, ctx, declared(callsOf(["console.cancel", "objects.tree"])), onLate);

    expect(record.kind).toBe("opened");
    if (record.kind !== "opened") return;
    expect([record.serverVersion, record.engineUser]).toEqual(["9.1", "reader"]);
    const { session } = record;
    expect(Object.isFrozen(session)).toBe(true);
    expect(Object.isFrozen(ctx)).toBe(true);
    expect(log[0]).toEqual({ name: "open", self: true, args: [ctx] });
    for (const member of ["execute", "cancel", "tree", "health", "close"]) {
      expect(typeof (session as unknown as Record<string, unknown>)[member]).toBe("function");
    }
    for (const member of ["endScope", "transaction", "run", "preview", "panel", "poolStats"]) {
      expect(Object.hasOwn(session, member)).toBe(false);
    }
    expect(session.readOnlyStatements).toBe(false);
    expect(session.panels).toBe(PANELS);

    const call = callContext();
    const request: ExecuteRequest = { statement: "list", page: { limit: 1, offset: 0 } };
    await session.execute(request, call);
    await session.cancel?.({ runId: "r1" }, call);
    await session.tree?.({ action: "containers" } as never, call);
    await session.health(call);
    await session.close(call);
    expect(log.slice(1).map(({ name, self, args }) => [name, self, args[0] === handle])).toEqual([
      ["execute", true, true],
      ["cancel", true, true],
      ["tree", true, true],
      ["health", true, true],
      ["close", true, true],
    ]);
    expect(log[1]?.args.slice(1)).toEqual([request, call]);

    const everything = await sessionOf(
      implOf(async () => ({ handle }), log),
      callsOf(["console.transaction", "maintenance.run", "maintenance.preview"]),
    );
    await everything.transaction?.({ action: "state" }, call);
    await everything.run?.({} as never, call);
    await everything.preview?.({} as never, call);
    expect(log.slice(-3).map(({ name, self, args }) => [name, self, args[0] === handle])).toEqual([
      ["transaction", true, true],
      ["run", true, true],
      ["preview", true, true],
    ]);

    const readOnly = await openContractSession(
      implOf(async () => ({ handle }), []),
      { ...contextOf(), policy: { ...contextOf().policy, readOnly: true, sendsStatements: true } },
      declared(callsOf()),
      onLate,
    );
    expect(readOnly.kind === "opened" && readOnly.session.readOnlyStatements).toBe(true);
  });

  test("an open's cautions are read by own data property and checked against its declaration, and a refused list keeps the session", async () => {
    const quiet: Caution = {
      id: "quiet-plant",
      sentence: "Nothing for {seconds} seconds.",
      values: [{ name: "seconds", kind: "count" }],
    };
    const cautioned = { ...declared(callsOf()), cautions: [quiet] };
    const openWith = async (answer: object, log: Recorded[] = []) => {
      const record = await openContractSession(
        implOf(async () => answer, log),
        contextOf(),
        cautioned,
        onLate,
      );
      if (record.kind !== "opened") throw new Error(`the open answered ${record.kind}`);
      return record;
    };

    const plain = await openWith({ handle: 1 });
    expect("cautions" in plain).toBe(false);

    const named = await openWith({ handle: 1, cautions: [{ id: "quiet-plant", values: { seconds: 4 } }] });
    expect(named.cautions).toEqual({ kind: "named", named: [{ caution: quiet, values: { seconds: 4 } }] });
    expect(named.cautions?.kind === "named" && named.cautions.named[0]?.caution).toBe(quiet);

    const log: Recorded[] = [];
    const refused = await openWith({ handle: 1, cautions: [{ id: randomUUID() }] }, log);
    expect(refused.cautions).toEqual({
      kind: "refused",
      refusals: [{ rule: "open-answer-unreadable", pointer: "/cautions/0/id" }],
    });
    expect(log.map(({ name }) => name)).toEqual(["open"]);

    let read = false;
    const accessor = await openWith({
      handle: 1,
      get cautions() {
        read = true;
        return [];
      },
    });
    expect(accessor.cautions).toEqual({
      kind: "refused",
      refusals: [{ rule: "open-answer-unreadable", pointer: "/cautions" }],
    });
    expect(read).toBe(false);

    // A declaration that states no caution refuses any the open names.
    const undeclared = await openContractSession(
      implOf(async () => ({ handle: 1, cautions: [{ id: "quiet-plant" }] }), []),
      contextOf(),
      declared(callsOf()),
      onLate,
    );
    expect(undeclared.kind === "opened" && undeclared.cautions).toEqual({
      kind: "refused",
      refusals: [{ rule: "open-answer-unreadable", pointer: "/cautions" }],
    });
  });

  test("an open answer's cautions member and an item's values member, each an own undefined, read as absent", async () => {
    const empty: Caution = { id: "empty-map", sentence: "No register map is declared." };
    const cautioned = { ...declared(callsOf()), cautions: [empty] };
    const openWith = async (answer: object) => {
      const record = await openContractSession(
        implOf(async () => answer, []),
        contextOf(),
        cautioned,
        onLate,
      );
      if (record.kind !== "opened") throw new Error(`the open answered ${record.kind}`);
      return record;
    };

    const undefinedList = await openWith({ handle: 1, cautions: undefined });
    expect("cautions" in undefinedList).toBe(false);

    const undefinedValues = await openWith({ handle: 1, cautions: [{ id: "empty-map", values: undefined }] });
    expect(undefinedValues.cautions).toEqual({ kind: "named", named: [{ caution: empty, values: {} }] });
  });

  test("an open answer refused for its refinement and for its cautions answers the same first refusal through serve and through the host core", async () => {
    const manifest = JSON.parse(readFileSync(sdkFixtureFile("minimal-manifest.json"), "utf8"));
    const cautions: Caution[] = [{ id: "empty-map", sentence: "No register map is declared." }];
    manifest.engines[0].cautions = cautions;
    const engine = manifest.engines[0];
    // One answer, refused for its refinement's unknown key and for its undeclared caution.
    const refine = { [randomUUID()]: true };
    const named = [{ id: randomUUID() }];
    const impl = {
      open: async () => ({ handle: 1, refine, cautions: named }),
      close: async () => undefined,
      health: async () => HEALTH,
      console: { execute: async () => ({ results: [], warnings: [], executionTimeMs: 0, pageApplied: false }) },
      monitoring: { panel: async () => OVERVIEW },
    } as unknown as ProviderImpl<unknown>;
    const ctx = { ...contextOf(), engine: engine.id };

    const core = await openContractSession(
      impl,
      ctx,
      {
        calls: composeCalls(manifest.calls),
        maintenance: composeMaintenance(engine.facets),
        panels: engine.facets.monitoring,
        cautions,
      },
      onLate,
    );
    if (core.kind !== "refused") throw new Error(`the host core answered ${core.kind}`);

    let served: unknown;
    try {
      await serve(defineProvider(manifest, impl)).open({ ...contextOf(), engine: engine.id });
    } catch (error) {
      served = error;
    }
    expect(served).toBeInstanceOf(CallRefusalError);
    expect(core.refusals.map(({ rule }) => rule)).toEqual(["refinement-key-unknown"]);
    expect((served as CallRefusalError).refusals).toEqual(core.refusals);
  });

  test("a package session states the object model its declaration states", async () => {
    const handle = { session: randomUUID() };
    const log: Recorded[] = [];
    const offering = await sessionOf(
      implOf(async () => ({ handle }), log),
      callsOf(["objects.tree"]),
    );
    const narrowedAway = await sessionOf(
      implOf(async () => ({ handle, refine: { calls: { objects: { tree: NOT } } } }), log),
      callsOf(["objects.tree"]),
    );
    const notOffering = await sessionOf(
      implOf(async () => ({ handle }), log),
      callsOf(),
    );
    const unmodelled = await openContractSession(
      implOf(async () => ({ handle }), log),
      contextOf(),
      { calls: callsOf(), maintenance: MAINTENANCE, panels: PANELS },
      onLate,
    );

    expect(offering.objectModel).toBe(MODEL);
    // A session that offers no tree reads no model, so it states none, whether a refinement withdrew the tree or the
    // package never offered it.
    expect(Object.hasOwn(narrowedAway, "objectModel")).toBe(false);
    expect(Object.hasOwn(notOffering, "objectModel")).toBe(false);
    expect(unmodelled.kind === "opened" && Object.hasOwn(unmodelled.session, "objectModel")).toBe(false);

    // The host core holds the package's tree call to that model: an unstated kind never reaches the package.
    const core = createHostCore();
    const ports = { late: onLate };
    const before = log.length;
    const refused = await core.treeCall(
      offering,
      { action: "list", container: [randomUUID()], kind: randomUUID() },
      callContext(),
      ports,
    );
    expect(refused).toEqual({
      kind: "refused",
      called: false,
      refusals: [{ rule: "request-kind-not-stated", pointer: "/kind" }],
    });
    expect(log.length).toBe(before);
    expect(
      (await core.treeCall(offering, { action: "list", container: [randomUUID()], kind: "item" }, callContext(), ports))
        .kind,
    ).toBe("answered");
    expect(log.slice(before).map(({ name }) => name)).toEqual(["tree"]);
  });

  test("a read-only statement session states its declaration's metadata-only operations, and no other session does", async () => {
    const handle = { session: randomUUID() };
    const log: Recorded[] = [];
    const metadataOnly = Object.freeze([
      Object.freeze({
        operation: "things",
        columns: Object.freeze([Object.freeze({ column: "label", kind: "name" as const })]),
      }),
    ]);
    const statements = { ...contextOf().policy, readOnly: true, sendsStatements: true };
    const open = (policy: OpenContext["policy"], stated: boolean) =>
      openContractSession(
        implOf(async () => ({ handle }), log),
        { ...contextOf(), policy },
        { ...declared(callsOf([], ["readOnly"])), ...(stated ? { metadataOnly } : {}) },
        onLate,
      );

    const held = await open(statements, true);
    const editor = await open(contextOf().policy, true);
    const undeclared = await open(statements, false);

    expect(held.kind === "opened" && held.session.metadataOnly).toBe(metadataOnly);
    expect(editor.kind === "opened" && Object.hasOwn(editor.session, "metadataOnly")).toBe(false);
    expect(undeclared.kind === "opened" && Object.hasOwn(undeclared.session, "metadataOnly")).toBe(false);
  });

  test("a session opened under a read-only policy on an engine whose object model states an agent walk scope of none withholds its inventory, and no other session does", async () => {
    const handle = { session: randomUUID() };
    const log: Recorded[] = [];
    const withheld: ComposedObjectModel = {
      ...MODEL,
      agentWalkScope: { mode: "none", alsoWalk: [], whenNoDefault: null },
    };
    const sessionDefault: ComposedObjectModel = {
      ...MODEL,
      agentWalkScope: { mode: "session-default", alsoWalk: [], whenNoDefault: null },
    };
    const metadata = { ...contextOf().policy, readOnly: true, sendsStatements: false };
    const statements = { ...contextOf().policy, readOnly: true, sendsStatements: true };
    const open = async (
      policy: OpenContext["policy"],
      objectModel: ComposedObjectModel,
      offered = ["objects.tree"],
    ) => {
      const record = await openContractSession(
        implOf(async () => ({ handle }), log),
        { ...contextOf(), policy },
        { ...declared(callsOf(offered, ["readOnly"])), objectModel },
        onLate,
      );
      if (record.kind !== "opened") throw new Error(`the open answered ${record.kind}`);
      return record.session;
    };

    // Both read-only sessions, the metadata session and the read-only statement session, withhold it.
    expect((await open(metadata, withheld)).withholdsInventory).toBe(true);
    expect((await open(statements, withheld)).withholdsInventory).toBe(true);
    // The editor's session, a session-default or no scope, and a session that offers no tree do not.
    expect(Object.hasOwn(await open(contextOf().policy, withheld), "withholdsInventory")).toBe(false);
    expect(Object.hasOwn(await open(metadata, sessionDefault), "withholdsInventory")).toBe(false);
    expect(Object.hasOwn(await open(metadata, MODEL), "withholdsInventory")).toBe(false);
    expect(Object.hasOwn(await open(metadata, withheld, ["objects.source"]), "withholdsInventory")).toBe(false);
  });

  test("a package session that offers objects.source binds it with its handle first and states its declaration's object model", async () => {
    const handle = { session: randomUUID() };
    const log: Recorded[] = [];
    const offering = await sessionOf(
      implOf(async () => ({ handle }), log),
      callsOf(["objects.source"]),
    );
    const withdrawn = await sessionOf(
      implOf(async () => ({ handle, refine: { calls: { objects: { source: NOT } } } }), log),
      callsOf(["objects.tree", "objects.source"]),
    );
    const neither = await sessionOf(
      implOf(async () => ({ handle }), log),
      callsOf(),
    );

    // The model is stated where either object facet is offered, and the source member only where source is.
    expect(offering.objectModel).toBe(MODEL);
    expect(Object.hasOwn(offering, "tree")).toBe(false);
    expect(withdrawn.objectModel).toBe(MODEL);
    expect(Object.hasOwn(withdrawn, "source")).toBe(false);
    expect(Object.hasOwn(withdrawn, "tree")).toBe(true);
    expect(Object.hasOwn(neither, "objectModel")).toBe(false);
    expect(Object.hasOwn(neither, "source")).toBe(false);

    const request = { path: [randomUUID()], kind: "item" };
    const ctx = callContext();
    await offering.source?.(request, ctx);
    expect(log.map(({ name }) => name)).toEqual(["open", "open", "open", "source"]);
    expect(log.at(-1)).toEqual({ name: "source", self: true, args: [handle, request, ctx] });
  });

  test("a package session that offers objects.keyScan binds it with its handle first and states its declaration's object model", async () => {
    const handle = { session: randomUUID() };
    const log: Recorded[] = [];
    const offering = await sessionOf(
      implOf(async () => ({ handle }), log),
      callsOf(["objects.keyScan"]),
    );
    const withdrawn = await sessionOf(
      implOf(async () => ({ handle, refine: { calls: { objects: { keyScan: NOT } } } }), log),
      callsOf(["objects.keyScan"]),
    );

    // The model is stated where the key scan alone is offered, and the member only where it is.
    expect(offering.objectModel).toBe(MODEL);
    expect(Object.hasOwn(offering, "keyScan")).toBe(true);
    expect(Object.hasOwn(offering, "tree")).toBe(false);
    expect(Object.hasOwn(withdrawn, "keyScan")).toBe(false);
    expect(Object.hasOwn(withdrawn, "objectModel")).toBe(false);

    const request = { cursor: "0", count: 1 };
    const ctx = callContext();
    await offering.keyScan?.(request, ctx);
    expect(log.at(-1)).toEqual({ name: "keyScan", self: true, args: [handle, request, ctx] });
  });

  test("a session binds content exactly where its calls offer objects.content, and states its declaration's object model for it", async () => {
    const handle = { session: randomUUID() };
    const log: Recorded[] = [];
    const none = callsOf();
    const handing: ComposedCalls = { ...none, objects: { ...none.objects, content: OFFERED } };
    const offering = await sessionOf(
      implOf(async () => ({ handle }), log),
      handing,
    );
    const withdrawn = await sessionOf(
      implOf(async () => ({ handle, refine: { calls: { objects: { content: NOT } } } }), log),
      handing,
    );

    expect(offering.objectModel).toBe(MODEL);
    expect(Object.hasOwn(offering, "content")).toBe(true);
    expect(Object.hasOwn(withdrawn, "content")).toBe(false);
    expect(Object.hasOwn(withdrawn, "objectModel")).toBe(false);

    const request = { action: "stat", path: ["a"], kind: "item" } as const;
    const ctx = callContext();
    await offering.content?.(request, ctx);
    expect(log.at(-1)).toEqual({ name: "content", self: true, args: [handle, request, ctx] });
  });

  test("a session binds upload exactly where its calls offer objects.upload, and states its declaration's object model for it", async () => {
    const handle = { session: randomUUID() };
    const log: Recorded[] = [];
    const none = callsOf();
    const taking: ComposedCalls = { ...none, objects: { ...none.objects, upload: OFFERED } };
    const offering = await sessionOf(
      implOf(async () => ({ handle }), log),
      taking,
    );
    const withdrawn = await sessionOf(
      implOf(async () => ({ handle, refine: { calls: { objects: { upload: NOT } } } }), log),
      taking,
    );

    expect(offering.objectModel).toBe(MODEL);
    expect(Object.hasOwn(offering, "upload")).toBe(true);
    expect(Object.hasOwn(withdrawn, "upload")).toBe(false);
    expect(Object.hasOwn(withdrawn, "objectModel")).toBe(false);

    const request = { action: "look", path: ["a"], kind: "item" } as const;
    const ctx = callContext();
    await offering.upload?.(request, ctx);
    expect(log.at(-1)).toEqual({ name: "upload", self: true, args: [handle, request, ctx] });
  });

  test("a session binds edit exactly where its calls offer objects.edit", async () => {
    const handle = { session: randomUUID() };
    const log: Recorded[] = [];
    const sourced = callsOf(["objects.source"]);
    const editing: ComposedCalls = { ...sourced, objects: { ...sourced.objects, edit: OFFERED } };
    const offering = await sessionOf(
      implOf(async () => ({ handle }), log),
      editing,
    );
    const withdrawn = await sessionOf(
      implOf(async () => ({ handle, refine: { calls: { objects: { edit: NOT } } } }), log),
      editing,
    );
    const leftOut = await sessionOf(
      implOf(async () => ({ handle }), log),
      sourced,
    );

    expect(offering.objectModel).toBe(MODEL);
    expect(Object.hasOwn(offering, "edit")).toBe(true);
    expect(Object.hasOwn(withdrawn, "edit")).toBe(false);
    expect(Object.hasOwn(withdrawn, "source")).toBe(true);
    expect(Object.hasOwn(leftOut, "edit")).toBe(false);

    const request = { action: "current", path: ["a"], kind: "routine", partId: "body" } as const;
    const ctx = callContext();
    await offering.edit?.(request, ctx);
    expect(log.at(-1)).toEqual({ name: "edit", self: true, args: [handle, request, ctx] });
  });

  test("a session holds its package's Test Connection check exactly where its calls offer it", async () => {
    const handle = { session: randomUUID() };
    const log: Recorded[] = [];
    const answer = { cautions: [{ text: `a caution ${randomUUID()}` }] };
    const testConnection = {
      check(this: unknown, ...args: unknown[]) {
        log.push({ name: "check", self: this === testConnection, args });
        return Promise.resolve(answer);
      },
    };
    const impl = { ...implOf(async () => ({ handle }), log), testConnection } as ProviderImpl<unknown>;
    const offering = await sessionOf(impl, { ...callsOf(), testConnection: { check: OFFERED } });
    const notOffered = await sessionOf(impl, { ...callsOf(), testConnection: { check: NOT } });
    const leftOut = await sessionOf(impl, callsOf());

    const notOfferedRefusals = [
      { rule: "facet-not-offered", pointer: "/testConnection/check", name: "testConnection.check" },
    ];
    expect(offering.testConnectionCheck.offered).toBe(true);
    expect<unknown>(notOffered.testConnectionCheck).toEqual({ offered: false, refusals: notOfferedRefusals });
    expect<unknown>(leftOut.testConnectionCheck).toEqual({ offered: false, refusals: notOfferedRefusals });
    if (!offering.testConnectionCheck.offered) throw new Error("the offering session holds no check");
    const ctx = callContext();
    expect(await offering.testConnectionCheck.call(ctx)).toBe(answer);
    expect(log.at(-1)).toEqual({ name: "check", self: true, args: [handle, ctx] });

    // The host core's call runs on the session unchanged, and answers Studio's copy of the cautions.
    const record = await createHostCore().testConnectionCheckCall(offering, callContext(), { late: onLate });
    expect(record).toEqual({ kind: "answered", cautions: answer.cautions });
    const refused = await createHostCore().testConnectionCheckCall(leftOut, callContext(), { late: onLate });
    expect(refused).toEqual({
      kind: "refused",
      called: false,
      refusals: [{ rule: "facet-not-offered", pointer: "/testConnection/check", name: "testConnection.check" }],
    });
  });

  test("a session binds the agent reading exactly where its calls offer it, with the readings its engine is granted", async () => {
    const handle = { session: randomUUID() };
    const log: Recorded[] = [];
    const answer = { kind: "refused", code: "SAMPLER_OFFLINE" };
    const agent = {
      reading(this: unknown, ...args: unknown[]) {
        log.push({ name: "reading", self: this === agent, args });
        return Promise.resolve(answer);
      },
    };
    const impl = { ...implOf(async () => ({ handle }), log), agent } as ProviderImpl<unknown>;
    const offering = { ...callsOf(), agent: { reading: OFFERED } };
    const readings = [acmereadReading()];
    const openAs = async (calls: ComposedCalls, granted: typeof readings | undefined, sendsStatements = true) => {
      const ctx = contextOf();
      const record = await openContractSession(
        impl,
        { ...ctx, policy: { ...ctx.policy, readOnly: true, sendsStatements } },
        { ...declared(calls), ...(granted === undefined ? {} : { readings: granted }) },
        onLate,
      );
      if (record.kind !== "opened") throw new Error(`the open answered ${record.kind}`);
      return record.session;
    };
    const request: AgentReadingRequest = { reading: "sample", input: { space: "a" }, maxRows: 50, maxBytes: 1024 };
    const core = createHostCore();
    const refusedAs = async (session: ContractSession) => {
      const record = await core.agentReadingCall(session, { ...request }, callContext(), { late: onLate });
      return record.kind === "refused" ? record.refusals.map(({ rule }) => rule) : record.kind;
    };

    // Offered, on the read-only statement session, under the readings its engine is granted, by reference.
    const granted = await openAs(offering, readings);
    expect(typeof granted.agentReading).toBe("function");
    expect(granted.readings).toBe(readings);
    expect(granted.readOnlyStatements).toBe(true);
    const ctx = callContext();
    expect(await granted.agentReading?.(request, ctx)).toBe(answer as never);
    expect(log.at(-1)).toEqual({ name: "reading", self: true, args: [handle, request, ctx] });
    const refusal = readings[0]?.refusals.find(({ code }) => code === answer.code);
    expect(refusal).toBeDefined();
    expect(await core.agentReadingCall(granted, { ...request }, callContext(), { late: onLate })).toEqual({
      kind: "answered",
      answer: { ...answer, refusal },
    } as never);

    // Offered with no reading granted: bound, its readings none, every request refused as not stated.
    const ungranted = await openAs(offering, undefined);
    expect(typeof ungranted.agentReading).toBe("function");
    expect(ungranted.readings).toEqual([]);
    expect(Object.isFrozen(ungranted.readings)).toBe(true);
    expect(await refusedAs(ungranted)).toEqual(["request-reading-not-stated"]);

    // Not offered: no function, and the call refused for its facet.
    const notOffered = await openAs({ ...callsOf(), agent: { reading: NOT } }, readings);
    const leftOut = await openAs(callsOf(), readings);
    expect(Object.hasOwn(notOffered, "agentReading")).toBe(false);
    expect(Object.hasOwn(leftOut, "agentReading")).toBe(false);
    expect(await refusedAs(leftOut)).toEqual(["facet-not-offered"]);

    // A session opened under the read-only metadata policy sends no statement, so it takes no reading.
    const metadata = await openAs(offering, readings, false);
    expect(metadata.readOnlyStatements).toBe(false);
    expect(await refusedAs(metadata)).toEqual(["request-reading-session-not-read-only"]);
    expect(log.filter(({ name }) => name === "reading")).toHaveLength(2);
  });

  test("an agent reading refused for its session answers the same first refusal through serve and through the host core", async () => {
    const manifest = JSON.parse(readFileSync(sdkFixtureFile("minimal-manifest.json"), "utf8"));
    const engine = manifest.engines[0];
    engine.agent = { statementLanguage: "acmeread" };
    engine.statementLanguageData = acmereadReadingData();
    manifest.calls.agent = { reading: OFFERED };
    let called = 0;
    const impl = {
      open: async () => ({ handle: 1 }),
      close: async () => undefined,
      health: async () => HEALTH,
      console: { execute: async () => ({ results: [], warnings: [], executionTimeMs: 0, pageApplied: false }) },
      monitoring: { panel: async () => OVERVIEW },
      agent: {
        reading: async () => {
          called += 1;
          return { kind: "over-ceiling" };
        },
      },
    } as unknown as ProviderImpl<unknown>;
    // The read-only metadata policy, and a reading the engine does not state: the session is refused first.
    const ctx = contextOf();
    const metadataCtx = (): OpenContext => ({
      ...contextOf(),
      engine: engine.id,
      policy: { ...ctx.policy, readOnly: true },
    });
    const request = (): AgentReadingRequest => ({ reading: "gauge", input: {}, maxRows: 0, maxBytes: 0 });

    const opened = await openContractSession(
      impl,
      metadataCtx(),
      {
        calls: composeCalls(manifest.calls),
        maintenance: composeMaintenance(engine.facets),
        panels: engine.facets.monitoring,
        readings: engine.statementLanguageData.agent.readings,
      },
      onLate,
    );
    if (opened.kind !== "opened") throw new Error(`the host core answered ${opened.kind}`);
    const core = await createHostCore().agentReadingCall(opened.session, request(), callContext(), { late: onLate });
    if (core.kind !== "refused") throw new Error(`the host core answered ${core.kind}`);

    const served = serve(defineProvider(manifest, impl));
    const handle = (await served.open(metadataCtx())).handle;
    let refused: unknown;
    try {
      await served.agent?.reading?.(handle, request(), callContext());
    } catch (error) {
      refused = error;
    }
    expect(refused).toBeInstanceOf(CallRefusalError);
    expect(core.refusals).toEqual([{ rule: "request-reading-session-not-read-only", pointer: "" }]);
    expect((refused as CallRefusalError).refusals).toEqual(core.refusals);
    expect(called).toBe(0);
  });

  test("a refinement narrows the calls and the maintenance; a widening one is refused and the handle is closed under a cleanup context", async () => {
    const handle = { session: randomUUID() };
    const narrowed = await sessionOf(
      implOf(async () => ({ handle, refine: { calls: { console: { cancel: NOT } } } }), []),
      callsOf(["console.cancel"]),
    );
    expect(narrowed.calls.console.cancel).toBe(NOT);
    expect(Object.hasOwn(narrowed, "cancel")).toBe(false);

    const kill = {
      operation: "kill",
      perEntity: true,
      global: false,
      kinds: null,
      preview: false,
    };
    const withMaintenance = { maintenance: ["kill"], maintenanceSpecs: [kill] } as unknown as EngineMaintenance;
    const accepted = await openContractSession(
      implOf(
        async () => ({ handle, refine: { maintenance: [{ operation: "kill", perEntity: false, global: false }] } }),
        [],
      ),
      contextOf(),
      { ...declared(callsOf()), maintenance: withMaintenance },
      onLate,
    );
    expect(accepted.kind === "opened" && accepted.session.maintenance.maintenance).toEqual([]);

    for (const refine of [
      { calls: { console: { cancel: OFFERED } } },
      { maintenance: [{ operation: "kill", perEntity: true, global: true }] },
      { unknownKey: true },
    ]) {
      const log: Recorded[] = [];
      const start = Date.now();
      const record = await openContractSession(
        implOf(async () => ({ handle, refine }), log),
        contextOf(),
        declared(callsOf()),
        onLate,
      );
      expect(record.kind).toBe("refused");
      if (record.kind !== "refused") return;
      expect(record.called).toBe(true);
      expect(record.refusals.length).toBeGreaterThan(0);
      const close = log.find(({ name }) => name === "close");
      expect(log.filter(({ name }) => name === "close")).toHaveLength(1);
      expect(close?.args[0]).toBe(handle);
      const cleanup = close?.args[1] as CallContext;
      expect(cleanup.deadline).toBeGreaterThanOrEqual(start + CLEANUP_DEADLINE_MS);
    }

    const getter = await openContractSession(
      implOf(async () => {
        const answer = { handle };
        Object.defineProperty(answer, "refine", { get: () => ({}), enumerable: true });
        return answer;
      }, []),
      contextOf(),
      declared(callsOf()),
      onLate,
    );
    expect(getter).toMatchObject({ kind: "refused", called: true, refusals: [{ rule: "refinement-unreadable" }] });
  });

  test("an opened session keeps the explain format its open stated among its engine's, and a format its engine does not declare is refused", async () => {
    const handle = { session: randomUUID() };
    const formats = Object.freeze(["acme-json", "acme-text"]);
    const opened = async (refine: unknown, explainFormats?: readonly string[]) =>
      openContractSession(
        implOf(async () => ({ handle, ...(refine === undefined ? {} : { refine }) }), []),
        contextOf(),
        { ...declared(callsOf()), ...(explainFormats === undefined ? {} : { explainFormats }) },
        onLate,
      );

    const measured = await opened({ explain: "acme-text" }, formats);
    const withdrawn = await opened({ explain: null }, formats);
    const plain = await opened(undefined, formats);
    if (measured.kind !== "opened" || withdrawn.kind !== "opened" || plain.kind !== "opened") {
      throw new Error("an open that states a declared format, or none, was refused");
    }
    expect(measured.session.explainFormat).toBe("acme-text");
    expect(withdrawn.session.explainFormat).toBeNull();
    expect(Object.hasOwn(plain.session, "explainFormat")).toBe(false);

    for (const [refine, explainFormats] of [
      [{ explain: "acme-tree" }, formats],
      [{ explain: "acme-json" }, undefined],
    ] as const) {
      expect(await opened(refine, explainFormats)).toEqual({
        kind: "refused",
        called: true,
        refusals: [{ rule: "refinement-widens", pointer: "/explain" }],
      });
    }
  });

  test("an opened session's object model serves the kinds its open names among the open-named ones, and a kind outside them is refused", async () => {
    // A MariaDB session names package and sequence, which a MySQL session does not, so the routes that read
    // the session's model (search, counts, list, describe, source) serve them on MariaDB alone.
    const handle = { session: randomUUID() };
    const modelled: ComposedObjectModel = composeObjectModel({
      containerLevels: [{ id: "schema", label: "Folder", labelPlural: "Folders" }],
      containerPathShapes: "exact",
      containerNameSpelling: null,
      containersNameKinds: false,
      tablesAreDerivedGroupings: false,
      agentWalkScope: null,
      schemaDiffScope: null,
      objectKinds: [
        { id: "item", role: "relation", label: "Item", labelPlural: "Items", enumeratedBy: null, machineNames: null },
        {
          id: "sequence",
          role: "config",
          label: "Sequence",
          labelPlural: "Sequences",
          enumeratedBy: null,
          machineNames: null,
          servedWhereOpenNames: true,
        },
      ],
    });
    const opened = async (refine: unknown) =>
      openContractSession(
        implOf(async () => ({ handle, ...(refine === undefined ? {} : { refine }) }), []),
        contextOf(),
        { ...declared(callsOf(["objects.tree"])), objectModel: modelled },
        onLate,
      );

    const named = await opened({ objectKinds: ["sequence"] });
    const unnamed = await opened(undefined);
    if (named.kind !== "opened" || unnamed.kind !== "opened")
      throw new Error("an open naming a declared kind was refused");
    expect(named.session.objectModel?.objectKinds.map(({ id }) => id)).toEqual(["item", "sequence"]);
    expect(unnamed.session.objectModel).toBe(modelled);
    expect(unnamed.session.objectModel?.objectKinds.map(({ id }) => id)).toEqual(["item"]);

    expect(await opened({ objectKinds: ["package"] })).toEqual({
      kind: "refused",
      called: true,
      refusals: [{ rule: "refinement-widens", pointer: "/objectKinds/0" }],
    });
  });

  test("an opened session keeps the claim its open stated, and a value outside the form is the open's defect", async () => {
    const handle = { session: randomUUID() };
    const offersCancel = callsOf(["console.cancel"]);
    const claimed = await sessionOf(
      implOf(
        async () => ({
          handle,
          refine: { calls: { console: { cancel: NOT } }, runsStatements: "on-host-thread" },
        }),
        [],
      ),
      offersCancel,
    );
    const plain = await sessionOf(
      implOf(async () => ({ handle }), []),
      offersCancel,
    );

    expect(claimed.runsStatementsOnHostThread).toBe(true);
    expect(claimed.calls.console.cancel).toBe(NOT);
    expect(Object.isFrozen(claimed)).toBe(true);
    expect(Object.hasOwn(plain, "runsStatementsOnHostThread")).toBe(false);
    expect(plain.calls.console.cancel).toBe(OFFERED);

    const planted = `planted-${randomUUID()}`;
    for (const value of [true, planted]) {
      const log: Recorded[] = [];
      const start = Date.now();
      const record = await openContractSession(
        implOf(async () => ({ handle, refine: { runsStatements: value } }), log),
        contextOf(),
        declared(offersCancel),
        onLate,
      );
      expect(record).toEqual({
        kind: "refused",
        called: true,
        refusals: [{ rule: "refinement-unreadable", pointer: "/runsStatements" }],
      });
      expect(JSON.stringify(record)).not.toContain(planted);
      const closes = log.filter(({ name }) => name === "close");
      expect(closes).toHaveLength(1);
      const [close] = closes;
      if (close === undefined) throw new Error("the refused open's handle was not closed");
      expect(close.args[0]).toBe(handle);
      expect((close.args[1] as CallContext).deadline).toBeGreaterThanOrEqual(start + CLEANUP_DEADLINE_MS);
    }
  });

  test("an opened session keeps the DDL guarantee its open withdrew, and a value outside the form is the open's defect", async () => {
    const refined = (transactionalDdl: unknown) =>
      openContractSession(
        implOf(async () => ({ handle: {}, refine: { transactionalDdl } }), []),
        contextOf(),
        declared(callsOf(["console.transaction"])),
        onLate,
      );
    const withdrawn = await refined("not-guaranteed");
    if (withdrawn.kind !== "opened") throw new Error("the session did not open");
    expect(withdrawn.session.transactionalDdlNotGuaranteed).toBe(true);

    const plain = await sessionOf(
      implOf(async () => ({ handle: {} }), []),
      callsOf(["console.transaction"]),
    );
    expect(Object.hasOwn(plain, "transactionalDdlNotGuaranteed")).toBe(false);

    expect(await refined("guaranteed")).toEqual({
      kind: "refused",
      called: true,
      refusals: [{ rule: "refinement-unreadable", pointer: "/transactionalDdl" }],
    });
  });

  test("the host core's execute, cancel, endScope, tree, source, panel, pool statistics and health run on the session unchanged", async () => {
    const core = createHostCore();
    const log: Recorded[] = [];
    let started!: () => void;
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    const all = [
      "console.cancel",
      "console.endScope",
      "objects.tree",
      "objects.source",
      "monitoring.panel",
      "monitoring.poolStats",
    ];
    // The one kind states its source here, so the host core admits a source call for it.
    const sourced: ComposedObjectModel = {
      ...MODEL,
      objectKinds: [
        {
          ...MODEL.objectKinds[0],
          hasSource: true,
          sourceLanguage: "sql",
        } as ComposedObjectModel["objectKinds"][number],
      ],
    };
    const opened = await openContractSession(
      implOf(async () => ({ handle: 1 }), log),
      contextOf(),
      { ...declared(callsOf(all)), objectModel: sourced },
      onLate,
    );
    if (opened.kind !== "opened") throw new Error(`the open answered ${opened.kind}`);
    const { session } = opened;
    const ports = { late: onLate, cancelFailed: onLate };
    const limits = () => ({ maxRows: 2, maxBytes: PAGE_MAX_BYTES, batchMaxBytes: BATCH_MAX_BYTES });

    const page = await core.executeCall(
      session,
      { statement: "list", page: { limit: 2, offset: 0 } },
      callContext(),
      limits,
      ports,
    );
    expect(page.kind).toBe("page");
    if (page.kind !== "page") return;
    expect(page.page.rows).toEqual([
      ["a", 1],
      ["b", 2],
    ]);
    page.release();

    expect(await core.endScopeCall(session, { scope: "s1" }, callContext(), ports)).toEqual({
      kind: "answered",
      openTransaction: "none",
    });
    expect((await core.treeCall(session, { action: "containers" } as never, callContext(), ports)).kind).toBe(
      "answered",
    );
    const path = [randomUUID(), randomUUID()];
    const source = await core.sourceCall(session, { path, kind: "item" }, callContext(), ports);
    expect(source.kind === "answered" && source.answer.path).toEqual(path);
    expect(log.filter(({ name }) => name === "source").map(({ args }) => args[0])).toEqual([1]);
    const panel = await core.panelCall(session, { panel: "overview" }, callContext(), ports);
    expect(panel.kind === "answered" && panel.answer).toBe(OVERVIEW);
    expect((await core.poolStatsCall(session, callContext(), ports)).kind).toBe("answered");
    const health = await core.healthCall(session, callContext(), ports);
    expect(health.kind === "answered" && health.answer).toBe(HEALTH);

    // A stopped execute sends the run's cancel on the session.
    const waiting = await sessionOf(
      implOf(
        async () => ({ handle: 2 }),
        log,
        () => {
          started();
          return new Promise<never>(() => undefined);
        },
      ),
      callsOf(all),
    );
    const caller = new AbortController();
    const stopped = core.executeCall(
      waiting,
      { statement: "slow", runId: "run-1", page: { limit: 2, offset: 0 } },
      callContext(caller.signal),
      limits,
      ports,
    );
    await running;
    caller.abort(new Error(randomUUID()));
    expect((await stopped).kind).toBe("stopped");
    expect(log.filter(({ name }) => name === "cancel").map(({ args }) => args.slice(0, 2))).toEqual([
      [2, { runId: "run-1" }],
    ]);
  });

  test("an open answer with no handle throws by name, and one that arrives after the stop is closed once and never answered", async () => {
    for (const answer of [
      {},
      null,
      new (class Answer {})(),
      {
        get handle() {
          return 1;
        },
      },
    ]) {
      const error = await openContractSession(
        implOf(async () => answer, []),
        contextOf(),
        declared(callsOf()),
        onLate,
      ).then(
        () => null,
        (thrown: unknown) => thrown,
      );
      expect(error).toBeInstanceOf(TypeError);
      expect((error as Error).message).toBe(
        "The provider package's open answered no session handle, a defect of the package.",
      );
    }

    const log: Recorded[] = [];
    const versioned = await openContractSession(
      implOf(async () => ({ handle: 3, serverVersion: 7 }), log),
      contextOf(),
      declared(callsOf()),
      onLate,
    ).then(
      () => null,
      (thrown: unknown) => thrown,
    );
    expect((versioned as Error).message).toBe(
      "The provider package's open answered a serverVersion that is not text, a defect of the package.",
    );
    expect(log.map(({ name }) => name)).toEqual(["open", "close"]);

    let answerLate!: (value: unknown) => void;
    const lateLog: Recorded[] = [];
    const controller = new AbortController();
    const opening = openContractSession(
      implOf(
        () =>
          new Promise((resolve) => {
            answerLate = resolve;
          }),
        lateLog,
      ),
      contextOf(controller.signal),
      declared(callsOf()),
      onLate,
    );
    const reason = new Error(randomUUID());
    controller.abort(reason);
    const record = await opening;
    expect(record.kind).toBe("stopped");
    if (record.kind !== "stopped") return;
    expect(record.reason).toBe(reason);
    const handle = { session: randomUUID() };
    answerLate({ handle });
    await record.settled;
    expect(lateLog.filter(({ name }) => name === "close").map(({ args }) => args[0])).toEqual([handle]);

    let failLate!: (error: unknown) => void;
    const failing = new AbortController();
    const failed = openContractSession(
      implOf(
        () =>
          new Promise((_, reject) => {
            failLate = reject;
          }),
        [],
      ),
      contextOf(failing.signal),
      declared(callsOf()),
      onLate,
    );
    failing.abort(new Error(randomUUID()));
    const stopped = await failed;
    const failure = new Error(randomUUID());
    failLate(failure);
    if (stopped.kind === "stopped") await stopped.settled;
    expect(late).toContain(failure);
  });

  test("a close of a handle Studio does not admit that fails or is cut reaches the late port, and the open still answers", async () => {
    const failure = new Error(randomUUID());
    const widening = async () => ({ handle: 5, refine: { calls: { console: { cancel: OFFERED } } } });
    const failed = await openContractSession(
      implOf(widening, [], undefined, () => Promise.reject(failure)),
      contextOf(),
      declared(callsOf()),
      onLate,
    );
    expect(failed.kind).toBe("refused");
    expect(late).toContain(failure);

    jest.useFakeTimers();
    try {
      let closing!: () => void;
      const called = new Promise<void>((resolve) => {
        closing = resolve;
      });
      const cut: unknown[] = [];
      const opening = openContractSession(
        implOf(widening, [], undefined, () => {
          closing();
          return new Promise<void>(() => undefined);
        }),
        contextOf(),
        declared(callsOf()),
        (error) => cut.push(error),
      );
      await called;
      jest.advanceTimersByTime(CLEANUP_DEADLINE_MS);
      expect((await opening).kind).toBe("refused");
      expect((cut as Error[]).map(({ message }) => message)).toEqual([
        `The provider package's close of a session Studio did not admit did not answer within ${CLEANUP_DEADLINE_MS} ms.`,
      ]);
    } finally {
      jest.useRealTimers();
    }
  });

  test("a cleanup close of a handle Studio does not admit, and a teardown, are handed the socket egress service of the session's open", async () => {
    const socketEgress: SocketEgress = { lookup: () => () => undefined };
    const log: Recorded[] = [];
    const refused = await openContractSession(
      implOf(async () => ({ handle: 5, refine: { calls: { console: { cancel: OFFERED } } } }), log),
      { ...contextOf(), socketEgress },
      declared(callsOf()),
      onLate,
    );
    expect(refused.kind).toBe("refused");
    const cleanup = log.find(({ name }) => name === "close")?.args[1] as CallContext;
    expect(cleanup.socketEgress).toBe(socketEgress);

    const handed: CallContext[] = [];
    const outcome = await teardownContractSession(
      {
        close: (ctx) => {
          handed.push(ctx);
          return Promise.resolve();
        },
      },
      NO_ENV,
      socketEgress,
      undefined,
    );
    expect(outcome).toEqual({ rollback: "none", close: "done" });
    expect(handed.map((ctx) => [ctx.env, ctx.socketEgress])).toEqual([[NO_ENV, socketEgress]]);
    expect(handed[0]?.socketEgress).toBe(socketEgress);
  });

  test("a cleanup close of a handle Studio does not admit carries the Studio version of the session's open, and a teardown the one it is handed, and neither carries one where none is given", async () => {
    const studioVersion = randomUUID();
    const cleanupOf = async (ctx: OpenContext): Promise<CallContext> => {
      const log: Recorded[] = [];
      const refused = await openContractSession(
        implOf(async () => ({ handle: 5, refine: { calls: { console: { cancel: OFFERED } } } }), log),
        ctx,
        declared(callsOf()),
        onLate,
      );
      expect(refused.kind).toBe("refused");
      return log.find(({ name }) => name === "close")?.args[1] as CallContext;
    };
    const teardownOf = async (version: string | undefined): Promise<CallContext> => {
      const handed: CallContext[] = [];
      await teardownContractSession(
        {
          close: (ctx) => {
            handed.push(ctx);
            return Promise.resolve();
          },
        },
        NO_ENV,
        undefined,
        version,
      );
      return handed[0] as CallContext;
    };

    expect((await cleanupOf({ ...contextOf(), studioVersion })).studioVersion).toBe(studioVersion);
    expect(Object.hasOwn(await cleanupOf(contextOf()), "studioVersion")).toBe(false);
    expect((await teardownOf(studioVersion)).studioVersion).toBe(studioVersion);
    expect(Object.hasOwn(await teardownOf(undefined), "studioVersion")).toBe(false);
  });

  test("an open refused at its start calls nothing", async () => {
    const log: Recorded[] = [];
    const passed = { ...contextOf(), deadline: Date.now() - 1 };
    const record = await openContractSession(
      implOf(async () => ({ handle: 1 }), log),
      passed,
      declared(callsOf()),
      onLate,
    );
    expect(record).toMatchObject({ kind: "refused", called: false, refusals: [{ rule: "call-deadline-passed" }] });

    const reason = new Error(randomUUID());
    const aborted = new AbortController();
    aborted.abort(reason);
    const left = await openContractSession(
      implOf(async () => ({ handle: 1 }), log),
      contextOf(aborted.signal),
      declared(callsOf()),
      onLate,
    );
    expect(left).toMatchObject({ kind: "refused", called: false, cause: reason });
    expect(log).toEqual([]);
  });
});
