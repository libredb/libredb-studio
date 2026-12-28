/**
 * Studio's grant of each policy, MCP, connection and agent mode claim: the more restrictive of an engine's request and
 * Studio's review of the claim for the engine, which src/lib/db/claim-grants.ts states, the claim's restrictive value
 * where no review row exists, by one rule per claim shape. `grantEngineClaims`, the one per-engine call of the grant
 * reader, is read here with hand-made requests and register rows, each LibreDB's row with members changed, or no row
 * for an id no engine uses.
 */
import { describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  LEGACY_KEY,
  parseGrantRegister,
  type RegisterGrants,
  type RegisterPackageRow,
  type RegisterRow,
  registerRefusals,
} from "@/lib/grant-register";
import { type AbsentReadingMember, absentReading } from "@libredb/provider-sdk/absent-readings";
import { engineDigests } from "@libredb/provider-sdk/digests";
import type { StatementRedaction } from "@libredb/provider-sdk/manifest";
import {
  AGENT_READING_NAMES,
  type ConnectionFieldRequest,
  type EngineGrants,
  grantEngineClaims,
  type LanguageDataRequest,
  HOST_PATH_FIELD_NAME_FORM,
  type RequestedGrammar,
  type SqlTextRequest,
  STATEMENT_LANGUAGE_NAME_FORM,
  STUDIO_GRANT_REGISTER,
  UNGRANTED_DENIED_FILE_ACCESS_SENTENCE,
  UNGRANTED_HOST_PATH_SENTENCE,
  type StateDirectoryClaim,
  UNGRANTED_SINGLE_WRITER_FILE_SENTENCE,
  UNGRANTED_SSH_TUNNEL_SENTENCE,
  UNGRANTED_STATE_DIRECTORY_SENTENCE,
} from "@/lib/db/claim-grants";
import * as claimGrants from "@/lib/db/claim-grants";
import { CURATED_OPERATION_KINDS, type CuratedOperationKind } from "@/lib/db/operations/descriptors";
import { type EngineRecord, forgetServerCatalog, installServerCatalog, serverEngine } from "@/lib/db/server-catalog";
import { composeServerCatalog, declaredSqlTextRequest } from "@/lib/db/server-catalog-compose";
import { projectClaimRequests } from "@/lib/db/engine-catalog/projection";
import { manifestGrantRows } from "@/lib/provider-host/manifest-grants";
import type {
  AgentClaims,
  ClaimRequestEntry,
  ComposedMcpClaims,
  ComposedPolicyClaims,
  ConnectionClaims,
  FacetClaims,
} from "@/lib/db/engine-catalog/projection";
import {
  admittedFor,
  admittedManifest,
  hostPathGrants,
  packageRow,
  PLANTED_HOST_PATH_FIELDS,
  withDeclaredFields,
  withHostPathFields,
  withLoosestClaims,
  withMetadataEndpoint,
  withStatementLanguageData,
} from "../../helpers/package-catalog";
import { type Input, valueInputs } from "../../helpers/value-inputs";
import { shippedEngineIds } from "../../helpers/shipped-engines";
import { publishedPackagesAdmitted } from "../../helpers/planted-client-catalog";
import { nonEmptySubjects } from "../../helpers/served-subjects";
import { PLANTED_MASKING_EXEMPTION } from "../../helpers/package-engine-capabilities";
import { sdkSchemaFile } from "../../helpers/sdk-files";

/** An id no shipped engine uses, for a request no register row covers. */
const UNRECORDED = "acmefoo";

/**
 * LibreDB's engine as its provider package declares it, and its row as Studio's distribution grants it from the
 * manifest's grants, re-keyed as a legacy row: the subject of every hand-made request and row since LibreDB's move took
 * the last legacy engine, so the committed register holds no legacy row (the legacy rows go with backlog PP398). A case
 * that needs a networked engine's claim crafts it on a copy of this row.
 */
const LIBREDB_ENGINE = (() => {
  const { admitted } = publishedPackagesAdmitted();
  const engine = admitted.flatMap(({ manifest }) => manifest.engines).find(({ id }) => id === "libredb");
  if (engine === undefined) throw new Error("the published packages declare no libredb");
  return engine;
})();
const LIBREDB_ROW: RegisterRow = (() => {
  const row = publishedPackagesAdmitted().rows.find(({ engine }) => engine === "libredb");
  if (row === undefined) throw new Error("the published packages hold no row of libredb");
  // Read back through Studio's register, which deep-freezes every row it holds.
  const reviewed = STUDIO_GRANT_REGISTER.withPackageRows([row]).rowFor({ package: row.package, engine: "libredb" });
  if (reviewed === null) throw new Error("Studio's register holds no row of libredb's package");
  return Object.freeze({ legacy: LEGACY_KEY, engine: "libredb", grants: reviewed.grants });
})();

/** The rows of the file's engines, keyed by engine: LibreDB's alone. */
const LEGACY_ROWS: Readonly<Record<string, RegisterRow>> = { libredb: LIBREDB_ROW };

/** The row of engine `engine`, from `LEGACY_ROWS`. */
function legacyRow(engine: string): RegisterRow {
  if (!Object.hasOwn(LEGACY_ROWS, engine)) throw new Error(`${engine} has no legacy row`);
  return LEGACY_ROWS[engine];
}

/** libredb's requests, the base every hand-made request changes one claim of, projected from its package's engine. */
const BASE: ClaimRequestEntry = projectClaimRequests([LIBREDB_ENGINE]).libredb;

/** One engine's requests: libredb's with `policy`, `mcp`, `connection`, `facets` and `agent` members changed. */
function request(
  policy: Partial<ComposedPolicyClaims> = {},
  mcp: Partial<ComposedMcpClaims> = {},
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
 * The SQL text request of `engine`, one of the file's engines: LibreDB's, as its package's engine declares it.
 *
 * @throws {Error} Naming the id, for an id with no row here: a mistyped or removed engine id fails its test rather
 * than reading another engine's request.
 */
function legacySqlText(engine: string): SqlTextRequest {
  if (!Object.hasOwn(LEGACY_ROWS, engine)) {
    throw new Error(`legacySqlText: ${engine} has no legacy row, so it has no legacy SQL text request`);
  }
  return declaredSqlTextRequest(LIBREDB_ENGINE);
}

/**
 * The SQL text request of `UNRECORDED`, which has no bundled SQL text: its claims at their restrictive values and no
 * grammar digest, so no row grants them.
 */
const UNRECORDED_SQL_TEXT: SqlTextRequest = {
  readsSqlText: true,
  confirmExemptForms: [],
  redaction: { kind: "none" },
  grammar: null,
};

/** The grammar a planted SQL text request carries beside its digest: LibreDB's, compiled as the composer compiles it. */
const PLANTED_GRAMMAR = (() => {
  const { grammar } = declaredSqlTextRequest(LIBREDB_ENGINE);
  if (grammar === null) throw new Error("LibreDB's package engine states no grammar");
  return grammar.compiled;
})();

/** The grammar a planted SQL text request carries for the digest `sha256`: the planted grammar, and none for null. */
function requestedGrammar(sha256: string | null): RequestedGrammar | null {
  return sha256 === null ? null : { sha256, compiled: PLANTED_GRAMMAR };
}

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

/** A seed agent credential of the pair form with no superseding field, as a networked engine's row grants it. */
const PAIR = Object.freeze({ form: "pair", supersededBy: Object.freeze([]) } as const);

/** The legacy row of `engine`, or null for an id with none. */
function shippedRow(engine: string): RegisterRow | null {
  return Object.hasOwn(LEGACY_ROWS, engine) ? legacyRow(engine) : null;
}

/**
 * A legacy-keyed register row for `engine`: its row of `LEGACY_ROWS`, or libredb's for an id with none, keyed to
 * `engine`, with the grants `changes` names changed. LibreDB's row reviews its package's statement language data, which
 * an id with no row of its own does not state (`languageDataOf`), so such an id's row reviews no language digest.
 */
function rowWith(engine: string, changes: Partial<RegisterGrants> = {}): RegisterRow {
  const base = Object.hasOwn(LEGACY_ROWS, engine)
    ? legacyRow(engine).grants
    : { ...legacyRow("libredb").grants, languageSha256: null };
  return { legacy: LEGACY_KEY, engine, grants: { ...base, ...changes } };
}

/**
 * Each published engine's record and its package's register row grants, in the catalog's order, composed as boot
 * admits the distribution's list: bundled, so a package stating a state directory is one the distribution ships.
 */
const PUBLISHED: readonly { readonly record: EngineRecord; readonly row: RegisterGrants }[] = (() => {
  const { admitted, rows } = publishedPackagesAdmitted({ bundled: true });
  const catalog = composeServerCatalog(admitted, [], STUDIO_GRANT_REGISTER.withPackageRows(rows));
  return nonEmptySubjects(
    "the published engines",
    [...catalog.engines.values()].map((record) => {
      const row = rows.find(({ engine }) => engine === record.id);
      if (row === undefined) throw new Error(`the published packages hold no row of ${record.id}`);
      return { record, row: row.grants };
    }),
  );
})();

/** Each published engine's grants, in the catalog's order. */
const PUBLISHED_GRANTS: readonly EngineGrants[] = PUBLISHED.map(({ record }) => record.grants);

/**
 * `<engine>.<member>` for each published engine whose granted `member` is not its register row's `rowMember`, the
 * member of the same name by default.
 */
function differingFromRow(
  member: keyof EngineGrants,
  rowMember: keyof RegisterGrants = member as keyof RegisterGrants,
) {
  return PUBLISHED.filter(
    ({ record, row }) => JSON.stringify(record.grants[member]) !== JSON.stringify(row[rowMember]),
  ).map(({ record }) => `${record.id}.${member}`);
}

/**
 * Each published engine whose server level grants differ from its register row's `serverLevelWithoutDatabase`, as
 * `<id>.<member>`: every published engine requests the server level exactly where its row grants it, so each gate's
 * grant is non-null exactly where the row grants the level.
 */
function serverLevelDifferingFromRow() {
  return PUBLISHED.flatMap(({ record, row }) =>
    (["serverLevelAtAdmission", "serverLevelAtCatalogChoice"] as const)
      .filter((member) => (record.grants[member] !== null) !== row.serverLevelWithoutDatabase)
      .map((member) => `${record.id}.${member}`),
  );
}

/** A request declaring Elasticsearch's API key pair, each half a secret its dialog draws, as its package does. */
const KEY_PAIR_DECLARED: ConnectionFieldRequest = {
  declaredFields: [
    { name: "apiKeyId", class: "secret", dialog: {} },
    { name: "apiKeySecret", class: "secret", dialog: {} },
  ],
};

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
    false,
  );
}

describe("control 3.49: Studio's grant of each policy and MCP claim", () => {
  test("for every published engine, each granted policy and MCP claim is its register row's, and no engine is refused at open", () => {
    const members = [
      "writeReach",
      "readsFileAccessPosture",
      "deniedFileAccessRefusal",
      "singleWriterFile",
      "readRootsRequired",
      "agentCredentialForm",
      "maskingExemptColumns",
      "exposable",
      "statementRead",
      "metadataReadChangesState",
      "agentCredentialRequired",
    ] as const;

    expect(members.flatMap((member) => differingFromRow(member))).toEqual([]);
    expect(
      PUBLISHED.filter(({ record }) => record.grants.ungrantedRefusals !== null).map(({ record }) => record.id),
    ).toEqual([]);
    // Vacuity over every published engine's grants: each claim compared holds values that differ from engine to engine.
    expectSomeNotAll(PUBLISHED_GRANTS.map((g) => g.writeReach === "open"));
    expectSomeNotAll(PUBLISHED_GRANTS.map((g) => g.maskingExemptColumns === null));
  });

  test("a write reach request is capped at the grant, and read open where no record exists", () => {
    const recordedGuarded = (writeReach: ComposedPolicyClaims["writeReach"]) =>
      grantOf(UNRECORDED, request({ writeReach }), rowWith(UNRECORDED, { writeReach: "guarded" }));
    const recordedNone = (writeReach: ComposedPolicyClaims["writeReach"]) =>
      grantOf(UNRECORDED, request({ writeReach }), rowWith(UNRECORDED, { writeReach: "none" }));

    expect(LIBREDB_ROW.grants.writeReach).toBe("open");
    expect(recordedGuarded("none").writeReach).toBe("guarded");
    expect(recordedGuarded("guarded").writeReach).toBe("guarded");
    expect(recordedGuarded("open").writeReach).toBe("open");
    expect(
      grantOf("libredb", request({ writeReach: "open" }), rowWith("libredb", { writeReach: "none" })).writeReach,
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
      const engine = row === undefined ? UNRECORDED : "libredb";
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
      const engine = row === undefined ? UNRECORDED : "libredb";
      const against = row === undefined ? null : rowWith(engine, { [claim]: row });

      expect(grantOf(engine, request({}, { [claim]: requested }), against)[claim]).toBe(granted);
    },
  );

  /**
   * The claim requests of a planted engine `id` whose declaration leaves `claim` of `segment` out (#3252), as the
   * projection composes them.
   */
  const leftOutRequests = (id: string, segment: "policy" | "mcp", claim: string): ClaimRequestEntry => {
    const [leftOut] = admittedManifest(id, (engine) => {
      delete engine[segment][claim];
    }).engines;
    if (leftOut === undefined) throw new Error(`the planted manifest of ${id} has no engine`);
    return projectClaimRequests([leftOut])[id];
  };
  /** `requested` with `claim` of `segment` stated as `value`. */
  const stating = (
    requested: ClaimRequestEntry,
    segment: "policy" | "mcp",
    claim: string,
    value: unknown,
  ): ClaimRequestEntry => ({ ...requested, [segment]: { ...requested[segment], [claim]: value } });
  // Each converted claim with its restrictive value, a looser value, the row grants under which that looser value is
  // granted, and the grant, with the open refusals, of a declaration leaving it out under that row and under none.
  const LEFT_OUT_CLAIMS = [
    ["policy.readsFileAccessPosture", true, false, { readsFileAccessPosture: false }, [true, null], [true, null]],
    ["policy.readRootsRequired", true, false, { readRootsRequired: false }, [true, null], [true, null]],
    ["mcp.metadataReadChangesState", true, false, { metadataReadChangesState: false }, [true, null], [true, null]],
    ["mcp.exposable", false, true, { exposable: true, agentCredentialRequired: false }, [false, null], [false, null]],
    ["mcp.statementRead", false, true, { statementRead: true }, [false, null], [false, null]],
    [
      "policy.singleWriterFile",
      false,
      true,
      { singleWriterFile: true },
      [false, UNGRANTED_SINGLE_WRITER_FILE_SENTENCE],
      [false, null],
    ],
    [
      "policy.maskingExemptColumns",
      null,
      PLANTED_MASKING_EXEMPTION,
      { maskingExemptColumns: PLANTED_MASKING_EXEMPTION },
      [null, null],
      [null, null],
    ],
  ] as const;

  test.each(LEFT_OUT_CLAIMS)(
    "a declaration that leaves %s out is granted what its restrictive value is granted, under a row and under none",
    (member, restrictive, loose, rowGrants, underRow, underNone) => {
      const [segment, claim] = member.split(".") as ["policy" | "mcp", string];
      const id = `acmeno${claim.toLowerCase()}`;
      const requested = leftOutRequests(id, segment, claim);
      // LibreDB's row, the base, grants one handle per file, which a planted engine does not request.
      const loosest = rowWith(UNRECORDED, { singleWriterFile: false, ...(rowGrants as Partial<RegisterGrants>) });
      const granted = (asked: ClaimRequestEntry, row: RegisterRow | null) => {
        const grants = grantOf(UNRECORDED, asked, row);
        return [grants[claim as keyof EngineGrants], grants.ungrantedRefusals];
      };

      // The composed request is the claim's absent reading, its restrictive value.
      const composed = (requested[segment] as unknown as Record<string, unknown>)[claim];
      expect(composed).toEqual(absentReading(`engines[].${member}` as AbsentReadingMember));
      expect(composed).toEqual(restrictive);
      for (const [row, expected] of [
        [loosest, underRow],
        [null, underNone],
      ] as const) {
        expect(granted(requested, row)).toEqual([...expected]);
        expect(grantOf(UNRECORDED, requested, row)).toEqual(
          grantOf(UNRECORDED, stating(requested, segment, claim, restrictive), row),
        );
      }
      // The row grants the looser value where the declaration states it, so the row is no vacuous subject.
      expect(granted(stating(requested, segment, claim, loose), loosest)[0]).toEqual(loose);
    },
  );

  test("a declaration that leaves its denied file access refusal out requests none: the grant is the row's refusal, null where the row refuses none, and core's own where no row exists", () => {
    const requested = leftOutRequests("acmenorefusal", "policy", "deniedFileAccessRefusal");
    const recorded = `Connections of this engine refuse a denied file access, as its record says ${crypto.randomUUID()}`;
    const refusalOf = (row: RegisterRow | null) => grantOf(UNRECORDED, requested, row).deniedFileAccessRefusal;

    expect(requested.policy.deniedFileAccessRefusal).toBeNull();
    expect(absentReading("engines[].policy.deniedFileAccessRefusal")).toBeNull();
    expect(refusalOf(rowWith(UNRECORDED, { deniedFileAccessRefusal: recorded }))).toBe(recorded);
    expect(refusalOf(rowWith(UNRECORDED, { deniedFileAccessRefusal: null }))).toBeNull();
    expect(refusalOf(null)).toBe(UNGRANTED_DENIED_FILE_ACCESS_SENTENCE);
  });

  test("an engine confines a denied handle exactly where its declaration requests no refusal of one, reviewed or not", () => {
    const leavesOut = leftOutRequests("acmeconfines", "policy", "deniedFileAccessRefusal");
    const refuses = request({ deniedFileAccessRefusal: "This engine cannot confine a handle." });
    const row = rowWith(UNRECORDED, { deniedFileAccessRefusal: "Connections of this engine require an administrator" });
    const confines = (requested: typeof refuses, reviewed: RegisterRow | null) =>
      grantOf(UNRECORDED, requested, reviewed).confinesDeniedFileAccess;

    expect(confines(leavesOut, row)).toBe(true);
    expect(confines(leavesOut, null)).toBe(true);
    expect(confines(refuses, row)).toBe(false);
  });

  test("a denied file access refusal requested keeps its own sentence, one offered against a record's refusal takes the record's, and one offered where no record exists takes core's own", () => {
    const own = "Connections of this engine refuse a denied file access for a reason of their own.";
    // A record that refuses a denied file access, crafted on libredb, whose committed row refuses none.
    const recorded = `Connections of this engine refuse a denied file access, as its record says ${crypto.randomUUID()}`;
    const refusing = rowWith("libredb", { deniedFileAccessRefusal: recorded });
    const refusalOf = (engine: string, deniedFileAccessRefusal: string | null, row = shippedRow(engine)) =>
      grantOf(engine, request({ deniedFileAccessRefusal }), row).deniedFileAccessRefusal;

    expect(LIBREDB_ROW.grants.deniedFileAccessRefusal).toBeNull();
    expect(refusalOf("libredb", own, refusing)).toBe(own);
    expect(refusalOf("libredb", own)).toBe(own);
    expect(refusalOf(UNRECORDED, own)).toBe(own);
    expect(refusalOf("libredb", null, refusing)).toBe(recorded);
    expect(refusalOf(UNRECORDED, null)).toBe(UNGRANTED_DENIED_FILE_ACCESS_SENTENCE);
    expect(refusalOf("libredb", null)).toBeNull();
    expect(UNGRANTED_DENIED_FILE_ACCESS_SENTENCE).toBe(
      "Connections of this engine require an administrator because Studio holds no grant that its provider confines file access for a caller whose file access is denied",
    );
  });

  test("a single-writer file request equal to its grant is read as granted, and any other request leaves the engine refused at every open, by name", () => {
    const of = (engine: string, singleWriterFile: boolean) => grantOf(engine, request({ singleWriterFile }));

    expect(LIBREDB_ROW.grants.singleWriterFile).toBe(true);
    expect(of("libredb", true)).toMatchObject({ singleWriterFile: true, ungrantedRefusals: null });
    expect(of(UNRECORDED, false)).toMatchObject({ singleWriterFile: false, ungrantedRefusals: null });
    for (const [engine, singleWriterFile] of [
      [UNRECORDED, true],
      ["libredb", false],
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
    const of = (engine: string, stateDirectory: StateDirectoryClaim, singleWriterFile = engine === "libredb") =>
      grantOf(engine, request({ singleWriterFile }), undefined, undefined, stateDirectory).ungrantedRefusals;

    // The embedded store requests the single-writer file its row grants, and an unrecorded engine none.
    for (const engine of [UNRECORDED, "libredb"]) {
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
    const of = (
      engine: string,
      agentCredentialForm: ComposedPolicyClaims["agentCredentialForm"],
      against: RegisterRow | null = shippedRow(engine),
    ) => grantOf(engine, request({ agentCredentialForm }), against).agentCredentialForm;
    const dedicated = rowWith(UNRECORDED, { agentCredentialForm: "dedicated-user" });

    // A null row crafted on the embedded store, whose committed row states none.
    const nullRow = rowWith("libredb", { agentCredentialForm: null });
    expect(of("libredb", "pair", nullRow)).toBeNull();
    expect(of(UNRECORDED, "dedicated-user", dedicated)).toBe("dedicated-user");
    expect(of("libredb", "none", nullRow)).toBe("none");
    expect(of("libredb", "token", nullRow)).toBe("none");
    expect(of(UNRECORDED, "pair", dedicated)).toBe("none");
    expect(of(UNRECORDED, "token", rowWith(UNRECORDED, { agentCredentialForm: "service-account-key" }))).toBe("none");
    expect(of(UNRECORDED, "pair")).toBe("none");
    expect(of(UNRECORDED, "token")).toBe("none");
  });

  test("a masking exemption request equal to the record's row is granted, and any other, or one with no record, is read as null", () => {
    const row = PLANTED_MASKING_EXEMPTION;
    const exempting = rowWith(UNRECORDED, { maskingExemptColumns: { ...row } });
    const of = (
      engine: string,
      maskingExemptColumns: ComposedPolicyClaims["maskingExemptColumns"],
      against: RegisterRow | null = shippedRow(engine),
    ) => grantOf(engine, request({ maskingExemptColumns }), against).maskingExemptColumns;

    expect(of(UNRECORDED, { column: row.column, reason: row.reason }, exempting)).toEqual(row);
    expect(of(UNRECORDED, { column: "^(?:acme_id|value)$", reason: row.reason }, exempting)).toBeNull();
    expect(of(UNRECORDED, { column: row.column, reason: "Another reason." }, exempting)).toBeNull();
    expect(of(UNRECORDED, null, exempting)).toBeNull();
    expect(of("libredb", { column: row.column, reason: row.reason })).toBeNull();
    expect(of("libredb", null)).toBeNull();
    expect(of(UNRECORDED, { column: row.column, reason: row.reason })).toBeNull();
  });

  test("an engine read as requiring an agent credential its seeds take none of is closed to MCP", () => {
    // Seeds that take a pair, requested and crafted on the embedded store, whose committed seeds take none.
    const open = request(
      { agentCredentialForm: "pair" },
      { exposable: true, agentCredentialRequired: true },
      { agentCredential: PAIR },
    );
    const seeds = { agentCredential: PAIR, agentCredentialForm: null };

    // Read as required, it stays exposed.
    expect(grantOf("libredb", open, rowWith("libredb", { ...seeds, agentCredentialRequired: true }))).toMatchObject({
      exposable: true,
      agentCredentialRequired: true,
    });
    // Seeds that take none: closed, whatever the request and the exposure record.
    expect(
      grantOf("libredb", open, rowWith("libredb", { agentCredentialRequired: true, agentCredential: null })),
    ).toMatchObject({ exposable: false, agentCredentialRequired: true });
    // A row of an engine with no row of its own: LibreDB's grants, whose seeds take no agent credential.
    expect(rowWith(UNRECORDED).grants.agentCredential).toBeNull();
    expect(grantOf(UNRECORDED, open, rowWith(UNRECORDED, { exposable: true }))).toMatchObject({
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
    expect(PUBLISHED_GRANTS.filter((g) => g.readOnlyEnforced !== (g.writeReach !== "open"))).toEqual([]);
    expectSomeNotAll(PUBLISHED_GRANTS.map((g) => g.readOnlyEnforced));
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

  test("each published engine's grants are frozen to their leaves", () => {
    const frozen = (value: unknown): boolean =>
      typeof value !== "object" || value === null || (Object.isFrozen(value) && Object.values(value).every(frozen));

    for (const { record } of PUBLISHED) {
      // The reviewed grammar is the record's own compiled statement grammar, by reference, whose patterns are not
      // frozen; every other member is frozen to its leaves.
      const { reviewedStatementGrammar, ...granted } = record.grants;
      expect([record.id, Object.isFrozen(record.grants), Object.values(granted).every(frozen)]).toEqual([
        record.id,
        true,
        true,
      ]);
      const reviewed = record.grants.reviewedGrammar ? record.statementGrammar : null;
      expect([record.id, reviewedStatementGrammar === reviewed]).toEqual([record.id, true]);
    }
    // A hand-made row's value is copied and frozen, never handed out.
    const row = { column: "^a$", reason: "Holds no protected value." };
    const granted = grantOf(
      "libredb",
      request({ maskingExemptColumns: { ...row } }),
      rowWith("libredb", {
        maskingExemptColumns: row,
      }),
    );
    expect(granted.maskingExemptColumns).toEqual(row);
    expect(granted.maskingExemptColumns).not.toBe(row);
    expect(Object.isFrozen(granted.maskingExemptColumns)).toBe(true);
    // Each engine's grants are frozen to their leaves, with a row and with none.
    expect(frozen(grantOf("libredb", BASE))).toBe(true);
    expect(frozen(grantOf(UNRECORDED, request()))).toBe(true);
  });
});

/** The schema's `declaredFieldName` pattern, the form of a host path field a declaration may name. */
function schemaDeclaredFieldNameForm(): string {
  const schema = JSON.parse(readFileSync(sdkSchemaFile(), "utf8")) as {
    $defs: { declaredFieldName: { pattern: string } };
  };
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

describe("control 3.49: Studio's grant of each connection claim", () => {
  test("for every published engine, each granted connection claim is its register row's, at each gate that reads it", () => {
    expect([
      ...differingFromRow("opensLocalFile"),
      ...differingFromRow("hostPathFields"),
      ...serverLevelDifferingFromRow(),
      ...differingFromRow("sshTunnel"),
      ...differingFromRow("agentCredential"),
    ]).toEqual([]);
    // Vacuity over every published engine's grants: each claim holds rows that differ from its restrictive value, and
    // none holds it everywhere.
    expectSomeNotAll(PUBLISHED_GRANTS.map((g) => g.opensLocalFile));
    expectSomeNotAll(PUBLISHED_GRANTS.map((g) => g.sshTunnel === null));
    expectSomeNotAll(PUBLISHED_GRANTS.map((g) => g.agentCredential === null));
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
      const engine = row === undefined ? UNRECORDED : "libredb";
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
    const planted = rowWith("libredb", { hostPathFields: Object.freeze([...PLANTED_HOST_PATH_FIELDS]) });
    const row = planted.grants.hostPathFields;

    // A request adding nothing to the record is the record's own row.
    expect(of("libredb", [], planted)).toBe(row);
    expect(of("libredb", [PLANTED_HOST_PATH_FIELDS[1]], planted)).toBe(row);
    // A request naming a field the record does not: the record's fields first, then the request's others.
    const certificate = rowWith("libredb", { hostPathFields: ["acmeCertificatePath"] });
    expect(of("libredb", ["acmeKeyPath"], certificate)).toEqual(["acmeCertificatePath", "acmeKeyPath"]);
    expect(of("libredb", ["acmeKeyPath", "acmeCertificatePath"], certificate)).toEqual([
      "acmeCertificatePath",
      "acmeKeyPath",
    ]);
    expect(of("libredb", [])).toEqual([]);
    // Every answer frozen.
    expect(Object.isFrozen(of("libredb", ["acmeKeyPath"], certificate))).toBe(true);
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
    const claims = request({ singleWriterFile: false }, {}, { hostPathFields: ["acmeCertificatePath"] });
    const granting = rowWith("libredb", {
      singleWriterFile: false,
      hostPathFields: ["acmeCertificatePath"],
      connectionFieldClasses: [{ field: "acmeCertificatePath", class: "identity" }],
    });
    const refusalOf = (declaredFields: ConnectionFieldRequest["declaredFields"], row: RegisterRow | null = granting) =>
      grantOf("libredb", claims, row, { declaredFields }).ungrantedRefusals;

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
        "libredb",
        request({ singleWriterFile: true }, {}, { hostPathFields: ["acmeCertificatePath"] }),
        granting,
        { declaredFields: [drawn("acmeCertificatePath")] },
      ).ungrantedRefusals,
    ).toBe(UNGRANTED_SINGLE_WRITER_FILE_SENTENCE);
    expect(
      grantOf(
        "libredb",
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
      grantOf("libredb", claims, row, { declaredFields: [operatorOnly("acmeCertificatePath", asked)] })
        .ungrantedRefusals;
    const rowGranting = (classes: RegisterGrants["connectionFieldClasses"]) =>
      rowWith("libredb", { hostPathFields: ["acmeCertificatePath"], connectionFieldClasses: classes });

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

  /** A server level an engine requests: its pluggable databases, each selected by `serviceName`. */
  const SERVICE_LEVEL = Object.freeze({
    field: "serviceName",
    label: "Pluggable database",
    labelPlural: "Pluggable databases",
  });
  const ALSO_LEVEL = Object.freeze({ ...SERVICE_LEVEL, alsoNamedBy: Object.freeze(["database"] as const) });
  /** The server level a declaration that leaves the member out requests, as the projection reads it (#3252). */
  const leftOutLevel = () => {
    const [leftOut] = admittedManifest("acmenolevel", (engine) => {
      delete (engine.connection as { serverLevel?: unknown }).serverLevel;
    }).engines;
    if (leftOut === undefined) throw new Error("the planted manifest of acmenolevel has no engine");
    return projectClaimRequests([leftOut]).acmenolevel.connection.serverLevel;
  };
  // A request is null, a declaration's server level left out as the projection requests it, or a record.
  const SERVER_LEVEL_CASES = [
    [null, false, null, null],
    [null, true, { field: null }, null],
    [null, undefined, { field: null }, null],
    ["left out", false, null, null],
    ["left out", true, { field: null }, null],
    ["left out", undefined, { field: null }, null],
    [SERVICE_LEVEL, false, { field: "serviceName" }, null],
    [SERVICE_LEVEL, true, { field: "serviceName" }, SERVICE_LEVEL],
    [SERVICE_LEVEL, undefined, { field: "serviceName" }, null],
    [ALSO_LEVEL, false, { field: "serviceName", alsoNamedBy: ["database"] }, null],
    [ALSO_LEVEL, true, { field: "serviceName", alsoNamedBy: ["database"] }, ALSO_LEVEL],
    [ALSO_LEVEL, undefined, { field: "serviceName", alsoNamedBy: ["database"] }, null],
  ] as const;

  test.each(SERVER_LEVEL_CASES)(
    "a server level request is read per gate: at governance admission the field its request names and the others it says name a database too, or no field where it requests none and its row grants the level or no row exists; at the choice of database the requested record only where its row grants it: request %p, record %p",
    (requested, row, atAdmission, atCatalogChoice) => {
      const engine = row === undefined ? UNRECORDED : "libredb";
      const against = row === undefined ? null : rowWith(engine, { serverLevelWithoutDatabase: row });
      const asked = requested === null ? null : requested === "left out" ? leftOutLevel() : { ...requested };
      const granted = grantOf(engine, request({}, {}, { serverLevel: asked }), against);

      expect([granted.serverLevelAtAdmission, granted.serverLevelAtCatalogChoice]).toEqual([
        atAdmission,
        atCatalogChoice,
      ]);
      // Each grant is frozen, and the record granted is a copy, never the request itself.
      expect(Object.isFrozen(granted.serverLevelAtAdmission ?? Object.freeze({}))).toBe(true);
      expect(Object.isFrozen(granted.serverLevelAtCatalogChoice ?? Object.freeze({}))).toBe(true);
      if (granted.serverLevelAtCatalogChoice !== null) expect(granted.serverLevelAtCatalogChoice).not.toBe(asked);
      for (const level of [granted.serverLevelAtAdmission, granted.serverLevelAtCatalogChoice]) {
        expect(Object.isFrozen(level?.alsoNamedBy ?? Object.freeze([]))).toBe(true);
        // A request that names no other field is granted without the member, never with an empty or undefined one.
        const asksAnother = asked !== null && Object.hasOwn(asked, "alsoNamedBy");
        expect(level !== null && Object.hasOwn(level, "alsoNamedBy")).toBe(level !== null && asksAnother);
      }
      if (granted.serverLevelAtCatalogChoice?.alsoNamedBy !== undefined) {
        expect(granted.serverLevelAtCatalogChoice.alsoNamedBy).not.toBe(asked?.alsoNamedBy);
      }
    },
  );

  test("a server level request that is neither null nor a record of three texts and a list of texts is refused by name", () => {
    const refusedLevel = (value: unknown, written: string) =>
      expect(() => grantOf(UNRECORDED, request({}, {}, { serverLevel: value as never }))).toThrow(
        `${UNRECORDED} requests connection.serverLevel ${written}, which is not a value of the claim`,
      );

    refusedLevel(true, "true");
    refusedLevel(false, "false");
    refusedLevel("database", '"database"');
    refusedLevel({ field: "database", label: "Database" }, '{"field":"database","label":"Database"}');
    refusedLevel(
      { field: 1, label: "Database", labelPlural: "Databases" },
      '{"field":1,"label":"Database","labelPlural":"Databases"}',
    );
    refusedLevel(["database"], '["database"]');
    refusedLevel(
      { field: "database", label: "Database", labelPlural: "Databases", alsoNamedBy: "serviceName" },
      '{"field":"database","label":"Database","labelPlural":"Databases","alsoNamedBy":"serviceName"}',
    );
    refusedLevel(
      { field: "database", label: "Database", labelPlural: "Databases", alsoNamedBy: ["serviceName", 1] },
      '{"field":"database","label":"Database","labelPlural":"Databases","alsoNamedBy":["serviceName",1]}',
    );
  });

  test("a declared connection field is granted its class only where the row grants that class, and secret otherwise", () => {
    const declaredFields: ConnectionFieldRequest["declaredFields"] = [
      drawn("brokerMode"),
      drawn("shownNote", "public"),
      drawn("tenantToken", "secret"),
      operatorOnly("plannedRoute"),
    ];
    const granting = rowWith("libredb", {
      connectionFieldClasses: [
        { field: "brokerMode", class: "identity" },
        { field: "shownNote", class: "identity" },
        { field: "tenantToken", class: "public" },
      ],
    });
    const classesOf = (row: RegisterRow | null, engine = "libredb") =>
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
    expect(classesOf(shippedRow("libredb")).map((granted) => granted.class)).toEqual([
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
      grantOf("libredb", BASE, shippedRow("libredb"), {
        declaredFields: [{ name: "brokerMode", class: "nested" as "secret", dialog: null }],
      }),
    ).toThrow(
      'libredb requests connection.declaredFields [{"name":"brokerMode","class":"nested","dialog":null}], which is not a value of the claim',
    );
    // A dialog that is neither an object nor null, or none stated, is refused the same way.
    expect(() =>
      grantOf("libredb", BASE, shippedRow("libredb"), {
        declaredFields: [{ name: "brokerMode", class: "identity" } as never],
      }),
    ).toThrow(
      'libredb requests connection.declaredFields [{"name":"brokerMode","class":"identity"}], which is not a value of the claim',
    );
  });

  test("a seed agent credential request equal to the record's row is granted as that row, and any other, or one with no record, is read as null", () => {
    // No legacy row names a superseding field since Elasticsearch moved into its provider package, so the row that
    // names the API key pair is LibreDB's, crafted to, beside a request that declares the pair for itself as
    // Elasticsearch's package does (#3309).
    const keyPair = { form: "pair" as const, supersededBy: ["apiKeyId", "apiKeySecret"] as const };
    const keyed = rowWith("libredb", { agentCredential: keyPair });
    const of = (
      engine: string,
      agentCredential: ConnectionClaims["agentCredential"],
      row: RegisterRow | null = shippedRow(engine),
    ) => grantOf(engine, request({}, {}, { agentCredential }), row, KEY_PAIR_DECLARED).agentCredential;
    const pair = { form: "pair" as const, supersededBy: [] };

    expect(of("libredb", keyPair, keyed)).toEqual(keyPair);
    expect<unknown>(of("libredb", pair)).toEqual(LIBREDB_ROW.grants.agentCredential);
    expect(of("libredb", { form: "secret", supersededBy: [] })).toBeNull();
    expect(of("libredb", pair, keyed)).toBeNull();
    expect(of("libredb", { form: "pair", supersededBy: ["apiKeySecret", "apiKeyId"] }, keyed)).toBeNull();
    expect(of("libredb", { form: "pair", supersededBy: ["apiKeyId"] }, keyed)).toBeNull();
    expect(of("libredb", { form: "pair", supersededBy: ["apiKeyId"] })).toBeNull();
    // A field no row's narrowed credential may hold, a connection field the form draws but never as text, reads null.
    expect(of("libredb", { form: "pair", supersededBy: ["connectionString"] })).toBeNull();
    expect(of("libredb", null)).toBeNull();
    // A row that grants no agent credential reads any request as null.
    expect(LIBREDB_ROW.grants.agentCredential).toBeNull();
    expect(of("libredb", pair)).toBeNull();
    expect(of(UNRECORDED, pair)).toBeNull();
    expect(of(UNRECORDED, null)).toBeNull();
  });

  test("a declaration that leaves its agent credential out requests none", () => {
    // The engine leaves the member out, an engine's only spelling of none (#3252).
    const [leftOut] = admittedManifest("acmenocredential", (engine) => {
      delete engine.connection.agentCredential;
    }).engines;
    if (leftOut === undefined) throw new Error("the planted manifest of acmenocredential has no engine");
    const requested = projectClaimRequests([leftOut]).acmenocredential.connection.agentCredential;
    expect(requested).toBeNull();
    expect(grantOf(UNRECORDED, request({}, {}, { agentCredential: requested }), null).agentCredential).toBeNull();
  });

  test("a declaration's seed agent credential request takes the form its form claim names", () => {
    // The manifest states no seed form: the request's form is the one the agent credential form claim names
    // (seedAgentCredentialForm), and the row grants it only where its own form is that one.
    const forms = [
      ["pair", "pair"],
      ["dedicated-user", "dedicated-pair"],
      ["token", "secret"],
      ["service-account-key", "secret"],
    ] as const;
    for (const [claim, form] of forms) {
      const id = `acmeseed${claim.replaceAll("-", "")}`;
      const [declared] = admittedManifest(id, (engine) => {
        engine.policy = { ...engine.policy, agentCredentialForm: claim };
        engine.connection.agentCredential = { supersededBy: [] };
      }).engines;
      if (declared === undefined) throw new Error(`the planted manifest of ${id} has no engine`);
      const requested = projectClaimRequests([declared])[id].connection.agentCredential;
      expect({ claim, requested }).toEqual({ claim, requested: { form, supersededBy: [] } });
      const granting = rowWith(UNRECORDED, { agentCredential: { form, supersededBy: [] } });
      const other = form === "secret" ? "pair" : "secret";
      const refusing = rowWith(UNRECORDED, { agentCredential: { form: other, supersededBy: [] } });
      const of = (row: RegisterRow) =>
        grantOf(UNRECORDED, request({}, {}, { agentCredential: requested }), row).agentCredential;
      expect({ claim, granted: of(granting) }).toEqual({ claim, granted: { form, supersededBy: [] } });
      expect({ claim, granted: of(refusing) }).toEqual({ claim, granted: null });
    }
  });

  test("a declaration that leaves its agent readings out requests none", () => {
    // The engine leaves the list out, an engine's only spelling of none (#3252), so a row granting a reading grants none.
    const [leftOut] = admittedManifest("acmenoreadings", (engine) => {
      delete engine.facets.agentReadings;
    }).engines;
    if (leftOut === undefined) throw new Error("the planted manifest of acmenoreadings has no engine");
    const requested = projectClaimRequests([leftOut]).acmenoreadings.facets.agentReadings;
    expect(requested).toEqual([]);
    expect(
      grantOf(
        UNRECORDED,
        request({}, {}, {}, { agentReadings: requested }),
        rowWith(UNRECORDED, { agentReadings: ["health"] }),
      ).agentReadings,
    ).toEqual([]);
  });

  test("an engine read as requiring an agent credential whose granted credential is null, or whose granted form is none, is closed to MCP", () => {
    // Seeds that take a pair, requested and crafted on the embedded store, whose committed seeds take none.
    const open = (policy: Partial<ComposedPolicyClaims> = {}, connection: Partial<ConnectionClaims> = {}) =>
      request(
        { agentCredentialForm: "pair", ...policy },
        { exposable: true, agentCredentialRequired: true },
        { agentCredential: PAIR, ...connection },
      );
    const required = rowWith("libredb", {
      agentCredentialRequired: true,
      agentCredential: PAIR,
      agentCredentialForm: null,
    });

    // Both granted: exposed as before.
    expect(grantOf("libredb", open(), required)).toMatchObject({ exposable: true, agentCredentialRequired: true });
    // A seed agent credential request the record does not grant: closed.
    expect(
      grantOf("libredb", open({}, { agentCredential: { form: "secret", supersededBy: [] } }), required),
    ).toMatchObject({
      exposable: false,
      agentCredentialRequired: true,
    });
    // A granted form of none refuses every agent acquisition: closed.
    expect(
      grantOf(
        "libredb",
        open({ agentCredentialForm: "none" }),
        rowWith("libredb", {
          agentCredentialRequired: true,
          agentCredential: PAIR,
          agentCredentialForm: "dedicated-user",
        }),
      ),
    ).toMatchObject({ exposable: false, agentCredentialForm: "none", agentCredentialRequired: true });
    // Not required: the form and the seed credential leave the exposure as granted.
    expect(grantOf("libredb", request({ agentCredentialForm: "none" }, { exposable: true }))).toMatchObject({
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
    refused({ serverLevel: wrong(true) }, "connection.serverLevel", "true");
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

    expect(() => grantOf("libredb", request(), rowWith("libredb", { writeReach: wrong("partial") }))).toThrow(
      'Studio\'s record of policy.writeReach holds "partial" for libredb, which is not a value of the claim',
    );
    expect(() =>
      grantOf("libredb", request(), rowWith("libredb", { hostPathFields: wrong(["ca_cert_path"]) })),
    ).toThrow(
      'Studio\'s record of connection.hostPathFields holds ["ca_cert_path"] for libredb, which is not a value of the claim',
    );
    // A request outside the vocabulary still names the request.
    expect(() => grantOf("libredb", request({ writeReach: wrong("partial") }))).toThrow(
      'libredb requests policy.writeReach "partial", which is not a value of the claim',
    );
  });
});

/** The schema's form and enum the agent mode claims are read in. */
function schemaAgentModeVocabularies(): { readonly statementLanguageForm: string; readonly agentReadings: string[] } {
  const schema = JSON.parse(readFileSync(sdkSchemaFile(), "utf8")) as {
    $defs: { statementLanguage: { pattern: string }; agentReading: { enum: string[] } };
  };
  return {
    statementLanguageForm: schema.$defs.statementLanguage.pattern,
    agentReadings: schema.$defs.agentReading.enum,
  };
}

describe("control 3.49: Studio's grant of each agent mode claim", () => {
  test("for every published engine, each granted agent mode claim is its register row's", () => {
    expect([...differingFromRow("statementLanguage"), ...differingFromRow("agentReadings")]).toEqual([]);
    // Vacuity over every published engine's grants: the rows hold languages and nulls, and empty and full readings.
    expectSomeNotAll(PUBLISHED_GRANTS.map((g) => g.statementLanguage === null));
    expectSomeNotAll(PUBLISHED_GRANTS.map((g) => g.agentReadings.length === 0));
  });

  const STATEMENT_LANGUAGE_CASES = [
    ["libredb", "sql", "sql", "sql"],
    ["libredb", "kubectl", "sql", null],
    ["libredb", null, "sql", null],
    ["libredb", "sql", null, null],
    ["libredb", null, null, null],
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
    const two = rowWith("libredb", { agentReadings: readings });

    // The row's order, whatever the request's.
    expect(of("libredb", ["health", "storage"], two)).toEqual(["storage", "health"]);
    // A request holding every reading of the row reads a copy of the row, frozen, never the row's own list.
    const all = of("libredb", [...CURATED_OPERATION_KINDS], two);
    expect(all).toEqual(["storage", "health"]);
    expect(all).not.toBe(readings);
    expect(Object.isFrozen(all)).toBe(true);
    // A reading the row lacks is never gained, and one the request drops is never kept.
    expect(of("libredb", ["sessions", "health"], two)).toEqual(["health"]);
    expect(of("libredb", ["sessions"], two)).toEqual([]);
    expect(of("libredb", [], two)).toEqual([]);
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
    // Each row of LEGACY_ROWS, LibreDB's among them since no legacy row is left after its move.
    const cases = Object.keys(LEGACY_ROWS).flatMap((type) =>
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
    expect(of("libredb", [...CURATED_OPERATION_KINDS], rowWith("libredb", { agentReadings: [] }))).toEqual([]);
    // No row: the empty list, whatever the request.
    expect(of(UNRECORDED, [...CURATED_OPERATION_KINDS])).toEqual([]);
    expect(Object.isFrozen(of(UNRECORDED, ["health"]))).toBe(true);
    // No register row: the empty list, even for an engine whose legacy row offers readings.
    expect(of("libredb", ["health"], null)).toEqual([]);
  });

  test("the statement language form is the schema's statementLanguage pattern, the agent reading vocabulary is the schema's agentReading enum, and the readings are CURATED_OPERATION_KINDS", () => {
    const schema = schemaAgentModeVocabularies();

    expect(STATEMENT_LANGUAGE_NAME_FORM.source).toBe(schema.statementLanguageForm);
    expect(STATEMENT_LANGUAGE_NAME_FORM.flags).toBe("");
    expect<readonly string[]>([...AGENT_READING_NAMES]).toEqual(schema.agentReadings);
    expect<readonly string[]>([...AGENT_READING_NAMES]).toEqual([...CURATED_OPERATION_KINDS]);
    expect(Object.isFrozen(AGENT_READING_NAMES)).toBe(true);
  });

  // "StatementLanguageRequest is a bundled engine's requested statement language as its literal type" left with
  // LibreDB's move: the generated request record keys no bundled engine, so no literal type is left to read (backlog
  // PP398).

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

describe("the register rows the grant reader reads", () => {
  test("grantEngineClaims refuses by name a register row of another engine", () => {
    expect(() => grantOf("libredb", request(), rowWith("acmeplanted"))).toThrow(
      "grantEngineClaims was handed the register row of acmeplanted for libredb",
    );
    // Vacuity: the same row keyed to the engine it is handed for is read.
    expect(grantOf("libredb", request(), rowWith("libredb")).writeReach).toBe(LIBREDB_ROW.grants.writeReach);
  });

  test("the test helpers refuse by name an id with no legacy row, never reading another engine's SQL text request", () => {
    expect(() => legacySqlText("postgress")).toThrow(
      "legacySqlText: postgress has no legacy row, so it has no legacy SQL text request",
    );
    expect(() => grantOf("postgress", request())).toThrow(
      "legacySqlText: postgress has no legacy row, so it has no legacy SQL text request",
    );
  });

  /** LibreDB's grants with its agent credential superseded by `fields`. */
  function supersededBy(...fields: string[]): RegisterGrants {
    return { ...LIBREDB_ROW.grants, agentCredential: { form: "pair", supersededBy: fields } };
  }

  test("a row's agent credential is refused by name where it names a superseding field a connection form does not draw as text and the engine does not declare", () => {
    const refusal = (field: string) =>
      `the grant register's row for libredb names "${field}" among the fields superseding its agent credential, which is neither a text field a connection form draws nor a field the engine declares for itself`;
    expect(() => grantOf("libredb", request(), rowWith("libredb", supersededBy("notAField")))).toThrow(
      refusal("notAField"),
    );
    // A connection field the dialog's own layout draws, never a text field the renderer saves.
    expect(() => grantOf("libredb", request(), rowWith("libredb", supersededBy("host")))).toThrow(refusal("host"));
    // A field another engine declares for itself (#3309) is no field of this one.
    expect(() => grantOf("libredb", request(), rowWith("libredb", supersededBy("apiKeyId")))).toThrow(
      refusal("apiKeyId"),
    );
    // A field the engine declares for itself supersedes, as Elasticsearch's API key pair does.
    expect(
      grantOf("libredb", request(), rowWith("libredb", supersededBy("password", "apiKeyId")), KEY_PAIR_DECLARED),
    ).toBeDefined();
  });
});

describe("Studio's grant of each SQL text claim", () => {
  /** A grammar digest of the form a row states, new on every call. */
  const digest = () => createHash("sha256").update(randomUUID()).digest("hex");
  /** A SQL text request: libredb's but for the members `changes` names. */
  const sqlText = (changes: Partial<SqlTextRequest> = {}): SqlTextRequest => ({
    ...legacySqlText("libredb"),
    ...changes,
  });
  /** The SQL text grants of libredb requesting `requested` against `row`, its other requests its bundled ones. */
  const sqlTextGrants = (requested: SqlTextRequest, row: RegisterRow | null) => {
    const granted = grantEngineClaims(
      "libredb",
      BASE,
      requested,
      languageDataOf("libredb"),
      { declaredFields: [] },
      row,
      { stated: false, shipped: true },
      false,
    );
    const { redaction, readsSqlText, confirmExemptForms, decidesAlone, reviewedGrammar } = granted;
    return {
      redaction,
      readsSqlText,
      confirmExemptForms,
      decidesAlone,
      reviewedGrammar,
      reviewedStatementGrammar: granted.reviewedStatementGrammar,
    };
  };
  const NAMES: StatementRedaction = { kind: "sql", nameQuote: '"' };
  const RESTRICTIVE = {
    redaction: { kind: "none" },
    readsSqlText: true,
    confirmExemptForms: [],
    decidesAlone: false,
    reviewedGrammar: false,
    reviewedStatementGrammar: null,
  } as const;

  test("a SQL text claim is granted from the engine's register row only for the grammar that row reviewed, and at its restrictive value otherwise", () => {
    const reviewed = digest();
    const loose = { readsSqlText: false, redaction: NAMES, grammar: requestedGrammar(reviewed) };
    const row = rowWith("libredb", {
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

    // The grammar the row reviewed: each claim is the more restrictive of the request and the row, and the grammar the
    // request carries is granted as the one reviewed, the same object.
    const granted = sqlTextGrants(sqlText({ ...loose, confirmExemptForms: forms }), row);
    expect(granted.reviewedStatementGrammar).toBe(PLANTED_GRAMMAR);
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
      reviewedStatementGrammar: PLANTED_GRAMMAR,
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
    const tight = rowWith("libredb", {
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
      reviewedStatementGrammar: PLANTED_GRAMMAR,
    });
    // Another grammar, a row that reviews none, and no row: every claim at its restrictive value.
    const all = sqlText({ ...loose, confirmExemptForms: forms });
    expect(sqlTextGrants(sqlText({ ...all, grammar: requestedGrammar(digest()) }), row)).toEqual(RESTRICTIVE);
    expect(sqlTextGrants(sqlText({ ...all, grammar: null }), row)).toEqual(RESTRICTIVE);
    // LibreDB's package states its statement language as data, which a row reviewing it would grant alone, so the row
    // here reviews neither the grammar nor the language.
    const unreviewing = rowWith("libredb", { ...row.grants, grammarSha256: null, languageSha256: null });
    expect(sqlTextGrants(sqlText({ ...all, grammar: null }), unreviewing)).toEqual(RESTRICTIVE);
    expect(sqlTextGrants(all, unreviewing)).toEqual(RESTRICTIVE);
    expect(sqlTextGrants(all, null)).toEqual(RESTRICTIVE);
  });

  test("an exempt form the request lists twice, in any letter case, is granted once, at its first place in the request", () => {
    const reviewed = digest();
    const row = rowWith("libredb", {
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
      sqlTextGrants(sqlText({ grammar: requestedGrammar(reviewed), confirmExemptForms: forms }), row)
        .confirmExemptForms,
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
      grants: { ...legacyRow("libredb").grants, statementLanguage: "sql", redaction, grammarSha256: reviewed },
    });
    const rowOf = (redaction: RegisterGrants["redaction"]) =>
      parseGrantRegister([packageRow(redaction)], []).rowFor({ package: pkg, engine: UNRECORDED });
    const redactionOf = (requested: StatementRedaction, row: RegisterRow | null, grammar = reviewed) =>
      grantEngineClaims(
        UNRECORDED,
        BASE,
        sqlText({ redaction: requested, grammar: requestedGrammar(grammar) }),
        languageDataOf(UNRECORDED),
        { declaredFields: [] },
        row,
        { stated: false, shipped: true },
        false,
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
      [{ grammar: { sha256: "ABC", compiled: PLANTED_GRAMMAR } }, 'sqlText.grammarSha256 "ABC"'],
      [{ grammar: { sha256: 1, compiled: PLANTED_GRAMMAR } }, "sqlText.grammarSha256 1"],
    ];
    for (const [changes, refusal] of cases) {
      expect(() =>
        grantEngineClaims(
          "libredb",
          BASE,
          sqlText(changes as Partial<SqlTextRequest>),
          languageDataOf("libredb"),
          { declaredFields: [] },
          legacyRow("libredb"),
          { stated: false, shipped: true },
          false,
        ),
      ).toThrow(`libredb requests ${refusal}, which is not a value of the claim`);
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
  /** The planted engine's requests: libredb's, requesting the statement language `acmeread`, no language of Studio's. */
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
        { readsSqlText: false, confirmExemptForms: FORMS, redaction: NAMES, grammar: requestedGrammar(GRAMMAR) },
        { languageSha256: requested as string | null },
        { declaredFields: [] },
        plantedRow({ languageSha256: reviewed }),
        { stated: false, shipped: true },
        false,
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
      false,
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
        false,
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
      { ...UNRECORDED_SQL_TEXT, grammar: requestedGrammar(digest()) },
      { languageSha256: reviewed },
      { declaredFields: [] },
      plantedRow({ grammarSha256: null, languageSha256: reviewed }),
      { stated: false, shipped: true },
      false,
    );
    expect([stating.readsSqlText, stating.decidesAlone, stating.reviewedGrammar]).toEqual([true, false, false]);
  });

  test("reviewedLanguage is true only where the row's digest is the digest of the data the engine states", () => {
    const reviewed = digest();
    const reviewedLanguage = (requested: string | null, row: RegisterRow | null) =>
      grantEngineClaims(
        UNRECORDED,
        REQUESTED,
        { readsSqlText: false, confirmExemptForms: FORMS, redaction: NAMES, grammar: requestedGrammar(GRAMMAR) },
        { languageSha256: requested },
        { declaredFields: [] },
        row,
        { stated: false, shipped: true },
        false,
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
    // Every published engine whose manifest states language data is reviewed under its register row; no other is.
    for (const { record } of PUBLISHED) {
      expect([record.id, record.grants.reviewedLanguage]).toEqual([record.id, record.statementLanguageData !== null]);
    }
    expectSomeNotAll(PUBLISHED.map(({ record }) => record.statementLanguageData !== null));
  });
});

describe("Studio's grant of an engine that leaves its statement language data out", () => {
  test("a declaration that leaves its statement language data out is granted what it was granted stating none: no language of its own data, and its text read as SQL", () => {
    // The engine speaks SQL, requests no statement language and leaves the data out, an engine's only spelling of none
    // (#3253); its row reviews its grammar, names the SQL language and reads its text as SQL, and reviews no language
    // data, so no language is granted without the request. The expected values are the ones the same planted engine
    // stating `statementLanguageData: null` was granted before the member became optional.
    const manifest = admittedManifest("acmenolanguage", (engine) => {
      delete (engine as Record<string, unknown>).statementLanguageData;
    });
    const [declared] = manifest.engines;
    if (declared === undefined) throw new Error("the planted manifest of acmenolanguage has no engine");
    expect(Object.hasOwn(declared, "statementLanguageData")).toBe(false);
    const pkg = admittedFor("acme-nolanguage", manifest);
    const { grammar } = declaredSqlTextRequest(declared);
    if (grammar === null) throw new Error("the planted manifest of acmenolanguage states no grammar");
    const row = packageRow(pkg, "acmenolanguage", {
      statementLanguage: "sql",
      readsSqlText: true,
      redaction: { kind: "sql", nameQuote: '"' },
      grammarSha256: grammar.sha256,
      languageSha256: null,
    });
    installServerCatalog(composeServerCatalog([pkg], [], STUDIO_GRANT_REGISTER.withPackageRows([row])));
    const answer = serverEngine("acmenolanguage");
    if (answer.kind !== "served") throw new Error(`answered ${answer.kind}`);
    const { grants, statementLanguageData, statementLanguageRow } = answer.engine;

    expect({
      statementLanguageData,
      statementLanguageRow,
      statementLanguage: grants.statementLanguage,
      requestsStatementLanguage: grants.requestsStatementLanguage,
      readsSqlText: grants.readsSqlText,
      decidesAlone: grants.decidesAlone,
      reviewedGrammar: grants.reviewedGrammar,
      reviewedLanguage: grants.reviewedLanguage,
    }).toEqual({
      statementLanguageData: null,
      statementLanguageRow: null,
      statementLanguage: null,
      requestsStatementLanguage: false,
      readsSqlText: true,
      decidesAlone: false,
      reviewedGrammar: true,
      reviewedLanguage: false,
    });
    forgetServerCatalog();
  });
});

describe("Studio's grant of an engine whose pinned segments leave a member out", () => {
  /** A planted engine's declaration as its manifest states it, each segment a record the edits below may change. */
  type Planted = Record<string, Record<string, Record<string, unknown>>>;
  /**
   * The grants of planted engine `id`, whose manifest is the minimal one changed by `stated`, under a register row that
   * grants it `grants` and states the two digests `engineDigests` takes of the minimal manifest changed by `reviewed`:
   * the text the row reviewed.
   */
  const grantedUnder = (
    id: string,
    reviewed: (engine: Planted) => void,
    stated: (engine: Planted) => void,
    grants: Partial<RegisterGrants>,
  ): EngineGrants => {
    const reviewedEngine = admittedManifest(id, (engine) => reviewed(engine as unknown as Planted)).engines[0];
    const manifest = admittedManifest(id, (engine) => stated(engine as unknown as Planted));
    if (reviewedEngine === undefined) throw new Error(`the planted manifest of ${id} has no engine`);
    const pkg = admittedFor(`${id}-package`, manifest);
    const row = packageRow(pkg, id, { ...grants, ...engineDigests(reviewedEngine) });
    installServerCatalog(composeServerCatalog([pkg], [], STUDIO_GRANT_REGISTER.withPackageRows([row])));
    const answer = serverEngine(id);
    forgetServerCatalog();
    if (answer.kind !== "served") throw new Error(`answered ${answer.kind}`);
    return answer.engine.grants;
  };
  const FORMS = [["DROP", "SNAPSHOT"]];
  const grammarOf = (engine: Planted): Record<string, unknown> => engine.sqlText?.grammar as Record<string, unknown>;

  test("a declaration that leaves its exempt forms out requests none and is granted none", () => {
    const manifest = admittedManifest("acmenoexempt");
    const [declared] = manifest.engines;
    if (declared === undefined) throw new Error("the planted manifest of acmenoexempt has no engine");
    expect(Object.hasOwn(declared.sqlText?.grammar ?? {}, "confirmExemptForms")).toBe(false);
    expect(declaredSqlTextRequest(declared).confirmExemptForms).toEqual([]);

    // Its row reviewed this very grammar and lists an exempt form: none is granted, since none is requested.
    const grants = grantedUnder(
      "acmenoexempt",
      () => {},
      () => {},
      { confirmExemptForms: FORMS },
    );
    expect([grants.reviewedGrammar, grants.confirmExemptForms]).toEqual([true, []]);
  });

  test("a row grants a language only for the data whose digest it states: data that states safetyAnalysis where the reviewed text left it out is unreviewed and granted no language", () => {
    // The planted engine requests the language its data names, so a reviewed row grants it.
    const requestingAcmeql = (engine: Planted) => {
      withStatementLanguageData(engine as never);
      (engine as Record<string, unknown>).agent = { statementLanguage: "acmeql" };
    };
    const languageGrants = (stated: (engine: Planted) => void) => {
      const { statementLanguage, reviewedLanguage } = grantedUnder(
        "acmeanalysed",
        (engine) => requestingAcmeql(engine),
        (engine) => {
          requestingAcmeql(engine);
          stated(engine);
        },
        { statementLanguage: "acmeql", decidesAlone: true },
      );
      return { statementLanguage, reviewedLanguage };
    };

    // The reviewed text itself is granted its language.
    expect(languageGrants(() => {})).toEqual({ statementLanguage: "acmeql", reviewedLanguage: true });
    expect(
      languageGrants((engine) => {
        const confirmation = engine.statementLanguageData?.confirmation;
        if (confirmation === undefined) throw new Error("the planted engine states no confirmation");
        (confirmation as Record<string, unknown>).safetyAnalysis = true;
      }),
    ).toEqual({ statementLanguage: null, reviewedLanguage: false });
  });

  test("a grammar that states an exempt form the reviewed text left out is unreviewed and granted no exempt form", () => {
    const grants = grantedUnder(
      "acmeexempting",
      () => {},
      (engine) => (grammarOf(engine).confirmExemptForms = FORMS),
      { confirmExemptForms: FORMS },
    );

    expect([grants.reviewedGrammar, grants.confirmExemptForms]).toEqual([false, []]);
    // The same row over the text it reviewed, stating the form, grants it.
    const reviewedStating = grantedUnder(
      "acmeexempting",
      (engine) => (grammarOf(engine).confirmExemptForms = FORMS),
      (engine) => (grammarOf(engine).confirmExemptForms = FORMS),
      { confirmExemptForms: FORMS },
    );
    expect([reviewedStating.reviewedGrammar, reviewedStating.confirmExemptForms]).toEqual([true, FORMS]);
  });

  test("a grammar that leaves out a confirm form the reviewed text stated is unreviewed", () => {
    const stating = (engine: Planted) => (grammarOf(engine).confirmForms = [["PURGE", "WIDGET"]]);

    expect(grantedUnder("acmeconfirming", stating, () => {}, {}).reviewedGrammar).toBe(false);
    expect(grantedUnder("acmeconfirming", stating, stating, {}).reviewedGrammar).toBe(true);
  });
});

describe("control 3.49: Studio's grant of an engine whose manifest grant leaves a member out", () => {
  /** The members a manifest's grant may leave out where it grants nothing for them (#3253). */
  const LEFT_OUT = [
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
  type LeftOut = (typeof LEFT_OUT)[number];
  type EngineEdit = NonNullable<Parameters<typeof admittedManifest>[1]>;
  type ManifestEdit = NonNullable<Parameters<typeof admittedManifest>[3]>;
  /** The absent reading of grant member `member`. */
  const noneOf = (member: LeftOut): unknown =>
    absentReading(`engines[].grants.grants.${member}` as AbsentReadingMember);
  /** A register row's grants with every member a manifest's grant may leave out removed. */
  const keptOf = (grants: Partial<RegisterGrants>): Record<string, unknown> =>
    Object.fromEntries(Object.entries(grants).filter(([member]) => !(LEFT_OUT as readonly string[]).includes(member)));
  /** The members of `packageRow`'s grants a manifest's grant states whatever it leaves out. */
  const KEPT = keptOf(packageRow({ name: "acme", version: "1.0.0", digest: "sha256:0" }, "acme").grants);

  /**
   * Planted engine `id` edited by `edit`, its manifest by `editManifest`, whose manifest's grant states `grant`: the
   * admitted package, the rows `manifestGrantRows` builds from the manifest, and the digests of the engine's own text.
   */
  const planted = (id: string, edit: EngineEdit, grant: Record<string, unknown>, editManifest?: ManifestEdit) => {
    const manifest = admittedManifest(
      id,
      (engine) => {
        edit(engine);
        (engine as Record<string, unknown>).grants = { grants: structuredClone(grant) };
      },
      [],
      editManifest,
    );
    const pkg = admittedFor(`${id}-package`, manifest);
    return { pkg, rows: manifestGrantRows(pkg, manifest) };
  };
  /** The digests of planted engine `id` edited by `edit`, as a row that reviewed its text states them. */
  const digestsOf = (id: string, edit: EngineEdit, editManifest?: ManifestEdit) => {
    const [engine] = admittedManifest(id, edit, [], editManifest).engines;
    if (engine === undefined) throw new Error(`the planted manifest of ${id} has no engine`);
    return engineDigests(engine);
  };
  /** The record Studio serves engine `id` of `pkg` under the package rows `rows`, none for no row. */
  const served = (
    pkg: ReturnType<typeof admittedFor>,
    id: string,
    rows: readonly RegisterPackageRow[],
  ): EngineRecord => {
    installServerCatalog(composeServerCatalog([pkg], [], STUDIO_GRANT_REGISTER.withPackageRows([...rows])));
    const answer = serverEngine(id);
    forgetServerCatalog();
    if (answer.kind !== "served") throw new Error(`answered ${answer.kind}`);
    return answer.engine;
  };

  test("a manifest grant that leaves all sixteen members out is read as the register row that states each at its none", () => {
    const { pkg, rows } = planted("acmefewest", withLoosestClaims, KEPT);
    const statingNones = packageRow(pkg, "acmefewest");

    expect(LEFT_OUT.map((member): unknown[] => [member, statingNones.grants[member]])).toEqual(
      LEFT_OUT.map((member) => [member, noneOf(member)]),
    );
    expect(rows).toEqual([statingNones]);
    expect(served(pkg, "acmefewest", rows).grants).toEqual(served(pkg, "acmefewest", [statingNones]).grants);
  });

  /** The text field `acmeRegion` the engine declares for itself, asking to be stored as identity. */
  const REGION = withDeclaredFields([{ name: "acmeRegion", class: "identity", cacheKey: false }]);
  const languageData: EngineEdit = (engine) => withStatementLanguageData(engine);
  const metadataEndpoint = withMetadataEndpoint("ACME_METADATA_OPT_IN", null, "169.254.169.254");
  const nothing: EngineEdit = () => {};
  /**
   * Each member: the request the planted engine makes, the grant members stated beside it whatever it leaves out (a
   * function of the digests of the engine's own text), the value that grants it, the output it moves, that output
   * where the member is left out, and whether an engine with no row reads the same there; a member no row decides
   * otherwise is a host fact.
   */
  const MEMBERS: readonly (readonly [
    LeftOut,
    EngineEdit,
    ManifestEdit | undefined,
    (digests: ReturnType<typeof engineDigests>) => Record<string, unknown>,
    unknown,
    (record: EngineRecord) => unknown,
    unknown,
  ])[] = [
    [
      "singleWriterFile",
      withLoosestClaims,
      undefined,
      () => ({}),
      true,
      ({ grants }) => [grants.singleWriterFile, grants.ungrantedRefusals],
      [false, UNGRANTED_SINGLE_WRITER_FILE_SENTENCE],
    ],
    [
      "maskingExemptColumns",
      withLoosestClaims,
      undefined,
      () => ({}),
      { column: "^acme_id$", reason: "An opaque id no rule needs to mask." },
      ({ grants }) => grants.maskingExemptColumns,
      null,
    ],
    // MCP exposes an engine that requires an agent credential only beside one, so the row requires none.
    [
      "exposable",
      withLoosestClaims,
      undefined,
      () => ({ agentCredentialRequired: false }),
      true,
      ({ grants }) => grants.exposable,
      false,
    ],
    ["statementRead", withLoosestClaims, undefined, () => ({}), true, ({ grants }) => grants.statementRead, false],
    [
      "hostPathFields",
      withHostPathFields(),
      undefined,
      () => ({ connectionFieldClasses: hostPathGrants().connectionFieldClasses }),
      [...PLANTED_HOST_PATH_FIELDS],
      ({ offers }) => offers.hostFiles,
      false,
    ],
    [
      "agentCredential",
      withLoosestClaims,
      undefined,
      () => ({}),
      { form: "pair", supersededBy: [] },
      ({ grants }) => grants.agentCredential,
      null,
    ],
    [
      "statementLanguage",
      withLoosestClaims,
      undefined,
      () => ({}),
      "sql",
      ({ grants }) => grants.statementLanguage,
      null,
    ],
    ["agentReadings", withLoosestClaims, undefined, () => ({}), ["sessions"], ({ grants }) => grants.agentReadings, []],
    [
      "catalogReadCommandShaped",
      withLoosestClaims,
      undefined,
      () => ({}),
      true,
      ({ grants }) => grants.catalogReadCommandShaped,
      false,
    ],
    [
      "servesOneSession",
      nothing,
      undefined,
      () => ({}),
      "The tree reads the editor's session.",
      ({ grants }) => grants.servesOneSession,
      null,
    ],
    ["agentExecution", nothing, undefined, () => ({}), true, ({ grants }) => grants.agentExecution, false],
    [
      "confirmExemptForms",
      (engine) => {
        const { grammar } = engine.sqlText as { grammar: Record<string, unknown> };
        grammar.confirmExemptForms = [["DROP", "SNAPSHOT"]];
      },
      undefined,
      ({ grammarSha256 }) => ({ grammarSha256 }),
      [["DROP", "SNAPSHOT"]],
      ({ grants }) => grants.confirmExemptForms,
      [],
    ],
    [
      "decidesAlone",
      languageData,
      undefined,
      (digests) => ({ ...digests }),
      true,
      ({ grants }) => grants.decidesAlone,
      false,
    ],
    [
      "languageSha256",
      languageData,
      undefined,
      ({ grammarSha256 }) => ({ grammarSha256 }),
      "the digest of the engine's own data",
      ({ grants }) => grants.reviewedLanguage,
      false,
    ],
    [
      "connectionFieldClasses",
      REGION,
      undefined,
      () => ({}),
      [{ field: "acmeRegion", class: "identity" }],
      ({ grants }) => grants.connectionFieldClasses.find(({ field }) => field === "acmeRegion")?.class,
      "secret",
    ],
    ["metadataEndpoint", nothing, metadataEndpoint, () => ({}), true, ({ grants }) => grants.metadataEndpoint, false],
  ];

  test("the table names each member a grant may leave out once", () => {
    expect(MEMBERS.map(([member]) => member)).toEqual([...LEFT_OUT]);
  });

  test.each(MEMBERS)(
    "a grant that leaves %s out grants what its none granted, and what no row grants where the member matters",
    (member, edit, editManifest, beside, granting, output, leftOutOutput) => {
      const id = `acme${member.toLowerCase()}`;
      const digests = digestsOf(id, edit, editManifest);
      const stated = granting === "the digest of the engine's own data" ? digests.languageSha256 : granting;
      const grant = { ...KEPT, ...beside(digests) };
      const leftOut = planted(id, edit, grant, editManifest);
      const grantingRows = planted(id, edit, { ...grant, [member]: stated }, editManifest);
      const statingNone = packageRow(leftOut.pkg, id, {
        ...grant,
        [member]: noneOf(member),
      } as Partial<RegisterGrants>);

      // The left-out member is written at its none: the row is the one that states it.
      expect(leftOut.rows).toEqual([statingNone]);
      expect(output(served(leftOut.pkg, id, leftOut.rows))).toEqual(leftOutOutput);
      expect(output(served(leftOut.pkg, id, [statingNone]))).toEqual(leftOutOutput);
      // An engine with no row reads the same.
      expect(output(served(leftOut.pkg, id, []))).toEqual(leftOutOutput);
      // The member matters: stated at a value that grants, the output moves.
      expect(output(served(grantingRows.pkg, id, grantingRows.rows))).not.toEqual(leftOutOutput);
    },
  );

  test("an engine with a granted host path field whose grant leaves connectionFieldClasses out is refused at every open, where no row offers no host file", () => {
    const id = "acmehostpaths";
    const { pkg, rows } = planted(id, withHostPathFields(), { ...KEPT, hostPathFields: [...PLANTED_HOST_PATH_FIELDS] });
    const leftOut = served(pkg, id, rows);
    const statingNone = served(pkg, id, [
      packageRow(pkg, id, { hostPathFields: [...PLANTED_HOST_PATH_FIELDS], connectionFieldClasses: [] }),
    ]);
    const noRow = served(pkg, id, []);

    // Stricter than no row, as the row stating no field class is: the row's host files stand, and every open is refused.
    expect(leftOut.grants).toEqual(statingNone.grants);
    expect(leftOut.grants.ungrantedRefusals).toBe(UNGRANTED_HOST_PATH_SENTENCE);
    expect([noRow.grants.ungrantedRefusals, noRow.offers.hostFiles]).toEqual([null, false]);
  });

  test("a grant that leaves languageSha256 out reviews no statement language data: an engine that states data is granted no language under it, and an engine that states none keeps the SQL language its row grants", () => {
    // An engine stating data and requesting its language: a grant that leaves the digest out reviews no data, so its
    // language is not granted, and a grant of that language beside no digest is refused by the register.
    const requestingAcmeql: EngineEdit = (engine) => {
      withStatementLanguageData(engine);
      (engine as Record<string, unknown>).agent = { statementLanguage: "acmeql" };
    };
    const id = "acmestating";
    const { grammarSha256 } = digestsOf(id, requestingAcmeql);
    const stating = planted(id, requestingAcmeql, { ...KEPT, grammarSha256 });
    const record = served(stating.pkg, id, stating.rows);
    expect([record.grants.statementLanguage, record.grants.reviewedLanguage]).toEqual([null, false]);
    const granting = planted(id, requestingAcmeql, { ...KEPT, grammarSha256, statementLanguage: "acmeql" });
    expect(registerRefusals(granting.rows, []).map(({ rule, pointer }) => [rule, pointer])).toEqual([
      ["package-language-unreviewed", "/0/grants/languageSha256"],
    ]);

    // An engine stating no data whose row grants SQL: a left-out digest is the review of no data, so SQL stands.
    const sql = planted("acmesql", withLoosestClaims, { ...KEPT, statementLanguage: "sql" });
    const sqlRecord = served(sql.pkg, "acmesql", sql.rows);
    expect([sqlRecord.grants.statementLanguage, sqlRecord.grants.reviewedLanguage]).toEqual(["sql", false]);
  });
});

describe("control 3.49: Studio's grant of the agent overlay's command-shaped catalog read", () => {
  /** The claim's dotted member, as a refusal names it. */
  const CLAIM = "agent.overlay.dialect.catalogRead.commandShaped";

  /** A package engine `id` whose declaration requests its catalog read as a command where `asked` is true. */
  const commandShapedManifest = (id: string, asked: boolean) =>
    admittedManifest(id, (engine) => {
      withLoosestClaims(engine);
      const agent = engine.agent as { overlay: { dialect: { catalogRead: { commandShaped?: true } } } };
      // A catalog read that claims no command leaves the claim out, its one spelling (#3252).
      if (asked) agent.overlay.dialect.catalogRead.commandShaped = true;
      else delete agent.overlay.dialect.catalogRead.commandShaped;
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
        "libredb",
        request({}, {}, {}, {}, { catalogReadCommandShaped: asked }),
        rowWith("libredb", { catalogReadCommandShaped: row }),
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
      expect(() => grantOf("libredb", request({}, {}, {}, {}, { catalogReadCommandShaped: value as never }))).toThrow(
        `libredb requests ${CLAIM} ${JSON.stringify(value)}, which is not a value of the claim`,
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
      [],
    );
    const catalog = composeServerCatalog([asking, silent, bare], [], register);
    expect(
      ["acmeasking", "acmesilent", "acmebare"].map((id) => catalog.engines.get(id)?.grants.catalogReadCommandShaped),
    ).toEqual([true, false, false]);
  });

  test("for every published engine, the granted catalogReadCommandShaped is its manifest's request and its register row's review", () => {
    const requests = projectClaimRequests(
      publishedPackagesAdmitted().admitted.flatMap(({ manifest }) => manifest.engines),
    );
    const asked = PUBLISHED.filter(({ record }) => requests[record.id]?.agent.catalogReadCommandShaped === true);
    const reviewed = PUBLISHED.filter(({ row }) => row.catalogReadCommandShaped);
    const granted = PUBLISHED.filter(({ record }) => record.grants.catalogReadCommandShaped);

    // Vacuity: some published engine requests the claim, and not every one.
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.length).toBeLessThan(PUBLISHED.length);
    expect(granted).toEqual(asked.filter((engine) => reviewed.includes(engine)));
    expect(BASE.agent.catalogReadCommandShaped).toBe(false);
  });
});

describe("the statement language an engine requests", () => {
  test("requestsStatementLanguage is the request whatever the row, and every published engine requests a language exactly where its row grants one", () => {
    for (const row of [
      rowWith("libredb", { statementLanguage: "sql" }),
      rowWith("libredb", { statementLanguage: null }),
      null,
    ]) {
      expect(
        grantOf("libredb", request({}, {}, {}, {}, { statementLanguage: "sql" }), row).requestsStatementLanguage,
      ).toBe(true);
      expect(
        grantOf("libredb", request({}, {}, {}, {}, { statementLanguage: null }), row).requestsStatementLanguage,
      ).toBe(false);
    }
    // A request the row does not grant: requested, and no language granted.
    const ungranted = grantOf("libredb", request({}, {}, {}, {}, { statementLanguage: "acmeql" }));
    expect([ungranted.requestsStatementLanguage, ungranted.statementLanguage]).toEqual([true, null]);

    const mismatched = PUBLISHED_GRANTS.filter((grants) => {
      const granted = grants.statementLanguage !== null;
      return grants.requestsStatementLanguage !== granted || grants.agentExecution !== granted;
    });
    expect(mismatched).toEqual([]);
    // Vacuity: some published engines request a language and some do not.
    expectSomeNotAll(PUBLISHED_GRANTS.map((g) => g.requestsStatementLanguage));
  });
});

describe("control 3.49: the claims of an admitted provider package's engine", () => {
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
      confinesDeniedFileAccess: true,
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
      serverLevelAtAdmission: { field: null },
      serverLevelAtCatalogChoice: null,
      sshTunnel: UNGRANTED_SSH_TUNNEL_SENTENCE,
      agentCredential: null,
      connectionFieldClasses: [],
      metadataEndpoint: false,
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
      reviewedStatementGrammar: null,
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
   * Every value the grant reader imports, `<name> from <specifier>`, with its role. The register is its one imported
   * input, the request reaching it as arguments, and the field-name vocabulary names no grant of any engine. A new value
   * import fails until it is listed here with its role.
   */
  const GRANT_READER_INPUTS: Readonly<Record<string, string>> = {
    "readGrantRegister from @/lib/grant-register": "the register: its reader",
    "BODY_CONNECTION_FIELDS from ./connection-fields":
      "the field names a row's superseding fields are narrowed to, keyed by no engine",
  };

  /** Each input not on `GRANT_READER_INPUTS`, by name. */
  function unlisted(inputs: readonly Input[]): readonly string[] {
    return inputs.map(({ input }) => input).filter((input) => !Object.hasOwn(GRANT_READER_INPUTS, input));
  }

  const readerText = () => readFileSync(path.join(import.meta.dir, "../../..", GRANT_READER), "utf8");

  test("the grant reader's only inputs are the request and the register: it imports no module that exports an engine-keyed record", async () => {
    const inputs = await valueInputs(GRANT_READER, readerText());

    expect(unlisted(inputs)).toEqual([]);
    expect(inputs.map(({ input }) => input).sort()).toEqual(Object.keys(GRANT_READER_INPUTS).sort());
  });

  test("the inputs scan finds a value import, a re-export and a dynamic import by name, and passes over a type-only import", async () => {
    const planted = (line: string) => valueInputs(GRANT_READER, `${line}\n${readerText()}`);
    const input = "PLANTED_REDACTION from ./planted-claims";

    const imported = await planted('import { PLANTED_REDACTION } from "./planted-claims";');
    expect(unlisted(imported)).toEqual([input]);

    const reexported = await planted('export { PLANTED_REDACTION } from "./planted-claims";');
    expect(unlisted(reexported)).toEqual([input]);

    expect(unlisted(await planted('import type { PlantedRedaction } from "./planted-claims";'))).toEqual([]);
    expect(unlisted(await planted('const r = await import("./confirmation-claim-review");'))).toEqual([
      'import("./confirmation-claim-review")',
    ]);
    // Vacuity: the real module's parse holds the register's reader.
    expect((await valueInputs(GRANT_READER, readerText())).map(({ input }) => input)).toContain(
      "readGrantRegister from @/lib/grant-register",
    );
  });
});

/**
 * Whether `value` is keyed by engine by its shape, frozen or not: a non-empty list or set whose every member is a
 * shipped engine id, a package engine's included, a non-empty map whose every key is one, or a non-empty object whose
 * every own key is one.
 */
function engineKeyed(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const shipped = new Set<string>(shippedEngineIds());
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
  test("claim-grants exports no engine-keyed projection", () => {
    expect(engineKeyedExports(claimGrants)).toEqual([]);
    // Vacuity: the shape passes over a vocabulary that holds no engine id.
    expect(engineKeyed(claimGrants.AGENT_READING_NAMES)).toBe(false);
    // The shape is read whether or not the value is frozen, and a value keyed by some engines is keyed by engine too:
    // a table, a list, a set and a map are each found, and a value holding a name that is no engine id is not.
    expect(
      engineKeyedExports({
        frozenTable: Object.freeze(Object.fromEntries(shippedEngineIds().map((engine) => [engine, "open"]))),
        table: Object.fromEntries(shippedEngineIds().map((engine) => [engine, "open"])),
        someEngines: { libredb: 1 },
        list: [...shippedEngineIds()],
        set: new Set(["libredb"]),
        map: new Map([["libredb", 1]]),
        mixed: { libredb: 1, rowFor: 2 },
        mixedList: ["libredb", "sql"],
        empty: {},
        emptyList: [],
        reader: claimGrants.grantEngineClaims,
        sentence: "libredb",
      }),
    ).toEqual(["frozenTable", "list", "map", "set", "someEngines", "table"]);
  });
});
