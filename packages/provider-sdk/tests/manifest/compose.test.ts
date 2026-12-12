/**
 * An engine's declared object model composed once (`composeObjectModel` in packages/provider-sdk/src/manifest/compose.ts,
 * exported from `@libredb/provider-sdk/manifest`): each fact the declaration may leave out, its row actions, whether a
 * bare table name needs a container, each kind's group and the containers its agent walk reads besides the default, is
 * read at its none where the model leaves it out and as stated where it states it (#3247). An engine's maintenance is
 * composed there too (`composeMaintenance`): its two lists, and each spec's placements, title and description, at their
 * none where the facets leave them out (#3252). A package's calls are composed there too (`composeCalls`): the request
 * fields its console execute honours, none where execute leaves them out (#3252). An engine's statement language data
 * is composed there too (`composeStatementLanguageData`): none where the engine leaves it out (#3253). An engine's
 * grant is composed there too (`composeEngineGrant`): every member in the grant register's order, before the register
 * reads the row (#3253).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { checkExecuteRequest, sessionCalls } from "@libredb/provider-sdk/calls";
import {
  type AbsentReadingMember,
  absentReading,
  type AgentRequestRefusedNames,
  type Calls,
  composeCalls,
  composeEngineGrant,
  composeMaintenance,
  composeObjectModel,
  composeStatementLanguageData,
  type Facets,
  type GrantClaims,
  type ObjectModel,
  type StatementLanguageData,
  seedAgentCredentialForm,
} from "@libredb/provider-sdk/manifest";

/** A kind `id`, a relation with columns, then `rest`; it leaves out every member it has none of. */
function kind(id: string, rest: Partial<ObjectModel["objectKinds"][number]> = {}): ObjectModel["objectKinds"][number] {
  return {
    id,
    role: "relation",
    label: "Item",
    labelPlural: "Items",
    hasColumns: true,
    enumeratedBy: null,
    machineNames: null,
    ...rest,
  };
}

/** A model of one schema level and the kind `item` that states none of the facts it may leave out, then `rest`. */
function model(rest: Partial<ObjectModel> = {}): ObjectModel {
  return {
    containerLevels: [{ id: "schema", label: "Schema", labelPlural: "Schemas" }],
    containerPathShapes: "exact",
    containerNameSpelling: null,
    objectKinds: [kind("item")],
    containersNameKinds: false,
    tablesAreDerivedGroupings: false,
    agentWalkScope: { mode: "session-default" },
    schemaDiffScope: null,
    ...rest,
  };
}

describe("the composed object model", () => {
  test("a kind that states only its id and role composes every other member at its default, and has a source exactly where it states a source language", () => {
    // The kind states only the members a declaration must; the model leaves its masked kinds out, and its walk scope
    // the extra containers and the fallback where no default is marked.
    const bare: ObjectModel["objectKinds"][number] = {
      id: "item",
      role: "relation",
      label: "Item",
      labelPlural: "Items",
      enumeratedBy: null,
      machineNames: null,
    };
    const sourced: typeof bare = { ...bare, id: "routine", role: "routine", sourceLanguage: "sql" };
    const composed = composeObjectModel(model({ objectKinds: [bare, sourced] }));

    expect(composed.objectKinds[0]).toEqual({
      ...bare,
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
    expect(composed.objectKinds[1]).toMatchObject({ hasSource: true, sourceLanguage: "sql" });
    expect(composed.maskedNameKinds).toEqual([]);
    expect(composed.agentWalkScope).toEqual({ mode: "session-default", alsoWalk: [], whenNoDefault: null });
    expect(composed.objectKinds.every((kind) => Object.isFrozen(kind))).toBe(true);
  });

  test("a model that states no row actions, kind group, container need or extra walk composes each at its none", () => {
    const composed = composeObjectModel(model());

    expect(composed.rowActions).toEqual([]);
    expect(composed.tablesNeedContainer).toBe(false);
    expect(composed.objectKinds.map(({ id, group }) => [id, group])).toEqual([["item", null]]);
    expect(composed.agentWalkScope).toEqual({ mode: "session-default", alsoWalk: [], whenNoDefault: null });
    expect(Object.isFrozen(composed)).toBe(true);
  });

  test("a model that states each of them composes it as stated, and a model with no walk scope composes none", () => {
    const action = { id: "inspect", label: "Inspect", kinds: ["item"], activates: false };
    const group = { id: "stored", label: "Stored" };
    const composed = composeObjectModel(
      model({
        rowActions: [action],
        tablesNeedContainer: true,
        objectKinds: [kind("item", { group })],
        agentWalkScope: { mode: "session-default", alsoWalk: [["main"]] },
      }),
    );

    expect(composed.rowActions).toEqual([action]);
    expect(composed.tablesNeedContainer).toBe(true);
    expect(composed.objectKinds.map(({ group: stated }) => stated)).toEqual([group]);
    expect(composed.agentWalkScope?.alsoWalk).toEqual([["main"]]);
    expect(composeObjectModel(model({ agentWalkScope: null })).agentWalkScope).toBeNull();
  });

  test("a kind served only where a session's open names it is held apart from the kinds every session serves, in declaration order", () => {
    // HATA-021: MariaDB's packages and sequences, which a MySQL server does not have, are stated by the manifest and
    // served only by a session whose open names them, so the declared model draws no folder that can never fill.
    const composed = composeObjectModel(
      model({
        objectKinds: [
          kind("item"),
          kind("package", { role: "group", servedWhereOpenNames: true }),
          kind("view"),
          kind("sequence", { role: "config", servedWhereOpenNames: true }),
        ],
      }),
    );

    expect(composed.objectKinds.map(({ id }) => id)).toEqual(["item", "view"]);
    expect(composed.openNamedKinds.map(({ id }) => id)).toEqual(["package", "sequence"]);
    expect(composed.openNamedKinds[0]).toMatchObject({ role: "group", hasColumns: true, childKinds: [] });
    expect(
      [...composed.objectKinds, ...composed.openNamedKinds].some((stated) => "servedWhereOpenNames" in stated),
    ).toBe(false);
    expect(Object.isFrozen(composed.openNamedKinds)).toBe(true);
    expect(composeObjectModel(model()).openNamedKinds).toEqual([]);
  });
});

describe("the composed maintenance", () => {
  /** Facets offering no monitoring panel, then `rest`. */
  const facets = (rest: Partial<Facets> = {}): Facets => ({
    monitoring: {
      overview: "not-offered",
      performance: "not-offered",
      slowQueries: "not-offered",
      activeSessions: "not-offered",
      tables: "not-offered",
      indexes: "not-offered",
      storage: "not-offered",
    },
    ...rest,
  });

  test("facets that leave the maintenance lists out compose two empty lists, and a spec that leaves its placements and description out composes neither placement and no description", () => {
    expect(composeMaintenance(facets())).toEqual({ maintenance: [], maintenanceSpecs: [] });

    const kill = { operation: "kill", label: "Kill", confirmation: null, preview: false, kinds: null } as const;
    const composed = composeMaintenance(facets({ maintenance: ["kill"], maintenanceSpecs: [kill] }));

    expect(composed).toEqual({
      maintenance: ["kill"],
      maintenanceSpecs: [{ ...kill, perEntity: false, global: false, title: null, description: null }],
    });
    expect(Object.isFrozen(composed)).toBe(true);
    expect(Object.isFrozen(composed.maintenance)).toBe(true);
    expect(Object.isFrozen(composed.maintenanceSpecs)).toBe(true);
    expect(Object.isFrozen(composed.maintenanceSpecs[0])).toBe(true);
  });

  test("a spec that states its placements, title and description composes each as stated", () => {
    const compact = {
      operation: "compact",
      label: "Compact",
      perEntity: true,
      global: true,
      title: "Compact Revisions",
      description: "Discards every revision older than the current one.",
      confirmation: null,
      preview: false,
      kinds: ["table"],
    } as const;

    expect(composeMaintenance(facets({ maintenance: ["compact"], maintenanceSpecs: [compact] }))).toEqual({
      maintenance: ["compact"],
      maintenanceSpecs: [compact],
    });
  });
});

describe("the composed calls", () => {
  /** Calls offering every console facet but transaction and no other facet, whose execute states `execute`. */
  const calls = (execute: Calls["console"]["execute"]): Calls => ({
    console: { execute, cancel: "offered", endScope: "offered", transaction: "not-offered" },
    objects: { tree: "not-offered", source: "not-offered" },
    maintenance: { run: "not-offered", preview: "not-offered" },
    monitoring: { panel: "not-offered", poolStats: "not-offered" },
  });

  test("an execute that leaves its honours out composes honouring no request field, and a session of it is refused a later page, a read-only execute and a plan", () => {
    const composed = composeCalls(calls({}));

    expect(composed).toEqual({ ...calls({}), console: { ...calls({}).console, execute: { honours: [] } } });
    expect(Object.isFrozen(composed.console.execute)).toBe(true);
    const session = sessionCalls(composed, undefined);
    const request = {
      statement: "SELECT 1",
      page: { limit: 500, offset: 500 },
      readOnly: { budget: { maxRows: 200, maxBytes: 262144 } },
      plan: true,
    } as const;
    expect(checkExecuteRequest(session, request).map(({ pointer }) => pointer)).toEqual([
      "/page/offset",
      "/readOnly",
      "/plan",
    ]);
  });

  test("an execute that states its honours and sessions composes both as stated, in the schema's order", () => {
    const composed = composeCalls(calls({ honours: ["offset", "readOnly"], sessions: ["editor", "readOnly"] }));

    expect(composed.console.execute).toEqual({ honours: ["offset", "readOnly"], sessions: ["editor", "readOnly"] });
    expect(Object.keys(composed.console)).toEqual(["execute", "cancel", "endScope", "transaction"]);
    expect(composeCalls(calls({ sessions: ["editor"] })).console.execute).toEqual({
      honours: [],
      sessions: ["editor"],
    });
  });
});

describe("the composed statement language data", () => {
  /** Statement language data naming `acmeql`, whose reader names no operation and decides alone, read by no agent. */
  const DATA: StatementLanguageData = {
    name: "acmeql",
    confirmation: {
      operations: [],
      reader: "names-no-operation",
      decidesAlone: true,
      maxTextBytes: null,
    },
    agent: null,
  };
  const refusal = (code: string) => ({ code, sentence: `Refused as ${code}.` });
  const integer = (rest: object = {}) => ({
    kind: "integer" as const,
    minimum: 1,
    maximum: 9,
    refusal: refusal("limit"),
    ...rest,
  });
  const name = {
    kind: "name" as const,
    characters: [{ from: "a", to: "z" }],
    minLength: 1,
    maxLength: 8,
    refused: [],
    refusal: refusal("name"),
  };
  /** The four texts of an agent-mode posture, which states no plan posture. */
  const POSTURE = {
    qualifier: "metadata only",
    title: "Agent mode",
    body: "Each read is bounded.",
    handover: "Never run.",
  };
  /**
   * Statement language data whose agent part leaves out its MCP tool, whose one reading leaves out its refusals, and
   * whose request form gives its common integer rule no default, and one read's integer rule the default 3.
   */
  const agentData = (): StatementLanguageData => ({
    name: "acmeread",
    confirmation: { operations: [], reader: "names-no-operation", maxTextBytes: null },
    agent: {
      request: {
        kind: "json-object",
        maxCharacters: 256,
        refusals: {
          tooLong: refusal("too-long"),
          empty: refusal("empty"),
          notAnObject: refusal("not-an-object"),
          repeatedKey: refusal("repeated-key"),
          unknownKey: refusal("unknown-key"),
        },
        keys: ["read", "limit", "after", "topic"],
        selector: { key: "read", refusal: refusal("not-a-read") },
        common: [{ key: "limit", absent: null, rule: integer() }],
        reads: [
          {
            value: "topics",
            refuses: [],
            checks: [
              { key: "after", absent: null, rule: integer({ default: 3 }) },
              { key: "topic", absent: null, rule: name },
            ],
          },
        ],
      },
      text: { posture: POSTURE } as never,
      readings: [{ id: "sample" } as never],
    },
  });

  test("statement language data left out composes none, and data stated composes to itself", () => {
    expect(composeStatementLanguageData(undefined)).toBeNull();
    const stated = {
      ...DATA,
      confirmation: { ...DATA.confirmation, decidesAlone: true, safetyAnalysis: true },
      agent: null,
    } as const;
    expect(composeStatementLanguageData(stated)).toEqual(stated);
  });

  test("statement language data that leaves out decidesAlone, safetyAnalysis, the MCP tool, a reading's refusals and an integer rule's default composes them as false, false, none, no refusal and no default, and writes no default into a rule of another kind", () => {
    const composed = composeStatementLanguageData(agentData());
    if (composed?.agent === null || composed?.agent === undefined) throw new Error("the data composes an agent part");
    const { request } = composed.agent;
    if (request.kind !== "json-object") throw new Error("the data composes an object form");

    expect(composed.confirmation).toEqual({
      operations: [],
      reader: "names-no-operation",
      decidesAlone: false,
      safetyAnalysis: false,
      maxTextBytes: null,
    });
    expect(composeStatementLanguageData(DATA)?.confirmation.decidesAlone).toBe(true);
    expect(composed.agent.mcp).toBeNull();
    expect(composed.agent.readings?.map((reading) => reading.refusals)).toEqual([[]]);
    expect(request.common[0]?.rule).toEqual({ ...integer(), default: null });
    expect(request.reads[0]?.checks.map((check) => check.rule)).toEqual([{ ...integer(), default: 3 }, name]);
    expect(Object.hasOwn(request.reads[0]?.checks[1]?.rule ?? {}, "default")).toBe(false);
  });

  test("an MCP tool that leaves out answersWarnings, withholdsDatabase and its least timeout, a posture that leaves out its plan and a refused group that leaves out contains compose them as false, false, none, none and no fragment", () => {
    const mcp = { tool: "run_acme_read", holdsNoTables: true, text: {} as never };
    const group = { names: ["internal"], prefixes: ["_"], refusal: refusal("internal") };
    /** `agentData` with its MCP tool `tool`, its posture `posture`, and a name rule refusing `refused` under both lists. */
    const stating = (tool: object, posture: object, refused: AgentRequestRefusedNames): StatementLanguageData => {
      const data = agentData();
      const agent = data.agent as NonNullable<StatementLanguageData["agent"]>;
      const request = agent.request as Extract<typeof agent.request, { kind: "json-object" }>;
      const [read] = request.reads;
      if (read === undefined) throw new Error("the data's form names one read");
      const rule = { ...name, refused: [refused] };
      return {
        ...data,
        agent: {
          ...agent,
          mcp: tool as never,
          text: { posture } as never,
          request: {
            ...request,
            common: [{ key: "limit", absent: null, rule }],
            reads: [{ ...read, checks: [...read.checks, { key: "topic", absent: null, rule }] }],
          },
        },
      };
    };
    const leftOut = stating(mcp, POSTURE, group);
    const composed = composeStatementLanguageData(leftOut);
    if (composed.agent === null || composed.agent.request.kind !== "json-object") throw new Error("an object form");
    const refusedGroups = [composed.agent.request.common, ...composed.agent.request.reads.map(({ checks }) => checks)]
      .flat()
      .flatMap(({ rule }) => (rule.kind === "name" ? rule.refused : []));

    expect(composed.agent.mcp).toEqual({
      ...mcp,
      leastTimeout: null,
      answersWarnings: false,
      withholdsDatabase: false,
    });
    expect(composed.agent.text.posture).toEqual({ ...POSTURE, plan: null });
    expect(refusedGroups).toEqual([
      { ...group, contains: [] },
      { ...group, contains: [] },
    ]);

    const plan = { qualifier: "plan only", title: "Plan mode", body: "Nothing runs." };
    const leastTimeout = { ms: 2000, why: "The broker answers no sooner." };
    const stated = stating(
      { ...mcp, leastTimeout, answersWarnings: true, withholdsDatabase: true },
      { ...POSTURE, plan },
      { ...group, contains: ["zz"] },
    );
    const statedComposed = composeStatementLanguageData(stated);
    if (statedComposed.agent === null || statedComposed.agent.request.kind !== "json-object") {
      throw new Error("an object form");
    }

    expect(statedComposed.agent.mcp).toEqual({ ...mcp, leastTimeout, answersWarnings: true, withholdsDatabase: true });
    expect(statedComposed.agent.text.posture.plan).toEqual(plan);
    expect(statedComposed.agent.request.common[0]?.rule).toEqual({
      ...name,
      refused: [{ ...group, contains: ["zz"] }],
    });
  });
});

describe("the composed grant", () => {
  /** The members of the manifest schema's `grantClaims`, in its order, which is the grant register's row order. */
  const REGISTER_ORDER = Object.keys(
    JSON.parse(readFileSync(path.join(import.meta.dir, "../../src/manifest/manifest.schema.json"), "utf8")).$defs
      .grantClaims.properties,
  );
  /** A grant that states every member at a value that grants something, written in reverse of the register's order. */
  const GRANTS: GrantClaims = {
    metadataEndpoint: true,
    connectionFieldClasses: [{ field: "region", class: "public" }],
    languageSha256: "b".repeat(64),
    grammarSha256: "a".repeat(64),
    decidesAlone: true,
    confirmExemptForms: [["DELETE", "FROM"]],
    readsSqlText: false,
    redaction: { kind: "sql", nameQuote: '"' },
    ownWords: "scrubbed",
    agentExecution: true,
    servesOneSession: "The tree reads the editor's session.",
    catalogReadCommandShaped: true,
    agentReadings: ["sessions", "health"],
    statementLanguage: "acmeql",
    agentCredential: { form: "pair", supersededBy: ["token"] },
    sshTunnel: null,
    serverLevelWithoutDatabase: true,
    hostPathFields: ["file"],
    opensLocalFile: true,
    agentCredentialRequired: true,
    metadataReadChangesState: true,
    statementRead: true,
    exposable: true,
    maskingExemptColumns: { column: "id", reason: "An id names no person." },
    agentCredentialForm: "token",
    readRootsRequired: true,
    singleWriterFile: true,
    deniedFileAccessRefusal: "File access is denied.",
    readsFileAccessPosture: true,
    writeReach: "guarded",
  };

  test("a grant that states every member composes to itself, each member in the register's order, and keeps its review notes or states none", () => {
    expect(REGISTER_ORDER).toHaveLength(30);
    const reasons = { exposable: "Reviewed for MCP." };
    const composed = composeEngineGrant({ grants: GRANTS, reasons });
    expect(composed as unknown).toEqual({ grants: GRANTS, reasons });
    expect(Object.keys(composed.grants)).toEqual(REGISTER_ORDER);
    expect(Object.keys(composed)).toEqual(["grants", "reasons"]);
    const noNotes = composeEngineGrant({ grants: GRANTS });
    expect(noNotes as unknown).toEqual({ grants: GRANTS });
    expect(Object.keys(noNotes)).toEqual(["grants"]);
  });

  test("a grant that leaves a member out composes it at its absent reading, and one that states it composes it as stated", () => {
    // The sixteen members a grant may leave out where it grants nothing for them (#3253).
    const leftOut = [
      "singleWriterFile",
      "maskingExemptColumns",
      "exposable",
      "statementRead",
      "hostPathFields",
      "agentCredential",
      "statementLanguage",
      "agentReadings",
      "catalogReadCommandShaped",
      "servesOneSession",
      "agentExecution",
      "confirmExemptForms",
      "decidesAlone",
      "languageSha256",
      "connectionFieldClasses",
      "metadataEndpoint",
    ] as const;
    const reading = (member: (typeof leftOut)[number]) =>
      absentReading(`engines[].grants.grants.${member}` as AbsentReadingMember);
    const kept = Object.fromEntries(
      Object.entries(GRANTS).filter(([member]) => !(leftOut as readonly string[]).includes(member)),
    ) as GrantClaims;
    const bare = composeEngineGrant({ grants: kept });

    expect(Object.keys(bare.grants)).toEqual(REGISTER_ORDER);
    // Each left-out member is written, never undefined: the grant register reads every member of a row.
    expect(leftOut.filter((member) => bare.grants[member] === undefined)).toEqual([]);
    expect(leftOut.map((member): unknown[] => [member, bare.grants[member]])).toEqual(
      leftOut.map((member) => [member, reading(member)]),
    );
    for (const member of REGISTER_ORDER.filter((name) => !(leftOut as readonly string[]).includes(name))) {
      expect([member, bare.grants[member as keyof GrantClaims] as unknown]).toEqual([
        member,
        GRANTS[member as keyof GrantClaims],
      ]);
    }
    for (const member of leftOut) {
      const stating = composeEngineGrant({ grants: { ...kept, [member]: GRANTS[member] } }).grants;
      expect([member, stating[member] as unknown]).toEqual([member, GRANTS[member]]);
      expect(Object.keys(stating)).toEqual(REGISTER_ORDER);
      expect(leftOut.filter((other) => other !== member && stating[other] !== reading(other))).toEqual([]);
    }
  });
});

describe("the seed agent credential form", () => {
  test("each agent credential form claim names its seed form, and none names no form", () => {
    const claims = JSON.parse(
      readFileSync(path.join(import.meta.dir, "../../src/manifest/manifest.schema.json"), "utf8"),
    ).$defs.agentCredentialFormClaim.enum;

    expect(
      claims.map((claim: Parameters<typeof seedAgentCredentialForm>[0]) => [claim, seedAgentCredentialForm(claim)]),
    ).toEqual([
      ["pair", "pair"],
      ["token", "secret"],
      ["service-account-key", "secret"],
      ["dedicated-user", "dedicated-pair"],
      ["none", null],
    ]);
  });
});
