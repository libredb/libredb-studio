/**
 * Studio's grant of each policy, MCP, connection and agent mode claim (docs/providers/CONTRACT.md, clauses M-54, M-82
 * and M-83): the more restrictive of an engine's request and Studio's review of the claim for the engine, which
 * src/lib/db/claim-grants.ts states, the claim's restrictive value where no review row exists, by one rule per claim
 * shape. `grantEngineClaims`, the one per-engine call of the grant reader, is read here with hand-made requests and
 * register rows, each a shipped engine's legacy row with members changed, or no row for an id no shipped engine uses,
 * and the bundled grant tables are read against the register's legacy rows for every shipped engine.
 * `legacyGrantRows`, which reads the grant register's legacy rows the legacy engines are granted from, is read against
 * a register of two rows of the committed one, and `legacyAgentCredentials`, which narrows a row's agent credential to
 * the text fields a connection form draws, against committed rows and rows changed by hand.
 */
import { describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  LEGACY_KEY,
  parseGrantRegister,
  type RegisterGrants,
  type RegisterRow,
  readGrantRegister,
} from "@libredb/grant-register";
import type { StatementRedaction } from "@libredb/provider-sdk/manifest";
import type { McpClaims, PolicyClaims } from "@libredb/provider-sdk/manifest";
import { engineServerDialect } from "@/lib/agent/languages/engines/server";
import {
  AGENT_READING_NAMES,
  type ConnectionFieldRequest,
  type EngineGrants,
  grantEngineClaims,
  type LanguageDataRequest,
  HOST_PATH_FIELD_NAME_FORM,
  legacyAgentCredentials,
  legacyEngineGrants,
  legacyGrantRows,
  type SqlTextRequest,
  STATEMENT_LANGUAGE_NAME_FORM,
  STUDIO_GRANT_REGISTER,
  type StatementLanguageRequest,
  UNGRANTED_DENIED_FILE_ACCESS_SENTENCE,
  UNGRANTED_HOST_PATH_SENTENCE,
  type StateDirectoryClaim,
  UNGRANTED_SINGLE_WRITER_FILE_SENTENCE,
  UNGRANTED_SSH_TUNNEL_SENTENCE,
  UNGRANTED_STATE_DIRECTORY_SENTENCE,
} from "@/lib/db/claim-grants";
import * as claimGrants from "@/lib/db/claim-grants";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { BODY_CONNECTION_FIELDS } from "@/lib/db/connection-fields";
import { BUNDLED_CLAIM_REQUESTS } from "@/lib/db/engine-catalog/claims.generated";
import { BUNDLED_DECLARED_FIELDS } from "@/lib/db/engine-catalog/connection.generated";
import { BUNDLED_SQL_TEXT } from "@/lib/db/engine-catalog/sql-text.generated";
import { CURATED_OPERATION_KINDS, type CuratedOperationKind } from "@/lib/db/operations/descriptors";
import { forgetServerCatalog, installServerCatalog, serverEngine } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { typeIdRow } from "@/lib/db/type-id";
import { LEGACY_ENGINE_IDS } from "@/lib/provider-host/legacy-adapter/identity";
import { LEGACY_ENGINES } from "@/lib/provider-host/legacy-adapter/records";
import type { AgentClaims, ClaimRequestEntry, ConnectionClaims, FacetClaims } from "@/lib/db/engine-catalog/projection";
import type { DatabaseType } from "@/lib/types";
import { CLAIM_GRANTS, CORE_GRANT_RECORDS } from "../../helpers/core-grant-records";
import {
  legacyAgentCredentialTable,
  legacyRegisterTable,
  legacyStatementLanguageTable,
} from "../../helpers/legacy-register";
import {
  admittedFor,
  admittedManifest,
  packageRow,
  PLANTED_HOST_PATH_FIELDS,
  withLoosestClaims,
} from "../../helpers/package-catalog";
import { type Input, moduleOf, valueInputs } from "../../helpers/value-inputs";
import { legacyEngineIds, shippedEngines } from "../../helpers/shipped-engines";
import { censusOf } from "../../helpers/engine-census";
import { PLANTED_MASKING_EXEMPTION } from "../../helpers/package-engine-capabilities";
import {
  claim,
  ENGINE_TABLE_INVENTORY,
  type InventoryEntry,
  REVIEW_RECORD_PHRASE,
} from "./engine-declarations/inventory";

/** An id no shipped engine uses, for a request no register row covers. */
const UNRECORDED = "acmefoo";

/** Every shipped engine's legacy row of the committed register, read once for the file. */
const LEGACY_ROWS = legacyGrantRows(readGrantRegister(SHIPPED_DATABASE_TYPES), SHIPPED_DATABASE_TYPES);

/** The legacy row of shipped engine `engine`, from `LEGACY_ROWS`. */
function legacyRow(engine: string): RegisterRow {
  if (!Object.hasOwn(LEGACY_ROWS, engine)) throw new Error(`${engine} has no legacy row`);
  return LEGACY_ROWS[engine];
}

/** postgres's requests, the base every hand-made request changes one claim of. */
const BASE: ClaimRequestEntry = BUNDLED_CLAIM_REQUESTS.postgres;

/** One engine's requests: postgres's with `policy`, `mcp`, `connection`, `facets` and `agent` members changed. */
function request(
  policy: Partial<PolicyClaims> = {},
  mcp: Partial<McpClaims> = {},
  connection: Partial<ConnectionClaims> = {},
  facets: Partial<FacetClaims> = {},
  agent: Partial<AgentClaims> = {},
): ClaimRequestEntry {
  return {
    policy: { ...BASE.policy, ...policy },
    mcp: { ...BASE.mcp, ...mcp },
    connection: { ...BASE.connection, ...connection },
    facets: { ...BASE.facets, ...facets },
    agent: { ...BASE.agent, ...agent },
  };
}

/**
 * The SQL text request of `engine` as the grant reader makes a legacy engine's: its bundled readsSqlText and exempt
 * forms, and its legacy row's redaction and grammar digest.
 *
 * @throws {Error} Naming the id, for an id with no legacy row: a mistyped or removed engine id fails its test rather
 * than reading another engine's request.
 */
function legacySqlText(engine: string): SqlTextRequest {
  if (!Object.hasOwn(LEGACY_ROWS, engine)) {
    throw new Error(`legacySqlText: ${engine} has no legacy row, so it has no legacy SQL text request`);
  }
  const { grants } = legacyRow(engine);
  const declared = typeIdRow(BUNDLED_SQL_TEXT, engine);
  return {
    readsSqlText: declared.readsSqlText,
    confirmExemptForms: declared.grammar.confirmExemptForms,
    redaction: grants.redaction,
    grammarSha256: grants.grammarSha256,
  };
}

/**
 * The SQL text request of `UNRECORDED`, which has no bundled SQL text: its claims at their restrictive values and no
 * grammar digest, so no row grants them.
 */
const UNRECORDED_SQL_TEXT: SqlTextRequest = {
  readsSqlText: true,
  confirmExemptForms: [],
  redaction: { kind: "none" },
  grammarSha256: null,
};

/**
 * The statement language data request `grantOf` hands for `engine`, as the grant reader makes a legacy engine's: its
 * legacy row's language digest, and none for an id with no legacy row.
 */
function languageDataOf(engine: string): LanguageDataRequest {
  return { languageSha256: Object.hasOwn(LEGACY_ROWS, engine) ? legacyRow(engine).grants.languageSha256 : null };
}

/** The SQL text request `grantOf` hands for `engine`: `UNRECORDED_SQL_TEXT` for `UNRECORDED`, its legacy one else. */
function sqlTextOf(engine: string): SqlTextRequest {
  return engine === UNRECORDED ? UNRECORDED_SQL_TEXT : legacySqlText(engine);
}

/** The legacy row of `engine`, or null for an id with none. */
function shippedRow(engine: string): RegisterRow | null {
  return Object.hasOwn(LEGACY_ROWS, engine) ? legacyRow(engine) : null;
}

/**
 * A legacy-keyed register row for `engine`: its legacy row, or postgres's for an id with none, keyed to `engine`, with
 * the grants `changes` names changed.
 */
function rowWith(engine: string, changes: Partial<RegisterGrants> = {}): RegisterRow {
  const base = Object.hasOwn(LEGACY_ROWS, engine) ? legacyRow(engine) : legacyRow("postgres");
  return { legacy: LEGACY_KEY, engine, grants: { ...base.grants, ...changes } };
}

/** Member `member` of each shipped engine's grants, keyed by engine, as every legacy record holds them. */
function legacyGrantTable<M extends keyof EngineGrants>(member: M): Readonly<Record<string, EngineGrants[M]>> {
  return Object.fromEntries(SHIPPED_DATABASE_TYPES.map((type) => [type, legacyEngineGrants(type)[member]]));
}

/**
 * The grants of one engine `engine` requesting `requested` against the register row `row`, its legacy row by default
 * and none for an id with none, with `sqlTextOf(engine)` as its SQL text request,
 * `languageDataOf(engine)` as its statement language data request, `connectionFields` as the fields it declares for
 * itself, none by default, as every legacy engine declares, and `stateDirectory` as its state directory claim, stating
 * none by default, as a legacy engine's.
 */
function grantOf(
  engine: string,
  requested: ClaimRequestEntry,
  row: RegisterRow | null = shippedRow(engine),
  connectionFields: ConnectionFieldRequest = { declaredFields: [] },
  stateDirectory: StateDirectoryClaim = { stated: false, shipped: true },
) {
  return grantEngineClaims(
    engine,
    requested,
    sqlTextOf(engine),
    languageDataOf(engine),
    connectionFields,
    row,
    stateDirectory,
  );
}

describe("Studio's grant of each policy and MCP claim", () => {
  test("for every shipped engine, each granted policy and MCP claim is its record's row, and no engine is refused at open", () => {
    const differing = (granted: Readonly<Record<string, unknown>>, record: Readonly<Record<string, unknown>>) =>
      SHIPPED_DATABASE_TYPES.filter((type) => JSON.stringify(granted[type]) !== JSON.stringify(record[type]));
    const tables = [
      [legacyGrantTable("writeReach"), legacyRegisterTable("writeReach")],
      [legacyGrantTable("readsFileAccessPosture"), legacyRegisterTable("readsFileAccessPosture")],
      [legacyGrantTable("deniedFileAccessRefusal"), legacyRegisterTable("deniedFileAccessRefusal")],
      [legacyGrantTable("singleWriterFile"), legacyRegisterTable("singleWriterFile")],
      [legacyGrantTable("readRootsRequired"), legacyRegisterTable("readRootsRequired")],
      [legacyGrantTable("agentCredentialForm"), legacyRegisterTable("agentCredentialForm")],
      [legacyGrantTable("maskingExemptColumns"), legacyRegisterTable("maskingExemptColumns")],
      [legacyGrantTable("exposable"), legacyRegisterTable("exposable")],
      [legacyGrantTable("statementRead"), legacyRegisterTable("statementRead")],
      [legacyGrantTable("metadataReadChangesState"), legacyRegisterTable("metadataReadChangesState")],
      [legacyGrantTable("agentCredentialRequired"), legacyRegisterTable("agentCredentialRequired")],
    ] as const;

    expect(tables.flatMap(([granted, record]) => differing(granted, record))).toEqual([]);
    expect(SHIPPED_DATABASE_TYPES.filter((type) => legacyEngineGrants(type).ungrantedRefusals !== null)).toEqual([]);
    // Vacuity: the shipped records hold rows that differ from each claim's restrictive value.
    expect(
      SHIPPED_DATABASE_TYPES.filter((type) => legacyEngineGrants(type).writeReach !== "open").length,
    ).toBeGreaterThan(0);
    expect(SHIPPED_DATABASE_TYPES.filter((type) => legacyEngineGrants(type).exposable).length).toBeGreaterThan(0);
    expect(SHIPPED_DATABASE_TYPES.filter((type) => legacyEngineGrants(type).singleWriterFile).length).toBeGreaterThan(
      0,
    );
    expect(SHIPPED_DATABASE_TYPES.filter((type) => legacyEngineGrants(type).maskingExemptColumns !== null)).toEqual(
      legacyEngineIds().filter((id) => censusOf(id).maskingExemptReach !== null),
    );
  });

  test("a write reach request is capped at the grant, and read open where no record exists", () => {
    const recordedGuarded = (writeReach: PolicyClaims["writeReach"]) =>
      grantOf(UNRECORDED, request({ writeReach }), rowWith(UNRECORDED, { writeReach: "guarded" }));
    const recordedNone = (writeReach: PolicyClaims["writeReach"]) =>
      grantOf(UNRECORDED, request({ writeReach }), rowWith(UNRECORDED, { writeReach: "none" }));

    expect(legacyRegisterTable("writeReach").postgres).toBe("open");
    expect(recordedGuarded("none").writeReach).toBe("guarded");
    expect(recordedGuarded("guarded").writeReach).toBe("guarded");
    expect(recordedGuarded("open").writeReach).toBe("open");
    expect(
      grantOf("postgres", request({ writeReach: "open" }), rowWith("postgres", { writeReach: "none" })).writeReach,
    ).toBe("open");
    expect(recordedNone("none").writeReach).toBe("none");
    expect(recordedNone("guarded").writeReach).toBe("guarded");
    for (const writeReach of ["none", "guarded", "open"] as const) {
      expect(grantOf(UNRECORDED, request({ writeReach })).writeReach).toBe("open");
    }
  });

  const RESTRICTIVE_TRUE = [
    ["readsFileAccessPosture", "policy"],
    ["readRootsRequired", "policy"],
    ["metadataReadChangesState", "mcp"],
    ["agentCredentialRequired", "mcp"],
  ] as const;
  const COMBINATIONS = [
    [false, false, false],
    [false, true, true],
    [true, false, true],
    [true, true, true],
    [false, undefined, true],
    [true, undefined, true],
  ] as const;
  const RESTRICTIVE_TRUE_CASES = RESTRICTIVE_TRUE.flatMap(([claim, segment]) =>
    COMBINATIONS.map(([requested, row, granted]) => [claim, segment, requested, row, granted] as const),
  );

  test.each(RESTRICTIVE_TRUE_CASES)(
    "a claim whose restrictive value is true is granted true where the request or the record is, or no record exists: %s, request %p, record %p",
    (claim, segment, requested, row, granted) => {
      const engine = row === undefined ? UNRECORDED : "postgres";
      const asked = segment === "policy" ? request({ [claim]: requested }) : request({}, { [claim]: requested });
      const against = row === undefined ? null : rowWith(engine, { [claim]: row });

      expect(grantOf(engine, asked, against)[claim]).toBe(granted);
    },
  );

  const RESTRICTIVE_FALSE_COMBINATIONS = [
    [false, false, false],
    [false, true, false],
    [true, false, false],
    [true, true, true],
    [true, undefined, false],
  ] as const;
  const RESTRICTIVE_FALSE_CASES = (["exposable", "statementRead"] as const).flatMap((claim) =>
    RESTRICTIVE_FALSE_COMBINATIONS.map(([requested, row, granted]) => [claim, requested, row, granted] as const),
  );

  test.each(RESTRICTIVE_FALSE_CASES)(
    "a claim whose restrictive value is false is granted true only where both the request and the record are: %s, request %p, record %p",
    (claim, requested, row, granted) => {
      const engine = row === undefined ? UNRECORDED : "postgres";
      const against = row === undefined ? null : rowWith(engine, { [claim]: row });

      expect(grantOf(engine, request({}, { [claim]: requested }), against)[claim]).toBe(granted);
    },
  );

  test("a denied file access refusal requested keeps its own sentence, one offered against a record's refusal takes the record's, and one offered where no record exists takes core's own", () => {
    const own = "Connections of this engine refuse a denied file access for a reason of their own.";
    // A record that refuses a denied file access, crafted on mssql, whose committed row refuses none.
    const recorded = `Connections of this engine refuse a denied file access, as its record says ${crypto.randomUUID()}`;
    const refusing = rowWith("mssql", { deniedFileAccessRefusal: recorded });
    const refusalOf = (engine: string, deniedFileAccessRefusal: string | null, row = shippedRow(engine)) =>
      grantOf(engine, request({ deniedFileAccessRefusal }), row).deniedFileAccessRefusal;

    expect(legacyRegisterTable("deniedFileAccessRefusal").mssql).toBeNull();
    expect(refusalOf("mssql", own, refusing)).toBe(own);
    expect(refusalOf("postgres", own)).toBe(own);
    expect(refusalOf(UNRECORDED, own)).toBe(own);
    expect(refusalOf("mssql", null, refusing)).toBe(recorded);
    expect(refusalOf(UNRECORDED, null)).toBe(UNGRANTED_DENIED_FILE_ACCESS_SENTENCE);
    expect(refusalOf("postgres", null)).toBeNull();
    expect(UNGRANTED_DENIED_FILE_ACCESS_SENTENCE).toBe(
      "Connections of this engine require an administrator because Studio holds no grant that its provider confines file access for a caller whose file access is denied",
    );
  });

  test("a single-writer file request equal to its grant is read as granted, and any other request leaves the engine refused at every open, by name", () => {
    const of = (engine: string, singleWriterFile: boolean) => grantOf(engine, request({ singleWriterFile }));

    expect(legacyRegisterTable("singleWriterFile").duckdb).toBe(true);
    expect(of("duckdb", true)).toMatchObject({ singleWriterFile: true, ungrantedRefusals: null });
    expect(of("postgres", false)).toMatchObject({ singleWriterFile: false, ungrantedRefusals: null });
    expect(of(UNRECORDED, false)).toMatchObject({ singleWriterFile: false, ungrantedRefusals: null });
    for (const [engine, singleWriterFile] of [
      [UNRECORDED, true],
      ["postgres", true],
      ["duckdb", false],
    ] as const) {
      expect(of(engine, singleWriterFile)).toMatchObject({
        singleWriterFile: false,
        ungrantedRefusals: UNGRANTED_SINGLE_WRITER_FILE_SENTENCE,
      });
    }
    expect(UNGRANTED_SINGLE_WRITER_FILE_SENTENCE).toBe(
      "Studio opens no connection of this engine because its request for how many handles one file may hold is not the one Studio granted, and a second read-write handle on one file can lose committed rows",
    );
  });

  test("a state directory an engine states is refused at every open unless Studio's distribution ships its package", () => {
    const of = (engine: string, stateDirectory: StateDirectoryClaim, singleWriterFile = false) =>
      grantOf(engine, request({ singleWriterFile }), undefined, undefined, stateDirectory).ungrantedRefusals;

    for (const engine of [UNRECORDED, "postgres"]) {
      expect(of(engine, { stated: true, shipped: false })).toBe(UNGRANTED_STATE_DIRECTORY_SENTENCE);
      expect(of(engine, { stated: true, shipped: true })).toBeNull();
      expect(of(engine, { stated: false, shipped: false })).toBeNull();
      expect(of(engine, { stated: false, shipped: true })).toBeNull();
    }
    // The single-writer refusal, which a row could never lift, is the one an open reads first.
    expect(of(UNRECORDED, { stated: true, shipped: false }, true)).toBe(UNGRANTED_SINGLE_WRITER_FILE_SENTENCE);
    expect(UNGRANTED_STATE_DIRECTORY_SENTENCE).toBe(
      "Studio opens no connection of this engine because its provider package states a state directory, and this LibreDB Studio hands one only to a provider package its own distribution ships",
    );
  });

  test("an agent credential form request equal to the record, pair for its null row, is read as the record's, and any other, or one with no record, as none", () => {
    const of = (engine: string, agentCredentialForm: PolicyClaims["agentCredentialForm"]) =>
      grantOf(engine, request({ agentCredentialForm })).agentCredentialForm;

    expect(legacyRegisterTable("agentCredentialForm").postgres).toBeNull();
    expect(legacyRegisterTable("agentCredentialForm").s3).toBe("dedicated-user");
    expect(of("postgres", "pair")).toBeNull();
    expect(of("s3", "dedicated-user")).toBe("dedicated-user");
    expect(of("libredb", "none")).toBe("none");
    expect(of("postgres", "token")).toBe("none");
    expect(of("s3", "pair")).toBe("none");
    expect(of("bigquery", "token")).toBe("none");
    expect(of(UNRECORDED, "pair")).toBe("none");
    expect(of(UNRECORDED, "token")).toBe("none");
  });

  test("a masking exemption request equal to the record's row is granted, and any other, or one with no record, is read as null", () => {
    const row = PLANTED_MASKING_EXEMPTION;
    const exempting = rowWith(UNRECORDED, { maskingExemptColumns: { ...row } });
    const of = (
      engine: string,
      maskingExemptColumns: PolicyClaims["maskingExemptColumns"],
      against: RegisterRow | null = shippedRow(engine),
    ) => grantOf(engine, request({ maskingExemptColumns }), against).maskingExemptColumns;

    expect(of(UNRECORDED, { column: row.column, reason: row.reason }, exempting)).toEqual(row);
    expect(of(UNRECORDED, { column: "^(?:acme_id|value)$", reason: row.reason }, exempting)).toBeNull();
    expect(of(UNRECORDED, { column: row.column, reason: "Another reason." }, exempting)).toBeNull();
    expect(of(UNRECORDED, null, exempting)).toBeNull();
    expect(of("postgres", { column: row.column, reason: row.reason })).toBeNull();
    expect(of("postgres", null)).toBeNull();
    expect(of(UNRECORDED, { column: row.column, reason: row.reason })).toBeNull();
  });

  test("an engine read as requiring an agent credential its seeds take none of is closed to MCP", () => {
    const open = request({}, { exposable: true, agentCredentialRequired: true });

    // s3 requires an agent credential and its seeds take one, so it stays exposed.
    const s3 = BUNDLED_CLAIM_REQUESTS.s3;
    expect(legacyAgentCredentialTable().s3).not.toBeNull();
    expect(grantOf("s3", { ...s3, mcp: { ...s3.mcp, exposable: true, agentCredentialRequired: true } })).toMatchObject({
      exposable: true,
      agentCredentialRequired: true,
    });
    // postgres's seeds take one too; read as required, it stays exposed.
    expect(grantOf("postgres", open, rowWith("postgres", { agentCredentialRequired: true }))).toMatchObject({
      exposable: true,
      agentCredentialRequired: true,
    });
    // Seeds that take none: closed, whatever the request and the exposure record.
    expect(
      grantOf("postgres", open, rowWith("postgres", { agentCredentialRequired: true, agentCredential: null })),
    ).toMatchObject({ exposable: false, agentCredentialRequired: true });
    expect(legacyAgentCredentialTable().libredb).toBeNull();
    expect(grantOf("libredb", open, rowWith("libredb", { exposable: true }))).toMatchObject({
      exposable: false,
      agentCredentialRequired: true,
    });
    // An engine with no record at all is closed anyway.
    expect(grantOf(UNRECORDED, open).exposable).toBe(false);
  });

  test("a claim value outside its vocabulary is refused by name, naming the claim and the engine", () => {
    const refused = (asked: ClaimRequestEntry, claim: string, value: string) =>
      expect(() => grantOf(UNRECORDED, asked)).toThrow(
        `${UNRECORDED} requests ${claim} ${value}, which is not a value of the claim`,
      );
    const wrong = (value: unknown) => value as never;

    refused(request({ writeReach: wrong("partial") }), "policy.writeReach", '"partial"');
    refused(request({ readsFileAccessPosture: wrong("yes") }), "policy.readsFileAccessPosture", '"yes"');
    refused(request({ deniedFileAccessRefusal: wrong(false) }), "policy.deniedFileAccessRefusal", "false");
    refused(request({ singleWriterFile: wrong(null) }), "policy.singleWriterFile", "null");
    refused(request({ readRootsRequired: wrong(1) }), "policy.readRootsRequired", "1");
    refused(request({ agentCredentialForm: wrong("password") }), "policy.agentCredentialForm", '"password"');
    refused(
      request({ maskingExemptColumns: wrong({ column: "^a$" }) }),
      "policy.maskingExemptColumns",
      '{"column":"^a$"}',
    );
    refused(request({ maskingExemptColumns: wrong("^a$") }), "policy.maskingExemptColumns", '"^a$"');
    refused(request({}, { exposable: wrong(undefined) }), "mcp.exposable", "undefined");
    refused(request({}, { statementRead: wrong("true") }), "mcp.statementRead", '"true"');
    refused(request({}, { metadataReadChangesState: wrong(0) }), "mcp.metadataReadChangesState", "0");
    refused(request({}, { agentCredentialRequired: wrong(null) }), "mcp.agentCredentialRequired", "null");
  });

  test("each engine's readOnlyEnforced grant is true exactly where the granted write reach is not open", () => {
    expect(
      SHIPPED_DATABASE_TYPES.filter(
        (type) => legacyEngineGrants(type).readOnlyEnforced !== (legacyEngineGrants(type).writeReach !== "open"),
      ),
    ).toEqual([]);
    expect(
      grantOf(UNRECORDED, request({ writeReach: "guarded" }), rowWith(UNRECORDED, { writeReach: "guarded" }))
        .readOnlyEnforced,
    ).toBe(true);
    expect(
      grantOf(UNRECORDED, request({ writeReach: "none" }), rowWith(UNRECORDED, { writeReach: "none" }))
        .readOnlyEnforced,
    ).toBe(true);
    expect(
      grantOf(UNRECORDED, request({ writeReach: "open" }), rowWith(UNRECORDED, { writeReach: "guarded" }))
        .readOnlyEnforced,
    ).toBe(false);
    expect(grantOf(UNRECORDED, request({ writeReach: "none" })).readOnlyEnforced).toBe(false);
  });

  test("each legacy engine's grants are frozen to their leaves, held for exactly the shipped engines", () => {
    const frozen = (value: unknown): boolean =>
      typeof value !== "object" || value === null || (Object.isFrozen(value) && Object.values(value).every(frozen));

    for (const type of SHIPPED_DATABASE_TYPES) {
      expect([type, frozen(legacyEngineGrants(type))]).toEqual([type, true]);
    }
    expect(() => legacyEngineGrants(UNRECORDED)).toThrow(
      `the grant reader holds no legacy grants for ${UNRECORDED}: the legacy adapter serves no engine of that id`,
    );
    // A hand-made row's value is copied and frozen, never handed out.
    const row = { column: "^a$", reason: "Holds no protected value." };
    const granted = grantOf(
      "postgres",
      request({ maskingExemptColumns: { ...row } }),
      rowWith("postgres", {
        maskingExemptColumns: row,
      }),
    );
    expect(granted.maskingExemptColumns).toEqual(row);
    expect(granted.maskingExemptColumns).not.toBe(row);
    expect(Object.isFrozen(granted.maskingExemptColumns)).toBe(true);
    // Each engine's grants are frozen to their leaves, with a row and with none.
    expect(frozen(grantOf("elasticsearch", BUNDLED_CLAIM_REQUESTS.elasticsearch))).toBe(true);
    expect(frozen(grantOf(UNRECORDED, request()))).toBe(true);
  });
});

/** The schema's `declaredFieldName` pattern, the form of a host path field a declaration may name. */
function schemaDeclaredFieldNameForm(): string {
  const schema = JSON.parse(
    readFileSync(
      path.resolve(import.meta.dir, "../../../packages/provider-sdk/src/manifest/manifest.schema.json"),
      "utf8",
    ),
  ) as { $defs: { declaredFieldName: { pattern: string } } };
  return schema.$defs.declaredFieldName.pattern;
}

/** The storage class a declared field asks for. */
type GrantedClass = ConnectionFieldRequest["declaredFields"][number]["class"];

/** A field `name` declared for the engine alone, of class `asked`, with no dialog: set only by the operator's seed. */
const operatorOnly = (name: string, asked: GrantedClass = "identity") => ({ name, class: asked, dialog: null });

/** A field `name` declared for the engine alone, of class `asked`, which its connection dialog draws as a text box. */
const drawn = (name: string, asked: GrantedClass = "identity") => ({
  name,
  class: asked,
  dialog: { control: { kind: "text" } },
});

/** Vacuity over the shipped engines: `holds` is true for some engine and false for some other. */
function expectSomeNotAll(holds: readonly boolean[]): void {
  expect(holds.filter(Boolean).length).toBeGreaterThan(0);
  expect(holds.filter(Boolean).length).toBeLessThan(holds.length);
}

describe("Studio's grant of each connection claim", () => {
  test("for every shipped engine, each granted connection claim is its record's row, at each gate that reads it", () => {
    const differing = (granted: Readonly<Record<string, unknown>>, record: Readonly<Record<string, unknown>>) =>
      SHIPPED_DATABASE_TYPES.filter((type) => JSON.stringify(granted[type]) !== JSON.stringify(record[type]));
    const tables = [
      [legacyGrantTable("opensLocalFile"), legacyRegisterTable("opensLocalFile")],
      [legacyGrantTable("hostPathFields"), legacyRegisterTable("hostPathFields")],
      [legacyGrantTable("serverLevelAtAdmission"), legacyRegisterTable("serverLevelWithoutDatabase")],
      [legacyGrantTable("serverLevelAtCatalogChoice"), legacyRegisterTable("serverLevelWithoutDatabase")],
      [legacyGrantTable("sshTunnel"), legacyRegisterTable("sshTunnel")],
      [legacyGrantTable("agentCredential"), legacyAgentCredentialTable()],
    ] as const;

    expect(tables.flatMap(([granted, record]) => differing(granted, record))).toEqual([]);
    // Against an oracle the grant reader builds no part of: elasticsearch's register row, whose superseding fields are
    // both text fields a connection form draws, so narrowing keeps them.
    expect(legacyEngineGrants("elasticsearch").agentCredential).toEqual({
      form: "pair",
      supersededBy: ["apiKeyId", "apiKeySecret"],
    });
    // Vacuity over every shipped engine's grants: each claim holds rows that differ from its restrictive value, and
    // none holds it everywhere.
    const granted = shippedEngines().map(({ grants }) => grants);
    expectSomeNotAll(granted.map((g) => g.opensLocalFile));
    expectSomeNotAll(granted.map((g) => g.serverLevelWithoutDatabase));
    expectSomeNotAll(granted.map((g) => g.sshTunnel === null));
    expectSomeNotAll(granted.map((g) => g.agentCredential === null));
    expect(legacyGrantTable("exposable")).toEqual(legacyRegisterTable("exposable"));
  });

  const LOCAL_FILE_CASES = [
    [false, false, false],
    [false, true, true],
    [true, false, true],
    [true, true, true],
    [false, undefined, true],
  ] as const;

  test.each(LOCAL_FILE_CASES)(
    "a local file request is granted true where the request or the record is, or no record exists: request %p, record %p",
    (requested, row, granted) => {
      const engine = row === undefined ? UNRECORDED : "postgres";
      const against = row === undefined ? null : rowWith(engine, { opensLocalFile: row });

      expect(grantOf(engine, request({}, {}, { opensLocalFile: requested }), against).opensLocalFile).toBe(granted);
    },
  );

  test("the host path fields granted are the union of the request and the record, and the request alone where no record exists", () => {
    const of = (
      engine: string,
      hostPathFields: ConnectionClaims["hostPathFields"],
      against: RegisterRow | null = shippedRow(engine),
    ) => grantOf(engine, request({}, {}, { hostPathFields }), against).hostPathFields;
    // A record naming the planted host path fields: PostgreSQL's row with them.
    const planted = rowWith("postgres", { hostPathFields: Object.freeze([...PLANTED_HOST_PATH_FIELDS]) });
    const row = planted.grants.hostPathFields;

    // A request adding nothing to the record is the record's own row.
    expect(of("postgres", [], planted)).toBe(row);
    expect(of("postgres", [PLANTED_HOST_PATH_FIELDS[1]], planted)).toBe(row);
    // A request naming a field the record does not: the record's fields first, then the request's others.
    const certificate = rowWith("postgres", { hostPathFields: ["acmeCertificatePath"] });
    expect(of("postgres", ["acmeKeyPath"], certificate)).toEqual(["acmeCertificatePath", "acmeKeyPath"]);
    expect(of("postgres", ["acmeKeyPath", "acmeCertificatePath"], certificate)).toEqual([
      "acmeCertificatePath",
      "acmeKeyPath",
    ]);
    expect(of("postgres", [])).toEqual([]);
    // Every answer frozen.
    expect(Object.isFrozen(of("postgres", ["acmeKeyPath"], certificate))).toBe(true);
    expect(Object.isFrozen(of(UNRECORDED, []))).toBe(true);
  });

  test("with no row the granted host path fields are the request's, whatever names the engine's seed-only fields hold", () => {
    const of = (hostPathFields: ConnectionClaims["hostPathFields"]) =>
      grantOf(UNRECORDED, request({}, {}, { hostPathFields }), null, {
        declaredFields: PLANTED_HOST_PATH_FIELDS.map((name) => operatorOnly(name)),
      }).hostPathFields;
    const [, key] = PLANTED_HOST_PATH_FIELDS;

    // An engine that declares two operator-only fields for itself and claims neither has no host path field: a name is
    // a host path only where the engine's own declaration claims it.
    expect(of([])).toEqual([]);
    expect(of([key])).toEqual([key]);
    expect(of([key, key])).toEqual([key]);
  });

  test("a host path grant names fields by the engine's own names, of the SDK's declared field name form", () => {
    expect(HOST_PATH_FIELD_NAME_FORM.source).toBe(schemaDeclaredFieldNameForm());
    const of = (hostPathFields: ConnectionClaims["hostPathFields"]) =>
      grantOf(UNRECORDED, request({}, {}, { hostPathFields }), null).hostPathFields;
    // Any name of the form, an engine's own.
    expect(of([...PLANTED_HOST_PATH_FIELDS])).toEqual([...PLANTED_HOST_PATH_FIELDS]);
    // A name outside the form is refused by name, naming the claim and the engine.
    for (const name of ["AcmePath", "acme_path", "", `a${"b".repeat(64)}`]) {
      expect(() => of([name])).toThrow(
        `${UNRECORDED} requests connection.hostPathFields ${JSON.stringify([name])}, which is not a value of the claim`,
      );
    }
  });

  test("a host path grant on a field that is not operator-only refuses every open", () => {
    const claims = request({}, {}, { hostPathFields: ["acmeCertificatePath"] });
    const granting = rowWith("postgres", {
      hostPathFields: ["acmeCertificatePath"],
      connectionFieldClasses: [{ field: "acmeCertificatePath", class: "identity" }],
    });
    const refusalOf = (declaredFields: ConnectionFieldRequest["declaredFields"], row: RegisterRow | null = granting) =>
      grantOf("postgres", claims, row, { declaredFields }).ungrantedRefusals;

    // Declared with no dialog and granted identity: only the operator's seed file sets it, so Studio may admit a file.
    expect(refusalOf([operatorOnly("acmeCertificatePath")])).toBeNull();
    // Drawn in the dialog, so a browser could type the path: every open is refused, nothing admitted.
    expect(refusalOf([drawn("acmeCertificatePath")])).toBe(UNGRANTED_HOST_PATH_SENTENCE);
    // Not declared at all.
    expect(refusalOf([])).toBe(UNGRANTED_HOST_PATH_SENTENCE);
    expect(refusalOf([operatorOnly("acmeKeyPath")])).toBe(UNGRANTED_HOST_PATH_SENTENCE);
    // With no row, a field that is operator-only is not refused here: no host file is offered and the open check
    // refuses a connection that sets it.
    expect(
      grantOf(UNRECORDED, claims, null, { declaredFields: [operatorOnly("acmeCertificatePath")] }).ungrantedRefusals,
    ).toBeNull();
    expect(
      grantOf(UNRECORDED, claims, null, { declaredFields: [drawn("acmeCertificatePath")] }).ungrantedRefusals,
    ).toBe(UNGRANTED_HOST_PATH_SENTENCE);
    // The single-writer and state-directory refusals keep their place before it.
    expect(
      grantOf(
        "postgres",
        request({ singleWriterFile: true }, {}, { hostPathFields: ["acmeCertificatePath"] }),
        granting,
        { declaredFields: [drawn("acmeCertificatePath")] },
      ).ungrantedRefusals,
    ).toBe(UNGRANTED_SINGLE_WRITER_FILE_SENTENCE);
    expect(
      grantOf(
        "postgres",
        claims,
        granting,
        { declaredFields: [drawn("acmeCertificatePath")] },
        {
          stated: true,
          shipped: false,
        },
      ).ungrantedRefusals,
    ).toBe(UNGRANTED_STATE_DIRECTORY_SENTENCE);
    expect(UNGRANTED_HOST_PATH_SENTENCE).toBe(
      "This engine's grant names a host path field that its declaration does not declare as set only by the operator's seed file and stored readable, so Studio admits no file for it and opens no connection of it.",
    );
  });

  test("a host path grant on a field its row grants no class other than secret refuses every open", () => {
    const claims = request({}, {}, { hostPathFields: ["acmeCertificatePath"] });
    const refusalOf = (row: RegisterRow, asked: GrantedClass = "identity") =>
      grantOf("postgres", claims, row, { declaredFields: [operatorOnly("acmeCertificatePath", asked)] })
        .ungrantedRefusals;
    const rowGranting = (classes: RegisterGrants["connectionFieldClasses"]) =>
      rowWith("postgres", { hostPathFields: ["acmeCertificatePath"], connectionFieldClasses: classes });

    // Granted identity or public: the path is stored readable.
    expect(refusalOf(rowGranting([{ field: "acmeCertificatePath", class: "identity" }]))).toBeNull();
    expect(refusalOf(rowGranting([{ field: "acmeCertificatePath", class: "public" }]), "public")).toBeNull();
    // Granted no class, or asked as secret, which no row loosens: the path would be stored sealed, so no file is
    // admitted for it.
    expect(refusalOf(rowGranting([]))).toBe(UNGRANTED_HOST_PATH_SENTENCE);
    expect(refusalOf(rowGranting([{ field: "acmeCertificatePath", class: "identity" }]), "secret")).toBe(
      UNGRANTED_HOST_PATH_SENTENCE,
    );
  });

  const SERVER_LEVEL_CASES = [
    [false, false, false, false],
    [false, true, true, false],
    [true, false, true, false],
    [true, true, true, true],
    [false, undefined, true, false],
    [true, undefined, true, false],
  ] as const;

  test.each(SERVER_LEVEL_CASES)(
    "a server level request is read per gate: true at governance admission where either is or no record exists, true at the choice of database only where both are: request %p, record %p",
    (requested, row, atAdmission, atCatalogChoice) => {
      const engine = row === undefined ? UNRECORDED : "postgres";
      const against = row === undefined ? null : rowWith(engine, { serverLevelWithoutDatabase: row });
      const granted = grantOf(engine, request({}, {}, { serverLevelWithoutDatabase: requested }), against);

      expect([granted.serverLevelAtAdmission, granted.serverLevelAtCatalogChoice]).toEqual([
        atAdmission,
        atCatalogChoice,
      ]);
    },
  );

  test("a refused tunnel request keeps its own sentence, one offered against a refusing record takes the record's, and one offered where no record exists takes core's own", () => {
    const own = "This engine does not run through an SSH tunnel for a reason of its own. Turn the tunnel off.";
    // A record that refuses a tunnel, crafted on mssql, whose committed row refuses none.
    const recorded = `This engine does not run through an SSH tunnel, as its record says ${crypto.randomUUID()}`;
    const refusing = rowWith("mssql", { sshTunnel: recorded });
    const of = (engine: string, sshTunnel: ConnectionClaims["sshTunnel"], row = shippedRow(engine)) =>
      grantOf(engine, request({}, {}, { sshTunnel }), row).sshTunnel;

    expect(legacyRegisterTable("sshTunnel").mssql).toBeNull();
    expect(legacyRegisterTable("sshTunnel").postgres).toBeNull();
    expect(of("postgres", { offered: false, refusal: own })).toBe(own);
    expect(of("mssql", { offered: false, refusal: own }, refusing)).toBe(own);
    expect(of(UNRECORDED, { offered: false, refusal: own })).toBe(own);
    expect(of("mssql", { offered: true }, refusing)).toBe(recorded);
    expect(of(UNRECORDED, { offered: true })).toBe(UNGRANTED_SSH_TUNNEL_SENTENCE);
    expect(of("postgres", { offered: true })).toBeNull();
    expect(UNGRANTED_SSH_TUNNEL_SENTENCE).toBe(
      "This engine does not run through an SSH tunnel: Studio holds no grant that its provider reaches its server only through the one address a tunnel forwards. Turn the tunnel off.",
    );
  });

  test("a legacy engine's declared field is granted its class only where its register row grants that class", () => {
    for (const type of SHIPPED_DATABASE_TYPES) {
      const declared = BUNDLED_DECLARED_FIELDS[type];
      // The legacy grant is the grant of the fields the engine's declaration declares, read against its register row,
      // as a package engine's manifest fields are read against its row.
      const expected = grantOf(type, BASE, shippedRow(type), {
        declaredFields: declared.map(({ name, class: asked, dialog }) => ({ name, class: asked, dialog })),
      }).connectionFieldClasses;
      expect({ type, classes: legacyEngineGrants(type).connectionFieldClasses }).toEqual({ type, classes: expected });
      expect(legacyEngineGrants(type).connectionFieldClasses.map(({ field }) => field)).toEqual(
        declared.map(({ name }) => name),
      );
      // Read against no row, every one of them is secret.
      expect(
        grantOf(type, BASE, null, { declaredFields: declared }).connectionFieldClasses.map((granted) => granted.class),
      ).toEqual(declared.map(() => "secret"));
    }
  });

  test("a declared connection field is granted its class only where the row grants that class, and secret otherwise", () => {
    const declaredFields: ConnectionFieldRequest["declaredFields"] = [
      drawn("brokerMode"),
      drawn("shownNote", "public"),
      drawn("tenantToken", "secret"),
      operatorOnly("plannedRoute"),
    ];
    const granting = rowWith("postgres", {
      connectionFieldClasses: [
        { field: "brokerMode", class: "identity" },
        { field: "shownNote", class: "identity" },
        { field: "tenantToken", class: "public" },
      ],
    });
    const classesOf = (row: RegisterRow | null, engine = "postgres") =>
      grantOf(engine, BASE, row, { declaredFields }).connectionFieldClasses;

    // brokerMode: requested and granted identity. shownNote: requested public, granted identity, a different class.
    // tenantToken: requested secret, which no row loosens. plannedRoute: requested identity, which the row does not list.
    expect(classesOf(granting)).toEqual([
      { field: "brokerMode", class: "identity" },
      { field: "shownNote", class: "secret" },
      { field: "tenantToken", class: "secret" },
      { field: "plannedRoute", class: "secret" },
    ]);
    // No row, and a row listing nothing: every declared field is secret.
    expect(classesOf(null, UNRECORDED).map((granted) => granted.class)).toEqual([
      "secret",
      "secret",
      "secret",
      "secret",
    ]);
    expect(classesOf(shippedRow("postgres")).map((granted) => granted.class)).toEqual([
      "secret",
      "secret",
      "secret",
      "secret",
    ]);
    const granted = classesOf(granting);
    expect(Object.isFrozen(granted)).toBe(true);
    expect(granted.every((entry) => Object.isFrozen(entry))).toBe(true);
    // A class outside the declared vocabulary is refused by name, naming the claim and the engine.
    expect(() =>
      grantOf("postgres", BASE, shippedRow("postgres"), {
        declaredFields: [{ name: "brokerMode", class: "nested" as "secret", dialog: null }],
      }),
    ).toThrow(
      'postgres requests connection.declaredFields [{"name":"brokerMode","class":"nested","dialog":null}], which is not a value of the claim',
    );
    // A dialog that is neither an object nor null, or none stated, is refused the same way.
    expect(() =>
      grantOf("postgres", BASE, shippedRow("postgres"), {
        declaredFields: [{ name: "brokerMode", class: "identity" } as never],
      }),
    ).toThrow(
      'postgres requests connection.declaredFields [{"name":"brokerMode","class":"identity"}], which is not a value of the claim',
    );
  });

  test("a seed agent credential request equal to the record's row is granted as that row, and any other, or one with no record, is read as null", () => {
    const elasticsearch = legacyAgentCredentialTable().elasticsearch;
    if (elasticsearch === null || elasticsearch === undefined)
      throw new Error("elasticsearch takes no agent credential");
    const of = (engine: string, agentCredential: ConnectionClaims["agentCredential"]) =>
      grantOf(engine, request({}, {}, { agentCredential })).agentCredential;
    const pair = { form: "pair" as const, supersededBy: [] };

    expect(elasticsearch.supersededBy).toEqual(["apiKeyId", "apiKeySecret"]);
    expect(of("elasticsearch", { form: "pair", supersededBy: ["apiKeyId", "apiKeySecret"] })).toEqual(elasticsearch);
    expect(of("postgres", pair)).toEqual(legacyAgentCredentialTable().postgres);
    expect(of("postgres", { form: "secret", supersededBy: [] })).toBeNull();
    expect(of("elasticsearch", pair)).toBeNull();
    expect(of("elasticsearch", { form: "pair", supersededBy: ["apiKeySecret", "apiKeyId"] })).toBeNull();
    expect(of("elasticsearch", { form: "pair", supersededBy: ["apiKeyId"] })).toBeNull();
    expect(of("postgres", { form: "pair", supersededBy: ["apiKeyId"] })).toBeNull();
    // A field no row's narrowed credential may hold, a connection field the form draws but never as text, reads null.
    expect(of("postgres", { form: "pair", supersededBy: ["connectionString"] })).toBeNull();
    expect(of("postgres", null)).toBeNull();
    // A row that grants no agent credential reads any request as null.
    expect(legacyAgentCredentialTable().snowflake).toBeNull();
    expect(of("snowflake", pair)).toBeNull();
    expect(of(UNRECORDED, pair)).toBeNull();
    expect(of(UNRECORDED, null)).toBeNull();
  });

  test("an engine read as requiring an agent credential whose granted credential is null, or whose granted form is none, is closed to MCP", () => {
    const open = (policy: Partial<PolicyClaims> = {}, connection: Partial<ConnectionClaims> = {}) =>
      request(policy, { exposable: true, agentCredentialRequired: true }, connection);
    const required = rowWith("postgres", { agentCredentialRequired: true });

    // Both granted: exposed as before.
    expect(grantOf("postgres", open(), required)).toMatchObject({ exposable: true, agentCredentialRequired: true });
    // A seed agent credential request the record does not grant: closed.
    expect(
      grantOf("postgres", open({}, { agentCredential: { form: "secret", supersededBy: [] } }), required),
    ).toMatchObject({
      exposable: false,
      agentCredentialRequired: true,
    });
    // A granted form of none refuses every agent acquisition: closed.
    expect(
      grantOf(
        "postgres",
        open({ agentCredentialForm: "none" }),
        rowWith("postgres", {
          agentCredentialRequired: true,
          agentCredentialForm: "dedicated-user",
        }),
      ),
    ).toMatchObject({ exposable: false, agentCredentialForm: "none", agentCredentialRequired: true });
    // Not required: the form and the seed credential leave the exposure as granted.
    expect(grantOf("postgres", request({ agentCredentialForm: "none" }, { exposable: true }))).toMatchObject({
      exposable: true,
      agentCredentialRequired: false,
    });
  });

  test("a connection claim value outside its vocabulary is refused by name, naming the claim and the engine", () => {
    const refused = (connection: Partial<ConnectionClaims>, claim: string, value: string) =>
      expect(() => grantOf(UNRECORDED, request({}, {}, connection))).toThrow(
        `${UNRECORDED} requests ${claim} ${value}, which is not a value of the claim`,
      );
    const wrong = (value: unknown) => value as never;

    refused({ opensLocalFile: wrong("yes") }, "connection.opensLocalFile", '"yes"');
    refused({ serverLevelWithoutDatabase: wrong(null) }, "connection.serverLevelWithoutDatabase", "null");
    refused({ hostPathFields: wrong(["CaCertPath"]) }, "connection.hostPathFields", '["CaCertPath"]');
    refused({ hostPathFields: wrong("acmeCertificatePath") }, "connection.hostPathFields", '"acmeCertificatePath"');
    refused({ sshTunnel: wrong({ offered: "no" }) }, "connection.sshTunnel", '{"offered":"no"}');
    refused({ sshTunnel: wrong({ offered: false }) }, "connection.sshTunnel", '{"offered":false}');
    refused({ sshTunnel: wrong(null) }, "connection.sshTunnel", "null");
    refused(
      { agentCredential: wrong({ form: "token", supersededBy: [] }) },
      "connection.agentCredential",
      '{"form":"token","supersededBy":[]}',
    );
    refused({ agentCredential: wrong({ form: "pair" }) }, "connection.agentCredential", '{"form":"pair"}');
    refused(
      { agentCredential: wrong({ form: "pair", supersededBy: [1] }) },
      "connection.agentCredential",
      '{"form":"pair","supersededBy":[1]}',
    );
    refused(
      { agentCredential: wrong({ form: "pair", supersededBy: ["apiKeyId", null] }) },
      "connection.agentCredential",
      '{"form":"pair","supersededBy":["apiKeyId",null]}',
    );
  });

  test("a value outside its vocabulary in Studio's record is refused naming the record, the claim and the engine, never as the engine's request", () => {
    const wrong = (value: unknown) => value as never;

    expect(() => grantOf("postgres", request(), rowWith("postgres", { writeReach: wrong("partial") }))).toThrow(
      'Studio\'s record of policy.writeReach holds "partial" for postgres, which is not a value of the claim',
    );
    expect(() =>
      grantOf("postgres", request(), rowWith("postgres", { hostPathFields: wrong(["ca_cert_path"]) })),
    ).toThrow(
      'Studio\'s record of connection.hostPathFields holds ["ca_cert_path"] for postgres, which is not a value of the claim',
    );
    // A request outside the vocabulary still names the request.
    expect(() => grantOf("postgres", request({ writeReach: wrong("partial") }))).toThrow(
      'postgres requests policy.writeReach "partial", which is not a value of the claim',
    );
  });
});

/** The schema's form and enum the agent mode claims are read in. */
function schemaAgentModeVocabularies(): { readonly statementLanguageForm: string; readonly agentReadings: string[] } {
  const schema = JSON.parse(
    readFileSync(
      path.resolve(import.meta.dir, "../../../packages/provider-sdk/src/manifest/manifest.schema.json"),
      "utf8",
    ),
  ) as { $defs: { statementLanguage: { pattern: string }; agentReading: { enum: string[] } } };
  return {
    statementLanguageForm: schema.$defs.statementLanguage.pattern,
    agentReadings: schema.$defs.agentReading.enum,
  };
}

describe("Studio's grant of each agent mode claim", () => {
  test("for every shipped engine, each granted agent mode claim is its record's row", () => {
    const grantedLanguages = legacyGrantTable("statementLanguage");
    const grantedReadings = legacyGrantTable("agentReadings");
    expect(
      SHIPPED_DATABASE_TYPES.filter((type) => grantedLanguages[type] !== legacyStatementLanguageTable()[type]),
    ).toEqual([]);
    expect(grantedLanguages).toEqual(legacyStatementLanguageTable());
    // Vacuity over every shipped engine's grants: the rows hold languages and nulls.
    expectSomeNotAll(shippedEngines().map(({ grants }) => grants.statementLanguage === null));
    expect(grantedLanguages.mongodb).toBe("mongo");
    expect(
      SHIPPED_DATABASE_TYPES.filter(
        (type) => JSON.stringify(grantedReadings[type]) !== JSON.stringify(legacyRegisterTable("agentReadings")[type]),
      ),
    ).toEqual([]);
    // Vacuity: the shipped engines' rows hold empty readings and the legacy rows full and partial ones.
    expectSomeNotAll(shippedEngines().map(({ grants }) => grants.agentReadings.length === 0));
    expect(
      SHIPPED_DATABASE_TYPES.some((type) => {
        const readings = grantedReadings[type];
        return readings.length > 0 && readings.length < CURATED_OPERATION_KINDS.length;
      }),
    ).toBe(true);
    expect(grantedReadings.postgres).toEqual([...CURATED_OPERATION_KINDS]);
  });

  const STATEMENT_LANGUAGE_CASES = [
    ["postgres", "sql", "sql", "sql"],
    ["postgres", "mongo", "sql", null],
    ["postgres", null, "sql", null],
    ["postgres", "sql", null, null],
    ["postgres", null, null, null],
    [UNRECORDED, "sql", undefined, null],
    [UNRECORDED, null, undefined, null],
  ] as const;

  test.each(STATEMENT_LANGUAGE_CASES)(
    "a statement language request equal to the record's row is granted as that row, and any other, or one with no record, is read as null: %s, request %p, record %p",
    (engine, requested, row, granted) => {
      const against = row === undefined ? null : rowWith(engine, { statementLanguage: row });

      expect(
        grantOf(engine, request({}, {}, {}, {}, { statementLanguage: requested }), against).statementLanguage,
      ).toBe(granted);
    },
  );

  test("a statement language request of the schema's form is granted only as its register row's name, and one outside the form is refused by name", () => {
    const languageOf = (engine: string, requested: string, row: RegisterGrants["statementLanguage"] | undefined) =>
      grantOf(
        engine,
        request({}, {}, {}, {}, { statementLanguage: requested as never }),
        row === undefined ? null : rowWith(engine, { statementLanguage: row }),
      ).statementLanguage;

    // A language Studio has no module for is a request like any other: no row, or a row granting another, reads null.
    expect(languageOf(UNRECORDED, "acmeql", undefined)).toBeNull();
    expect(languageOf(UNRECORDED, "acmeql", "acmeread")).toBeNull();
    expect(languageOf(UNRECORDED, "acmeql", null)).toBeNull();
    // A request equal to the row is granted the row's own name.
    expect(languageOf(UNRECORDED, "acmeread", "acmeread")).toBe("acmeread");
    // One outside the form is refused by name, never read at a default.
    expect(() => languageOf(UNRECORDED, "Acme QL", undefined)).toThrow(
      `${UNRECORDED} requests agent.statementLanguage "Acme QL", which is not a value of the claim`,
    );
  });

  test("the agent readings granted are the intersection of the request and the engine's register row, in the row's order, and empty where no row exists", () => {
    const of = (engine: string, agentReadings: FacetClaims["agentReadings"], row = shippedRow(engine)) =>
      grantOf(engine, request({}, {}, {}, { agentReadings }), row).agentReadings;
    const readings = ["storage", "health"] as const;
    const two = rowWith("postgres", { agentReadings: readings });

    // The row's order, whatever the request's.
    expect(of("postgres", ["health", "storage"], two)).toEqual(["storage", "health"]);
    // A request holding every reading of the row reads a copy of the row, frozen, never the row's own list.
    const all = of("postgres", [...CURATED_OPERATION_KINDS], two);
    expect(all).toEqual(["storage", "health"]);
    expect(all).not.toBe(readings);
    expect(Object.isFrozen(all)).toBe(true);
    // A reading the row lacks is never gained, and one the request drops is never kept.
    expect(of("postgres", ["sessions", "health"], two)).toEqual(["health"]);
    expect(of("postgres", ["sessions"], two)).toEqual([]);
    expect(of("postgres", [], two)).toEqual([]);
    // A planted engine requesting two readings whose row reviews one of them is granted exactly that one.
    expect(of(UNRECORDED, ["storage", "health"], rowWith(UNRECORDED, { agentReadings: ["health"] }))).toEqual([
      "health",
    ]);
    // Each shipped engine, under each request of every reading, every reading but one, and each reading alone, is
    // granted its legacy row's reviewed readings that the request holds, in the row's order.
    const requests: readonly (readonly CuratedOperationKind[])[] = [
      CURATED_OPERATION_KINDS,
      ...CURATED_OPERATION_KINDS.map((dropped) => CURATED_OPERATION_KINDS.filter((kind) => kind !== dropped)),
      ...CURATED_OPERATION_KINDS.map((kind) => [kind]),
    ];
    const cases = SHIPPED_DATABASE_TYPES.flatMap((type) =>
      requests.map((requested) => {
        const reviewed = legacyRow(type).grants.agentReadings;
        return { type, requested, expected: reviewed.filter((reading) => requested.includes(reading)) };
      }),
    );
    expect(
      cases.filter(
        ({ type, requested, expected }) => JSON.stringify(of(type, [...requested])) !== JSON.stringify(expected),
      ),
    ).toEqual([]);
    // Vacuity: some case grants part of its request, neither none of it nor all of it.
    expect(cases.some(({ requested, expected }) => expected.length > 0 && expected.length < requested.length)).toBe(
      true,
    );
    // A row that reviews no reading grants none, whatever the request.
    expect(of("postgres", [...CURATED_OPERATION_KINDS], rowWith("postgres", { agentReadings: [] }))).toEqual([]);
    // No row: the empty list, whatever the request.
    expect(of(UNRECORDED, [...CURATED_OPERATION_KINDS])).toEqual([]);
    expect(Object.isFrozen(of(UNRECORDED, ["health"]))).toBe(true);
    // No register row: the empty list, even for an engine whose legacy row offers readings.
    expect(of("postgres", ["health"], null)).toEqual([]);
  });

  test("the statement language form is the schema's statementLanguage pattern, the agent reading vocabulary is the schema's agentReading enum, and the readings are CURATED_OPERATION_KINDS", () => {
    const schema = schemaAgentModeVocabularies();

    expect(STATEMENT_LANGUAGE_NAME_FORM.source).toBe(schema.statementLanguageForm);
    expect(STATEMENT_LANGUAGE_NAME_FORM.flags).toBe("");
    expect<readonly string[]>([...AGENT_READING_NAMES]).toEqual(schema.agentReadings);
    expect<readonly string[]>([...AGENT_READING_NAMES]).toEqual([...CURATED_OPERATION_KINDS]);
    expect(Object.isFrozen(AGENT_READING_NAMES)).toBe(true);
  });

  test("StatementLanguageRequest is a bundled engine's requested statement language as its literal type", () => {
    const postgres: StatementLanguageRequest<"postgres"> = "sql";
    const bigquery: StatementLanguageRequest<"bigquery"> = null;
    // @ts-expect-error The request's literal type, never the claim's whole vocabulary.
    const postgresAsMongo: StatementLanguageRequest<"postgres"> = "mongo";
    // @ts-expect-error An engine that requests no language reads null alone.
    const bigqueryAsSql: StatementLanguageRequest<"bigquery"> = "sql";

    expect([postgres, bigquery]).toEqual([
      BUNDLED_CLAIM_REQUESTS.postgres.agent.statementLanguage,
      BUNDLED_CLAIM_REQUESTS.bigquery.agent.statementLanguage,
    ]);
    // The two refused assignments hold whatever they were handed at run time; typecheck is what refuses them.
    expect<unknown[]>([postgresAsMongo, bigqueryAsSql]).toEqual(["mongo", "sql"]);
  });

  test("an agent mode claim value outside its vocabulary is refused by name, naming the claim and the engine", () => {
    const wrong = (value: unknown) => value as never;
    const refusedLanguage = (value: unknown, written: string) =>
      expect(() => grantOf(UNRECORDED, request({}, {}, {}, {}, { statementLanguage: wrong(value) }))).toThrow(
        `${UNRECORDED} requests agent.statementLanguage ${written}, which is not a value of the claim`,
      );

    refusedLanguage("postgre-sql", '"postgre-sql"');
    refusedLanguage("SQL", '"SQL"');
    refusedLanguage(`a${"b".repeat(32)}`, `"a${"b".repeat(32)}"`);
    refusedLanguage(false, "false");
    refusedLanguage(undefined, "undefined");
    const refusedReadings = (value: unknown, written: string) =>
      expect(() => grantOf(UNRECORDED, request({}, {}, {}, { agentReadings: wrong(value) }))).toThrow(
        `${UNRECORDED} requests facets.agentReadings ${written}, which is not a value of the claim`,
      );

    refusedReadings(["health", "locks"], '["health","locks"]');
    refusedReadings("health", '"health"');
    refusedReadings(null, "null");
    refusedReadings([1], "[1]");
  });
});

describe("the register's legacy rows the grant reader reads", () => {
  /** A register of two rows structured-cloned from the committed register, postgres's and mysql's. */
  const twoRowRegister = () => {
    const committed = readGrantRegister(SHIPPED_DATABASE_TYPES);
    const rows = ["postgres", "mysql"].map((engine) => committed.rowFor({ legacy: LEGACY_KEY, engine }));
    return parseGrantRegister(structuredClone(rows), ["postgres", "mysql"]);
  };

  test("legacyGrantRows answers each engine's legacy row of the register in the engines' order, frozen", () => {
    const register = twoRowRegister();
    const rows = legacyGrantRows(register, ["mysql", "postgres"]);

    expect(Object.keys(rows)).toEqual(["mysql", "postgres"]);
    expect(rows.mysql).toBe(register.rowFor({ legacy: LEGACY_KEY, engine: "mysql" }) as never);
    expect(rows.postgres).toBe(register.rowFor({ legacy: LEGACY_KEY, engine: "postgres" }) as never);
    expect(Object.isFrozen(rows)).toBe(true);
    expect(Object.isFrozen(rows.postgres)).toBe(true);
    // Vacuity: the rows read are the committed register's, not empty grants.
    expect(rows.postgres?.grants.writeReach).toBe(legacyEngineGrants("postgres").writeReach);
  });

  test("grantEngineClaims refuses by name a register row of another engine", () => {
    expect(() => grantOf("mysql", request(), rowWith("postgres"))).toThrow(
      "grantEngineClaims was handed the register row of postgres for mysql",
    );
    // Vacuity: the same row keyed to the engine it is handed for is read.
    expect(grantOf("mysql", request(), rowWith("mysql")).writeReach).toBe(legacyRegisterTable("writeReach").mysql);
  });

  test("the test helpers refuse by name an id with no legacy row, never reading another engine's SQL text request", () => {
    expect(() => legacySqlText("postgress")).toThrow(
      "legacySqlText: postgress has no legacy row, so it has no legacy SQL text request",
    );
    expect(() => grantOf("postgress", request())).toThrow(
      "legacySqlText: postgress has no legacy row, so it has no legacy SQL text request",
    );
  });

  test("legacyEngineGrants refuses by name an id the legacy adapter does not serve", () => {
    expect(() => legacyEngineGrants(UNRECORDED)).toThrow(
      `the grant reader holds no legacy grants for ${UNRECORDED}: the legacy adapter serves no engine of that id`,
    );
    expect(() => legacyEngineGrants("toString")).toThrow(
      "the grant reader holds no legacy grants for toString: the legacy adapter serves no engine of that id",
    );
    // Vacuity: a served engine's grants are its legacy row's, granted against its request.
    const served = legacyEngineIds()[0];
    if (served === undefined) throw new Error("the legacy adapter serves no engine");
    expect(legacyEngineGrants(served)).toEqual(grantOf(served, BUNDLED_CLAIM_REQUESTS[served]));
  });

  test("legacyGrantRows refuses an engine the register holds no legacy row for, naming it", () => {
    expect(() => legacyGrantRows(twoRowRegister(), ["postgres", "mysql", "oracle"])).toThrow(
      "the grant register holds no legacy row for oracle, an engine the legacy adapter serves",
    );
  });

  test("legacyAgentCredentials answers each engine's agent credential of its legacy row, each superseding field found among the fields it is handed, frozen", () => {
    const rows = legacyGrantRows(readGrantRegister(SHIPPED_DATABASE_TYPES), ["elasticsearch", "postgres", "snowflake"]);
    const credentials = legacyAgentCredentials(
      Object.fromEntries(Object.entries(rows).map(([engine, row]) => [engine, row.grants])),
      BODY_CONNECTION_FIELDS,
    );

    expect(Object.keys(credentials)).toEqual(["elasticsearch", "postgres", "snowflake"]);
    expect(credentials.elasticsearch).toEqual({ form: "pair", supersededBy: ["apiKeyId", "apiKeySecret"] });
    expect(credentials.postgres).toEqual({ form: "pair", supersededBy: [] });
    expect(credentials.snowflake).toBeNull();
    expect(Object.isFrozen(credentials)).toBe(true);
    expect(Object.isFrozen(credentials.elasticsearch)).toBe(true);
    expect(Object.isFrozen(credentials.elasticsearch?.supersededBy)).toBe(true);
    expect(Object.isFrozen(credentials.postgres?.supersededBy)).toBe(true);
  });

  /** `engine`'s committed grants with its agent credential superseded by `field`. */
  function supersededBy(engine: "elasticsearch" | "postgres", field: string): RegisterGrants {
    const committed = legacyGrantRows(readGrantRegister(SHIPPED_DATABASE_TYPES), ["elasticsearch", "postgres"]);
    return { ...(committed[engine] as RegisterRow).grants, agentCredential: { form: "pair", supersededBy: [field] } };
  }

  test("legacyAgentCredentials reads no engine's connection row: a drawn text field of another engine narrows, which the agent credential census refuses", () => {
    // The census in tests/unit/db/agent-credential-capability.test.ts holds every legacy row's superseding fields
    // among its engine's own connection fields; the load narrows against the vocabulary alone.
    expect(legacyAgentCredentials({ postgres: supersededBy("postgres", "apiKeyId") }, BODY_CONNECTION_FIELDS)).toEqual({
      postgres: { form: "pair", supersededBy: ["apiKeyId"] },
    });
  });

  test("legacyAgentCredentials refuses by name a superseding field the fields it is handed do not hold", () => {
    expect(() =>
      legacyAgentCredentials({ elasticsearch: supersededBy("elasticsearch", "notAField") }, BODY_CONNECTION_FIELDS),
    ).toThrow(
      'the grant register\'s row for elasticsearch names "notAField" among the fields superseding its agent credential, which is not a text field a connection form draws',
    );
    // A connection field the dialog's own layout draws, never a text field the renderer saves.
    expect(() =>
      legacyAgentCredentials({ elasticsearch: supersededBy("elasticsearch", "host") }, BODY_CONNECTION_FIELDS),
    ).toThrow(
      'the grant register\'s row for elasticsearch names "host" among the fields superseding its agent credential, which is not a text field a connection form draws',
    );
  });

  test("the engines whose legacy rows grant agent execution are granted it, and each legacy engine's grants carry its row's one-session reason", () => {
    const rows = legacyGrantRows(readGrantRegister(SHIPPED_DATABASE_TYPES), SHIPPED_DATABASE_TYPES);
    const grantsOf = (engine: string) => (rows[engine] as RegisterRow).grants;

    expect(SHIPPED_DATABASE_TYPES.map((engine) => legacyEngineGrants(engine).agentExecution)).toEqual(
      SHIPPED_DATABASE_TYPES.map((engine) => grantsOf(engine).agentExecution),
    );
    const executing = SHIPPED_DATABASE_TYPES.filter((engine) => legacyEngineGrants(engine).agentExecution);
    const oneSession = SHIPPED_DATABASE_TYPES.filter((engine) => legacyEngineGrants(engine).servesOneSession !== null);
    expect(SHIPPED_DATABASE_TYPES.map((engine) => legacyEngineGrants(engine).servesOneSession)).toEqual(
      SHIPPED_DATABASE_TYPES.map((engine) => grantsOf(engine).servesOneSession),
    );
    // Vacuity: each holds some shipped engines and leaves others out.
    for (const list of [executing, oneSession]) {
      expect(list.length).toBeGreaterThan(0);
      expect(list.length).toBeLessThan(SHIPPED_DATABASE_TYPES.length);
    }
  });
});

describe("Studio's grant of each SQL text claim", () => {
  /** A grammar digest of the form a row states, new on every call. */
  const digest = () => createHash("sha256").update(randomUUID()).digest("hex");
  /** A SQL text request: postgres's but for the members `changes` names. */
  const sqlText = (changes: Partial<SqlTextRequest> = {}): SqlTextRequest => ({
    ...legacySqlText("postgres"),
    ...changes,
  });
  /** The SQL text grants of postgres requesting `requested` against `row`, its other requests its bundled ones. */
  const sqlTextGrants = (requested: SqlTextRequest, row: RegisterRow | null) => {
    const { redaction, readsSqlText, confirmExemptForms, decidesAlone, reviewedGrammar } = grantEngineClaims(
      "postgres",
      BASE,
      requested,
      languageDataOf("postgres"),
      { declaredFields: [] },
      row,
      { stated: false, shipped: true },
    );
    return { redaction, readsSqlText, confirmExemptForms, decidesAlone, reviewedGrammar };
  };
  const NAMES: StatementRedaction = { kind: "sql", nameQuote: '"' };
  const RESTRICTIVE = {
    redaction: { kind: "none" },
    readsSqlText: true,
    confirmExemptForms: [],
    decidesAlone: false,
    reviewedGrammar: false,
  } as const;

  test("a SQL text claim is granted from the engine's register row only for the grammar that row reviewed, and at its restrictive value otherwise", () => {
    const reviewed = digest();
    const loose = { readsSqlText: false, redaction: NAMES, grammarSha256: reviewed };
    const row = rowWith("postgres", {
      redaction: { kind: "sql", nameQuote: '"' },
      readsSqlText: false,
      confirmExemptForms: [
        ["ALTER", "SESSION", "SET"],
        ["DROP", "PLANTED"],
      ],
      decidesAlone: true,
      grammarSha256: reviewed,
    });
    const forms = [["drop", "planted"], ["ALTER", "SESSION", "UNSET"], ["ALTER", "SESSION", "SET"], ["DROP"]];

    // The grammar the row reviewed: each claim is the more restrictive of the request and the row.
    const granted = sqlTextGrants(sqlText({ ...loose, confirmExemptForms: forms }), row);
    expect(granted).toEqual({
      redaction: NAMES,
      readsSqlText: false,
      // The requested forms the row lists, compared word by word upper-cased, in the request's order.
      confirmExemptForms: [
        ["drop", "planted"],
        ["ALTER", "SESSION", "SET"],
      ],
      decidesAlone: true,
      reviewedGrammar: true,
    });
    expect(Object.isFrozen(granted.redaction)).toBe(true);
    expect(Object.isFrozen(granted.confirmExemptForms)).toBe(true);
    expect(granted.confirmExemptForms.every((form) => Object.isFrozen(form))).toBe(true);
    expect(granted.confirmExemptForms[0]).not.toBe(forms[0]);
    // A request more restrictive than the row: the request's.
    expect(sqlTextGrants(sqlText({ ...loose, readsSqlText: true, confirmExemptForms: [] }), row)).toMatchObject({
      readsSqlText: true,
      confirmExemptForms: [],
    });
    for (const redaction of [
      { kind: "sql", nameQuote: null },
      { kind: "sql", nameQuote: "`" },
      { kind: "none" },
      { kind: "command", reader: "redactionReader" },
    ] as const) {
      expect(sqlTextGrants(sqlText({ ...loose, redaction }), row).redaction).toEqual({ kind: "none" });
    }
    // A row more restrictive than the request: the row's.
    const tight = rowWith("postgres", {
      ...row.grants,
      readsSqlText: true,
      decidesAlone: false,
      confirmExemptForms: [],
    });
    expect(sqlTextGrants(sqlText({ ...loose, confirmExemptForms: forms }), tight)).toEqual({
      redaction: NAMES,
      readsSqlText: true,
      confirmExemptForms: [],
      decidesAlone: false,
      reviewedGrammar: true,
    });
    // Another grammar, a row that reviews none, and no row: every claim at its restrictive value.
    const all = sqlText({ ...loose, confirmExemptForms: forms });
    expect(sqlTextGrants(sqlText({ ...all, grammarSha256: digest() }), row)).toEqual(RESTRICTIVE);
    expect(sqlTextGrants(sqlText({ ...all, grammarSha256: null }), row)).toEqual(RESTRICTIVE);
    const unreviewing = rowWith("postgres", { ...row.grants, grammarSha256: null });
    expect(sqlTextGrants(sqlText({ ...all, grammarSha256: null }), unreviewing)).toEqual(RESTRICTIVE);
    expect(sqlTextGrants(all, unreviewing)).toEqual(RESTRICTIVE);
    expect(sqlTextGrants(all, null)).toEqual(RESTRICTIVE);
  });

  test("an exempt form the request lists twice, in any letter case, is granted once, at its first place in the request", () => {
    const reviewed = digest();
    const row = rowWith("postgres", {
      confirmExemptForms: [
        ["ALTER", "SESSION", "SET"],
        ["DROP", "PLANTED"],
      ],
      grammarSha256: reviewed,
    });
    const forms = [
      ["DROP", "PLANTED"],
      ["ALTER", "SESSION", "SET"],
      ["drop", "planted"],
      ["DROP", "PLANTED"],
    ];
    expect(
      sqlTextGrants(sqlText({ grammarSha256: reviewed, confirmExemptForms: forms }), row).confirmExemptForms,
    ).toEqual([
      ["DROP", "PLANTED"],
      ["ALTER", "SESSION", "SET"],
    ]);
  });

  test("a package row grants a command redaction only for the grammar it reviewed and the reader name requested", () => {
    const reviewed = digest();
    const pkg = { name: "@acme/provider-acmesql", version: "1.0.0", digest: `sha256:${digest()}` };
    const packageRow = (redaction: RegisterGrants["redaction"]) => ({
      package: pkg,
      engine: UNRECORDED,
      grants: { ...legacyRow("postgres").grants, redaction, grammarSha256: reviewed },
    });
    const rowOf = (redaction: RegisterGrants["redaction"]) =>
      parseGrantRegister([packageRow(redaction)], SHIPPED_DATABASE_TYPES).rowFor({ package: pkg, engine: UNRECORDED });
    const redactionOf = (requested: StatementRedaction, row: RegisterRow | null, grammar = reviewed) =>
      grantEngineClaims(
        UNRECORDED,
        BASE,
        sqlText({ redaction: requested, grammarSha256: grammar }),
        languageDataOf(UNRECORDED),
        { declaredFields: [] },
        row,
        { stated: false, shipped: true },
      ).redaction;

    expect(redactionOf(NAMES, rowOf(NAMES))).toEqual(NAMES);
    expect(redactionOf({ kind: "none" }, rowOf({ kind: "none" }))).toEqual({ kind: "none" });
    expect(redactionOf(NAMES, rowOf({ kind: "none" }))).toEqual({ kind: "none" });
    const command = { kind: "command", reader: "redactionReader" } as const;
    // Granted where the row reviewed the grammar and grants the reader the request names.
    expect(redactionOf(command, rowOf(command))).toEqual(command);
    // Read as none under another grammar digest, with no row, and where the row grants another redaction.
    expect(redactionOf(command, rowOf(command), digest())).toEqual({ kind: "none" });
    expect(redactionOf(command, null)).toEqual({ kind: "none" });
    expect(redactionOf(command, rowOf(NAMES))).toEqual({ kind: "none" });
    expect(redactionOf(command, rowOf({ kind: "none" }))).toEqual({ kind: "none" });
  });

  test("a SQL text request value outside its claim's vocabulary is refused by name, naming the claim and the engine", () => {
    const cases: readonly [Partial<Record<keyof SqlTextRequest, unknown>>, string][] = [
      [{ redaction: { kind: "sql", nameQuote: "'" } }, 'sqlText.redaction {"kind":"sql","nameQuote":"\'"}'],
      [{ redaction: { kind: "sql" } }, 'sqlText.redaction {"kind":"sql"}'],
      [{ redaction: { kind: "command", reader: 1 } }, 'sqlText.redaction {"kind":"command","reader":1}'],
      [{ redaction: { kind: "masked" } }, 'sqlText.redaction {"kind":"masked"}'],
      [{ redaction: null }, "sqlText.redaction null"],
      [{ readsSqlText: "no" }, 'sqlText.readsSqlText "no"'],
      [{ confirmExemptForms: [["ALTER", 1]] }, 'sqlText.grammar.confirmExemptForms [["ALTER",1]]'],
      [{ confirmExemptForms: ["ALTER"] }, 'sqlText.grammar.confirmExemptForms ["ALTER"]'],
      [{ confirmExemptForms: null }, "sqlText.grammar.confirmExemptForms null"],
      [{ grammarSha256: "ABC" }, 'sqlText.grammarSha256 "ABC"'],
      [{ grammarSha256: 1 }, "sqlText.grammarSha256 1"],
    ];
    for (const [changes, refusal] of cases) {
      expect(() =>
        grantEngineClaims(
          "postgres",
          BASE,
          sqlText(changes as Partial<SqlTextRequest>),
          languageDataOf("postgres"),
          { declaredFields: [] },
          legacyRow("postgres"),
          { stated: false, shipped: true },
        ),
      ).toThrow(`postgres requests ${refusal}, which is not a value of the claim`);
    }
  });
});

describe("Studio's grant of an engine's statement language data", () => {
  /** A language data digest of the form a row states, new on every call. */
  const digest = () => createHash("sha256").update(randomUUID()).digest("hex");
  const NAMES: StatementRedaction = { kind: "sql", nameQuote: '"' };
  const FORMS = [["DROP", "PLANTED"]];

  /** The digest of the grammar the planted engine's SQL text request states, which its row reviewed. */
  const GRAMMAR = digest();
  /** The planted engine's requests: postgres's, requesting the statement language `acmeread`, no language of Studio's. */
  const REQUESTED = request({}, {}, {}, {}, { statementLanguage: "acmeread" as never });
  /**
   * A register row for the planted engine granting its language `acmeread`, `readsSqlText: false` and `decidesAlone`
   * for the grammar it reviewed, with a redaction and an exempt form, and the grants `changes` names changed.
   */
  const plantedRow = (changes: Partial<RegisterGrants>): RegisterRow =>
    rowWith(UNRECORDED, {
      statementLanguage: "acmeread",
      readsSqlText: false,
      decidesAlone: true,
      grammarSha256: GRAMMAR,
      redaction: NAMES,
      confirmExemptForms: FORMS,
      ...changes,
    });

  /**
   * The grants of the planted engine requesting language data whose digest is `requested` against its row stating
   * `reviewed`. Its redaction and exempt forms are requested and granted so the test sees they stay under the grammar
   * digest alone.
   */
  const languageGrants = (requested: unknown, reviewed: string | null) => {
    const { statementLanguage, decidesAlone, readsSqlText, redaction, confirmExemptForms, reviewedGrammar } =
      grantEngineClaims(
        UNRECORDED,
        REQUESTED,
        { readsSqlText: false, confirmExemptForms: FORMS, redaction: NAMES, grammarSha256: GRAMMAR },
        { languageSha256: requested as string | null },
        { declaredFields: [] },
        plantedRow({ languageSha256: reviewed }),
        { stated: false, shipped: true },
      );
    return { statementLanguage, decidesAlone, readsSqlText, redaction, confirmExemptForms, reviewedGrammar };
  };
  const GRANTED = {
    statementLanguage: "acmeread",
    decidesAlone: true,
    readsSqlText: false,
    redaction: NAMES,
    confirmExemptForms: FORMS,
    reviewedGrammar: true,
  };
  const UNREVIEWED = { ...GRANTED, statementLanguage: null, decidesAlone: false, readsSqlText: true };

  test("the language and decidesAlone are granted for declared language data only under the digest the row reviewed", () => {
    const reviewed = digest();

    // The data the row reviewed: the language, decidesAlone and readsSqlText false are the row's.
    expect(languageGrants(reviewed, reviewed)).toEqual(GRANTED);
    // Other data, data the row reviewed as absent, and no data under a row that reviewed some: none of the three.
    expect(languageGrants(reviewed, digest())).toEqual(UNREVIEWED);
    expect(languageGrants(reviewed, null)).toEqual(UNREVIEWED);
    expect(languageGrants(null, reviewed)).toEqual(UNREVIEWED);
    // No data, reviewed as stating none: the grant reads as it did before the review of language data existed.
    expect(languageGrants(null, null)).toEqual(GRANTED);
    // No row: every claim at its restrictive value, whatever the data.
    const unrowed = grantEngineClaims(
      UNRECORDED,
      request({}, {}, {}, {}, { statementLanguage: "acmeql" as never }),
      UNRECORDED_SQL_TEXT,
      { languageSha256: reviewed },
      { declaredFields: [] },
      null,
      { stated: false, shipped: true },
    );
    expect([unrowed.statementLanguage, unrowed.decidesAlone, unrowed.readsSqlText]).toEqual([null, false, true]);
    // A request digest outside the form is refused by name, naming the request member and the engine.
    for (const [value, shown] of [
      ["ABC", '"ABC"'],
      [1, "1"],
      [reviewed.toUpperCase(), JSON.stringify(reviewed.toUpperCase())],
    ] as const) {
      expect(() => languageGrants(value, reviewed)).toThrow(
        `${UNRECORDED} requests statementLanguageData.languageSha256 ${shown}, which is not a value of the claim`,
      );
    }
  });

  test("an engine with no SQL text is granted readsSqlText false and decidesAlone under its reviewed language digest alone, and nothing under a changed byte, a null digest, a row reviewing a grammar or a row granting neither", () => {
    const reviewed = digest();
    /** `reviewed` with its last hex digit changed: the digest of data one byte off. */
    const changed = `${reviewed.slice(0, -1)}${reviewed.endsWith("0") ? "1" : "0"}`;
    /**
     * The SQL text grants of the planted engine stating no SQL text, as the server catalog's composer requests it for
     * such an engine (`UNRECORDED_SQL_TEXT`, no grammar digest), and language data of digest `requested`, against its
     * row reviewing no grammar, `reviewed` as its language digest, a redaction and an exempt form, and `changes`; or
     * against no row where `changes` is null.
     */
    const noSqlTextGrants = (requested: string | null, changes: Partial<RegisterGrants> | null) => {
      const row = changes === null ? null : plantedRow({ grammarSha256: null, languageSha256: reviewed, ...changes });
      const { decidesAlone, readsSqlText, redaction, confirmExemptForms, reviewedGrammar } = grantEngineClaims(
        UNRECORDED,
        REQUESTED,
        UNRECORDED_SQL_TEXT,
        { languageSha256: requested },
        { declaredFields: [] },
        row,
        { stated: false, shipped: true },
      );
      return { decidesAlone, readsSqlText, redaction, confirmExemptForms, reviewedGrammar };
    };
    const RESTRICTIVE = {
      decidesAlone: false,
      readsSqlText: true,
      redaction: { kind: "none" },
      confirmExemptForms: [],
      reviewedGrammar: false,
    } as const;
    // Vacuity: the planted row grants both claims, so the base the cases change grants them.
    const { readsSqlText, decidesAlone } = plantedRow({}).grants;
    expect({ readsSqlText, decidesAlone }).toEqual({ readsSqlText: false, decidesAlone: true });

    // The language data the row reviewed: readsSqlText and decidesAlone as the row grants them, and the claims that
    // stay under a grammar digest, the redaction and the exempt forms, restrictive, with no grammar reviewed.
    expect(noSqlTextGrants(reviewed, {})).toEqual({ ...RESTRICTIVE, decidesAlone: true, readsSqlText: false });
    expect(noSqlTextGrants(reviewed, { decidesAlone: false })).toEqual({ ...RESTRICTIVE, readsSqlText: false });
    expect(noSqlTextGrants(reviewed, { readsSqlText: true })).toEqual({ ...RESTRICTIVE, decidesAlone: true });
    // A row granting neither, data one byte off, no data under a row that reviewed some, no data reviewed as stating
    // none, a row that reviews a grammar the engine does not state, and no row: every claim at its restrictive value.
    expect(noSqlTextGrants(reviewed, { readsSqlText: true, decidesAlone: false })).toEqual(RESTRICTIVE);
    expect(noSqlTextGrants(changed, {})).toEqual(RESTRICTIVE);
    expect(noSqlTextGrants(null, {})).toEqual(RESTRICTIVE);
    expect(noSqlTextGrants(null, { languageSha256: null })).toEqual(RESTRICTIVE);
    expect(noSqlTextGrants(reviewed, { grammarSha256: digest() })).toEqual(RESTRICTIVE);
    expect(noSqlTextGrants(reviewed, null)).toEqual(RESTRICTIVE);
    // A request that carries a grammar digest under a row that reviews none: the engine states SQL text no row
    // reviewed, so nothing is granted.
    const stating = grantEngineClaims(
      UNRECORDED,
      REQUESTED,
      { ...UNRECORDED_SQL_TEXT, grammarSha256: digest() },
      { languageSha256: reviewed },
      { declaredFields: [] },
      plantedRow({ grammarSha256: null, languageSha256: reviewed }),
      { stated: false, shipped: true },
    );
    expect([stating.readsSqlText, stating.decidesAlone, stating.reviewedGrammar]).toEqual([true, false, false]);
  });

  test("reviewedLanguage is true only where the row's digest is the digest of the data the engine states", () => {
    const reviewed = digest();
    const reviewedLanguage = (requested: string | null, row: RegisterRow | null) =>
      grantEngineClaims(
        UNRECORDED,
        REQUESTED,
        { readsSqlText: false, confirmExemptForms: FORMS, redaction: NAMES, grammarSha256: GRAMMAR },
        { languageSha256: requested },
        { declaredFields: [] },
        row,
        { stated: false, shipped: true },
      ).reviewedLanguage;

    expect(reviewedLanguage(reviewed, plantedRow({ languageSha256: reviewed }))).toBe(true);
    // Whatever else the row grants or reviews: it is a fact about the row, no grant.
    expect(
      reviewedLanguage(
        reviewed,
        plantedRow({ languageSha256: reviewed, decidesAlone: false, grammarSha256: digest() }),
      ),
    ).toBe(true);
    // Other data, data the row reviewed as absent, no row, and no data at all, even reviewed as absent.
    expect(reviewedLanguage(reviewed, plantedRow({ languageSha256: digest() }))).toBe(false);
    expect(reviewedLanguage(reviewed, plantedRow({ languageSha256: null }))).toBe(false);
    expect(reviewedLanguage(reviewed, null)).toBe(false);
    expect(reviewedLanguage(null, plantedRow({ languageSha256: null }))).toBe(false);
    // Every legacy engine whose declaration states language data is reviewed under its legacy row; no other is.
    for (const id of LEGACY_ENGINE_IDS) {
      const record = LEGACY_ENGINES.get(id);
      if (record === undefined) throw new Error(`the legacy adapter serves no ${id}`);
      expect([id, record.grants.reviewedLanguage]).toEqual([id, record.statementLanguageData !== null]);
    }
  });
});

describe("Studio's grant of the agent overlay's command-shaped catalog read", () => {
  /** The claim's dotted member, as a refusal names it. */
  const CLAIM = "agent.overlay.dialect.catalogRead.commandShaped";

  /** Whether `type`'s server overlay requests its catalog read as a command: the census of its declaration's request. */
  const overlayRequests = (type: DatabaseType): boolean => {
    const read = engineServerDialect(type).catalogRead;
    return read !== "unsupported" && read.commandShaped === true;
  };

  /** A package engine `id` whose declaration requests its catalog read as a command where `asked` is true. */
  const commandShapedManifest = (id: string, asked: boolean) =>
    admittedManifest(id, (engine) => {
      withLoosestClaims(engine);
      const agent = engine.agent as { overlay: { dialect: { catalogRead: { commandShaped: boolean } } } };
      agent.overlay.dialect.catalogRead.commandShaped = asked;
    });

  test("catalogReadCommandShaped is granted only where the declaration requests it and the row reviews it", () => {
    const cases = [
      [true, true, true],
      [true, false, false],
      [false, true, false],
      [false, false, false],
    ] as const;
    for (const [asked, row, granted] of cases) {
      const grants = grantOf(
        "postgres",
        request({}, {}, {}, {}, { catalogReadCommandShaped: asked }),
        rowWith("postgres", { catalogReadCommandShaped: row }),
      );
      expect({ asked, row, granted: grants.catalogReadCommandShaped }).toEqual({ asked, row, granted });
    }
    // No row: the claim's restrictive value, whatever the request.
    for (const asked of [true, false]) {
      expect(
        grantOf(UNRECORDED, request({}, {}, {}, {}, { catalogReadCommandShaped: asked }), null)
          .catalogReadCommandShaped,
      ).toBe(false);
    }
    for (const value of [undefined, "yes", 1, null]) {
      expect(() => grantOf("postgres", request({}, {}, {}, {}, { catalogReadCommandShaped: value as never }))).toThrow(
        `postgres requests ${CLAIM} ${JSON.stringify(value)}, which is not a value of the claim`,
      );
    }

    // A package's request is its admitted declaration's, granted against its register row.
    const asking = admittedFor("acme-asking", commandShapedManifest("acmeasking", true));
    const silent = admittedFor("acme-silent", commandShapedManifest("acmesilent", false));
    const bare = admittedFor("acme-bare", commandShapedManifest("acmebare", true));
    const register = parseGrantRegister(
      [
        packageRow(asking, "acmeasking", { catalogReadCommandShaped: true }),
        packageRow(silent, "acmesilent", { catalogReadCommandShaped: true }),
      ],
      SHIPPED_DATABASE_TYPES,
    );
    const catalog = composeServerCatalog([asking, silent, bare], [], register);
    expect(
      ["acmeasking", "acmesilent", "acmebare"].map((id) => catalog.engines.get(id)?.grants.catalogReadCommandShaped),
    ).toEqual([true, false, false]);
  });

  test("for every shipped engine, the granted catalogReadCommandShaped is its declaration's request and its register row's review", () => {
    const asked = SHIPPED_DATABASE_TYPES.filter((type) => BUNDLED_CLAIM_REQUESTS[type].agent.catalogReadCommandShaped);
    const reviewed = SHIPPED_DATABASE_TYPES.filter((type) => legacyRow(type).grants.catalogReadCommandShaped);
    const granted = SHIPPED_DATABASE_TYPES.filter((type) => legacyEngineGrants(type).catalogReadCommandShaped);

    expect(granted).toEqual(asked);
    expect(reviewed).toEqual(asked);
    // The declaration's request is its engine's server overlay's, which the declaration is generated from.
    expect(SHIPPED_DATABASE_TYPES.filter(overlayRequests)).toEqual(asked);
    // Vacuity: the claim is granted on some shipped engines and not on others.
    expect(granted).toEqual(["elasticsearch", "opensearch"]);
    expect(BUNDLED_CLAIM_REQUESTS.postgres.agent.catalogReadCommandShaped).toBe(false);
  });
});

describe("the statement language an engine requests", () => {
  test("requestsStatementLanguage is the request whatever the row, and every legacy engine requests a language exactly where its row grants one", () => {
    for (const row of [
      rowWith("postgres", { statementLanguage: "sql" }),
      rowWith("postgres", { statementLanguage: null }),
      null,
    ]) {
      expect(
        grantOf("postgres", request({}, {}, {}, {}, { statementLanguage: "sql" }), row).requestsStatementLanguage,
      ).toBe(true);
      expect(
        grantOf("postgres", request({}, {}, {}, {}, { statementLanguage: null }), row).requestsStatementLanguage,
      ).toBe(false);
    }
    // A request the row does not grant: requested, and no language granted.
    const ungranted = grantOf("postgres", request({}, {}, {}, {}, { statementLanguage: "acmeql" }));
    expect([ungranted.requestsStatementLanguage, ungranted.statementLanguage]).toEqual([true, null]);

    const mismatched = SHIPPED_DATABASE_TYPES.filter((type) => {
      const grants = legacyEngineGrants(type);
      const granted = grants.statementLanguage !== null;
      return grants.requestsStatementLanguage !== granted || grants.agentExecution !== granted;
    });
    expect(mismatched).toEqual([]);
    // Vacuity: some legacy engines request a language and some do not.
    expect(SHIPPED_DATABASE_TYPES.filter((type) => !legacyEngineGrants(type).requestsStatementLanguage)).toEqual([
      "bigquery",
      "databend",
      "snowflake",
      "spark",
    ]);
  });
});

describe("the claims of an admitted provider package's engine", () => {
  test("an admitted package with no grant record reads every claim at its restrictive value", () => {
    const manifest = admittedManifest("acmeloose", withLoosestClaims);
    installServerCatalog(composeServerCatalog([admittedFor("acme-loose", manifest)], [], STUDIO_GRANT_REGISTER));
    const answer = serverEngine("acmeloose");
    if (answer.kind !== "served") throw new Error(`answered ${answer.kind}`);

    // Studio's register holds no row for the package, so each claim is granted at its restrictive value.
    expect(answer.engine.grants).toEqual({
      writeReach: "open",
      readsFileAccessPosture: true,
      deniedFileAccessRefusal: UNGRANTED_DENIED_FILE_ACCESS_SENTENCE,
      singleWriterFile: false,
      readRootsRequired: true,
      agentCredentialForm: "none",
      maskingExemptColumns: null,
      exposable: false,
      statementRead: false,
      metadataReadChangesState: true,
      agentCredentialRequired: true,
      readOnlyEnforced: false,
      ungrantedRefusals: UNGRANTED_SINGLE_WRITER_FILE_SENTENCE,
      opensLocalFile: true,
      hostPathFields: [],
      serverLevelAtAdmission: true,
      serverLevelAtCatalogChoice: false,
      sshTunnel: UNGRANTED_SSH_TUNNEL_SENTENCE,
      agentCredential: null,
      connectionFieldClasses: [],
      statementLanguage: null,
      agentReadings: [],
      ownWords: "code-only",
      servesOneSession: null,
      agentExecution: false,
      catalogReadCommandShaped: false,
      requestsStatementLanguage: true,
      redaction: { kind: "none" },
      readsSqlText: true,
      confirmExemptForms: [],
      decidesAlone: false,
      reviewedGrammar: false,
      reviewedLanguage: false,
    });
    expect(Object.isFrozen(answer.engine.grants)).toBe(true);
    forgetServerCatalog();
  });
});

describe("the grant reader's inputs", () => {
  /** The grant reader, read by its repository path. */
  const GRANT_READER = "src/lib/db/claim-grants.ts";

  /**
   * Every value the grant reader imports, `<name> from <specifier>`, with its role. The request and the register are
   * its inputs, and the served set and the field-name vocabulary name no grant of any engine. A new value import fails
   * until it is listed here with its role.
   */
  const GRANT_READER_INPUTS: Readonly<Record<string, string>> = {
    "BUNDLED_CLAIM_REQUESTS from ./engine-catalog/claims.generated": "the request: every bundled engine's claims",
    "BUNDLED_SQL_TEXT from ./engine-catalog/sql-text.generated":
      "the request: every bundled engine's SQL text, read for its readsSqlText and its exempt forms",
    "BUNDLED_DECLARED_FIELDS from ./engine-catalog/connection.generated":
      "the request: every bundled engine's own connection fields, each the class it asks to be stored as",
    "LEGACY_KEY from @libredb/grant-register": "the register: the key of a legacy row",
    "readGrantRegister from @libredb/grant-register": "the register: its reader",
    "SHIPPED_DATABASE_TYPES from ./compatibility":
      "the legacy adapter's served set: the engines the register's legacy rows are read for",
    "BODY_CONNECTION_FIELDS from ./connection-fields":
      "the field names a row's superseding fields are narrowed to, keyed by no engine",
  };

  /** Each input not on `GRANT_READER_INPUTS`, by name. */
  function unlisted(inputs: readonly Input[]): readonly string[] {
    return inputs.map(({ input }) => input).filter((input) => !Object.hasOwn(GRANT_READER_INPUTS, input));
  }

  /** Each input from a module holding a claim table of `inventory`, the engine table inventory, with the table's name. */
  function claimTableInputs(
    inputs: readonly Input[],
    inventory: readonly InventoryEntry[] = ENGINE_TABLE_INVENTORY,
  ): readonly string[] {
    const tables = inventory.filter((entry) => entry.destination.includes(REVIEW_RECORD_PHRASE));
    return inputs.flatMap(({ input, module }) =>
      tables.filter((table) => moduleOf(table.module) === module).map((table) => `${input}: ${table.name}`),
    );
  }

  const readerText = () => readFileSync(path.join(import.meta.dir, "../../..", GRANT_READER), "utf8");

  test("the grant reader's only inputs are the request and the register: it imports no module that exports an engine-keyed record", () => {
    const inputs = valueInputs(GRANT_READER, readerText());

    expect(unlisted(inputs)).toEqual([]);
    expect(inputs.map(({ input }) => input).sort()).toEqual(Object.keys(GRANT_READER_INPUTS).sort());
    expect(claimTableInputs(inputs)).toEqual([]);
  });

  test("the inputs scan finds a value import, a re-export and a dynamic import by name, and passes over a type-only import", () => {
    const planted = (line: string) => valueInputs(GRANT_READER, `${line}\n${readerText()}`);
    // No claim table is left in the inventory, so the scan reads one planted in an inventory of its own.
    const table = { module: "src/lib/db/planted-claims.ts", name: "PLANTED_REDACTION", destination: claim("policy") };
    const inventory = [...ENGINE_TABLE_INVENTORY, table];
    const input = "PLANTED_REDACTION from ./planted-claims";

    const imported = planted('import { PLANTED_REDACTION } from "./planted-claims";');
    expect(unlisted(imported)).toEqual([input]);
    expect(claimTableInputs(imported, inventory)).toEqual([`${input}: PLANTED_REDACTION`]);
    expect(claimTableInputs(imported)).toEqual([]);

    const reexported = planted('export { PLANTED_REDACTION } from "./planted-claims";');
    expect(unlisted(reexported)).toEqual([input]);
    expect(claimTableInputs(reexported, inventory)).toEqual([`${input}: PLANTED_REDACTION`]);

    expect(unlisted(planted('import type { PlantedRedaction } from "./planted-claims";'))).toEqual([]);
    expect(unlisted(planted('const r = await import("./confirmation-claim-review");'))).toEqual([
      'import("./confirmation-claim-review")',
    ]);
    // Vacuity: the real module's parse holds the request.
    expect(valueInputs(GRANT_READER, readerText()).map(({ input }) => input)).toContain(
      "BUNDLED_CLAIM_REQUESTS from ./engine-catalog/claims.generated",
    );
  });
});

/**
 * Whether `value` is keyed by engine by its shape, frozen or not: a non-empty list or set whose every member is a
 * shipped engine id, a non-empty map whose every key is one, or a non-empty object whose every own key is one.
 */
function engineKeyed(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const shipped = new Set<string>(SHIPPED_DATABASE_TYPES);
  const ids: unknown[] = Array.isArray(value)
    ? value
    : value instanceof Set
      ? [...value]
      : value instanceof Map
        ? [...value.keys()]
        : Reflect.ownKeys(value);
  return ids.length > 0 && ids.every((id) => typeof id === "string" && shipped.has(id));
}

/** The names of `exports` whose value is keyed by engine by its shape, sorted. */
function engineKeyedExports(exports: Readonly<Record<string, unknown>>): string[] {
  return Object.entries(exports)
    .filter(([, value]) => engineKeyed(value))
    .map(([name]) => name)
    .sort();
}

describe("the grant reader's engine-keyed exports", () => {
  test("claim-grants exports no engine-keyed projection, and its one reader by id is on the exit list", () => {
    const exported = engineKeyedExports(claimGrants);
    const listed = CORE_GRANT_RECORDS.filter((entry) => entry.module === CLAIM_GRANTS);
    const exports = claimGrants as Record<string, unknown>;

    // No value the module exports is keyed by engine, and the one listed entry is a function the module exports: the
    // reader of a legacy engine's grants by id.
    expect(exported).toEqual([]);
    expect(listed.map((entry) => entry.name)).toEqual(["legacyEngineGrants"]);
    expect(listed.every((entry) => typeof exports[entry.name] === "function")).toBe(true);
    expect(
      listed.filter((entry) => entry.removedBy.some((removal) => !("milestone" in removal))).map((entry) => entry.name),
    ).toEqual([]);
    // Vacuity: the shape passes over a vocabulary that holds no engine id.
    expect(engineKeyed(claimGrants.AGENT_READING_NAMES)).toBe(false);
    // The shape is read whether or not the value is frozen, and a value keyed by some engines is keyed by engine too:
    // a table, a list, a set and a map are each found, and a value holding a name that is no engine id is not.
    expect(
      engineKeyedExports({
        frozenTable: Object.freeze({ ...legacyGrantTable("writeReach") }),
        table: { ...legacyGrantTable("writeReach") },
        someEngines: { postgres: 1 },
        list: SHIPPED_DATABASE_TYPES.filter((engine) => legacyEngineGrants(engine).agentExecution),
        set: new Set(["postgres"]),
        map: new Map([["postgres", 1]]),
        mixed: { postgres: 1, rowFor: 2 },
        mixedList: ["postgres", "sql"],
        empty: {},
        emptyList: [],
        reader: claimGrants.legacyEngineGrants,
        sentence: "postgres",
      }),
    ).toEqual(["frozenTable", "list", "map", "set", "someEngines", "table"]);
  });
});
