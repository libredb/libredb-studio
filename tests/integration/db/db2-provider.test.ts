/**
 * The Db2 LUW provider (#786), driven through its driver seam.
 *
 * The fake client below answers each catalog statement the way db2-node 1.0.22 to 1.0.25 answer it against
 * the dev container's fixture (`docker/db2-init/01-object-fixture.sql`): names as the HEX of their
 * UTF-8 bytes, the code page 1208, a definition as two padded hex chunks and its byte length, and
 * the NULL text of an EXTERNAL routine. Every statement is matched by identity against the
 * provider's own constants, so a statement the provider sends and this file does not know fails
 * the test by name.
 */

import { afterEach, describe, expect, spyOn, test, afterAll, beforeAll } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ConnectionError,
  DatabaseConfigError,
  DatabaseError,
  ExecutionProfileError,
  NO_ACTIVE_TRANSACTION,
  PermissionDeniedError,
  QueryError,
  TimeoutError,
} from "@/lib/db/errors";
import { errorKind } from "@/lib/db/error-record";
import { createErrorResponse } from "@/lib/api/errors";
import { ApiErrorCode } from "@/lib/api/error-codes";
import { sourceBoundTruncationReason } from "@libredb/provider-sdk/calls";
import { callerBoundTruncationReason, isSourcePartUnavailable } from "@/lib/db/object-kinds";
import { CACHE_HIT_RATIO_UNAVAILABLE } from "@/lib/monitoring-cache-ratio";
import { generateTableQuery } from "@/lib/query-generators";
import { SQLBaseProvider } from "@/lib/db/providers/sql/sql-base";
import {
  CODE_PAGE_SQL,
  CONTAINERS_SQL,
  COUNTS_SQL,
  LIST_MODULES_SQL,
  LIST_ROUTINES_SQL,
  LIST_SEQUENCES_SQL,
  LIST_TABLES_SQL,
  LIST_TRIGGERS_SQL,
  OBJECT_COLUMNS_SQL,
  OBJECT_FOREIGN_KEYS_SQL,
  OBJECT_INDEXES_SQL,
  ROUTINE_SOURCE,
  SCHEMA_TRIGGER_SOURCE,
  TABLE_TRIGGER_SOURCE,
  VIEW_SOURCE,
  DECFLOAT_DESCRIBABLE_SQL,
  VALUE_FREE_CODE_PAGE_SQL,
  VALUE_FREE_COLUMNS,
  bulkDetailSql,
  bulkTargetSql,
  zeroRowDescribeSql,
} from "@/lib/db/providers/sql/db2/catalog";
import {
  DB2_CONTAINER_LEVELS,
  DB2_OBJECT_KINDS,
  db2Capabilities,
  db2Labels,
} from "@/lib/db/providers/sql/db2/capabilities";
import type { CaFileSystem } from "@/lib/db/providers/sql/db2/connection";
import type {
  Db2ArrayQueryResult,
  Db2ClientOptions,
  Db2ColumnMeta,
  Db2Driver,
  Db2QueryResult,
  Db2Transaction,
} from "@/lib/db/providers/sql/db2/driver";
import {
  AGENT_PRINCIPAL_STATEMENTS,
  boundAgentStatement,
  describeAgentStatement,
} from "@/lib/db/providers/sql/db2/agent-read";
import { Db2Provider } from "@/lib/db/providers/sql/db2/index";
import { MAINTENANCE_TARGET_TYPE_SQL } from "@/lib/db/providers/sql/db2/maintenance";
import { OBJECT_COUNTS_SQL, TABLE_STATS_SQL, VERSION_SQL } from "@/lib/db/providers/sql/db2/monitoring";
import { SOURCE_TRUNCATION_REASON } from "@/lib/db/providers/sql/db2/objects";
import { DB2_PREVIEW_PROJECTION } from "@/lib/db/providers/sql/db2/values";
import type {
  DatabaseConnection,
  ProviderBuildContext,
  ProviderCapabilities,
  ReadOnlyStatementBudget,
  TrustMaterial,
} from "@/lib/db/types";
import { TRUST_MATERIAL_MISSING } from "@/lib/db/utils/require-trust-material";
import { TUNNEL_FAR_END } from "@/lib/types";
import type { McpConnectionContext } from "@/lib/mcp/context";
import {
  databaseContentNotice,
  MCP_ENGINE_ERROR_PREFIX,
  MCP_PROVIDER_ROW_CAP,
  providerTextNotice,
} from "@/lib/mcp/output";
import { runStatement, type McpStatementInput } from "@/lib/mcp/tools/run-statement";
import { mcpStatementArm, type McpStatementArm } from "@/lib/mcp/tools/statement-arms";
import type { ManagedConnection } from "@/lib/seed";
import { RUN_READ_QUERY_ENGINES, RunReadQueryInputSchema, runReadQuery } from "../../helpers/run-read-query";
import { assertObjectSurface } from "../../helpers/object-surface-conformance";
import { fakeTextScrub } from "../../helpers/mcp-fixtures";
import { providerAuthor, providerTextScrub } from "@/lib/db/operations/provider-text";
import { runEditorQuery } from "@/lib/api/editor-query";
import { providerConsoleTarget } from "@/lib/api/session-target";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { legacyRegisterTable } from "../../helpers/legacy-register";
import { generatorEngine } from "../../helpers/generator-engine";

const statementRead = legacyRegisterTable("statementRead");

beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

/** The notice an answer carrying database content opens with on this file's db2 connections. */
const DATABASE_CONTENT_NOTICE = databaseContentNotice(providerAuthor("db2"));

// ============================================================================
// The fixture, as the catalog holds it
// ============================================================================

const hex = (text: string): string => Buffer.from(text, "utf8").toString("hex").toUpperCase();

/** One 16336-byte chunk of a definition as hex, padded with blanks as SUBSTRING pads it. */
function chunkOf(text: string, start: number): string {
  const part = Buffer.from(text, "utf8").subarray(start, start + 16336);
  return part.length === 0 ? "" : Buffer.concat([part, Buffer.alloc(16336 - part.length, 0x20)]).toString("hex");
}

/** The head row of a definition read: its first chunk and its byte length, or two NULLs. */
function definition(text: string | null): Record<string, unknown> {
  if (text === null) return { TEXT_BYTES: null, TEXT_LENGTH: null };
  return { TEXT_BYTES: chunkOf(text, 0), TEXT_LENGTH: Buffer.byteLength(text) };
}

/** The tail row of a definition read: its second chunk. */
function definitionTail(text: string | null): Record<string, unknown> {
  return { TEXT_BYTES: text === null ? null : chunkOf(text, 16336) };
}

/** The head or the tail row, as the statement asked. */
function sourceRow(statements: { head: string }, sql: string, text: string | null): Record<string, unknown> {
  return sql === statements.head ? definition(text) : definitionTail(text);
}

interface FakeColumn {
  name: string;
  type: string;
  length?: number;
  scale?: number;
  nulls?: "Y" | "N";
  keyseq?: number;
  default?: string;
}

interface FakeRelation {
  schema: string;
  name: string;
  type: "T" | "V" | "S" | "A";
  status?: string;
  valid?: string;
  card?: number;
  columns?: FakeColumn[];
  text?: string;
}

const id = (name: string, keyseq?: number): FakeColumn => ({
  name,
  type: "INTEGER",
  length: 4,
  nulls: keyseq ? "N" : "Y",
  keyseq,
});

const RELATIONS: FakeRelation[] = [
  {
    schema: "APP",
    name: "CUSTOMERS",
    type: "T",
    status: "N",
    card: 2,
    columns: [id("ID", 1), { name: "NAME", type: "VARCHAR", length: 100 }],
  },
  {
    schema: "APP",
    name: "ORDERS",
    type: "T",
    status: "N",
    card: 2,
    columns: [
      id("ID", 1),
      id("CUSTOMER_ID"),
      { name: "TOTAL", type: "DECIMAL", length: 12, scale: 2, default: "0" },
      { name: "NOTE", type: "VARCHAR", length: 200 },
    ],
  },
  { schema: "APP", name: "Mixed Case", type: "T", status: "N", card: -1, columns: [id("ID", 1)] },
  {
    schema: "APP",
    name: "ORDER_SUMMARY",
    type: "V",
    status: "N",
    valid: "Y",
    columns: [
      { name: "NAME", type: "VARCHAR", length: 100 },
      { name: "TOTAL", type: "DECIMAL", length: 31, scale: 2 },
    ],
    text: "CREATE VIEW APP.ORDER_SUMMARY AS SELECT C.NAME, SUM(O.TOTAL) AS TOTAL FROM APP.ORDERS O JOIN APP.CUSTOMERS C ON C.ID = O.CUSTOMER_ID GROUP BY C.NAME",
  },
  {
    schema: "APP",
    name: "SCRATCH_VIEW",
    type: "V",
    status: "N",
    valid: "N",
    columns: [id("ID")],
    text: "CREATE VIEW APP.SCRATCH_VIEW AS SELECT ID FROM APP.SCRATCH",
  },
  {
    schema: "APP",
    name: "ORDER_TOTALS",
    type: "S",
    status: "N",
    valid: "Y",
    card: 2,
    columns: [
      id("CUSTOMER_ID"),
      { name: "TOTAL", type: "DECIMAL", length: 31, scale: 2 },
      { name: "N", type: "INTEGER", length: 4 },
    ],
    text: "CREATE TABLE APP.ORDER_TOTALS AS (SELECT CUSTOMER_ID, SUM(TOTAL) AS TOTAL, COUNT(*) AS N FROM APP.ORDERS GROUP BY CUSTOMER_ID) DATA INITIALLY DEFERRED REFRESH DEFERRED",
  },
  { schema: "APP", name: "CLIENTS", type: "A", status: "N" },
  {
    schema: "REPORTING",
    name: "DAILY",
    type: "T",
    status: "N",
    card: 0,
    columns: [{ name: "DAY", type: "DATE", length: 4, nulls: "N", keyseq: 1 }, id("CUSTOMER_ID", 2)],
  },
];

const FOREIGN_KEYS = [
  { schema: "APP", table: "ORDERS", column: "CUSTOMER_ID", refSchema: "APP", refTable: "CUSTOMERS", refColumn: "ID" },
  {
    schema: "REPORTING",
    table: "DAILY",
    column: "CUSTOMER_ID",
    refSchema: "APP",
    refTable: "CUSTOMERS",
    refColumn: "ID",
  },
];

const INDEXES = [
  { schema: "APP", table: "ORDERS", indexSchema: "APP", name: "ORDERS_CUSTOMER_IX", rule: "D", column: "CUSTOMER_ID" },
  { schema: "APP", table: "ORDERS", indexSchema: "APP", name: "ORDERS_CUSTOMER_IX", rule: "D", column: "TOTAL" },
  { schema: "APP", table: "ORDERS", indexSchema: "SYSIBM", name: "SQL230101", rule: "P", column: "ID" },
];

const ROUTINES = [
  {
    schema: "APP",
    specific: "SQL231003120000100",
    name: "ADD_ORDER",
    type: "P",
    origin: "Q",
    valid: "Y",
    text: "CREATE PROCEDURE APP.ADD_ORDER (IN P_ID INTEGER) LANGUAGE SQL BEGIN END",
  },
  {
    schema: "APP",
    specific: "ORDER_TOTAL_BY_ID",
    name: "ORDER_TOTAL",
    type: "F",
    origin: "Q",
    valid: "Y",
    text: "CREATE FUNCTION APP.ORDER_TOTAL (P_ID INTEGER) RETURNS DECIMAL(12, 2) SPECIFIC APP.ORDER_TOTAL_BY_ID RETURN 1",
  },
  {
    schema: "APP",
    specific: "SQL231003120000200",
    name: "ORDER_TOTAL",
    type: "F",
    origin: "Q",
    valid: "Y",
    text: "CREATE FUNCTION APP.ORDER_TOTAL (P_ID INTEGER, P_TAX DECIMAL(5, 2)) RETURNS DECIMAL(12, 2) RETURN 1",
  },
  { schema: "APP", specific: "SQL231003120000300", name: "EXT_FN", type: "F", origin: "E", valid: "Y", text: null },
];

const TRIGGERS = [
  {
    schema: "APP",
    tableSchema: "APP",
    table: "ORDERS",
    name: "ORDERS_NOTE_DEFAULT",
    valid: "Y",
    text: "CREATE TRIGGER APP.ORDERS_NOTE_DEFAULT NO CASCADE BEFORE INSERT ON APP.ORDERS REFERENCING NEW AS N FOR EACH ROW WHEN (N.NOTE IS NULL) SET N.NOTE = 'none'",
  },
  {
    schema: "REPORTING",
    tableSchema: "APP",
    table: "ORDERS",
    name: "ORDERS_AUDIT",
    valid: "Y",
    text: "CREATE TRIGGER REPORTING.ORDERS_AUDIT AFTER UPDATE ON APP.ORDERS FOR EACH ROW UPDATE APP.CUSTOMERS SET NAME = NAME WHERE 1 = 0",
  },
];

const SCHEMAS = ["APP", "DB2INST1", "REPORTING"];

// ============================================================================
// The fake catalog
// ============================================================================

const rows = (list: Record<string, unknown>[]): Db2QueryResult => ({
  rows: list,
  rowCount: list.length,
  columns:
    list.length === 0 ? [] : Object.keys(list[0]).map((name) => ({ name, typeName: "VarChar(128)", nullable: true })),
  diagnostics: [],
});

function columnRows(relation: FakeRelation, withName: boolean): Record<string, unknown>[] {
  return (relation.columns ?? []).map((column) => ({
    ...(withName ? { OBJECT_NAME_HEX: hex(relation.name) } : {}),
    COLUMN_NAME_HEX: hex(column.name),
    TYPENAME_HEX: hex(column.type),
    LENGTH: column.length ?? 0,
    SCALE: column.scale ?? 0,
    CODEPAGE: column.type === "VARCHAR" ? 1208 : 0,
    TYPESTRINGUNITS: column.type === "VARCHAR" ? "OCTETS" : null,
    STRINGUNITSLENGTH: column.type === "VARCHAR" ? column.length : null,
    NULLS: column.nulls ?? "Y",
    DEFAULT_BYTES:
      column.default === undefined ? null : `${hex(column.default)}${"20".repeat(254 - column.default.length)}`,
    DEFAULT_LENGTH: column.default === undefined ? null : column.default.length,
    KEYSEQ: column.keyseq ?? null,
  }));
}

/** The ISO names SYSIBM.COLUMNS answers for the fixture's types (capture 16). */
const ISO_TYPES: Record<string, string> = { VARCHAR: "CHARACTER VARYING" };

/** One relation's columns as the value-free read answers them: SYSIBM.COLUMNS, SQLCOLUMNS and the key. */
function valueFreeColumnRows(relation: FakeRelation, withName: boolean): Record<string, unknown>[] {
  return (relation.columns ?? []).map((column) => ({
    ...(withName ? { OBJECT_NAME_HEX: hex(relation.name) } : {}),
    COLUMN_NAME_HEX: hex(column.name),
    DATA_TYPE: ISO_TYPES[column.type] ?? column.type,
    UDT_NAME_HEX: null,
    CHARACTER_MAXIMUM_LENGTH: column.type === "VARCHAR" ? column.length : null,
    NUMERIC_PRECISION: column.type === "DECIMAL" ? column.length : null,
    NUMERIC_SCALE: column.type === "DECIMAL" ? column.scale : null,
    DATETIME_PRECISION: null,
    NULLS: column.nulls ?? "Y",
    DEFAULT_BYTES: column.default === undefined ? null : hex(column.default),
    DEFAULT_LENGTH: column.default === undefined ? null : column.default.length,
    // SQLCOLUMNS leaves a DECFLOAT column out (capture 14).
    SQL_TYPE_NAME: column.type === "DECFLOAT" ? null : column.type,
    COLUMN_SIZE: column.type === "DECFLOAT" ? null : (column.length ?? null),
    KEYSEQ: column.keyseq ?? null,
  }));
}

/** Relations a test adds for the value-free reads only, cleared after each test. */
let extraRelations: FakeRelation[] = [];
/** The tables of `extraRelations` the session may read, which the describable read answers. */
let readableExtras = new Set<string>();

function valueFreeRelations(): FakeRelation[] {
  return [...RELATIONS, ...extraRelations];
}

/** A zero-row describe of one fixture table: each column's driver metadata, a DECFLOAT's precision included. */
function describeAnswer(sql: string): Db2QueryResult | undefined {
  const relation = valueFreeRelations().find(
    (candidate) => sql === zeroRowDescribeSql(candidate.schema, candidate.name),
  );
  if (relation === undefined) return undefined;
  return {
    rows: [],
    rowCount: 0,
    columns: (relation.columns ?? []).map((column) =>
      column.type === "DECFLOAT"
        ? { name: column.name, typeName: `DecFloat(${column.length})`, nullable: true, precision: column.length }
        : { name: column.name, typeName: "Integer", nullable: column.nulls !== "N" },
    ),
    diagnostics: [],
  };
}

function foreignKeyRows(schema: string, table: string, withName: boolean): Record<string, unknown>[] {
  return FOREIGN_KEYS.filter((fk) => fk.schema === schema && fk.table === table).map((fk) => ({
    ...(withName ? { OBJECT_NAME_HEX: hex(fk.table) } : {}),
    COLUMN_NAME_HEX: hex(fk.column),
    REF_SCHEMA_HEX: hex(fk.refSchema),
    REF_TABLE_HEX: hex(fk.refTable),
    REF_COLUMN_HEX: hex(fk.refColumn),
  }));
}

function indexRows(schema: string, table: string, withName: boolean): Record<string, unknown>[] {
  return INDEXES.filter((index) => index.schema === schema && index.table === table).map((index) => ({
    ...(withName ? { OBJECT_NAME_HEX: hex(index.table) } : {}),
    INDEX_SCHEMA_HEX: hex(index.indexSchema),
    INDEX_NAME_HEX: hex(index.name),
    UNIQUERULE: index.rule,
    COLUMN_NAME_HEX: hex(index.column),
  }));
}

function counts(schema: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const type of ["T", "V", "S", "A"]) {
    const n = RELATIONS.filter((relation) => relation.schema === schema && relation.type === type).length;
    if (n > 0) out.push({ KIND: `TABLES:${type}`, N: n });
  }
  out.push({ KIND: "SEQUENCES", N: schema === "APP" ? 1 : 0 });
  out.push({ KIND: "MODULES", N: schema === "APP" ? 1 : 0 });
  for (const type of ["P", "F"]) {
    const n = ROUTINES.filter((routine) => routine.schema === schema && routine.type === type).length;
    if (n > 0) out.push({ KIND: `ROUTINES:${type}`, N: n });
  }
  out.push({ KIND: "TRIGGERS", N: TRIGGERS.filter((trigger) => trigger.schema === schema).length });
  return out;
}

/** The targets of one bulk read, by name order and bounded as the statement bounds them. */
function bulkTargets(params: unknown[]): FakeRelation[] {
  const [schema, type, third] = params as [string, string, unknown];
  // Bounded, the third value is the bound; unbounded, the detail reads' third value is the schema.
  const bound = typeof third === "number" ? third : undefined;
  const all = valueFreeRelations()
    .filter((relation) => relation.schema === schema && relation.type === type)
    .sort((a, b) => (a.name < b.name ? -1 : 1));
  return bound === undefined ? all : all.slice(0, bound);
}

/** Every statement the provider's catalog side sends, answered from the fixture above. */
function catalogAnswer(sql: string, params: unknown[] = []): Db2QueryResult | undefined {
  const [schema, second, third] = params as string[];
  switch (sql) {
    case CODE_PAGE_SQL:
      return rows([{ CODEPAGE: 1208 }]);
    case VALUE_FREE_CODE_PAGE_SQL:
      return rows([{ CHARACTER_SET_NAME: "IBM1208" }]);
    case VALUE_FREE_COLUMNS.object: {
      const relation = valueFreeRelations().find(
        (candidate) => candidate.schema === schema && candidate.name === second,
      );
      return rows(relation === undefined ? [] : valueFreeColumnRows(relation, false));
    }
    case VALUE_FREE_COLUMNS.bulk(false):
    case VALUE_FREE_COLUMNS.bulk(true):
      return rows(bulkTargets(params).flatMap((relation) => valueFreeColumnRows(relation, true)));
    case DECFLOAT_DESCRIBABLE_SQL:
      return rows(
        extraRelations
          .filter((relation) => relation.schema === schema && readableExtras.has(relation.name))
          .map((relation) => ({ NAME_HEX: hex(relation.name) })),
      );
    case CONTAINERS_SQL:
      return rows(SCHEMAS.map((name) => ({ NAME_HEX: hex(name), IS_SESSION_DEFAULT: name === "DB2INST1" ? 1 : 0 })));
    case COUNTS_SQL:
      expect(params).toEqual([schema, schema, schema, schema, schema]);
      return rows(counts(schema));
    case LIST_TABLES_SQL:
      return rows(
        RELATIONS.filter((relation) => relation.schema === schema && relation.type === second).map((relation) => ({
          NAME_HEX: hex(relation.name),
          STATUS: relation.status ?? "N",
          CARD: relation.card ?? -1,
          VALID: relation.valid ?? null,
        })),
      );
    case LIST_SEQUENCES_SQL:
      return rows(schema === "APP" ? [{ NAME_HEX: hex("ORDER_SEQ") }] : []);
    case LIST_MODULES_SQL:
      return rows(schema === "APP" ? [{ NAME_HEX: hex("ORDER_MOD") }] : []);
    case LIST_ROUTINES_SQL:
      return rows(
        ROUTINES.filter((routine) => routine.schema === schema && routine.type === second).map((routine) => ({
          SEGMENT_HEX: hex(routine.specific),
          NAME_HEX: hex(routine.name),
          VALID: routine.valid,
        })),
      );
    case LIST_TRIGGERS_SQL:
      return rows(
        TRIGGERS.filter((trigger) => trigger.schema === schema).map((trigger) => ({
          NAME_HEX: hex(trigger.name),
          PARENT_HEX: trigger.tableSchema === trigger.schema ? hex(trigger.table) : null,
          VALID: trigger.valid,
        })),
      );
    case OBJECT_COLUMNS_SQL: {
      const relation = RELATIONS.find((candidate) => candidate.schema === schema && candidate.name === second);
      return rows(relation === undefined ? [] : columnRows(relation, false));
    }
    case OBJECT_FOREIGN_KEYS_SQL:
      return rows(foreignKeyRows(schema, second, false));
    case OBJECT_INDEXES_SQL:
      return rows(indexRows(schema, second, false));
    case bulkTargetSql(false):
    case bulkTargetSql(true):
      return rows(bulkTargets(params).map((relation) => ({ OBJECT_NAME_HEX: hex(relation.name) })));
    case bulkDetailSql(false).columns:
    case bulkDetailSql(true).columns:
      return rows(bulkTargets(params).flatMap((relation) => columnRows(relation, true)));
    case bulkDetailSql(false).foreignKeys:
    case bulkDetailSql(true).foreignKeys:
      return rows(bulkTargets(params).flatMap((relation) => foreignKeyRows(relation.schema, relation.name, true)));
    case bulkDetailSql(false).indexes:
    case bulkDetailSql(true).indexes:
      return rows(bulkTargets(params).flatMap((relation) => indexRows(relation.schema, relation.name, true)));
    case VIEW_SOURCE.head:
    case VIEW_SOURCE.tail: {
      const relation = RELATIONS.find(
        (candidate) => candidate.schema === schema && candidate.name === second && candidate.type === third,
      );
      return rows(relation === undefined ? [] : [sourceRow(VIEW_SOURCE, sql, relation.text ?? null)]);
    }
    case ROUTINE_SOURCE.head:
    case ROUTINE_SOURCE.tail: {
      const routine = ROUTINES.find(
        (candidate) => candidate.schema === schema && candidate.specific === second && candidate.type === third,
      );
      return rows(
        routine === undefined
          ? []
          : [
              {
                ...sourceRow(ROUTINE_SOURCE, sql, routine.text),
                ...(sql === ROUTINE_SOURCE.head ? { ORIGIN: routine.origin } : {}),
              },
            ],
      );
    }
    case TABLE_TRIGGER_SOURCE.head:
    case TABLE_TRIGGER_SOURCE.tail: {
      const trigger = TRIGGERS.find(
        (candidate) =>
          candidate.schema === schema &&
          candidate.tableSchema === schema &&
          candidate.table === second &&
          candidate.name === third,
      );
      return rows(trigger === undefined ? [] : [sourceRow(TABLE_TRIGGER_SOURCE, sql, trigger.text)]);
    }
    case SCHEMA_TRIGGER_SOURCE.head:
    case SCHEMA_TRIGGER_SOURCE.tail: {
      const trigger = TRIGGERS.find(
        (candidate) => candidate.schema === schema && candidate.name === second && candidate.tableSchema !== schema,
      );
      return rows(trigger === undefined ? [] : [sourceRow(SCHEMA_TRIGGER_SOURCE, sql, trigger.text)]);
    }
    case MAINTENANCE_TARGET_TYPE_SQL: {
      const relation = RELATIONS.find((candidate) => candidate.schema === schema && candidate.name === second);
      return rows(relation === undefined ? [] : [{ TYPE: relation.type }]);
    }
    case VERSION_SQL:
      return rows([{ SERVICE_LEVEL: "DB2 v12.1.0.0" }]);
    case OBJECT_COUNTS_SQL:
      return rows([{ TABLE_COUNT: 5, INDEX_COUNT: 9 }]);
    case TABLE_STATS_SQL:
      return rows(
        RELATIONS.filter((relation) => relation.type === "T" || relation.type === "S")
          .sort((a, b) => (a.schema === b.schema ? (a.name < b.name ? -1 : 1) : a.schema < b.schema ? -1 : 1))
          .map((relation) => ({
            SCHEMA_HEX: hex(relation.schema),
            NAME_HEX: hex(relation.name),
            CARD: relation.card ?? -1,
          })),
      );
    default:
      return describeAnswer(sql);
  }
}

// ============================================================================
// The fake driver
// ============================================================================

interface Sent {
  sql: string;
  params: unknown[] | undefined;
  options?: { rowMode: "array" };
}

let sent: Sent[] = [];
let built: Db2ClientOptions[] = [];
let closed = 0;
/** What a statement the catalog does not know answers; a test replaces it. */
let userQuery: (sql: string, params?: unknown[]) => Promise<Db2QueryResult | Db2ArrayQueryResult> = async (sql) => {
  throw new Error(`the fake catalog does not know this statement: ${sql}`);
};
/** Catalog statements a test makes the server refuse. */
let refused = new Map<string, Error>();
let connectError: unknown;
let closeError: unknown;
/** Each client's place in `built`, for every client whose `close()` was called. */
let closedSessions: number[] = [];
/** Holds every `close()` open until it settles, the way a statement still running on the connection does. */
let closeGate: Promise<void> | undefined;

/** What reached a transaction: its BEGIN, each statement, its COMMIT or ROLLBACK, on which session. */
interface TransactionCall {
  session: number;
  call: string;
  params?: unknown[];
  options?: { rowMode: "array" };
}
let transactionCalls: TransactionCall[] = [];
let beginError: unknown;
let endError: unknown;
/** Holds the driver's BEGIN open until it settles, so a test can act while a transaction is opening. */
let beginGate: Promise<void> | undefined;
/** Holds COMMIT and ROLLBACK open until it settles, so a test can act while a transaction is ending. */
let endGate: Promise<void> | undefined;
/** What a statement inside a transaction answers; a test replaces it. */
let transactionQuery: (sql: string) => Promise<Db2ArrayQueryResult> = async () => ({
  rows: [],
  rowCount: 1,
  columns: [],
  diagnostics: [],
});

type EitherRows = Db2QueryResult & Db2ArrayQueryResult;

const driver: Db2Driver = {
  Client: class {
    readonly session: number;
    constructor(options: Db2ClientOptions) {
      this.session = built.length;
      built.push(options);
    }
    async connect() {
      if (connectError !== undefined) throw connectError;
    }
    // Under `rowMode: "array"` an object row is handed back as its values in column order, as
    // db2-node 1.0.25 does; a test that needs what an object row cannot hold answers arrays itself.
    // The one return type both overloads of `Db2Client.query` accept.
    async query(sql: string, params?: unknown[], options?: { rowMode: "array" }): Promise<EitherRows> {
      sent.push(options === undefined ? { sql, params } : { sql, params, options });
      const refusal = refused.get(sql);
      if (refusal !== undefined) throw refusal;
      const answer = catalogAnswer(sql, params ?? []) ?? (await userQuery(sql, params));
      if (options?.rowMode !== "array") return answer as EitherRows;
      const rows = answer.rows.map((row) =>
        Array.isArray(row) ? row : answer.columns.map((column) => (row as Record<string, unknown>)[column.name]),
      );
      return { ...answer, rows } as EitherRows;
    }
    async beginTransaction(): Promise<Db2Transaction> {
      if (beginGate !== undefined) await beginGate;
      if (beginError !== undefined) throw beginError;
      const session = this.session;
      transactionCalls.push({ session, call: "BEGIN" });
      const end = async (call: string) => {
        transactionCalls.push({ session, call });
        if (endGate !== undefined) await endGate;
        if (endError !== undefined) throw endError;
      };
      return {
        query: async (sql: string, params?: unknown[], options?: { rowMode: "array" }) => {
          transactionCalls.push({ session, call: sql, params, ...(options === undefined ? {} : { options }) });
          return (await transactionQuery(sql)) as EitherRows;
        },
        commit: () => end("COMMIT"),
        rollback: () => end("ROLLBACK"),
      };
    }
    async close() {
      closed += 1;
      closedSessions.push(this.session);
      if (closeGate !== undefined) await closeGate;
      if (closeError !== undefined) throw closeError;
    }
  },
};

const removed: string[] = [];
const caFileSystem: CaFileSystem = {
  mkdtemp: async (prefix) => `${prefix}test`,
  writeFile: async () => {},
  rm: async (path) => {
    removed.push(path);
  },
};

const baseConfig: DatabaseConnection = {
  id: "db2-test",
  name: "Db2",
  type: "db2",
  host: "db2.example.com",
  port: 50001,
  user: "db2inst1",
  password: "Db2Passw0rd",
  database: "TESTDB",
  createdAt: new Date(0),
  ssl: { mode: "verify-full", caCert: "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n" },
};

/** The provider as the factory builds it: the connection, and a build context that may carry trust material. */
function makeProvider(overrides: Partial<DatabaseConnection> = {}, context: ProviderBuildContext = {}): Db2Provider {
  return new Db2Provider({ ...baseConfig, ...overrides }, {}, context, {
    loadDriver: async () => driver,
    caFileSystem,
  });
}

/** Trust material as the factory hands it, with certificate blocks made at run time. */
function trustMaterialOf(count: number): TrustMaterial {
  const certificates = Array.from({ length: count }, () =>
    ["-----BEGIN CERTIFICATE-----", `MIIB${crypto.randomUUID().replaceAll("-", "")}`, "-----END CERTIFICATE-----"].join(
      "\n",
    ),
  );
  return Object.freeze({ certificates: Object.freeze(certificates) });
}

/** A CA file system that records what each open writes, and what each close removes. */
function recordingCaFileSystem() {
  const written: string[] = [];
  const gone: string[] = [];
  let made = 0;
  const fs: CaFileSystem = {
    mkdtemp: async (prefix) => `${prefix}trust-${++made}`,
    writeFile: async (_path, data) => {
      written.push(data);
    },
    rm: async (path) => {
      gone.push(path);
    },
  };
  return { fs, written, gone };
}

async function connected(
  overrides: Partial<DatabaseConnection> = {},
  context: ProviderBuildContext = {},
): Promise<Db2Provider> {
  const provider = makeProvider(overrides, context);
  await provider.connect();
  return provider;
}

afterEach(() => {
  extraRelations = [];
  readableExtras = new Set();
  sent = [];
  built = [];
  closed = 0;
  removed.length = 0;
  refused = new Map();
  connectError = undefined;
  closeError = undefined;
  closedSessions = [];
  closeGate = undefined;
  transactionCalls = [];
  beginError = undefined;
  endError = undefined;
  beginGate = undefined;
  endGate = undefined;
  transactionQuery = async () => ({ rows: [], rowCount: 1, columns: [], diagnostics: [] });
  userQuery = async (sql) => {
    throw new Error(`the fake catalog does not know this statement: ${sql}`);
  };
});

const column = (name: string, typeName: string): Db2ColumnMeta => ({ name, typeName, nullable: true });

// ============================================================================
// Construction, declaration, connection
// ============================================================================

describe("Db2Provider: declaration", () => {
  test("is an SQL provider whose capabilities are the frozen declaration, read whole", () => {
    const provider = makeProvider();
    const base = Object.getPrototypeOf(SQLBaseProvider.prototype).getCapabilities.call(
      provider,
    ) as ProviderCapabilities;
    const declared = db2Capabilities(base);
    const capabilities = provider.getCapabilities();

    expect(provider).toBeInstanceOf(SQLBaseProvider);
    expect(capabilities).toEqual(declared);
    // The two facts the shared surfaces read are in the declaration itself, so a census sees them.
    expect(declared.previewProjection).toBe(DB2_PREVIEW_PROJECTION);
    expect(declared.maintenanceOperationSpecs).toEqual({
      analyze: {
        label: "Run Statistics",
        perEntity: true,
        global: false,
        kinds: ["table", "materialized_query_table"],
      },
      optimize: {
        label: "Reorganize Table",
        perEntity: true,
        global: false,
        kinds: ["table", "materialized_query_table"],
      },
    });
    expect(capabilities.objectKinds).toBe(DB2_OBJECT_KINDS);
    expect(capabilities.containerLevels).toBe(DB2_CONTAINER_LEVELS);
    expect(provider.getLabels()).toEqual(
      db2Labels(Object.getPrototypeOf(SQLBaseProvider.prototype).getLabels.call(provider)),
    );
  });

  // db2-node 1.0.24 reads non-ASCII text back as written (K1) and refuses a DECIMAL that does not
  // fit (K22), measured on 12.1.0.0 and 11.5.9.0 with an edit and an import read back as HEX, so a
  // table takes row writes again. Create Table stays off: it needs a Db2 `createTable` spec of measured column types.
  test("only the table kind takes row writes, inline edit is on, and Create Table is off", () => {
    const capabilities = makeProvider().getCapabilities();

    expect(capabilities.supportsInlineRowEdit).toBe(true);
    expect(capabilities.supportsTestDataGeneration).toBe(true);
    expect(capabilities.createTable).toBeUndefined();
    expect(capabilities.objectKinds?.filter((kind) => kind.acceptsRowWrites === true).map((kind) => kind.id)).toEqual([
      "table",
    ]);
    expect(capabilities.objectKinds?.some((kind) => kind.acceptsSourceEdits === true)).toBe(false);
  });

  // K24, measured on 12.1.0.0 and 11.5.9.0 through 1.0.24 and 1.0.25: a value bound to a CLOB,
  // DBCLOB or BLOB column declared 32768 bytes or longer is not written and no error is raised. A
  // result declares those columns without their length (`CLOB(1K)` and `CLOB(1M)` both read
  // `CLOB`), so the grid's editor refuses every one of them, and only them.
  test("the inline editor refuses a CLOB, DBCLOB or BLOB column, and no other (K24)", () => {
    const refused = makeProvider().getCapabilities().inlineEditRefusedColumns;
    expect(refused).toBeDefined();
    const pattern = new RegExp(refused!.type);

    for (const type of ["CLOB", "DBCLOB", "BLOB"]) expect(pattern.test(type)).toBe(true);
    for (const type of ["VARCHAR(20)", "XML", "VARBINARY(10)", "GRAPHIC(4)", "CLOBBER"]) {
      expect(pattern.test(type)).toBe(false);
    }
    expect(refused!.reason).toContain("K24");
  });

  // Measured on 12.1.0.0 through db2-node 1.0.25: inside a transaction, `BEGIN COMMIT; END` and a
  // CALL of a procedure that runs COMMIT both made the row inserted before them permanent, and the
  // ROLLBACK after them undid nothing. DDL is transactional (a CREATE TABLE was rolled back), and
  // TRUNCATE ... IMMEDIATE is refused anywhere but first in a unit of work (SQLSTATE 25001).
  test("holds a transaction, and SANDBOX refuses the compound block and CALL that can commit", () => {
    const capabilities = makeProvider().getCapabilities();

    expect(capabilities.supportsTransactions).toBe(true);
    expect(capabilities.implicitCommitStatements).toEqual(["BEGIN", "CALL"]);
    expect(capabilities.implicitCommitExceptions).toBeUndefined();
  });

  test("declares none of the methods this version leaves out", () => {
    const provider = makeProvider() as unknown as Record<string, unknown>;
    for (const method of [
      "endOpenQueryTransaction",
      "cancelQuery",
      "buildObjectEdit",
      "applyObjectEdit",
      "scanKeysPage",
    ]) {
      expect(provider[method]).toBeUndefined();
    }
  });

  test("validates the connection at construction", () => {
    expect(() => makeProvider({ host: undefined })).toThrow(new DatabaseConfigError("Host is required for Db2", "db2"));
    expect(() => makeProvider({ connectionString: "postgres://x" })).toThrow("must start with db2://");
  });

  test("the default seams are the real driver loader and file system", () => {
    expect(() => new Db2Provider(baseConfig)).not.toThrow();
  });
});

describe("Db2Provider: connect and disconnect", () => {
  test("connects with the TLS options and the CA file, then closes and removes the file", async () => {
    const provider = await connected();

    expect(provider.isConnected()).toBe(true);
    expect(built[0]).toEqual({
      host: "db2.example.com",
      port: 50001,
      database: "TESTDB",
      user: "db2inst1",
      password: "Db2Passw0rd",
      ssl: true,
      rejectUnauthorized: true,
      sslClientHostnameValidation: "Basic",
      caCert: join(tmpdir(), "libredb-db2-test", "ca.pem"),
    });

    await provider.disconnect();
    expect(provider.isConnected()).toBe(false);
    expect(closed).toBe(1);
    expect(removed).toEqual([join(tmpdir(), "libredb-db2-test")]);
  });

  test("a connection with no TLS and no consent is refused before the driver is reached", async () => {
    const provider = makeProvider({ ssl: undefined });
    await expect(provider.connect()).rejects.toBeInstanceOf(DatabaseConfigError);
    expect(built).toEqual([]);
    expect(provider.isConnected()).toBe(false);
  });

  // 1.0.25 sends these characters as typed over TLS and without it, under either mechanism,
  // measured on 12.1.0.0 and 11.5.9.0 (K23, fixed), so the provider no longer refuses them.
  test.each([
    ["over TLS", {}],
    ["without TLS behind the insecure opt-in", { ssl: undefined, allowInsecureAuth: true }],
  ] as const)("a password holding ! ^ [ ] and | connects, %s (K23)", async (_, overrides) => {
    const provider = await connected({ ...overrides, password: "Pw!a^b[c]d|9" });

    expect(built[0].password).toBe("Pw!a^b[c]d|9");
    expect(provider.isConnected()).toBe(true);
    await provider.disconnect();
  });

  test("no TLS without the opt-in is refused for the transport first, whatever the password holds", async () => {
    const provider = makeProvider({ ssl: undefined, password: "Password123!" });
    const error = await provider.connect().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect((error as Error).message).toContain("has no TLS");
    expect(built).toEqual([]);
  });

  test("a connection with no TLS and the consent connects without TLS", async () => {
    const provider = await connected({ ssl: undefined, allowInsecureAuth: true });
    expect(built[0].ssl).toBe(false);
    await provider.disconnect();
    expect(removed).toEqual([]);
  });

  test("through a tunnel it dials the tunnel's local end, never the string's host", async () => {
    const provider = makeProvider({
      host: "127.0.0.1",
      port: 41234,
      connectionString: "db2://u:p@db2.remote.example:50001/TESTDB",
      ssl: { mode: "verify-ca", caCert: "PEM" },
      sshTunnel: { enabled: true, host: "bastion", port: 22, username: "u", authMethod: "password" },
      [TUNNEL_FAR_END]: { host: "db2.remote.example", port: 50001 },
    } as Partial<DatabaseConnection>);
    await provider.connect();

    expect(built[0].host).toBe("127.0.0.1");
    expect(built[0].port).toBe(41234);
    expect(built[0].sslClientHostnameValidation).toBe("OFF");
    await provider.disconnect();
  });

  test("a failed connect is a ConnectionError and leaves the provider disconnected", async () => {
    connectError = new Error("ECONNRESET");
    const provider = makeProvider();
    const error = await provider.connect().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ConnectionError);
    expect((error as Error).message).toBe("Failed to connect to Db2: ECONNRESET");
    expect(provider.isConnected()).toBe(false);
    expect(removed).toHaveLength(1);
  });

  test("a failed close is mapped, and the CA file is removed all the same", async () => {
    const provider = await connected();
    closeError = new Error("socket closed");

    await expect(provider.disconnect()).rejects.toThrow("socket closed");
    expect(removed).toHaveLength(1);
    expect(provider.isConnected()).toBe(false);
  });

  test("disconnecting a provider that never connected does nothing", async () => {
    await makeProvider().disconnect();
    expect(closed).toBe(0);
  });

  test("every read refuses before connect", async () => {
    const provider = makeProvider();
    await expect(provider.query("SELECT 1 FROM SYSIBM.SYSDUMMY1")).rejects.toThrow("not connected");
    await expect(provider.listContainers()).rejects.toThrow("not connected");
    await expect(provider.getHealth()).rejects.toThrow("not connected");
  });
});

// db2-node's TLS, rustls, reads the operating system's store and never Node.js's, so the operator's CA bundle reaches a
// Db2 connection only as the trust material the factory puts in the build context (FND-2 slice 4).
describe("Db2Provider: the trust material of its build context (FND-2 slice 4)", () => {
  const systemTrust = { ssl: { mode: "verify-system" as const } };

  function trusting(trust: TrustMaterial | undefined, overrides: Partial<DatabaseConnection> = systemTrust) {
    const files = recordingCaFileSystem();
    const provider = new Db2Provider({ ...baseConfig, ...overrides }, {}, trust === undefined ? {} : { trust }, {
      loadDriver: async () => driver,
      caFileSystem: files.fs,
    });
    return { provider, ...files };
  }

  test("connect hands the certificates of its build context to the driver as the CA file in Verify (system trust), and disconnect removes it", async () => {
    const trust = trustMaterialOf(2);
    const { provider, written, gone } = trusting(trust);
    await provider.connect();

    expect(written).toEqual([trust.certificates.join("\n")]);
    const { password, ...options } = built[0];
    expect(password).toBe(baseConfig.password as string);
    expect(options).toEqual({
      host: "db2.example.com",
      port: 50001,
      database: "TESTDB",
      user: "db2inst1",
      ssl: true,
      rejectUnauthorized: true,
      sslClientHostnameValidation: "Basic",
      caCert: join(tmpdir(), "libredb-db2-trust-1", "ca.pem"),
    });

    await provider.disconnect();
    expect(gone).toEqual([join(tmpdir(), "libredb-db2-trust-1")]);
  });

  test("a BEGIN's session is opened with the same certificates", async () => {
    const trust = trustMaterialOf(1);
    const { provider, written } = trusting(trust);
    await provider.connect();
    await provider.beginTransaction();

    expect(written).toEqual([trust.certificates[0], trust.certificates[0]]);
    expect(built).toHaveLength(2);
    expect(built[1].caCert).toBe(join(tmpdir(), "libredb-db2-trust-2", "ca.pem"));
    await provider.rollbackTransaction();
    await provider.disconnect();
  });

  test("a provider built without trust material refuses a Verify (system trust) connect by name and loads no driver", async () => {
    let loaded = false;
    const provider = new Db2Provider(
      { ...baseConfig, ...systemTrust },
      {},
      {},
      {
        loadDriver: async () => {
          loaded = true;
          return driver;
        },
        caFileSystem,
      },
    );
    const error = await provider.connect().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect((error as Error).message).toBe(TRUST_MATERIAL_MISSING);
    expect(loaded).toBe(false);
    expect(built).toEqual([]);
    expect(provider.isConnected()).toBe(false);
  });

  test("without trust material, require and a connection's own CA connect as before", async () => {
    for (const overrides of [
      { ssl: { mode: "require" as const } },
      { ssl: { mode: "verify-ca" as const, caCert: "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n" } },
    ]) {
      const { provider, written } = trusting(undefined, overrides);
      // oxlint-disable-next-line no-await-in-loop -- each mode builds its own provider and connects it before the next.
      await provider.connect();
      expect(provider.isConnected()).toBe(true);
      expect(written).toEqual(overrides.ssl.mode === "require" ? [] : [overrides.ssl.caCert]);
      // oxlint-disable-next-line no-await-in-loop -- the provider is disconnected before the next mode builds its own.
      await provider.disconnect();
    }
  });
});

// ============================================================================
// Queries
// ============================================================================

describe("Db2Provider: query", () => {
  test("reads the driver's result, declares its types and sends no parameters as undefined", async () => {
    userQuery = async () => ({
      rows: [{ ID: 1, NAME: "Ada" }],
      rowCount: 1,
      columns: [column("ID", "Integer"), column("NAME", "VarChar(100)")],
      diagnostics: [],
    });
    const provider = await connected();
    const result = await provider.query("SELECT ID, NAME FROM APP.CUSTOMERS");

    expect(result.rows).toEqual([{ ID: 1, NAME: "Ada" }]);
    expect(result.fields).toEqual(["ID", "NAME"]);
    expect(result.rowCount).toBe(1);
    expect(result.columnTypes).toEqual({ ID: "INTEGER", NAME: "VARCHAR(100)" });
    expect(result).not.toHaveProperty("warnings");
    expect(typeof result.executionTime).toBe("number");
    expect(sent.at(-1)).toEqual({
      sql: "SELECT ID, NAME FROM APP.CUSTOMERS",
      params: undefined,
      options: { rowMode: "array" },
    });
  });

  // K15, fixed in 1.0.25: measured on 12.1.0.0 and 11.5.9.0, `SELECT 1 AS A, 2 AS A` answers the
  // array row [1, 2], where an object row keeps only {A: 2}.
  test("a duplicated column keeps both values, the repeat under a numbered name", async () => {
    userQuery = async () => ({
      rows: [[1, 2]],
      rowCount: 1,
      columns: [column("A", "Integer"), column("A", "Integer")],
      diagnostics: [],
    });
    const provider = await connected();
    const result = await provider.query("SELECT 1 AS A, 2 AS A FROM SYSIBM.SYSDUMMY1");

    expect(result.fields).toEqual(["A", "A (2)"]);
    expect(result.rows).toEqual([{ A: 1, "A (2)": 2 }]);
    expect(result).not.toHaveProperty("warnings");
  });

  test("a repeat is numbered past a name the statement declares later", async () => {
    userQuery = async () => ({
      rows: [[1, 2, 3]],
      rowCount: 1,
      columns: [column("A", "Integer"), column("A", "Integer"), column("A (2)", "Integer")],
      diagnostics: [],
    });
    const provider = await connected();
    const result = await provider.query('SELECT 1 AS A, 2 AS A, 3 AS "A (2)" FROM SYSIBM.SYSDUMMY1');

    expect(result.fields).toEqual(["A", "A (3)", "A (2)"]);
    expect(result.rows).toEqual([{ A: 1, "A (3)": 2, "A (2)": 3 }]);
  });

  // K24, measured on 12.1.0.0 and 11.5.9.0 through 1.0.24 and 1.0.25: a value bound to a CLOB(1M)
  // answers 0 changed rows and is not written, so a result holding one says the grid does not edit it.
  test("a result holding a CLOB says the grid does not edit it (K24)", async () => {
    userQuery = async () => ({
      rows: [{ ID: 1, C_CLOB: "clob text" }],
      rowCount: 1,
      columns: [column("ID", "Integer"), column("C_CLOB", "VarChar(32777)")],
      diagnostics: [],
    });
    const provider = await connected();
    const result = await provider.query("SELECT ID, C_CLOB FROM APP.ALLTYPES");

    expect(result.rows).toEqual([{ ID: 1, C_CLOB: "clob text" }]);
    expect(result.warnings?.[0]?.message).toContain("does not edit C_CLOB (CLOB) inline");
  });

  // K16, fixed in 1.0.25: measured on 12.1.0.0 and 11.5.9.0, a BOOLEAN bound as the text "true" or
  // "false", which is what the grid's inline editor sends, is stored as that boolean.
  test("a BOOLEAN edit reaches the driver as the text the grid sends", async () => {
    userQuery = async () => ({ rows: [], rowCount: 1, columns: [], diagnostics: [] });
    const provider = await connected();
    const result = await provider.query('UPDATE "APP"."FLAGS" SET "FLAG" = ? WHERE "ID" = ?', ["false", 1]);

    expect(sent.at(-1)?.params).toEqual(["false", 1]);
    expect(result.rowCount).toBe(1);
  });

  // IBM documents SQLERRD(3) as -1 for a TRUNCATE ("The number of rows that were deleted from the
  // table is not returned", Db2 LUW 11.5, TRUNCATE statement, Notes), and db2-node reads its count
  // from SQLERRD3 (K19), so -1 is the driver's real answer there. Studio answers a count the
  // driver did not read as the rows returned, here none.
  test("a statement whose count Db2 does not return (SQLERRD3 -1, as after TRUNCATE) answers the rows returned through the host core", async () => {
    userQuery = async () => ({ rows: [], rowCount: -1, columns: [], diagnostics: [] });
    const provider = await connected();
    const answer = await runEditorQuery(providerConsoleTarget(provider), {
      statement: "TRUNCATE TABLE APP.EVENTS IMMEDIATE",
      options: {},
      signal: new AbortController().signal,
      route: "test",
      scrub: providerTextScrub(provider.config, "any"),
    });

    expect(answer.body.rowCount).toBe(0);
    expect(answer.body.rows).toEqual([]);
  });

  // db2-node 1.0.24 classifies a statement past its leading comments (K18) and binds a bigint
  // losslessly (K10, K6), so both reach it exactly as the caller wrote them.
  test("sends a leading comment and a bigint as written", async () => {
    userQuery = async () => ({ rows: [], rowCount: 0, columns: [column("A", "BigInt")], diagnostics: [] });
    const provider = await connected();
    const huge = BigInt(2) ** BigInt(63) - BigInt(1);
    await provider.query("-- note\n/* more */ SELECT A FROM T WHERE A = ?", [huge]);

    expect(sent.at(-1)).toEqual({
      sql: "-- note\n/* more */ SELECT A FROM T WHERE A = ?",
      params: [huge],
      options: { rowMode: "array" },
    });
  });

  test("refuses an array parameter before anything is sent (M3)", async () => {
    const provider = await connected();
    const before = sent.length;

    await expect(provider.query("SELECT ?", [[1, 2]])).rejects.toBeInstanceOf(QueryError);
    expect(sent.length).toBe(before);
  });

  // K17, fixed in 1.0.25: measured on 12.1.0.0 and 11.5.9.0, a failure the driver raises itself
  // carries a driverCode and no SQLSTATE, and its words alone used to decide its class.
  test.each([
    ["DB2_PARAMETER_TYPE", "Protocol error: DECIMAL parameter out of range for DECIMAL(5,2)", QueryError],
    [
      "DB2_PARAMETER_COUNT",
      "Protocol error: parameter descriptor count 1 does not match parameter count 2",
      QueryError,
    ],
  ] as const)("a %s failure is a QueryError carrying the driver's words and the statement", async (code, words) => {
    userQuery = async () => {
      throw Object.assign(new Error(words), { driverCode: code, code: "GenericFailure" });
    };
    const provider = await connected();
    const error = (await provider
      .query("VALUES CAST(? AS DECIMAL(5,2))", ["12345.67"])
      .catch((e: unknown) => e)) as QueryError;

    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe(words);
    expect(error.query).toBe("VALUES CAST(? AS DECIMAL(5,2))");
  });

  test.each(["DB2_PROTOCOL", "DB2_INVALID_OPTION"])(
    "a %s failure is the driver's own, a plain DatabaseError whatever its words say",
    async (code) => {
      // "column" and "timeout" would each send the shared keyword mapping the wrong way.
      userQuery = async () => {
        throw Object.assign(new Error("Protocol error: column 3 reply timeout"), { driverCode: code });
      };
      const provider = await connected();
      const error = (await provider.query("SELECT 1 FROM SYSIBM.SYSDUMMY1").catch((e: unknown) => e)) as Error;

      expect(error.constructor).toBe(DatabaseError);
      expect(error.message).toBe("Protocol error: column 3 reply timeout");
    },
  );

  test("a driverCode this provider does not know falls to the shared mapping", async () => {
    userQuery = async () => {
      throw Object.assign(new Error("Query timeout after 5s"), { driverCode: "DB2_SOMETHING_NEW" });
    };
    const provider = await connected();
    await expect(provider.query("SELECT 1 FROM SYSIBM.SYSDUMMY1")).rejects.toBeInstanceOf(TimeoutError);
  });

  test("a driver error is mapped with the statement", async () => {
    userQuery = async () => {
      throw Object.assign(new Error('SQL Error [SQLSTATE=42704, SQLCODE=-204]: "APP.NOPE" is an undefined name.'), {
        sqlstate: "42704",
      });
    };
    const provider = await connected();
    await expect(provider.query("SELECT * FROM APP.NOPE")).rejects.toThrow("APP.NOPE");
  });

  // SQL0551N and SQL0552N, the authorization ID lacking a privilege (SQLSTATE 42501 and 42502 in Db2's SQLSTATE
  // messages), which db2-node carries in `sqlstate` and `sqlcode` as the server reported them.
  test.each([
    [
      "42501",
      -551,
      'SQL Error [SQLSTATE=42501, SQLCODE=-551]: "READER" does not have the required authorization or privilege to perform operation "INSERT" on object "APP.ORDERS".',
    ],
    [
      "42502",
      -552,
      'SQL Error [SQLSTATE=42502, SQLCODE=-552]: "READER" does not have the privilege to perform operation "CREATE TABLE".',
    ],
  ] as const)("a missing privilege (%s) is a PermissionDeniedError answered 403", async (sqlstate, sqlcode, words) => {
    userQuery = async () => {
      throw Object.assign(new Error(words), { sqlstate, sqlcode });
    };
    const provider = await connected();

    const refused = await provider.query("INSERT INTO APP.ORDERS VALUES (1)").catch((e: unknown) => e);

    expect(refused).toBeInstanceOf(PermissionDeniedError);
    const response = createErrorResponse(refused, { route: "api/db/query" });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: `Permission denied: ${words}`,
      code: ApiErrorCode.PERMISSION_DENIED,
      statusCode: 403,
      kind: "permission",
      outcome: "unknown",
    });
  });
});

// ============================================================================
// Transactions
// ============================================================================

/** Lets the background close of a retired session run to its end. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The refusal a BEGIN gets when the provider was disconnected while it opened its session. */
const DISCONNECTED_WHILE_OPENING_MESSAGE =
  "The connection was closed while this transaction was opening, so it was not opened. Begin it again.";

describe("Db2Provider: transactions", () => {
  test("runs on a session of its own, opened like the shared one, and commits there", async () => {
    transactionQuery = async () => ({ rows: [[7]], rowCount: 1, columns: [column("ID", "Integer")], diagnostics: [] });
    const provider = await connected();
    const shared = sent.length;

    await provider.beginTransaction();
    expect(provider.isInTransaction()).toBe(true);
    expect(built).toHaveLength(2);
    expect(built[1]).toEqual(built[0]);

    const result = await provider.queryInTransaction("SELECT ID FROM APP.ORDERS WHERE ID = ?", [7]);
    expect(result.rows).toEqual([{ ID: 7 }]);
    expect(result.fields).toEqual(["ID"]);
    expect(typeof result.executionTime).toBe("number");

    await provider.commitTransaction();
    expect(transactionCalls).toEqual([
      { session: 1, call: "BEGIN" },
      { session: 1, call: "SELECT ID FROM APP.ORDERS WHERE ID = ?", params: [7], options: { rowMode: "array" } },
      { session: 1, call: "COMMIT" },
    ]);
    // Nothing of the transaction reached the shared client, and only the session was closed.
    expect(sent.length).toBe(shared);
    expect(closedSessions).toEqual([1]);
    expect(removed).toEqual([join(tmpdir(), "libredb-db2-test")]);
    expect(provider.isInTransaction()).toBe(false);
    expect(provider.isConnected()).toBe(true);
  });

  test("rolls back on its session and closes it", async () => {
    const provider = await connected();
    await provider.beginTransaction();
    await provider.queryInTransaction("DELETE FROM APP.ORDERS");
    await provider.rollbackTransaction();

    expect(transactionCalls.map((call) => call.call)).toEqual(["BEGIN", "DELETE FROM APP.ORDERS", "ROLLBACK"]);
    expect(closedSessions).toEqual([1]);
    expect(provider.isInTransaction()).toBe(false);
  });

  test("a second transaction is refused while one is open or opening, and opens no session", async () => {
    const provider = await connected();
    const [first, second] = await Promise.allSettled([provider.beginTransaction(), provider.beginTransaction()]);

    expect(first.status).toBe("fulfilled");
    expect(second).toEqual({ status: "rejected", reason: new QueryError("Transaction already active", "db2") });
    await expect(provider.beginTransaction()).rejects.toThrow("Transaction already active");
    expect(built).toHaveLength(2);
  });

  test("COMMIT, ROLLBACK and a statement with no transaction open are refused", async () => {
    const provider = await connected();

    for (const attempt of [
      () => provider.commitTransaction(),
      () => provider.rollbackTransaction(),
      () => provider.queryInTransaction("SELECT 1 FROM SYSIBM.SYSDUMMY1"),
    ]) {
      const refused = await attempt().catch((caught: unknown) => caught);
      expect(refused).toEqual(new QueryError(NO_ACTIVE_TRANSACTION, "db2"));
    }
    expect(transactionCalls).toEqual([]);
  });

  test("a transaction is refused before connect", async () => {
    await expect(makeProvider().beginTransaction()).rejects.toThrow("not connected");
    expect(built).toEqual([]);
  });

  test("a session that cannot be opened leaves no transaction", async () => {
    const provider = await connected();
    connectError = new Error("ECONNREFUSED");

    const refused = await provider.beginTransaction().catch((caught: unknown) => caught);
    expect(refused).toBeInstanceOf(ConnectionError);
    expect((refused as Error).message).toBe("Failed to connect to Db2: ECONNREFUSED");
    expect(provider.isInTransaction()).toBe(false);
    connectError = undefined;
    await provider.beginTransaction();
    expect(provider.isInTransaction()).toBe(true);
  });

  test("a refused BEGIN is mapped, and its session is closed and its CA file removed", async () => {
    const provider = await connected();
    beginError = Object.assign(new Error("Protocol error: no reply"), { driverCode: "DB2_PROTOCOL" });

    const refused = await provider.beginTransaction().catch((caught: unknown) => caught);
    expect((refused as Error).constructor).toBe(DatabaseError);
    expect((refused as Error).message).toBe("Protocol error: no reply");
    await settle();
    expect(closedSessions).toEqual([1]);
    expect(removed).toHaveLength(1);
    expect(provider.isInTransaction()).toBe(false);
  });

  test.each([
    ["commitTransaction", "COMMIT"],
    ["rollbackTransaction", "ROLLBACK"],
  ] as const)("a failed %s is mapped, and the session is closed all the same", async (method, word) => {
    const provider = await connected();
    await provider.beginTransaction();
    endError = new Error(`SQL30081N  A communication error ended ${word}`);

    await expect(provider[method]()).rejects.toThrow(`ended ${word}`);
    expect(closedSessions).toEqual([1]);
    expect(removed).toHaveLength(1);
    expect(provider.isInTransaction()).toBe(false);
  });

  test("a failed statement is mapped with its text, and the transaction stays open", async () => {
    transactionQuery = async () => {
      throw Object.assign(new Error('SQL Error [SQLSTATE=42704, SQLCODE=-204]: "APP.NOPE" is an undefined name.'), {
        sqlstate: "42704",
      });
    };
    const provider = await connected();
    await provider.beginTransaction();

    const refused = (await provider
      .queryInTransaction("SELECT * FROM APP.NOPE")
      .catch((e: unknown) => e)) as QueryError;
    expect(refused).toBeInstanceOf(DatabaseError);
    expect(refused.query).toBe("SELECT * FROM APP.NOPE");
    expect(provider.isInTransaction()).toBe(true);
  });

  test("refuses an array parameter before anything is sent (M3)", async () => {
    const provider = await connected();
    await provider.beginTransaction();

    await expect(provider.queryInTransaction("SELECT ?", [[1, 2]])).rejects.toBeInstanceOf(QueryError);
    expect(transactionCalls.map((call) => call.call)).toEqual(["BEGIN"]);
  });

  // Measured on 12.1.0.0 through db2-node 1.0.25: `close()` called while a statement runs waits
  // for that statement to end (43.9 s on a cross join), and only then closes the connection, and
  // the server rolled back what the transaction had inserted. So the deadline ends the wait at
  // once, retires the session, and the work ends on the server when the statement does.
  test("a statement past the query timeout ends the wait and the transaction; the session closes when the statement ends", async () => {
    let finish: (error: Error) => void = () => {};
    transactionQuery = () => new Promise((_, reject) => (finish = reject));
    let release: () => void = () => {};
    closeGate = new Promise((resolve) => (release = resolve));
    const provider = new Db2Provider(
      baseConfig,
      { queryTimeout: 20 },
      {},
      { loadDriver: async () => driver, caFileSystem },
    );
    await provider.connect();
    await provider.beginTransaction();

    const refused = (await provider
      .queryInTransaction("SELECT COUNT(*) FROM SYSCAT.COLUMNS A, SYSCAT.COLUMNS B")
      .catch((caught: unknown) => caught)) as TimeoutError;

    expect(refused).toBeInstanceOf(TimeoutError);
    expect(refused.timeout).toBe(20);
    expect(refused.query).toBe("SELECT COUNT(*) FROM SYSCAT.COLUMNS A, SYSCAT.COLUMNS B");
    expect(refused.message).toBe(
      "Db2 did not answer within 20 ms, so Studio stopped waiting and closed this statement's connection. " +
        "The statement is not cancelled: it runs on the server until it ends, and the connection closes then. " +
        "That ends this transaction: Db2 rolls back everything it did once the connection closes. Begin a new transaction to continue.",
    );
    expect(provider.isInTransaction()).toBe(false);
    expect(closedSessions).toEqual([1]);
    expect(removed).toEqual([]);
    await expect(provider.commitTransaction()).rejects.toThrow(NO_ACTIVE_TRANSACTION);

    finish(new Error("SQL30081N  the connection was closed"));
    release();
    await settle();
    expect(removed).toHaveLength(1);
  });

  test("a session close that fails after the deadline is reported, not thrown", async () => {
    transactionQuery = () => new Promise(() => {});
    closeError = new Error("socket already gone");
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const provider = new Db2Provider(
        baseConfig,
        { queryTimeout: 5 },
        {},
        { loadDriver: async () => driver, caFileSystem },
      );
      await provider.connect();
      await provider.beginTransaction();

      await expect(provider.queryInTransaction("VALUES SLEEP(60)")).rejects.toBeInstanceOf(TimeoutError);
      await settle();
      expect(warn).toHaveBeenCalledWith("[Db2] Closing a transaction's connection failed: socket already gone");
      expect(removed).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });

  test("a statement that settles before the deadline leaves the transaction and its session alone", async () => {
    let calls = 0;
    transactionQuery = async () => {
      calls += 1;
      if (calls === 2) throw new Error('SQL Error [SQLSTATE=42704, SQLCODE=-204]: "APP.NOPE" is an undefined name.');
      return { rows: [], rowCount: 1, columns: [], diagnostics: [] };
    };
    const provider = new Db2Provider(
      baseConfig,
      { queryTimeout: 20 },
      {},
      { loadDriver: async () => driver, caFileSystem },
    );
    await provider.connect();
    await provider.beginTransaction();

    await provider.queryInTransaction("UPDATE APP.ORDERS SET QTY = 1");
    await expect(provider.queryInTransaction("SELECT * FROM APP.NOPE")).rejects.toBeInstanceOf(DatabaseError);
    // Past both statements' deadlines: a timer left running would retire the session now.
    await new Promise((resolve) => setTimeout(resolve, 60));

    expect(provider.isInTransaction()).toBe(true);
    expect(closedSessions).toEqual([]);
    await provider.commitTransaction();
    expect(transactionCalls.map((call) => call.call)).toEqual([
      "BEGIN",
      "UPDATE APP.ORDERS SET QTY = 1",
      "SELECT * FROM APP.NOPE",
      "COMMIT",
    ]);
  });

  test.each([
    ["commitTransaction", "COMMIT"],
    ["rollbackTransaction", "ROLLBACK"],
  ] as const)(
    "a statement sent while %s is pending is refused, not run on the closing session",
    async (method, word) => {
      let release: () => void = () => {};
      const provider = await connected();
      await provider.beginTransaction();
      endGate = new Promise((resolve) => (release = resolve));

      const ending = provider[method]();
      const refused = await provider.queryInTransaction("DELETE FROM APP.ORDERS").catch((caught: unknown) => caught);
      expect(refused).toEqual(new QueryError(NO_ACTIVE_TRANSACTION, "db2"));

      release();
      await ending;
      expect(transactionCalls.map((call) => call.call)).toEqual(["BEGIN", word]);
    },
  );

  test("disconnect while the session is still connecting leaves no transaction and closes that session", async () => {
    const provider = await connected();

    const opening = provider.beginTransaction().catch((caught: unknown) => caught);
    await provider.disconnect();
    const refused = await opening;
    await settle();

    expect(refused).toEqual(new QueryError(DISCONNECTED_WHILE_OPENING_MESSAGE, "db2"));
    expect(provider.isInTransaction()).toBe(false);
    expect(closedSessions.sort()).toEqual([0, 1]);
    expect(removed).toHaveLength(2);
    await expect(provider.queryInTransaction("DELETE FROM APP.ORDERS")).rejects.toThrow(NO_ACTIVE_TRANSACTION);
    expect(transactionCalls.map((call) => call.call)).not.toContain("DELETE FROM APP.ORDERS");
  });

  test("disconnect while BEGIN is pending leaves no transaction, even after a reconnect", async () => {
    let release: () => void = () => {};
    beginGate = new Promise((resolve) => (release = resolve));
    const provider = await connected();

    const opening = provider.beginTransaction().catch((caught: unknown) => caught);
    await settle();
    await provider.disconnect();
    await provider.connect();
    release();
    const refused = await opening;
    await settle();

    expect(refused).toEqual(new QueryError(DISCONNECTED_WHILE_OPENING_MESSAGE, "db2"));
    expect(provider.isInTransaction()).toBe(false);
    expect(provider.isConnected()).toBe(true);
    expect(closedSessions.sort()).toEqual([0, 1]);
    await expect(provider.queryInTransaction("DELETE FROM APP.ORDERS")).rejects.toThrow(NO_ACTIVE_TRANSACTION);
    // A new transaction opens on the reconnected provider.
    await provider.beginTransaction();
    expect(provider.isInTransaction()).toBe(true);
  });

  test("disconnect ends an open transaction by closing its session", async () => {
    const provider = await connected();
    await provider.beginTransaction();

    await provider.disconnect();
    await settle();
    expect(provider.isInTransaction()).toBe(false);
    expect(closedSessions.sort()).toEqual([0, 1]);
    expect(removed).toHaveLength(2);
  });
});

describe("Db2Provider: prepareQuery", () => {
  const provider = makeProvider();

  test("the first page is FETCH FIRST, before a trailing semicolon or comment", () => {
    expect(provider.prepareQuery("SELECT * FROM T;", { limit: 50 })).toEqual({
      query: "SELECT * FROM T FETCH FIRST 50 ROWS ONLY;",
      wasLimited: true,
      limit: 50,
      offset: 0,
    });
    expect(provider.prepareQuery("SELECT * FROM T -- note", { limit: 50 }).query).toBe(
      "SELECT * FROM T FETCH FIRST 50 ROWS ONLY -- note",
    );
  });

  test("a later page is OFFSET m ROWS FETCH NEXT n ROWS ONLY", () => {
    expect(provider.prepareQuery("SELECT * FROM T", { limit: 50, offset: 100 }).query).toBe(
      "SELECT * FROM T OFFSET 100 ROWS FETCH NEXT 50 ROWS ONLY",
    );
  });

  // A limit and an offset are held to the rule the shared limiter holds them to (`assertRowBounds`).
  describe("a limit or an offset that is not a row bound", () => {
    const values: Array<[string, unknown]> = [
      ["a numeric string", "10"],
      ["a fraction", 1.5],
      ["a negative number", -1],
      ["null", null],
      ["an array", [10]],
      ["the first integer past Number.MAX_SAFE_INTEGER", 2 ** 53],
    ];

    test.each(values)("refuses %s as the limit with a QueryError", (_name, limit) => {
      const run = () => provider.prepareQuery("SELECT * FROM T", { limit: limit as number });
      expect(run).toThrow(QueryError);
      expect(run).toThrow("The row limit must be a non-negative integer");
    });

    test.each(values)("refuses %s as the offset with a QueryError", (_name, offset) => {
      const run = () => provider.prepareQuery("SELECT * FROM T", { offset: offset as number });
      expect(run).toThrow(QueryError);
      expect(run).toThrow("The row offset must be a non-negative integer");
    });
  });

  test("a statement that bounds itself is left alone, FETCH FIRST and LIMIT both", () => {
    expect(provider.prepareQuery("SELECT * FROM T FETCH FIRST 5 ROWS ONLY").wasLimited).toBe(false);
    // Measured on 12.1.0.0: Db2 accepts LIMIT, and the limiter reads it as a bound for db2 too.
    expect(provider.prepareQuery("SELECT * FROM T LIMIT 5")).toMatchObject({
      query: "SELECT * FROM T LIMIT 5",
      wasLimited: false,
    });
  });

  test.each<[string, string]>([
    ["FETCH FIRST ROW ONLY (no count)", "SELECT * FROM T FETCH FIRST ROW ONLY"],
    ["FETCH NEXT ROW ONLY (no count)", "SELECT * FROM T FETCH NEXT ROW ONLY"],
    ["FETCH NEXT ROWS ONLY (no count)", "SELECT * FROM T FETCH NEXT ROWS ONLY"],
    ["FETCH FIRST N ROWS WITH TIES", "SELECT * FROM T ORDER BY SCORE DESC FETCH FIRST 10 ROWS WITH TIES"],
    ["FETCH FIRST ROW WITH TIES (no count)", "SELECT * FROM T ORDER BY ID FETCH FIRST ROW WITH TIES"],
    ["OFFSET M ROWS FETCH NEXT N ROWS ONLY", "SELECT * FROM T OFFSET 10 ROWS FETCH NEXT 20 ROWS ONLY"],
    ["OFFSET M ROW FETCH FIRST ROW ONLY", "SELECT * FROM T OFFSET 5 ROW FETCH FIRST ROW ONLY"],
    ["lowercase and irregular spacing on FETCH", "select * from t   fetch   first   row   only"],
  ])("existing %s leaves query unchanged (#1930)", (_label, sql) => {
    expect(provider.prepareQuery(sql)).toMatchObject({
      query: sql,
      wasLimited: false,
    });
  });

  test.each<[string, string, string]>([
    [
      "FETCH FIRST ROW ONLY inside a subquery",
      "SELECT * FROM (SELECT * FROM T FETCH FIRST ROW ONLY) SUB",
      "SELECT * FROM (SELECT * FROM T FETCH FIRST ROW ONLY) SUB FETCH FIRST 500 ROWS ONLY",
    ],
    [
      "FETCH FIRST ROW ONLY inside a string literal",
      "SELECT * FROM T WHERE NOTE = 'FETCH FIRST ROW ONLY'",
      "SELECT * FROM T WHERE NOTE = 'FETCH FIRST ROW ONLY' FETCH FIRST 500 ROWS ONLY",
    ],
    [
      "FETCH FIRST ROW ONLY inside a line comment",
      "SELECT * FROM T -- FETCH FIRST ROW ONLY",
      "SELECT * FROM T FETCH FIRST 500 ROWS ONLY -- FETCH FIRST ROW ONLY",
    ],
    [
      "FETCH FIRST N ROWS WITH TIES inside a block comment",
      "SELECT * FROM T /* FETCH FIRST 10 ROWS WITH TIES */",
      "SELECT * FROM T FETCH FIRST 500 ROWS ONLY /* FETCH FIRST 10 ROWS WITH TIES */",
    ],
  ])("still bounds the outer query when %s (#1930)", (_label, sql, expectedQuery) => {
    expect(provider.prepareQuery(sql)).toMatchObject({
      query: expectedQuery,
      wasLimited: true,
    });
  });

  test("a statement that is not a SELECT, or whose end cannot be found, is left alone", () => {
    expect(provider.prepareQuery("DELETE FROM T").wasLimited).toBe(false);
    expect(provider.prepareQuery("SELECT 'unterminated FROM T").wasLimited).toBe(false);
  });

  test("an unlimited run uses the unlimited ceiling", () => {
    expect(provider.prepareQuery("SELECT * FROM T", { unlimited: true }).query).toMatch(/FETCH FIRST \d+ ROWS ONLY$/);
  });

  test("the preview the object browser generates reads each column through the projection", () => {
    const preview = generateTableQuery(["APP", "ALLTYPES"], generatorEngine("db2"), provider.getCapabilities(), [
      { name: "ID", type: "INTEGER", nullable: false, isPrimary: true },
      { name: "C_BIG", type: "BIGINT", nullable: true, isPrimary: false },
      { name: "C_VCHAR", type: "VARCHAR(50)", nullable: true, isPrimary: false },
      { name: "C_BOOL", type: "BOOLEAN", nullable: true, isPrimary: false },
      { name: "C_TS0", type: "TIMESTAMP(0)", nullable: true, isPrimary: false },
      { name: "C_CLOB", type: "CLOB(1048576)", nullable: true, isPrimary: false },
      { name: "C_DBCLOB", type: "DBCLOB(1024)", nullable: true, isPrimary: false },
      { name: "C_BLOB", type: "BLOB(1048576)", nullable: true, isPrimary: false },
      { name: "C_XML", type: "XML", nullable: true, isPrimary: false },
    ]);

    // K4 is fixed in 1.0.25, so XML is read beside the rest; a CLOB, DBCLOB or BLOB stays out,
    // because db2-node writes nothing for a value bound to one (K24).
    expect(preview).toBe(
      '-- Not read by this preview: "C_CLOB" CLOB(1048576), "C_DBCLOB" DBCLOB(1024), "C_BLOB" BLOB(1048576). db2-node writes nothing, and reports no error, for an inline edit of a CLOB, DBCLOB or BLOB column, so this preview does not offer one; select such a column in a query of your own to read it (docs/providers/db2.md, K24).\n' +
        'SELECT "ID", "C_BIG", "C_VCHAR", "C_BOOL", "C_TS0", "C_XML" FROM "APP"."ALLTYPES";',
    );
    // The bound lands after the statement, and the leading comment goes to the driver as written.
    expect(provider.prepareQuery(preview, { limit: 50 }).query).toEndWith(
      'FROM "APP"."ALLTYPES" FETCH FIRST 50 ROWS ONLY;',
    );
  });
});

// ============================================================================
// Object surface
// ============================================================================

describe("Db2Provider: object surface", () => {
  test("the schemas, sorted, with the session's own marked", async () => {
    const provider = await connected();
    expect(await provider.listContainers()).toEqual([
      { path: ["APP"], name: "APP", level: 0, isSessionDefault: false },
      { path: ["DB2INST1"], name: "DB2INST1", level: 0, isSessionDefault: true },
      { path: ["REPORTING"], name: "REPORTING", level: 0, isSessionDefault: false },
    ]);
    expect(await provider.listContainers(["APP"])).toEqual([]);
  });

  test("the code page is read once per connection", async () => {
    const provider = await connected();
    await provider.listContainers();
    await provider.listContainers();
    expect(sent.filter((statement) => statement.sql === CODE_PAGE_SQL)).toHaveLength(1);
  });

  test("a code page the catalog does not answer as a number is refused", async () => {
    const provider = await connected();
    const original = driver.Client.prototype.query;
    driver.Client.prototype.query = async function (sql: string, params?: unknown[]) {
      if (sql === CODE_PAGE_SQL) return rows([]);
      return original.call(this, sql, params);
    };
    try {
      await expect(provider.listContainers()).rejects.toThrow(
        "Db2 answered no code page for this database (undefined)",
      );
    } finally {
      driver.Client.prototype.query = original;
    }
  });

  test("counts every kind, a refused read naming the server's sentence on each", async () => {
    const provider = await connected();
    expect(await provider.countObjects(["REPORTING"])).toEqual({
      table: { count: 1 },
      view: { count: 0 },
      materialized_query_table: { count: 0 },
      alias: { count: 0 },
      sequence: { count: 0 },
      module: { count: 0 },
      procedure: { count: 0 },
      function: { count: 0 },
      trigger: { count: 1 },
    });

    refused.set(
      COUNTS_SQL,
      new Error("SQL0551N  The statement failed because the authorization ID does not have the privilege"),
    );
    const unavailable = await provider.countObjects(["APP"]);
    expect(Object.keys(unavailable)).toHaveLength(9);
    for (const value of Object.values(unavailable)) {
      expect(value).toEqual({
        unavailable: "SQL0551N  The statement failed because the authorization ID does not have the privilege",
      });
    }
  });

  test("a refusal that is not an Error still reaches the count", async () => {
    const provider = await connected();
    refused.set(COUNTS_SQL, "plain refusal" as unknown as Error);
    const unavailable = await provider.countObjects(["APP"]);
    expect(unavailable.table).toEqual({ unavailable: "plain refusal" });
  });

  test("a container path of another depth is refused by the declared shape", async () => {
    const provider = await connected();
    await expect(provider.countObjects(["TESTDB", "APP"])).rejects.toThrow(
      'A Db2 container path is [schema], received ["TESTDB","APP"]',
    );
  });

  test("listings carry status, row counts and the routine's specific name", async () => {
    const provider = await connected();

    expect(await provider.listObjects(["APP"], "table")).toEqual([
      { path: ["APP", "CUSTOMERS"], name: "CUSTOMERS", kind: "table", rowCount: 2 },
      { path: ["APP", "Mixed Case"], name: "Mixed Case", kind: "table" },
      { path: ["APP", "ORDERS"], name: "ORDERS", kind: "table", rowCount: 2 },
    ]);
    expect(await provider.listObjects(["APP"], "view")).toEqual([
      { path: ["APP", "ORDER_SUMMARY"], name: "ORDER_SUMMARY", kind: "view" },
      { path: ["APP", "SCRATCH_VIEW"], name: "SCRATCH_VIEW", kind: "view", status: "INVALID" },
    ]);
    expect(await provider.listObjects(["APP"], "function")).toEqual([
      { path: ["APP", "ORDER_TOTAL_BY_ID"], name: "ORDER_TOTAL", kind: "function" },
      { path: ["APP", "SQL231003120000200"], name: "ORDER_TOTAL", kind: "function" },
      { path: ["APP", "SQL231003120000300"], name: "EXT_FN", kind: "function" },
    ]);
    expect(await provider.listObjects(["APP"], "trigger")).toEqual([
      { path: ["APP", "ORDERS", "ORDERS_NOTE_DEFAULT"], name: "ORDERS_NOTE_DEFAULT", kind: "trigger" },
    ]);
    expect(await provider.listObjects(["REPORTING"], "trigger")).toEqual([
      { path: ["REPORTING", "ORDERS_AUDIT"], name: "ORDERS_AUDIT", kind: "trigger" },
    ]);
    expect(await provider.listObjects(["APP"], "alias")).toEqual([
      { path: ["APP", "CLIENTS"], name: "CLIENTS", kind: "alias" },
    ]);
  });

  test("a kind the declaration does not name is refused, and so is a declared kind with no listing", async () => {
    const provider = await connected();
    await expect(provider.listObjects(["APP"], "package")).rejects.toThrow('Db2 declares no object kind "package"');

    const odd = makeProvider();
    const capabilities = odd.getCapabilities();
    odd.getCapabilities = () => ({
      ...capabilities,
      objectKinds: [
        ...DB2_OBJECT_KINDS,
        { id: "nickname", role: "config", label: "Nickname", labelPlural: "Nicknames" },
      ],
    });
    await odd.connect();
    await expect(odd.listObjects(["APP"], "nickname")).rejects.toThrow(
      'Db2 declares the kind "nickname" but has no statement that lists it',
    );
  });

  test("a declaration without a schema level is refused rather than bound positionally", async () => {
    const odd = makeProvider();
    const capabilities = odd.getCapabilities();
    odd.getCapabilities = () => ({
      ...capabilities,
      containerLevels: [{ id: "catalog", label: "Catalog", labelPlural: "Catalogs" }],
    });
    await odd.connect();
    await expect(odd.listObjects(["APP"], "table")).rejects.toThrow('A Db2 path needs a "schema" container level');
  });

  test("describes a table: columns, key, default, references and indexes", async () => {
    const provider = await connected();
    expect(await provider.describeObject(["APP", "ORDERS"], "table")).toEqual({
      path: ["APP", "ORDERS"],
      columns: [
        { name: "ID", type: "INTEGER", nullable: false, isPrimary: true },
        { name: "CUSTOMER_ID", type: "INTEGER", nullable: true, isPrimary: false },
        { name: "TOTAL", type: "DECIMAL(12,2)", nullable: true, isPrimary: false, defaultValue: "0" },
        { name: "NOTE", type: "VARCHAR(200)", nullable: true, isPrimary: false },
      ],
      indexes: [
        { name: "ORDERS_CUSTOMER_IX", columns: ["CUSTOMER_ID", "TOTAL"], unique: false },
        { name: "SYSIBM.SQL230101", columns: ["ID"], unique: true },
      ],
      foreignKeys: [{ columnName: "CUSTOMER_ID", referencedTable: "CUSTOMERS", referencedColumn: "ID" }],
    });
    const daily = await provider.describeObject(["REPORTING", "DAILY"], "table");
    expect(daily.foreignKeys).toEqual([
      { columnName: "CUSTOMER_ID", referencedTable: "APP.CUSTOMERS", referencedColumn: "ID" },
    ]);
  });

  test("a kind with no columns answers empty with no round trip", async () => {
    const provider = await connected();
    const before = sent.length;
    expect(await provider.describeObject(["APP", "CLIENTS"], "alias")).toEqual({
      path: ["APP", "CLIENTS"],
      columns: [],
      indexes: [],
      foreignKeys: [],
    });
    expect(sent.length).toBe(before);
    await expect(provider.describeObject(["APP", "X"], "nope")).rejects.toThrow('Db2 declares no object kind "nope"');
    await expect(provider.describeObject(["APP"], "table")).rejects.toThrow("A Db2");
  });

  test("describes a kind in four round trips, bounded and truncated by the caller's limit", async () => {
    const provider = await connected();
    // The code page is read once per connection, by the first catalog read; it is not one of the four.
    await provider.listContainers();
    const before = sent.length;
    const all = await provider.describeObjects(["APP"], "table");
    expect(sent.length - before).toBe(4);
    expect(all.details.map((detail) => detail.path)).toEqual([
      ["APP", "CUSTOMERS"],
      ["APP", "Mixed Case"],
      ["APP", "ORDERS"],
    ]);
    expect(all).not.toHaveProperty("truncated");
    expect(all.details[2].foreignKeys).toHaveLength(1);

    const bounded = await provider.describeObjects(["APP"], "table", 2);
    expect(bounded.details).toHaveLength(2);
    expect(bounded.truncated).toEqual({ limit: 2, reason: callerBoundTruncationReason(2) });
    expect(sent.find((statement) => statement.sql === bulkTargetSql(true))?.params).toEqual(["APP", "T", 3]);
    expect(sent.find((statement) => statement.sql === bulkDetailSql(true).columns)?.params).toEqual([
      "APP",
      "T",
      3,
      "APP",
    ]);

    expect((await provider.describeObjects(["APP"], "table", 3)).truncated).toBeUndefined();
  });

  test("a bulk read of a kind with no columns or no objects costs at most the target read", async () => {
    const provider = await connected();
    expect(await provider.describeObjects(["APP"], "trigger")).toEqual({ details: [] });
    expect(await provider.describeObjects(["DB2INST1"], "table")).toEqual({ details: [] });
    for (const limit of [0, -1, 1.5]) {
      await expect(provider.describeObjects(["APP"], "table", limit)).rejects.toThrow(
        `A Db2 bulk column read limit must be a positive whole number, received ${limit}`,
      );
    }
    await expect(provider.describeObjects(["APP"], "nope")).rejects.toThrow('Db2 declares no object kind "nope"');
  });
});

describe("Db2Provider: the agent profiles read the columns from value-free sources", () => {
  const ORDERS_DETAIL = {
    path: ["APP", "ORDERS"],
    columns: [
      { name: "ID", type: "INTEGER", nullable: false, isPrimary: true },
      { name: "CUSTOMER_ID", type: "INTEGER", nullable: true, isPrimary: false },
      { name: "TOTAL", type: "DECIMAL(12,2)", nullable: true, isPrimary: false, defaultValue: "0" },
      { name: "NOTE", type: "VARCHAR(200)", nullable: true, isPrimary: false },
    ],
    indexes: [
      { name: "ORDERS_CUSTOMER_IX", columns: ["CUSTOMER_ID", "TOTAL"], unique: false },
      { name: "SYSIBM.SQL230101", columns: ["ID"], unique: true },
    ],
    foreignKeys: [{ columnName: "CUSTOMER_ID", referencedTable: "CUSTOMERS", referencedColumn: "ID" }],
  };

  /** Every statement sent that names an object keeping stored values of other tables' columns. */
  const valueReads = () => sent.filter((statement) => /SYSCAT\.COLUMNS|SYSIBM\.SYSCOLUMNS/.test(statement.sql));

  test.each([
    ["the operations profile", { readOnly: true, sendsStatements: false }],
    ["the agent read-only profile", { readOnly: true, sendsStatements: true }],
  ] as const)("%s describes a table as the editor does, and never reads SYSCAT.COLUMNS", async (_name, execution) => {
    const provider = await connected({}, execution);

    expect(await provider.describeObject(["APP", "ORDERS"], "table")).toEqual(ORDERS_DETAIL);
    const bulk = await provider.describeObjects(["APP"], "table");
    expect(bulk.details.find((detail) => detail.path[1] === "ORDERS")).toEqual(ORDERS_DETAIL);
    expect(sent.map((statement) => statement.sql)).toContain(VALUE_FREE_CODE_PAGE_SQL);
    expect(sent.map((statement) => statement.sql)).toContain(VALUE_FREE_COLUMNS.object);
    expect(valueReads()).toEqual([]);
  });

  test("an editor handle keeps reading SYSCAT.COLUMNS, and no value-free statement", async () => {
    const provider = await connected();

    expect(await provider.describeObject(["APP", "ORDERS"], "table")).toEqual(ORDERS_DETAIL);
    const statements = sent.map((statement) => statement.sql);
    expect(statements).toContain(CODE_PAGE_SQL);
    expect(statements).toContain(OBJECT_COLUMNS_SQL);
    expect(statements).not.toContain(VALUE_FREE_CODE_PAGE_SQL);
    expect(statements).not.toContain(VALUE_FREE_COLUMNS.object);
  });

  const decfloat = (name: string, length: number): FakeColumn => ({ name, type: "DECFLOAT", length });

  function addRates(): void {
    extraRelations = [
      { schema: "APP", name: "RATES", type: "T", columns: [id("ID", 1), decfloat("R16", 16), decfloat("R34", 34)] },
      { schema: "APP", name: "SEALED_RATES", type: "T", columns: [id("ID", 1), decfloat("R34", 34)] },
      { schema: "APP", name: "RATES_VIEW", type: "V", valid: "N", columns: [decfloat("R34", 34)] },
    ];
    readableExtras = new Set(["RATES"]);
  }

  test("a DECFLOAT column of a table the user may read shows the precision a zero-row describe answers", async () => {
    addRates();
    const provider = await connected({}, { readOnly: true });

    const detail = await provider.describeObject(["APP", "RATES"], "table");

    expect(detail.columns.map((column) => column.type)).toEqual(["INTEGER", "DECFLOAT(16)", "DECFLOAT(34)"]);
    expect(sent.filter((statement) => statement.sql === zeroRowDescribeSql("APP", "RATES"))).toHaveLength(1);
    expect(sent.find((statement) => statement.sql === DECFLOAT_DESCRIBABLE_SQL)?.params).toEqual(["APP"]);
  });

  test("a table the user may not read is never described, and its DECFLOAT shows no precision", async () => {
    addRates();
    const provider = await connected({}, { readOnly: true });

    const detail = await provider.describeObject(["APP", "SEALED_RATES"], "table");

    expect(detail.columns.map((column) => column.type)).toEqual(["INTEGER", "DECFLOAT"]);
    expect(sent.filter((statement) => statement.sql.startsWith("SELECT * FROM"))).toEqual([]);
  });

  test("a view is never described, so an invalid one is not revalidated", async () => {
    addRates();
    const provider = await connected({}, { readOnly: true });

    const detail = await provider.describeObject(["APP", "RATES_VIEW"], "view");

    expect(detail.columns.map((column) => column.type)).toEqual(["DECFLOAT"]);
    expect(sent.filter((statement) => statement.sql === DECFLOAT_DESCRIBABLE_SQL)).toEqual([]);
    expect(sent.filter((statement) => statement.sql.startsWith("SELECT * FROM"))).toEqual([]);
  });

  test("a table without a DECFLOAT column costs no describe and no privilege read", async () => {
    addRates();
    const provider = await connected({}, { readOnly: true });

    await provider.describeObject(["APP", "ORDERS"], "table");

    expect(sent.filter((statement) => statement.sql === DECFLOAT_DESCRIBABLE_SQL)).toEqual([]);
  });

  test("a bulk read describes each readable table once, and only those", async () => {
    addRates();
    const provider = await connected({}, { readOnly: true });

    const batch = await provider.describeObjects(["APP"], "table");

    const types = Object.fromEntries(
      batch.details.map((detail) => [detail.path[1], detail.columns.map((column) => column.type)]),
    );
    expect(types.RATES).toEqual(["INTEGER", "DECFLOAT(16)", "DECFLOAT(34)"]);
    expect(types.SEALED_RATES).toEqual(["INTEGER", "DECFLOAT"]);
    expect(types.ORDERS).toEqual(["INTEGER", "INTEGER", "DECIMAL(12,2)", "VARCHAR(200)"]);
    expect(sent.filter((statement) => statement.sql === DECFLOAT_DESCRIBABLE_SQL)).toHaveLength(1);
    expect(
      sent.filter((statement) => statement.sql.startsWith("SELECT * FROM")).map((statement) => statement.sql),
    ).toEqual([zeroRowDescribeSql("APP", "RATES")]);
  });

  test("a refused describe is the call's error, never a fallback to another source", async () => {
    addRates();
    refused.set(zeroRowDescribeSql("APP", "RATES"), new Error("SQL0551N refused"));
    const provider = await connected({}, { readOnly: true });

    await expect(provider.describeObject(["APP", "RATES"], "table")).rejects.toThrow("SQL0551N refused");
    expect(valueReads()).toEqual([]);
  });

  test("a refused code page read is the call's error, and SYSCAT.COLUMNS is not read instead", async () => {
    refused.set(VALUE_FREE_CODE_PAGE_SQL, new Error("SQL0551N on SYSIBM.COLUMNS"));
    const provider = await connected({}, { readOnly: true });

    await expect(provider.listContainers()).rejects.toThrow("SQL0551N on SYSIBM.COLUMNS");
    expect(valueReads()).toEqual([]);
  });
});

describe("Db2Provider: source", () => {
  test("a view's stored definition, complete", async () => {
    const provider = await connected();
    expect(await provider.readObjectSource(["APP", "ORDER_SUMMARY"], "view")).toEqual({
      path: ["APP", "ORDER_SUMMARY"],
      kind: "view",
      parts: [
        {
          id: "definition",
          label: "Definition",
          text: RELATIONS[3].text as string,
          language: "sql",
          form: "complete",
          origin: "stored",
        },
      ],
    });
  });

  test("a routine by its specific name, a trigger by either address", async () => {
    const provider = await connected();
    const fn = await provider.readObjectSource(["APP", "ORDER_TOTAL_BY_ID"], "function");
    expect(fn.parts[0]).toMatchObject({ text: ROUTINES[1].text });
    expect(sent.at(-1)?.params).toEqual(["APP", "ORDER_TOTAL_BY_ID", "F"]);

    const onTable = await provider.readObjectSource(["APP", "ORDERS", "ORDERS_NOTE_DEFAULT"], "trigger");
    expect(onTable.parts[0]).toMatchObject({ text: TRIGGERS[0].text });
    const crossSchema = await provider.readObjectSource(["REPORTING", "ORDERS_AUDIT"], "trigger");
    expect(crossSchema.parts[0]).toMatchObject({ text: TRIGGERS[1].text });
    const mqt = await provider.readObjectSource(["APP", "ORDER_TOTALS"], "materialized_query_table");
    expect(mqt.parts[0]).toMatchObject({ text: RELATIONS[5].text });
  });

  test("an EXTERNAL routine is a refusal that says why", async () => {
    const provider = await connected();
    const document = await provider.readObjectSource(["APP", "SQL231003120000300"], "function");
    expect(document.parts).toEqual([
      {
        id: "definition",
        label: "Definition",
        unavailable: "EXTERNAL routine: its body is compiled code outside the database.",
      },
    ]);
  });

  test("a missing object raises, naming it", async () => {
    const provider = await connected();
    await expect(provider.readObjectSource(["APP", "NO_SUCH_VIEW"], "view")).rejects.toThrow(
      'Db2 holds no view called "NO_SUCH_VIEW" in APP',
    );
    await expect(provider.readObjectSource(["APP", "CLIENTS"], "alias")).rejects.toThrow(
      'Db2 publishes no definition text for the kind "alias"',
    );
  });

  test("other refusals: a sourced and a federated routine, an unknown origin, no origin, empty text", async () => {
    const provider = await connected();
    const answers: Record<string, unknown>[] = [
      { ...definition(null), ORIGIN: "U" },
      { ...definition(null), ORIGIN: "F" },
      { ...definition(null), ORIGIN: "Z" },
      definition(null),
      definition("   "),
    ];
    const sentences: string[] = [];
    for (const answer of answers) {
      refused = new Map();
      const original = driver.Client.prototype.query;
      driver.Client.prototype.query = async function (sql: string, params?: unknown[]) {
        if (sql === ROUTINE_SOURCE.head || sql === VIEW_SOURCE.head) return rows([answer]);
        return original.call(this, sql, params);
      };
      try {
        const kind = "ORIGIN" in answer ? "function" : "view";
        const part = (await provider.readObjectSource(["APP", "X"], kind)).parts[0];
        expect(isSourcePartUnavailable(part)).toBe(true);
        sentences.push((part as { unavailable: string }).unavailable);
      } finally {
        driver.Client.prototype.query = original;
      }
    }
    expect(sentences).toEqual([
      "SOURCED routine: it is defined as another function, with no body of its own.",
      "FEDERATED procedure: its body lives on the remote data source.",
      "SYSCAT answered no definition text for this routine (ORIGIN Z).",
      "SYSCAT answered no definition text for APP.X.",
      "SYSCAT answered an empty definition.",
    ]);
  });

  test("a definition longer than the byte bound is read in two statements, is partial and says why", async () => {
    const provider = await connected();
    const long = `CREATE VIEW APP.BIG AS SELECT ${"1 AS C, ".repeat(6000)}1 AS Z FROM SYSIBM.SYSDUMMY1`;
    const original = driver.Client.prototype.query;
    const reads: string[] = [];
    driver.Client.prototype.query = async function (sql: string, params?: unknown[]) {
      if (sql === VIEW_SOURCE.head || sql === VIEW_SOURCE.tail) {
        reads.push(sql);
        return rows([sourceRow(VIEW_SOURCE, sql, long)]);
      }
      return original.call(this, sql, params);
    };
    try {
      const cut = (await provider.readObjectSource(["APP", "BIG"], "view")).parts[0] as Record<string, unknown>;
      expect(reads).toEqual([VIEW_SOURCE.head, VIEW_SOURCE.tail]);
      expect((cut.text as string).startsWith("CREATE VIEW APP.BIG AS SELECT 1 AS C, ")).toBe(true);
      expect(cut.form).toBe("partial");
      expect(cut.truncated).toEqual({ limit: 32672, reason: SOURCE_TRUNCATION_REASON });
      expect((cut.text as string).length).toBe(32672);

      const bounded = (await provider.readObjectSource(["APP", "BIG"], "view", 100)).parts[0] as Record<
        string,
        unknown
      >;
      expect(bounded.truncated).toEqual({ limit: 100, reason: sourceBoundTruncationReason(100) });
      expect(bounded.form).toBe("partial");
    } finally {
      driver.Client.prototype.query = original;
    }
  });
});

describe("Db2Provider: source between one and two chunks", () => {
  test("is read whole from two statements and is complete", async () => {
    const provider = await connected();
    const medium = `CREATE VIEW APP.MID AS SELECT 'Grüße' AS G, ${"1 AS C, ".repeat(2500)}1 AS Z FROM SYSIBM.SYSDUMMY1`;
    const original = driver.Client.prototype.query;
    driver.Client.prototype.query = async function (sql: string, params?: unknown[]) {
      if (sql === VIEW_SOURCE.head || sql === VIEW_SOURCE.tail) return rows([sourceRow(VIEW_SOURCE, sql, medium)]);
      return original.call(this, sql, params);
    };
    try {
      const part = (await provider.readObjectSource(["APP", "MID"], "view")).parts[0] as Record<string, unknown>;
      expect(part.text).toBe(medium);
      expect(part.form).toBe("complete");
      expect(part).not.toHaveProperty("truncated");
    } finally {
      driver.Client.prototype.query = original;
    }
  });

  test("an object dropped between the two reads raises as missing", async () => {
    const provider = await connected();
    const medium = `CREATE VIEW APP.MID AS SELECT ${"1 AS C, ".repeat(2500)}1 AS Z FROM SYSIBM.SYSDUMMY1`;
    const original = driver.Client.prototype.query;
    driver.Client.prototype.query = async function (sql: string, params?: unknown[]) {
      if (sql === VIEW_SOURCE.head) return rows([definition(medium)]);
      if (sql === VIEW_SOURCE.tail) return rows([]);
      return original.call(this, sql, params);
    };
    try {
      await expect(provider.readObjectSource(["APP", "MID"], "view")).rejects.toThrow(
        'Db2 holds no view called "MID" in APP',
      );
    } finally {
      driver.Client.prototype.query = original;
    }
  });
});

describe("Db2Provider: the shared object-surface contract", () => {
  test("assertObjectSurface", async () => {
    const provider = await connected();
    await assertObjectSurface(provider, {
      containers: [["APP"], ["DB2INST1"], ["REPORTING"]],
      kinds: {
        table: 3,
        view: 2,
        materialized_query_table: 1,
        alias: 1,
        sequence: 1,
        module: 1,
        procedure: 1,
        function: 3,
        trigger: 1,
      },
      sampleObject: { path: ["APP", "ORDERS"], kind: "table" },
      absentSource: { path: ["APP", "NO_SUCH_VIEW"], kind: "view" },
    });
    await provider.disconnect();
  });
});

// ============================================================================
// Maintenance and monitoring
// ============================================================================

describe("Db2Provider: maintenance", () => {
  test("RUNSTATS and REORG run in a compound block on a table and an MQT", async () => {
    const provider = await connected();
    const executed: string[] = [];
    userQuery = async (sql) => {
      executed.push(sql);
      return { rows: [], rowCount: 0, columns: [], diagnostics: [] };
    };

    const analyze = await provider.runMaintenance("analyze", "Mixed Case", "APP");
    expect(analyze).toMatchObject({ success: true, message: "RUNSTATS completed on APP.Mixed Case" });
    const optimize = await provider.runMaintenance("optimize", "ORDER_TOTALS", "APP");
    expect(optimize.message).toBe("REORG completed on APP.ORDER_TOTALS");
    expect(executed).toEqual([
      `CALL SYSPROC.ADMIN_CMD('RUNSTATS ON TABLE "APP"."Mixed Case" WITH DISTRIBUTION AND DETAILED INDEXES ALL')`,
      `CALL SYSPROC.ADMIN_CMD('REORG TABLE "APP"."ORDER_TOTALS"')`,
    ]);
  });

  test("a view, a missing table and a missing schema are refused before the command is sent", async () => {
    const provider = await connected();
    let executed = 0;
    userQuery = async () => {
      executed += 1;
      return { rows: [], rowCount: 0, columns: [], diagnostics: [] };
    };

    await expect(provider.runMaintenance("analyze", "ORDER_SUMMARY", "APP")).rejects.toThrow(
      "RUNSTATS runs on a table or a materialized query table, and APP.ORDER_SUMMARY is neither (SYSCAT.TABLES.TYPE V).",
    );
    await expect(provider.runMaintenance("optimize", "NOPE", "APP")).rejects.toThrow(
      'Db2 holds no table called "NOPE" in APP',
    );
    await expect(provider.runMaintenance("analyze", "ORDERS")).rejects.toThrow(
      "A schema is required for RUNSTATS on Db2",
    );
    await expect(provider.runMaintenance("vacuum", "ORDERS", "APP")).rejects.toThrow(
      "Unsupported maintenance operation for Db2: vacuum",
    );
    expect(executed).toBe(0);
  });

  test("a refused command is mapped", async () => {
    const provider = await connected();
    userQuery = async () => {
      throw new Error("SQL2306N  The table or index does not exist.");
    };
    await expect(provider.runMaintenance("optimize", "ORDERS", "APP")).rejects.toThrow("SQL2306N");
  });
});

describe("Db2Provider: monitoring", () => {
  test("neutral readings: version and counts, nothing else measured", async () => {
    const provider = await connected();

    expect(await provider.getOverview()).toEqual({
      version: "DB2 v12.1.0.0",
      uptime: "N/A",
      maxConnections: 0,
      databaseSize: "N/A",
      tableCount: 5,
      indexCount: 9,
    });
    expect(await provider.getHealth()).toEqual({
      databaseSize: "N/A",
      cacheHitRatio: CACHE_HIT_RATIO_UNAVAILABLE,
      slowQueries: [],
      activeSessions: [],
    });
    expect(await provider.getPerformanceMetrics()).toEqual({});
    expect(await provider.getSlowQueries()).toEqual([]);
    expect(await provider.getActiveSessions()).toEqual([]);
    expect(await provider.getIndexStats()).toEqual([]);
    expect(await provider.getStorageStats()).toEqual([]);
  });

  test("table statistics list every user table and materialized query table, the rows maintenance runs from", async () => {
    const provider = await connected();
    const row = (schemaName: string, tableName: string, rowCount: number) => ({
      schemaName,
      tableName,
      rowCount,
      totalSize: "N/A",
      totalSizeBytes: 0,
    });

    expect(await provider.getTableStats()).toEqual([
      row("APP", "CUSTOMERS", 2),
      // CARD is -1 until RUNSTATS has run on the table.
      row("APP", "Mixed Case", 0),
      row("APP", "ORDERS", 2),
      row("APP", "ORDER_TOTALS", 2),
      row("REPORTING", "DAILY", 0),
    ]);
  });

  test("a refused table statistics read is mapped and thrown, not answered as an empty list", async () => {
    const provider = await connected();
    refused.set(
      TABLE_STATS_SQL,
      new Error("SQL0551N  The statement failed because the authorization ID does not have the privilege"),
    );
    await expect(provider.getTableStats()).rejects.toThrow("SQL0551N");
  });
});

// ============================================================================
// The agent read-only profile
// ============================================================================

describe("Db2Provider: queryReadOnly under the agent read-only profile", () => {
  const AGENT = { readOnly: true, sendsStatements: true } as const;
  const budget: ReadOnlyStatementBudget = { statementTimeoutMs: 1_000, maxResultRows: 2, maxResultBytes: 1_000 };
  const CHECKS = Object.values(AGENT_PRINCIPAL_STATEMENTS);
  const STATEMENT = "SELECT ID, NAME FROM APP.CUSTOMERS ORDER BY ID";

  /** A server that admits the user and answers `rows` under `columns` for the statement. */
  function server(
    rows: unknown[][] = [[1, "Ada"]],
    columns: Db2ColumnMeta[] = [column("ID", "Integer"), column("NAME", "VarChar(100)")],
    answer: Partial<Record<string, () => Promise<Db2ArrayQueryResult>>> = {},
  ) {
    transactionQuery = async (sql) => {
      const own = answer[sql];
      if (own !== undefined) return own();
      if (sql === AGENT_PRINCIPAL_STATEMENTS.user) {
        return { rows: [{ USERNAME: "AGENT_RO" }], rowCount: 1, columns: [], diagnostics: [] } as never;
      }
      if (CHECKS.includes(sql)) return { rows: [], rowCount: 0, columns: [], diagnostics: [] };
      if (sql === describeAgentStatement(STATEMENT)) return { rows: [], rowCount: 0, columns, diagnostics: [] };
      if (sql === boundAgentStatement(STATEMENT, budget.maxResultRows)) {
        return { rows, rowCount: rows.length, columns, diagnostics: [] };
      }
      throw new Error(`the fake server does not know this statement: ${sql}`);
    };
  }

  /** The calls one agent session made: BEGIN, the checks, the description, the statement, ROLLBACK. */
  const answered = (session: number) => [
    { session, call: "BEGIN" },
    ...CHECKS.map((sql) => ({ session, call: sql, params: undefined })),
    { session, call: describeAgentStatement(STATEMENT), params: undefined, options: { rowMode: "array" } },
    {
      session,
      call: boundAgentStatement(STATEMENT, budget.maxResultRows),
      params: undefined,
      options: { rowMode: "array" },
    },
    { session, call: "ROLLBACK" },
  ];

  test("an agent call's session is opened with the certificates of the build context (FND-2 slice 4)", async () => {
    server();
    const trust = trustMaterialOf(1);
    const files = recordingCaFileSystem();
    const provider = new Db2Provider(
      { ...baseConfig, ssl: { mode: "verify-system" } },
      {},
      { ...AGENT, trust },
      {
        loadDriver: async () => driver,
        caFileSystem: files.fs,
      },
    );
    await provider.connect();
    await provider.queryReadOnly(STATEMENT, budget);

    expect(files.written).toEqual([trust.certificates[0], trust.certificates[0]]);
    expect(built).toHaveLength(2);
    expect(built[1].caCert).toBe(join(tmpdir(), "libredb-db2-trust-2", "ca.pem"));
    expect(files.gone).toEqual([join(tmpdir(), "libredb-db2-trust-2")]);
    await provider.disconnect();
  });

  test("refuses an editor handle and the operations profile before it sends anything", async () => {
    for (const execution of [
      {},
      { readOnly: true },
      { readOnly: true, sendsStatements: false },
      { sendsStatements: true },
    ]) {
      const provider = await connected({}, execution);
      const refused = await provider.queryReadOnly(STATEMENT, budget).catch((caught: unknown) => caught);
      expect(refused).toEqual(
        new QueryError(
          "Read-only execution requires a provider opened under the agent read-only profile",
          "db2",
          STATEMENT,
        ),
      );
    }
    expect(transactionCalls).toEqual([]);
    expect(built).toHaveLength(4);
  });

  test("refuses before connect, an invalid budget and the estimating plan before it opens a session", async () => {
    await expect(makeProvider({}, AGENT).queryReadOnly(STATEMENT, budget)).rejects.toThrow("not connected");
    const provider = await connected({}, AGENT);
    await expect(provider.queryReadOnly(STATEMENT, { ...budget, maxResultRows: 0 })).rejects.toThrow(
      "Read-only execution budget field maxResultRows must be a positive integer",
    );
    await expect(provider.queryReadOnly(STATEMENT, budget, "estimate-plan")).rejects.toThrow(
      new QueryError("Db2 composes no estimating plan for the agent", "db2", STATEMENT),
    );
    expect(built).toHaveLength(1);
    expect(transactionCalls).toEqual([]);
  });

  test("a statement the derived table cannot hold whole is refused before a connection opens", async () => {
    const provider = await connected({}, AGENT);
    for (const sql of [
      "SELECT 1 FROM SYSIBM.SYSDUMMY1) AS X, LATERAL (SELECT COLNAME FROM SYSCAT.COLUMNS",
      "SELECT 'x FROM APP.ORDERS",
    ]) {
      const refused = await provider.queryReadOnly(sql, budget).catch((caught: unknown) => caught);
      expect(refused).toBeInstanceOf(QueryError);
      expect((refused as Error).message).toStartWith("Read-only execution refused this statement: ");
    }
    expect(built).toHaveLength(1);
    expect(transactionCalls).toEqual([]);
  });

  test("runs each call on a connection of its own: the check, the description and the bounded statement, then rolls back and closes", async () => {
    server();
    const provider = await connected({}, AGENT);
    const shared = sent.length;

    const first = await provider.queryReadOnly(STATEMENT, budget);
    expect(first.rows).toEqual([{ ID: 1, NAME: "Ada" }]);
    expect(first.fields).toEqual(["ID", "NAME"]);
    expect(typeof first.executionTime).toBe("number");
    await provider.queryReadOnly(STATEMENT, budget);

    // Opened like the shared client, never the shared client itself, and nothing reached the shared client.
    expect(built).toHaveLength(3);
    expect(built[1]).toEqual(built[0]);
    expect(built[2]).toEqual(built[0]);
    expect(sent.length).toBe(shared);
    expect(transactionCalls).toEqual([...answered(1), ...answered(2)]);
    expect(closedSessions).toEqual([1, 2]);
    expect(removed).toEqual([join(tmpdir(), "libredb-db2-test"), join(tmpdir(), "libredb-db2-test")]);
    expect(provider.isInTransaction()).toBe(false);
  });

  test("the check it sends before the statement admits the casts and comparisons Db2 generates for a distinct type, by their own catalog rows", async () => {
    server();
    const provider = await connected({}, AGENT);
    await provider.queryReadOnly(STATEMENT, budget);

    // CREATE DISTINCT TYPE grants PUBLIC EXECUTE on them; refusing them would refuse every database with such a type.
    const generated = (alias: string) =>
      `(COALESCE(${alias}.OWNERTYPE, '') = 'S' OR COALESCE(${alias}.ORIGIN, '') = 'S' ` +
      `AND COALESCE(${alias}.ROUTINETYPE, '') = 'F' ` +
      `AND (${alias}.IMPLEMENTATION IS NULL OR ${alias}.IMPLEMENTATION LIKE 'SYSIBM.%') ` +
      `AND EXISTS (SELECT 1 FROM SYSCAT.ROUTINEPARMS w WHERE w.ROUTINESCHEMA = ${alias}.ROUTINESCHEMA ` +
      `AND w.SPECIFICNAME = ${alias}.SPECIFICNAME AND EXISTS (SELECT 1 FROM SYSCAT.DATATYPES y ` +
      `WHERE y.TYPESCHEMA = w.TYPESCHEMA AND y.TYPENAME = w.TYPENAME AND y.TYPESCHEMA = ${alias}.ROUTINESCHEMA ` +
      "AND y.METATYPE = 'T' AND y.SOURCESCHEMA = 'SYSIBM')) " +
      `AND NOT EXISTS (SELECT 1 FROM SYSCAT.ROUTINEPARMS w WHERE w.ROUTINESCHEMA = ${alias}.ROUTINESCHEMA ` +
      `AND w.SPECIFICNAME = ${alias}.SPECIFICNAME AND COALESCE(w.TYPESCHEMA, '') <> 'SYSIBM' ` +
      "AND NOT EXISTS (SELECT 1 FROM SYSCAT.DATATYPES y WHERE y.TYPESCHEMA = w.TYPESCHEMA " +
      `AND y.TYPENAME = w.TYPENAME AND y.TYPESCHEMA = ${alias}.ROUTINESCHEMA AND y.METATYPE = 'T' ` +
      "AND y.SOURCESCHEMA = 'SYSIBM'))) ";
    const sentChecks = transactionCalls.map((call) => call.call);
    const code = sentChecks.find((sql) => sql === AGENT_PRINCIPAL_STATEMENTS.code) ?? "";
    const reach = sentChecks.find((sql) => sql === AGENT_PRINCIPAL_STATEMENTS.reach) ?? "";
    // A granted routine and a view's function dependency are both admitted by the same rule, and only by it.
    expect(code).toContain(`AND NOT (${generated("r")}AND (COALESCE(r.ROUTINETYPE, '') = 'P' OR `);
    expect(reach).toContain(
      `AND f.SPECIFICNAME = d.BNAME AND ${generated("f")}AND (COALESCE(f.ROUTINETYPE, '') = 'P' OR `,
    );
    // A function a user sources, ORIGIN U, is never of that kind, whatever it is sourced on.
    expect(code.split("COALESCE(r.ORIGIN, '') = 'S' AND COALESCE(r.ROUTINETYPE, '') = 'F'")).toHaveLength(2);
  });

  test("a check that refuses the user leaves as it came, sends no statement, and still rolls back and closes", async () => {
    server();
    const base = transactionQuery;
    transactionQuery = async (sql) =>
      sql === AGENT_PRINCIPAL_STATEMENTS.code
        ? ({
            rows: [
              {
                GRANTEE: "PUBLIC",
                GRANTEETYPE: "G",
                PRIVILEGE: "EXECUTE",
                KIND: "PROCEDURE",
                SCHEMA: "SYSPROC",
                NAME: "ADMIN_CMD",
              },
            ],
            rowCount: 1,
            columns: [],
            diagnostics: [],
          } as never)
        : base(sql);
    const provider = await connected({}, AGENT);

    const refused = await provider.queryReadOnly(STATEMENT, budget).catch((caught: unknown) => caught);
    expect(refused).toBeInstanceOf(ExecutionProfileError);
    expect((refused as ExecutionProfileError).message).toContain(
      'REVOKE EXECUTE ON SPECIFIC PROCEDURE "SYSPROC"."ADMIN_CMD" FROM PUBLIC RESTRICT',
    );
    expect(transactionCalls.map((call) => call.call)).toEqual(["BEGIN", ...CHECKS, "ROLLBACK"]);
    expect(closedSessions).toEqual([1]);
  });

  test("a check the server will not answer is the environment's failure, not the statement's", async () => {
    server();
    refusedCheck(AGENT_PRINCIPAL_STATEMENTS.reach, new Error("SQL0551N  not authorized to SYSCAT.TABDEP"));
    const provider = await connected({}, AGENT);

    const refused = await provider.queryReadOnly(STATEMENT, budget).catch((caught: unknown) => caught);
    expect(refused).toBeInstanceOf(ConnectionError);
    expect((refused as Error).message).toStartWith(
      "The agent read-only execution profile's check of the Db2 user could not be read: ",
    );
    expect((refused as Error).message).toContain("SQL0551N  not authorized to SYSCAT.TABDEP");
    expect(transactionCalls.at(-1)?.call).toBe("ROLLBACK");
    expect(closedSessions).toEqual([1]);
  });

  test("a LOB or XML column is refused from the description, and the statement is never sent", async () => {
    server([], [column("ID", "Integer"), column("NOTE", "CLOB")]);
    const provider = await connected({}, AGENT);

    await expect(provider.queryReadOnly(STATEMENT, budget)).rejects.toThrow(
      "Read-only execution refused column NOTE of type CLOB",
    );
    expect(transactionCalls.map((call) => call.call)).not.toContain(
      boundAgentStatement(STATEMENT, budget.maxResultRows),
    );
    expect(transactionCalls.at(-1)?.call).toBe("ROLLBACK");
    expect(closedSessions).toEqual([1]);
  });

  test("a statement the server refuses is mapped with its own text, and the call still rolls back and closes", async () => {
    server([], undefined, {
      [describeAgentStatement(STATEMENT)]: async () => {
        throw new Error(
          'SQL Error [SQLSTATE=42501, SQLCODE=-551]: "AGENT_RO" does not have the privilege to perform operation "SELECT"',
        );
      },
    });
    const provider = await connected({}, AGENT);

    const refused = await provider.queryReadOnly(STATEMENT, budget).catch((caught: unknown) => caught);
    expect(refused).toBeInstanceOf(DatabaseError);
    expect((refused as DatabaseError & { query?: string }).query).toBe(STATEMENT);
    expect(transactionCalls.at(-1)?.call).toBe("ROLLBACK");
    expect(closedSessions).toEqual([1]);
  });

  test("a result one row past the row budget is refused, not cut, and one past the byte budget too", async () => {
    server([
      [1, "Ada"],
      [2, "Grace"],
      [3, "Linus"],
    ]);
    const provider = await connected({}, AGENT);
    const overRows = await provider.queryReadOnly(STATEMENT, budget).catch((caught: unknown) => caught);
    expect((overRows as Error).message).toBe("Read-only execution exceeded the row budget: 3 rows > 2 allowed");
    expect(errorKind(overRows)).toBe("row-budget-refusal");

    server([[1, "x".repeat(2_000)]]);
    const overBytes = await provider.queryReadOnly(STATEMENT, budget).catch((caught: unknown) => caught);
    expect((overBytes as Error).message).toMatch(
      /^Read-only execution exceeded the byte budget: \d+ bytes > 1000 allowed$/,
    );
    expect(errorKind(overBytes)).toBe("byte-budget-refusal");
  });

  test("a session that cannot be opened is a connection failure, and nothing is sent", async () => {
    const provider = await connected({}, AGENT);
    connectError = new Error("ECONNREFUSED");

    const refused = await provider.queryReadOnly(STATEMENT, budget).catch((caught: unknown) => caught);
    expect(refused).toBeInstanceOf(ConnectionError);
    expect((refused as Error).message).toBe("Failed to connect to Db2: ECONNREFUSED");
    expect(transactionCalls).toEqual([]);
  });

  test("past the deadline the wait ends with the time refusal, and the session is closed without waiting for it", async () => {
    server();
    let finish: (error: Error) => void = () => {};
    const base = transactionQuery;
    transactionQuery = (sql) =>
      sql === boundAgentStatement(STATEMENT, 2) ? new Promise((_, reject) => (finish = reject)) : base(sql);
    let release: () => void = () => {};
    closeGate = new Promise((resolve) => (release = resolve));
    const provider = await connected({}, AGENT);

    const refused = await provider
      .queryReadOnly(STATEMENT, { ...budget, statementTimeoutMs: 20 })
      .catch((caught: unknown) => caught);
    expect(refused).toEqual(
      new QueryError("Read-only execution exceeded the time budget: no answer within 20ms", "db2", STATEMENT),
    );
    expect(errorKind(refused)).toBe("time-budget-refusal");
    // Retired, not rolled back: the close ends the unit of work, and Db2 rolls it back then.
    expect(transactionCalls.map((call) => call.call)).not.toContain("ROLLBACK");
    expect(closedSessions).toEqual([1]);
    expect(removed).toEqual([]);

    finish(new Error("SQL30081N  the connection was closed"));
    release();
    await settle();
    expect(removed).toHaveLength(1);
  });

  test("the call settles once a session that fails to close is logged, and a failed rollback still closes it", async () => {
    server();
    endError = new Error("SQL30081N  rollback lost");
    closeError = new Error("socket already gone");
    const provider = await connected({}, AGENT);

    await expect(provider.queryReadOnly(STATEMENT, budget)).resolves.toMatchObject({ rows: [{ ID: 1, NAME: "Ada" }] });
    expect(transactionCalls.at(-1)?.call).toBe("ROLLBACK");
    expect(closedSessions).toEqual([1]);
    expect(removed).toHaveLength(1);
  });
});

/** Makes the fake server refuse one statement inside a transaction, answering every other as before. */
function refusedCheck(sql: string, error: Error): void {
  const base = transactionQuery;
  transactionQuery = async (sent) => {
    if (sent === sql) throw error;
    return base(sent);
  };
}

// ============================================================================
// MCP run_read_query on Db2
// ============================================================================

/**
 * MCP's `run_read_query` serves Db2 through the agent read-only acquisition and the provider's `queryReadOnly`, the
 * path agent mode uses: the user is checked before every statement on the statement's own connection, and the
 * statement goes out inside the derived table. The MCP fence refuses a write-shaped statement before anything is
 * acquired; the check's refusal comes from the statement call and is answered as its failure. The context
 * hands the run the provider this file's fake driver drives, as the factory would hand it the real one.
 */
describe("MCP run_read_query on a Db2 connection", () => {
  const AGENT = { readOnly: true, sendsStatements: true } as const;
  const CHECKS = Object.values(AGENT_PRINCIPAL_STATEMENTS);
  const SEED = {
    id: "seed:ledger",
    name: "ledger",
    type: "db2",
    seedId: "ledger",
    managed: true,
    mcp: true,
    roles: ["*"],
    host: "db2.example.com",
    port: 50001,
    database: "TESTDB",
    user: "agent_ro",
    password: "not-a-real-password",
    createdAt: new Date(0),
  } as ManagedConnection;
  const DERIVED =
    /^SELECT \* FROM \(\n([\s\S]*)\n\) AS LIBREDB_AGENT_READ (?:WHERE 1 = 0|ORDER BY ORDER OF LIBREDB_AGENT_READ FETCH FIRST (\d+) ROWS ONLY)$/;

  let acquired: string[] = [];
  /** The statements sent inside the derived table, as the provider bounded them. */
  let bounded: string[] = [];

  /**
   * A server that admits the user, or answers `findings` for one check, and answers every statement with `rows` of one
   * `ID` column, or `answer`'s own answer.
   */
  function server(
    rows: unknown[][] = [[1], [2], [3]],
    findings: Partial<Record<keyof typeof AGENT_PRINCIPAL_STATEMENTS, Record<string, unknown>[]>> = {},
    answer?: (statement: string) => Promise<Db2ArrayQueryResult>,
  ) {
    const columns = [column("ID", "Integer")];
    transactionQuery = async (sql) => {
      if (sql === AGENT_PRINCIPAL_STATEMENTS.user) {
        return { rows: [{ USERNAME: "AGENT_RO" }], rowCount: 1, columns: [], diagnostics: [] } as never;
      }
      const check = (Object.keys(AGENT_PRINCIPAL_STATEMENTS) as (keyof typeof AGENT_PRINCIPAL_STATEMENTS)[]).find(
        (name) => AGENT_PRINCIPAL_STATEMENTS[name] === sql,
      );
      if (check !== undefined) {
        const found = findings[check] ?? [];
        return { rows: found, rowCount: found.length, columns: [], diagnostics: [] } as never;
      }
      const derived = DERIVED.exec(sql);
      if (derived === null) throw new Error(`the fake server does not know this statement: ${sql}`);
      if (derived[2] === undefined) return { rows: [], rowCount: 0, columns, diagnostics: [] };
      bounded.push(sql);
      if (answer !== undefined) return answer(derived[1]);
      return { rows, rowCount: rows.length, columns, diagnostics: [] };
    };
  }

  function contextFor(): McpConnectionContext {
    return {
      caller: { username: "alice", role: "admin" },
      visibleConnections: async () => [SEED],
      resolve: async () => SEED,
      textScrub: fakeTextScrub,
      acquire: async (_connection: ManagedConnection, profile: string) => {
        acquired.push(profile);
        return connected({ user: "agent_ro", password: "not-a-real-password" }, AGENT);
      },
    } as unknown as McpConnectionContext;
  }

  function call(args: Record<string, unknown>, signal = new AbortController().signal) {
    const parsed = RunReadQueryInputSchema.parse({ connection_id: SEED.id, ...args }) as McpStatementInput;
    return runReadQuery(parsed, { context: contextFor(), signal });
  }

  /** The same tool with its statement fence removed, so a write reaches the boundary under test. */
  const UNFENCED: McpStatementArm = { ...mcpStatementArm("run_read_query"), fence: () => null };

  function unfenced(args: Record<string, unknown>) {
    const parsed = UNFENCED.inputSchema.parse({ connection_id: SEED.id, ...args }) as McpStatementInput;
    return runStatement(UNFENCED, parsed, { context: contextFor(), signal: new AbortController().signal });
  }

  const textOf = (result: { content: { type: string; text?: string }[] }) =>
    result.content.map((part) => part.text ?? "").join(" ");

  afterEach(() => {
    acquired = [];
    bounded = [];
  });

  test("the legacy row's `mcp.statementRead` opens Db2", () => {
    expect(statementRead.db2).toBe(true);
  });

  test("reads rows under the agent profile, the check before the statement, paged one row past max_rows", async () => {
    server();

    const result = await call({ sql: "SELECT ID FROM APP.ORDERS ORDER BY ID", max_rows: 2 });

    expect(result.isError).toBeUndefined();
    expect(acquired).toEqual(["agent-read-only"]);
    const calls = transactionCalls.map(({ call: sql }) => sql);
    expect(calls.slice(0, CHECKS.length + 1)).toEqual(["BEGIN", ...CHECKS]);
    expect(bounded).toEqual([
      boundAgentStatement("SELECT ID FROM APP.ORDERS ORDER BY ID FETCH FIRST 3 ROWS ONLY", MCP_PROVIDER_ROW_CAP),
    ]);
    expect(result.structuredContent).toMatchObject({
      connection_id: "seed:ledger",
      rows: [{ ID: 1 }, { ID: 2 }],
      row_count: 2,
      truncated: true,
      truncated_by: "max_rows",
      pagination: { offset: 0, limit: 2, hasMore: true, nextOffset: 2, wasLimited: true },
      hint: "Call again with offset 2 for the next page.",
    });
    expect((result.content as { text: string }[])[0]?.text).toBe(DATABASE_CONTENT_NOTICE);
  });

  test("checks the user before every statement, with no verdict kept between calls", async () => {
    server();

    await call({ sql: "SELECT ID FROM APP.ORDERS" });
    await call({ sql: "SELECT ID FROM APP.ORDERS" });

    expect(transactionCalls.filter(({ call: sql }) => sql === AGENT_PRINCIPAL_STATEMENTS.privileges)).toHaveLength(2);
    expect(transactionCalls.filter(({ call: sql }) => sql === AGENT_PRINCIPAL_STATEMENTS.statistics)).toHaveLength(2);
  });

  test("pages with OFFSET m ROWS FETCH NEXT n ROWS ONLY inside the derived table", async () => {
    server([[3]]);

    const result = await call({ sql: "SELECT ID FROM APP.ORDERS ORDER BY ID", max_rows: 2, offset: 2 });

    expect(bounded).toEqual([
      boundAgentStatement(
        "SELECT ID FROM APP.ORDERS ORDER BY ID OFFSET 2 ROWS FETCH NEXT 3 ROWS ONLY",
        MCP_PROVIDER_ROW_CAP,
      ),
    ]);
    expect(result.structuredContent).toMatchObject({
      rows: [{ ID: 3 }],
      pagination: { offset: 2, limit: 2, hasMore: false, nextOffset: null, wasLimited: true },
    });
  });

  test("refuses an offset on a statement it cannot page, before anything is sent", async () => {
    server();

    for (const [sql, text] of [
      ["VALUES (1), (2), (3)", "This statement's result cannot be paged. Call again without offset."],
      ...[
        "SELECT ID FROM APP.ORDERS FETCH FIRST 5 ROWS ONLY",
        "SELECT ID FROM APP.ORDERS ORDER BY ID OFFSET 1 ROWS FETCH NEXT 5 ROWS ONLY",
        "SELECT ID FROM APP.ORDERS ORDER BY ID LIMIT 5",
      ].map(
        (sql) =>
          [
            sql,
            "This query has its own FETCH FIRST, OFFSET ... FETCH or LIMIT, so it cannot be paged with offset. Remove it and page with offset, or page it in SQL: ORDER BY ... OFFSET m ROWS FETCH NEXT n ROWS ONLY.",
          ] as const,
      ),
    ] as const) {
      const result = await call({ sql, offset: 1 });

      expect(result).toEqual({ content: [{ type: "text", text }], isError: true });
    }
    expect(transactionCalls).toEqual([]);
  });

  const fenced = (code: string) =>
    `The statement was refused before it reached the database (${code}). On this engine run_read_query runs one read-only statement: a SELECT (a WITH is fine), or VALUES.`;

  test.each([
    ["INSERT INTO APP.CUSTOMERS VALUES (99, 'x')", "NON_READ_STATEMENT"],
    ["UPDATE APP.CUSTOMERS SET NAME = 'x'", "NON_READ_STATEMENT"],
    ["DELETE FROM APP.CUSTOMERS", "NON_READ_STATEMENT"],
    [
      "MERGE INTO APP.CUSTOMERS T USING (VALUES (1)) S (ID) ON T.ID = S.ID WHEN MATCHED THEN DELETE",
      "NON_READ_STATEMENT",
    ],
    ["SELECT * FROM FINAL TABLE (INSERT INTO APP.CUSTOMERS VALUES (99, 'x'))", "SIDE_EFFECT_KEYWORD"],
    ["BEGIN ATOMIC INSERT INTO APP.CUSTOMERS VALUES (99, 'x'); END", "MULTIPLE_STATEMENTS"],
    ["CALL SYSPROC.ADMIN_CMD('EXPORT TO /tmp/x.del OF DEL SELECT * FROM APP.ORDERS')", "NON_READ_STATEMENT"],
    ["CREATE TABLE AGENT_RO.T (ID INTEGER)", "NON_READ_STATEMENT"],
    ["SET CURRENT SCHEMA = 'APP'", "NON_READ_STATEMENT"],
    ["DECLARE GLOBAL TEMPORARY TABLE SESSION.T (ID INTEGER)", "NON_READ_STATEMENT"],
    ["LOCK TABLE APP.ORDERS IN EXCLUSIVE MODE", "NON_READ_STATEMENT"],
    ["COMMIT", "NON_READ_STATEMENT"],
    ["SELECT 1 FROM SYSIBM.SYSDUMMY1; DELETE FROM APP.CUSTOMERS", "MULTIPLE_STATEMENTS"],
  ])("%p is refused at admission, before anything is acquired or sent", async (sql, code) => {
    server();

    const result = await call({ sql });

    expect(result).toEqual({ content: [{ type: "text", text: fenced(code) }], isError: true });
    expect(acquired).toEqual([]);
    expect(transactionCalls).toEqual([]);
  });

  // Each is a read to the fence, which admits a VALUES and an EXPLAIN without ANALYZE. Inside the derived table the
  // server refuses both (measured on 12.1.0.0): NEXT VALUE FOR with SQL0348N, and an EXPLAIN, which would write the
  // explain tables, with SQL0104N. The check also refuses any grantee holding USAGE on a sequence.
  test.each([
    ["VALUES NEXT VALUE FOR APP.ORDER_SEQ", "SQL Error [SQLSTATE=428F9, SQLCODE=-348]: Prepare failed"],
    ["EXPLAIN PLAN FOR SELECT ID FROM APP.ORDERS", "SQL Error [SQLSTATE=42601, SQLCODE=-104]: Prepare failed"],
  ])("%p passes the fence and is answered as the server's own refusal", async (sql, refusal) => {
    server(undefined, {}, async () => {
      throw new Error(refusal);
    });

    const result = await call({ sql });

    expect(acquired).toEqual(["agent-read-only"]);
    expect(bounded).toEqual([boundAgentStatement(sql, MCP_PROVIDER_ROW_CAP)]);
    expect(result).toEqual({
      content: [
        { type: "text", text: DATABASE_CONTENT_NOTICE },
        { type: "text", text: `${MCP_ENGINE_ERROR_PREFIX}${refusal}` },
      ],
      structuredContent: { error: { kind: "database", code: "DATABASE_ERROR", outcome: "unknown" } },
      isError: true,
    });
  });

  test("a statement that closes the derived table early, its fence removed, is refused before it is sent", async () => {
    server();

    const result = await unfenced({
      sql: "SELECT 1 AS A FROM SYSIBM.SYSDUMMY1) AS X, FINAL TABLE (INSERT INTO APP.CUSTOMERS VALUES (99, 'x')) AS Y, (SELECT 1 AS B FROM SYSIBM.SYSDUMMY1",
    });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain(
      "Read-only execution refused this statement: it closes a parenthesis it did not open",
    );
    expect(transactionCalls).toEqual([]);
  });

  test("a user the check refuses is answered with the check's refusal, and the statement is never sent", async () => {
    server(undefined, {
      authorities: [
        {
          AUTHORITY: "DBADM",
          D_USER: "Y",
          D_GROUP: "N",
          D_PUBLIC: "N",
          ROLE_USER: "N",
          ROLE_GROUP: "N",
          ROLE_PUBLIC: "N",
        },
      ],
      statistics: [
        {
          GRANTEE: "PUBLIC",
          GRANTEETYPE: "G",
          PRIVILEGE: "SELECT",
          KIND: "TABLE",
          SCHEMA: "SYSCAT",
          NAME: "COLDIST",
        },
      ],
    });

    const result = await call({ sql: "SELECT COLVALUE FROM SYSCAT.COLDIST" });

    // The check runs before every statement, on the statement's own connection, so its refusal comes from the
    // statement call and is answered in the tool's sentence, behind a notice naming the provider that wrote it, since
    // it quotes names a user of the database chose.
    expect(result).toEqual({
      content: [
        { type: "text", text: providerTextNotice(providerAuthor("db2")) },
        {
          type: "text",
          text:
            "run_read_query cannot run on this connection: The agent read-only execution profile refuses the Db2 user " +
            "AGENT_RO: it holds a database or instance authority beyond CONNECT; it may read the catalog's distribution " +
            "or column statistics, which hold stored values of every table's columns, whether or not it may read the " +
            "table, or an IBM table or view only a grant a user made lets it read, such as a monitor view of other " +
            'sessions\' statements. Run, as an administrator: REVOKE DBADM ON DATABASE FROM USER "AGENT_RO"; ' +
            `REVOKE SELECT ON TABLE "SYSCAT"."COLDIST" FROM PUBLIC. It runs on ${RUN_READ_QUERY_ENGINES}.`,
        },
      ],
      structuredContent: {
        error: { kind: "execution-profile", code: "PROFILE_PRIVILEGES_TOO_BROAD", outcome: "unknown" },
      },
      isError: true,
    });
    expect(bounded).toEqual([]);
    expect(transactionCalls.at(-1)?.call).toBe("ROLLBACK");
  });

  test("a result past the provider's 1000-row budget is refused, never cut", async () => {
    server(Array.from({ length: MCP_PROVIDER_ROW_CAP + 1 }, (_, index) => [index]));

    const result = await call({ sql: "SELECT ID FROM APP.ORDERS FETCH FIRST 2000 ROWS ONLY" });

    expect(result).toEqual({
      content: [
        {
          type: "text",
          text: "The result has more than 1000 rows, the most this server reads for one call. Add FETCH FIRST n ROWS ONLY with n of 1000 or less, or remove your own FETCH FIRST, OFFSET ... FETCH or LIMIT and page with offset.",
        },
      ],
      structuredContent: { error: { kind: "row-budget-refusal", code: "QUERY_ERROR", outcome: "unknown" } },
      isError: true,
    });
  });

  test("a result past the provider's 1 MiB budget is refused, never cut", async () => {
    server(Array.from({ length: 40 }, () => ["x".repeat(30_000)]));

    const result = await call({ sql: "SELECT ID FROM APP.ORDERS FETCH FIRST 40 ROWS ONLY" });

    expect(result).toEqual({
      content: [
        {
          type: "text",
          text: "The result is larger than 1 MiB, the most this server reads for one call. Select fewer or narrower columns, or add FETCH FIRST n ROWS ONLY with a smaller n.",
        },
      ],
      structuredContent: { error: { kind: "byte-budget-refusal", code: "QUERY_ERROR", outcome: "unknown" } },
      isError: true,
    });
  });

  test("a statement past timeout_ms is answered as the timeout", async () => {
    server(undefined, {}, () => new Promise(() => {}));

    const result = await call({ sql: "SELECT ID FROM APP.ORDERS", timeout_ms: 500 });

    expect(result).toEqual({
      content: [
        {
          type: "text",
          text: "The statement did not finish within timeout_ms (500 ms). Narrow it, or raise timeout_ms up to 30000.",
        },
      ],
      isError: true,
    });
  });
});
