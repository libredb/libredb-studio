/**
 * The server's confirmation of a run reads a claim that loosens the gate only where the engine's register row grants it
 * for the grammar that row reviewed, and asks about every statement of an engine whose grammar its row did not review,
 * on every route it serves: `POST /api/db/query`, `POST /api/db/multi-query` and `POST /api/db/transaction` with
 * `action: "query"`.
 *
 * The ungranted requests are planted, since no shipped declaration makes one, each a planted SQL package engine
 * composed into one catalog with its own register row (`plantedEngine`): an exempt form is a grammar requesting
 * `DELETE FROM` exempt, which its row reviews and grants no exemption; a text-not-SQL claim is a declared SQL text
 * with `readsSqlText: false`, which its row reviews and does not grant; and a grammar no row reviews is one whose row
 * states no grammar digest. LibreDB's generated SQL text, which held the first two before LibreDB moved into its
 * provider package (#3182), was planted through a mock of the generated module; a package engine's record is composed
 * from its own declaration, so the plants are declarations now. Only what answers before a provider is replaced: the
 * session, the connection resolution, the legacy provider's entry points, the query route's open of the editor's
 * session and the query event insert.
 *
 * An ungranted decides-alone claim of a statement language row has no case here. It shows only on a statement the SQL
 * reading asks about and the row alone would run, and that statement asks with or without the row, so a route case
 * could not tell whether the route read the engine record's row at all; no statement the SQL reading runs tells a
 * granted claim from an ungranted one. The gate's reading of the record's row, never the connection's type, is held by
 * "the gate reads the record's statement language row and never the connection's type, for a legacy and a package
 * engine alike" in tests/unit/lib/api/run-confirmation.test.ts.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { parseGrantRegister } from "@libredb/grant-register";
import type { RegisterPackageRow } from "@libredb/grant-register";
import { grammarSha256 } from "@/lib/db/grammar-digest";
import { forgetServerCatalog, installServerCatalog, servedEngineRecord } from "@/lib/db/server-catalog";
import { type AdmittedForCatalog, composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { LEGACY_ENGINE_IDS } from "@/lib/provider-host/legacy-adapter/identity";
import { admittedFor, admittedManifest, generatedDigest, packageRow } from "../../helpers/package-catalog";
import { plantedEngineId } from "../../helpers/generator-engine";

/** The SQL text member of a planted engine's declaration, which a plant changes in place. */
type SqlText = { readsSqlText: boolean; grammar: Record<string, unknown> };

/**
 * A planted SQL package engine whose declared SQL text `plant` changes, admitted with a register row that reviews the
 * planted grammar unless `reviewed` is false, and grants nothing beyond the restrictive values: its id, its admitted
 * package and that row.
 */
function plantedEngine(
  plant: (sqlText: SqlText) => void,
  reviewed = true,
): { readonly id: string; readonly pkg: AdmittedForCatalog; readonly row: RegisterPackageRow } {
  const id = plantedEngineId();
  const manifest = admittedManifest(id, (engine) => plant(engine.sqlText as unknown as SqlText));
  const pkg = admittedFor(`acme-sql-${randomUUID()}`, manifest, {
    version: `1.0.0-m${randomUUID().replaceAll("-", "")}`,
    digest: generatedDigest(),
  });
  const sqlText = manifest.engines[0]?.sqlText;
  if (sqlText === null || sqlText === undefined) throw new Error("the planted engine states no SQL text");
  const row = packageRow(pkg, id, { grammarSha256: reviewed ? grammarSha256(sqlText.grammar) : null });
  return { id, pkg, row };
}

/** A grammar requesting `DELETE FROM` exempt, which its row reviews and grants no exemption. */
const EXEMPT = plantedEngine((sqlText) => {
  sqlText.grammar.confirmExemptForms = [["DELETE", "FROM"]];
});
/** A declared SQL text claiming it is not read as SQL, which its row reviews and does not grant. */
const TEXT_NOT_SQL = plantedEngine((sqlText) => {
  sqlText.readsSqlText = false;
});
/** A grammar no register row reviews. */
const UNREVIEWED = plantedEngine(() => {}, false);

const PLANTED = [EXEMPT, TEXT_NOT_SQL, UNREVIEWED];
const catalog = composeServerCatalog(
  PLANTED.map(({ pkg }) => pkg),
  [],
  parseGrantRegister(
    PLANTED.map(({ row }) => row),
    LEGACY_ENGINE_IDS,
  ),
);
beforeAll(() => installServerCatalog(catalog));
afterAll(forgetServerCatalog);

/** The legacy provider's entry points and the query route's open of the editor's session: a gated request reaches none. */
const mockGetOrCreateProvider = mock(async () => {
  throw new Error("A request the gate answers builds no legacy provider.");
});
/** The query route's open of the editor's session of any record; a request the gate answers reaches no open. */
const mockGetOrCreateEditorSession = mock(async () => {
  throw new Error("A request the gate answers opens nothing.");
});
const mockReadProviderDeclarations = mock(async () => {
  throw new Error("A request the gate answers reads no legacy provider's declarations.");
});

/** A run confirmation is bound to the session's issue time, so the session carries one. */
const session = { role: "user", username: "alice", iat: 1_700_000_000 };
const realAuth = { ...(await import("@/lib/auth")) };
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mock(async () => session),
  readSession: mock(async () => ({ kind: "authenticated", session })),
}));

const realResolveConnection = { ...(await import("@/lib/seed/resolve-connection")) };
mock.module("@/lib/seed/resolve-connection", () => ({
  ...realResolveConnection,
  resolveServedConnection: mock(async (body: { connection: { type: string } }) => ({
    connection: body.connection,
    engine: servedEngineRecord(body.connection.type),
  })),
}));

const realDb = { ...(await import("@/lib/db")) };
mock.module("@/lib/db", () => ({
  ...realDb,
  getOrCreateProvider: mockGetOrCreateProvider,
  readProviderDeclarations: mockReadProviderDeclarations,
}));

const realFactory = { ...(await import("@/lib/db/factory")) };
mock.module("@/lib/db/factory", () => ({ ...realFactory, getOrCreateEditorSession: mockGetOrCreateEditorSession }));

const realPostgresSink = { ...(await import("@/lib/query-events/postgres-sink")) };
mock.module("@/lib/query-events/postgres-sink", () => ({
  ...realPostgresSink,
  writeQueryEventBatch: mock(async (rows: readonly unknown[]) => ({
    settled: rows.length,
    rejections: [],
    failure: null,
  })),
}));

const { createMockRequest, parseResponseJSON } = await import("../../helpers/mock-next");
const { clearRateLimitState } = await import("@/lib/api/rate-limit");
const { forgetUsedRunConfirmations } = await import("@/lib/api/run-confirmation-token");
const query = await import("@/app/api/db/query/route");
const multiQuery = await import("@/app/api/db/multi-query/route");
const transaction = await import("@/app/api/db/transaction/route");

type Post = (request: never) => Promise<Response>;

const ROUTES: readonly (readonly [string, Post, Record<string, unknown>])[] = [
  ["/api/db/query", query.POST as Post, {}],
  ["/api/db/multi-query", multiQuery.POST as Post, {}],
  ["/api/db/transaction", transaction.POST as Post, { action: "query" }],
];

const original = process.env.LIBREDB_RUN_CONFIRMATION;

beforeEach(() => {
  delete process.env.LIBREDB_RUN_CONFIRMATION;
  clearRateLimitState();
  forgetUsedRunConfirmations();
  mockGetOrCreateProvider.mockClear();
  mockGetOrCreateEditorSession.mockClear();
  mockReadProviderDeclarations.mockClear();
});

afterEach(() => {
  if (original === undefined) delete process.env.LIBREDB_RUN_CONFIRMATION;
  else process.env.LIBREDB_RUN_CONFIRMATION = original;
});

describe.each(ROUTES)("POST %s", (path, post, extra) => {
  function run(type: string, sql: string, confirmation?: unknown) {
    const connection = { id: "claims-1", name: "Claims", type, host: "localhost", port: 8080 };
    const body = { connection, sql, ...extra, ...(confirmation === undefined ? {} : { confirmation }) };
    return post(createMockRequest(path, { method: "POST", body }) as never);
  }

  async function expectAsked(res: Response, unreadable = false): Promise<void> {
    expect(res.status).toBe(428);
    expect(await parseResponseJSON(res)).toMatchObject({
      code: "CONFIRMATION_REQUIRED",
      confirmation: { unreadable, typedConfirmation: null, classificationFailed: false },
    });
    expect(mockGetOrCreateProvider).not.toHaveBeenCalled();
    expect(mockGetOrCreateEditorSession).not.toHaveBeenCalled();
    expect(mockReadProviderDeclarations).not.toHaveBeenCalled();
  }

  test("an exempt form the record does not list is answered 428 when asked, before any provider", async () => {
    // The vacuity check: the grammar requests the form, and the row grants it no exemption.
    const record = servedEngineRecord(EXEMPT.id);
    expect(record.statementGrammar?.confirmExemptForms).toEqual([["DELETE", "FROM"]]);
    expect(record.grants.confirmExemptForms).toEqual([]);
    await expectAsked(await run(EXEMPT.id, "DELETE FROM t", "ask"));
  });

  test("a text-not-sql claim the record does not list is answered 428 when asked, before any provider", async () => {
    await expectAsked(await run(TEXT_NOT_SQL.id, "SELECT 1; DROP TABLE t", "ask"));
  });

  test("an unreadable run under a text-not-sql plant says unreadable", async () => {
    await expectAsked(await run(TEXT_NOT_SQL.id, "SELECT '\\'; DELETE FROM t", "ask"), true);
  });

  test("a grammar no register row reviews is answered 428 when asked, a read included, before any provider", async () => {
    expect(servedEngineRecord(UNREVIEWED.id).grants.reviewedGrammar).toBe(false);
    await expectAsked(await run(UNREVIEWED.id, "SELECT 1", "ask"));
    process.env.LIBREDB_RUN_CONFIRMATION = "required";
    await expectAsked(await run(UNREVIEWED.id, "SELECT 1"));
  });

  test("required mode answers 428 for each planted claim without the field", async () => {
    process.env.LIBREDB_RUN_CONFIRMATION = "required";
    await expectAsked(await run(EXEMPT.id, "DELETE FROM t"));
    await expectAsked(await run(TEXT_NOT_SQL.id, "SELECT 1; DROP TABLE t"));
  });
});
