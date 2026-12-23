/**
 * The SQL writing route, `POST /api/db/sql-writing` (src/app/api/db/sql-writing/route.ts): for an engine whose provider
 * package names a function of its own at an SQL writing or migration DDL slot, Studio's server writes the result
 * export's SQL forms, the migration and the inline edit's bound values with that function, called through the
 * package's function table (src/lib/provider-host/server-sql-writing.ts). The rows an export is written from are the
 * ones the body carries, which the browser masked: a masked cell comes back as the masked text it was sent, and no line
 * logged holds a cell. A body over the route's bound is refused before anything is read or called.
 *
 * The engine is planted (tests/helpers/planted-sql-engine.ts) with a function table of its own; only `@/lib/auth` is
 * mocked. Every marker is generated at run time, and nothing awaits a timer.
 */
// oxlint-disable no-await-in-loop -- each post runs after the one before, on one rate limiter cleared per post.
import { describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { ProviderFunction } from "@libredb/provider-sdk/calls";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import type { ServerCatalog } from "@/lib/db/server-catalog";
import { logger } from "@/lib/logger";
import type { SchemaDiff } from "@/lib/schema-diff/types";
import * as serverSqlWriting from "@/lib/provider-host/server-sql-writing";
import { SQL_WRITING_BODY_MAX_BYTES, SQL_WRITTEN_IN_BROWSER_SENTENCE } from "@/lib/provider-host/server-sql-writing";
import { parseResponseJSON } from "../../helpers/mock-next";
import { withCatalog, type EditableEngine, withSqlWritingFacts } from "../../helpers/package-catalog";
import { plantedSqlEngine } from "../../helpers/planted-sql-engine";

const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mock(async () => ({ role: "admin", username: "admin", iat: 1_700_000_000 })),
  readSession: mock(async () => ({
    kind: "authenticated",
    session: { role: "admin", username: "admin", iat: 1_700_000_000 },
  })),
}));

const route = await import("@/app/api/db/sql-writing/route");

/** A connection of `engine` with its own id and a generated secret. */
function connectionOf(engine: string): Record<string, unknown> {
  return { id: `conn-${randomUUID()}`, name: "Writing", type: engine, host: "writing.local", password: randomUUID() };
}

/** The status and body the route answers for `body`, with `catalog` installed. */
async function post(catalog: ServerCatalog, body: unknown): Promise<{ status: number; body: unknown }> {
  clearRateLimitState();
  return withCatalog(catalog, async () => {
    const response = await route.POST(
      new Request("http://localhost:3000/api/db/sql-writing", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: typeof body === "string" ? body : JSON.stringify(body),
      }) as never,
    );
    return { status: response.status, body: await parseResponseJSON<unknown>(response) };
  });
}

/** The package names its own function at each slot `own` lists, by the name it maps the slot to. */
interface OwnNames {
  readonly typedLiteral?: string;
  readonly declareFromSample?: string;
  readonly boundEdit?: string;
  readonly createTableKeyClause?: string;
  readonly columnDef?: string;
  readonly dropIndex?: string;
  readonly dropColumn?: string;
  readonly modifyColumn?: string;
}

/** A planted engine naming its own functions at the slots `own` lists, exporting `functions` under those names. */
function plantedWriting(own: OwnNames, functions: Readonly<Record<string, ProviderFunction>>) {
  return plantedSqlEngine({
    functions,
    edit: (engine: EditableEngine) => {
      const writing = withSqlWritingFacts(engine);
      writing.placeholder = "placeholderDollar";
      if (own.typedLiteral !== undefined) writing.export.typedLiteral = own.typedLiteral;
      if (own.declareFromSample !== undefined) writing.export.declareFromSample = own.declareFromSample;
      if (own.boundEdit !== undefined) writing.inlineEdit.boundEdit = own.boundEdit;
      if (own.createTableKeyClause !== undefined) {
        writing.export.createTableKey = { note: "-- Acme keys the first column.\n", clause: own.createTableKeyClause };
      }
      const ddl = engine.migrationDdl as Record<string, unknown>;
      if (own.columnDef !== undefined) ddl.columnDef = own.columnDef;
      if (own.dropIndex !== undefined) ddl.dropIndex = own.dropIndex;
      if (own.dropColumn !== undefined) ddl.dropColumn = own.dropColumn;
      if (own.modifyColumn !== undefined) ddl.modifyColumn = own.modifyColumn;
    },
  });
}

/** `diff` with one added foreign key on its first table, `members` beside the members every key holds. */
function withForeignKey(diff: SchemaDiff, members: Record<string, unknown>): unknown {
  const [first, ...rest] = diff.tables;
  const key = {
    action: "added",
    columnName: "customer_id",
    targetReferencedTable: "s.customers",
    changes: [],
    ...members,
  };
  return { ...diff, tables: [{ ...first, foreignKeys: [key] }, ...rest] };
}

/** A diff that adds a table of two columns and alters another: drops an index and modifies a column. */
function diffOf(table: string): SchemaDiff {
  return {
    hasChanges: true,
    summary: { added: 1, removed: 0, modified: 1 },
    tables: [
      {
        action: "added",
        tableName: `${table}_new`,
        columns: [
          { action: "added", columnName: "id", targetType: "INT", targetIsPrimary: true, changes: [] },
          { action: "added", columnName: "note", targetType: "TEXT", targetNullable: true, changes: [] },
        ],
        indexes: [],
        foreignKeys: [],
      },
      {
        action: "modified",
        tableName: table,
        columns: [
          {
            action: "modified",
            columnName: "note",
            sourceType: "TEXT",
            targetType: "VARCHAR(10)",
            changes: ["type"],
          },
        ],
        indexes: [{ action: "removed", indexName: "ix_note", sourceColumns: ["note"], changes: [] }],
        foreignKeys: [],
      },
    ],
  };
}

describe("the SQL writing route", () => {
  test("an export of an engine whose package writes its typed cells is written on the server by the package's function", async () => {
    const marker = randomUUID();
    const handed: unknown[][] = [];
    const planted = plantedWriting(
      { typedLiteral: "acmeTyped", declareFromSample: "acmeDeclare" },
      {
        acmeTyped: (...args: unknown[]) => {
          handed.push(args);
          const [value, declared] = args as [unknown, string | null];
          if (declared === "MAP") return { unwritable: "a map Acme reads no literal for" };
          return declared === "TAG" ? `TAG '${String(value)}'` : null;
        },
        acmeDeclare: (declared: string, sample: unknown) => (declared === "TAG" ? `TAG(${String(sample)})` : null),
      },
    );
    const connection = connectionOf(planted.engine.id);
    const rows = [
      { id: 1, tag: marker, map: null },
      { id: 2, tag: "b", map: { k: 1 } },
    ];
    const columnTypes = { id: "INT", tag: "TAG", map: "MAP" };
    const insert = await post(planted.server, {
      connection,
      form: "export",
      format: "sql-insert",
      fields: ["id", "tag", "map"],
      rows,
      firstRow: 40,
      tabName: "acme_rows",
      columnTypes,
    });
    expect(insert).toEqual({
      status: 200,
      body: {
        text: [
          `INSERT INTO acme_rows ("id", "tag", "map") VALUES (1, TAG '${marker}', NULL);`,
          '-- Row 42 skipped: column "map" holds a map Acme reads no literal for, which ' +
            `${planted.engine.id} has no literal for.`,
        ].join("\n"),
      },
    });
    // The package's function was handed each cell that is not null with its declared type and Studio's scalar writer.
    expect(handed.map(([value, declared]) => [value, declared])).toEqual([
      [1, "INT"],
      [marker, "TAG"],
      [2, "INT"],
      ["b", "TAG"],
      [{ k: 1 }, "MAP"],
    ]);
    expect(handed.every(([, , scalar]) => typeof scalar === "function")).toBe(true);

    const ddl = await post(planted.server, {
      connection,
      form: "export",
      format: "sql-ddl",
      fields: ["id", "tag"],
      rows: [{ id: 1, tag: marker }],
      firstRow: 0,
      tabName: "acme_rows",
      columnTypes,
    });
    expect(ddl).toEqual({
      status: 200,
      body: { text: `CREATE TABLE acme_rows (\n  "id" INT,\n  "tag" TAG(${marker})\n);` },
    });
  });

  test("a CREATE TABLE export's key clause a package names is written by its function, under the note its engine states", async () => {
    const handed: unknown[][] = [];
    const planted = plantedWriting(
      { createTableKeyClause: "acmeKeyClause" },
      {
        acmeKeyClause: (...args: unknown[]) => {
          handed.push(args);
          const [quoted] = args as [readonly string[]];
          return `PRIMARY KEY (${quoted[0]})`;
        },
      },
    );
    const answer = await post(planted.server, {
      connection: connectionOf(planted.engine.id),
      form: "export",
      format: "sql-ddl",
      fields: ["id", "note"],
      rows: [{ id: 1, note: "a" }],
      firstRow: 0,
      tabName: "acme_rows",
      columnTypes: { id: "INT", note: "TEXT" },
    });
    expect(answer).toEqual({
      status: 200,
      body: {
        text: '-- Acme keys the first column.\nCREATE TABLE acme_rows (\n  "id" INT,\n  "note" TEXT,\n  PRIMARY KEY ("id")\n);',
      },
    });
    // The function was handed the quoted column names, a frozen copy, and nothing else.
    expect(handed).toEqual([[['"id"', '"note"']]]);
    expect(Object.isFrozen(handed[0]?.[0])).toBe(true);
  });

  test("a masked cell is written as the masked text it was sent, and no line logged holds a cell", async () => {
    const secret = randomUUID();
    const masked = "*".repeat(8);
    const planted = plantedWriting(
      { typedLiteral: "acmeTyped" },
      {
        acmeTyped: (value: unknown) => {
          if (value === secret) throw new Error(`refused ${secret}`);
          return `'${String(value)}'`;
        },
      },
    );
    const lines: unknown[] = [];
    const spies = (["error", "warn", "info", "debug"] as const).map((level) =>
      spyOn(logger, level).mockImplementation((...args: unknown[]) => {
        lines.push(args);
      }),
    );
    try {
      const connection = connectionOf(planted.engine.id);
      const body = (cell: string) => ({
        connection,
        form: "export",
        format: "sql-insert",
        fields: ["email"],
        rows: [{ email: cell }],
        firstRow: 0,
        tabName: "people",
      });
      expect(await post(planted.server, body(masked))).toEqual({
        status: 200,
        body: { text: `INSERT INTO people ("email") VALUES ('${masked}');` },
      });
      // A package that fails on a cell is answered in Studio's words, and the cell reaches no log line.
      const failed = await post(planted.server, body(secret));
      expect(failed.status).toBe(502);
      expect(JSON.stringify(failed.body).includes(secret)).toBe(false);
      expect(lines.length).toBeGreaterThan(0);
      expect(JSON.stringify(lines).includes(secret)).toBe(false);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  test("a migration slot a package names is written by its function", async () => {
    const handed: unknown[][] = [];
    const planted = plantedWriting(
      { columnDef: "acmeColumn", dropIndex: "acmeDropIndex", modifyColumn: "acmeModify" },
      {
        acmeColumn: (column: { columnName: string; targetType?: string }, quoted: string) => {
          handed.push(["column", column.columnName, Object.isFrozen(column)]);
          return `${quoted} ACME ${column.targetType ?? ""}`;
        },
        acmeDropIndex: (index: { name: string; columns: readonly string[] }, table: string) => {
          handed.push(["index", index.name, Object.isFrozen(index.columns)]);
          return `DROP INDEX ${index.name} ON ${table};`;
        },
        acmeModify: (column: { columnName: string }, quoted: string, table: string) => [
          `ALTER TABLE ${table} MODIFY ${quoted} VARCHAR(10);`,
          `-- ${column.columnName} changed`,
        ],
      },
    );
    const answer = await post(planted.server, {
      connection: connectionOf(planted.engine.id),
      form: "migration",
      diff: diffOf("acme"),
    });
    expect(answer.status).toBe(200);
    const text = (answer.body as { text: string }).text;
    expect(text.split("\n").slice(1)).toEqual([
      `-- Dialect: ${planted.engine.id}`,
      "-- Changes: 1 added, 0 removed, 1 modified",
      "",
      "BEGIN;",
      "",
      "-- Create new tables",
      'CREATE TABLE "acme_new" (',
      '  "id" ACME INT,',
      '  "note" ACME TEXT',
      ',  PRIMARY KEY ("id")',
      ");",
      "",
      "-- Modify existing tables",
      "-- Alter table: acme",
      'DROP INDEX "ix_note" ON "acme";',
      'ALTER TABLE "acme" MODIFY "note" VARCHAR(10);',
      "-- note changed",
      "",
      "COMMIT;",
    ]);
    expect(handed).toEqual([
      ["column", "id", true],
      ["column", "note", true],
      ["index", '"ix_note"', true],
    ]);
  });

  test("a dropped column a package names its own function for is written by it", async () => {
    const handed: unknown[][] = [];
    const planted = plantedWriting(
      { dropColumn: "acmeDropColumn" },
      {
        acmeDropColumn: (column: { columnName: string }, quoted: string, table: string) => {
          handed.push([column.columnName, Object.isFrozen(column), quoted, table]);
          return `ALTER TABLE ${table} DROP ${quoted} ACME;`;
        },
      },
    );
    const diff: SchemaDiff = {
      hasChanges: true,
      summary: { added: 0, removed: 0, modified: 1 },
      tables: [
        {
          action: "modified",
          tableName: "acme",
          columns: [{ action: "removed", columnName: "old", sourceType: "TEXT", changes: [] }],
          indexes: [],
          foreignKeys: [],
        },
      ],
    };
    const answer = await post(planted.server, { connection: connectionOf(planted.engine.id), form: "migration", diff });
    expect(answer.status).toBe(200);
    const text = (answer.body as { text: string }).text;
    expect(text.split("\n").slice(1)).toEqual([
      `-- Dialect: ${planted.engine.id}`,
      "-- Changes: 0 added, 0 removed, 1 modified",
      "",
      "BEGIN;",
      "",
      "-- Modify existing tables",
      "-- Alter table: acme",
      'ALTER TABLE "acme" DROP "old" ACME;',
      "",
      "COMMIT;",
    ]);
    expect(handed).toEqual([["old", true, '"old"', '"acme"']]);
  });

  test("a migration names the constraint that owns an index, and a constraint of another kind is refused", async () => {
    const planted = plantedWriting({ dropColumn: "acmeDrop" }, { acmeDrop: () => "" });
    const diffWith = (owner: string) => ({
      hasChanges: true,
      summary: { added: 0, removed: 0, modified: 1 },
      tables: [
        {
          action: "modified",
          tableName: "acme",
          columns: [],
          indexes: [
            {
              action: "modified",
              indexName: "acme_sku_key",
              sourceColumns: ["sku"],
              targetColumns: ["sku", "shop"],
              sourceConstraint: owner,
              targetConstraint: owner,
              changes: [],
            },
          ],
          foreignKeys: [],
        },
      ],
    });
    const migrate = (owner: string) =>
      post(planted.server, { connection: connectionOf(planted.engine.id), form: "migration", diff: diffWith(owner) });

    const written = await migrate("exclusion");
    expect(written.status).toBe(200);
    expect(
      (written.body as { text: string }).text.split("\n").filter((line) => line.includes("constraint on")),
    ).toEqual([
      '-- The exclusion constraint on (sku) of acme is not removed: the engine keeps its index "acme_sku_key" itself, with no index statement for it. Remove the constraint by hand.',
      '-- The exclusion constraint on (sku, shop) of acme is not written: the engine keeps its index "acme_sku_key" itself, with no index statement for it. Add the constraint by hand.',
    ]);
    expect((await migrate("check")).status).toBe(400);
    expect((await migrate("toString")).status).toBe(400);
  });

  test("a bound edit answers each edit's right-hand side and the values it binds, numbered from one", async () => {
    const planted = plantedWriting(
      { boundEdit: "acmeBound" },
      {
        acmeBound: (text: string, declared: string | null, bind: (value: string) => string) =>
          declared === "DATE" ? `TO_DATE(${bind(text)}, 'YYYY-MM-DD')` : null,
      },
    );
    const marker = randomUUID();
    expect(
      await post(planted.server, {
        connection: connectionOf(planted.engine.id),
        form: "bound-edit",
        edits: [
          { text: "2026-12-06", declaredType: "DATE" },
          { text: marker, declaredType: null },
        ],
      }),
    ).toEqual({
      status: 200,
      body: { values: ["TO_DATE($1, 'YYYY-MM-DD')", "$2"], binds: ["2026-12-06", marker] },
    });
  });

  test("a bound edit that binds a value that is no text is answered 502 as the package's failure, and a binder kept past its call binds nothing", async () => {
    let kept: ((value: unknown) => string) | undefined;
    const planted = plantedWriting(
      { boundEdit: "acmeBound" },
      {
        acmeBound: (text: string, _declared: string | null, bind: (value: unknown) => string) => {
          kept = bind;
          return text === "number" ? `CAST(${bind(1)} AS INT)` : `${bind(text)}::date`;
        },
      },
    );
    const connection = connectionOf(planted.engine.id);
    const error = spyOn(logger, "error").mockImplementation(() => {});
    try {
      const refused = await post(planted.server, {
        connection,
        form: "bound-edit",
        edits: [{ text: "number", declaredType: "INT" }],
      });
      expect(refused.status).toBe(502);
      expect(JSON.stringify(refused.body)).not.toContain("CAST");

      const written = await post(planted.server, {
        connection,
        form: "bound-edit",
        edits: [{ text: "2026-12-12", declaredType: "DATE" }],
      });
      expect(written).toEqual({ status: 200, body: { values: ["$1::date"], binds: ["2026-12-12"] } });
    } finally {
      error.mockRestore();
    }
    // The call has returned: the binder the package kept refuses a text too.
    expect(() => kept?.("late")).toThrow(
      new TypeError("A bound edit binds a text, and only while Studio's call of it runs."),
    );
  });

  test("an error the writing raises that is neither an input refusal nor a package's failure is answered as it is thrown, a server error", async () => {
    const writing = plantedWriting({ typedLiteral: "acmeTyped" }, { acmeTyped: () => null });
    const thrown = new Error(randomUUID());
    const write = spyOn(serverSqlWriting, "writeEngineSql").mockImplementation(() => {
      throw thrown;
    });
    const error = spyOn(logger, "error").mockImplementation(() => {});
    try {
      const answer = await post(writing.server, {
        connection: connectionOf(writing.engine.id),
        form: "export",
        format: "sql-insert",
        fields: ["a"],
        rows: [{ a: 1 }],
        firstRow: 0,
        tabName: "t",
      });
      expect(write).toHaveBeenCalledTimes(1);
      expect(answer).toEqual({
        status: 500,
        body: { error: thrown.message, code: "INTERNAL_ERROR", statusCode: 500 },
      });
      expect(error).toHaveBeenCalledWith("Unhandled error", thrown, { route: "api/db/sql-writing" });
    } finally {
      write.mockRestore();
      error.mockRestore();
    }
  });

  test("an export whose fields are no list of column names, or whose tab name or query is no text, is refused 400 by that member before any call", async () => {
    let calls = 0;
    const writing = plantedWriting(
      { typedLiteral: "acmeTyped" },
      {
        acmeTyped: () => {
          calls += 1;
          return null;
        },
      },
    );
    const connection = connectionOf(writing.engine.id);
    const exportBody = {
      form: "export",
      format: "sql-insert",
      fields: ["a"],
      rows: [{ a: 1 }],
      firstRow: 0,
      tabName: "t",
    };
    const fields = { error: 'The SQL writing input\'s "fields" must be a list of column names.' };
    const texts = { error: 'The SQL writing input\'s "tabName" and "query" must be texts.' };
    for (const [body, refusal] of [
      [{ ...exportBody, fields: "a" }, fields],
      [{ ...exportBody, fields: ["a", 1] }, fields],
      [{ ...exportBody, tabName: 1 }, texts],
      [{ ...exportBody, query: ["SELECT 1"] }, texts],
    ] as const) {
      expect(await post(writing.server, { connection, ...body })).toEqual({ status: 400, body: refusal });
    }
    expect(calls).toBe(0);
  });

  test("an engine whose package names no SQL writing function of its own and a malformed body are refused before any call", async () => {
    let calls = 0;
    const counting: ProviderFunction = () => {
      calls += 1;
      return null;
    };
    const plain = plantedSqlEngine({ functions: { acmeTyped: counting } });
    const connection = connectionOf(plain.engine.id);
    const exportBody = {
      form: "export",
      format: "sql-insert",
      fields: ["a"],
      rows: [{ a: 1 }],
      firstRow: 0,
      tabName: "t",
    };
    expect(await post(plain.server, { connection, ...exportBody })).toEqual({
      status: 400,
      body: { error: SQL_WRITTEN_IN_BROWSER_SENTENCE },
    });
    const writing = plantedWriting({ typedLiteral: "acmeTyped" }, { acmeTyped: counting });
    const own = connectionOf(writing.engine.id);
    for (const body of [
      { connection: own, ...exportBody, form: "total" },
      { connection: own, ...exportBody, format: "csv" },
      { connection: own, ...exportBody, rows: [1] },
      { connection: own, ...exportBody, firstRow: -1 },
      { connection: own, ...exportBody, columnTypes: { a: 1 } },
      { connection: own, ...exportBody, extra: true },
      { connection: own, form: "migration", diff: { tables: "x" } },
      {
        connection: own,
        form: "migration",
        diff: withForeignKey(diffOf("t"), { targetReferencedPath: "s.customers" }),
      },
      { connection: own, form: "migration", diff: withForeignKey(diffOf("t"), { targetReferencedPath: ["s", 1] }) },
      { connection: own, form: "bound-edit", edits: [{ text: 1, declaredType: null }] },
    ]) {
      const answer = await post(writing.server, body);
      expect({ body, status: answer.status }).toEqual({ body, status: 400 });
    }
    expect(calls).toBe(0);
  });

  // A migration the server writes: the engine names a migration function of its own, so the diff reaches the generator
  // and nothing but the input check stands between a malformed path and a written statement. An empty path wrote
  // `REFERENCES ("id")`, and a path of any depth was quoted segment by segment.
  test("a foreign key's referenced path is held to a path an engine's objects have, and a table's path too", async () => {
    const planted = plantedWriting(
      { columnDef: "acmeColumn" },
      { acmeColumn: (column: { targetType?: string }, quoted: string) => `${quoted} ${column.targetType ?? ""}` },
    );
    const connection = connectionOf(planted.engine.id);
    const refusal = { error: 'The SQL writing input\'s "diff" must be a schema diff of its tables and summary.' };
    const withTablePath = (path: unknown): unknown => {
      const diff = diffOf("t");
      return { ...diff, tables: [{ ...diff.tables[0], path }, ...diff.tables.slice(1)] };
    };

    for (const path of ["s.customers", ["s", 1], [], [""], ["s", ""], ["a", "b", "c", "d"]]) {
      const key = await post(planted.server, {
        connection,
        form: "migration",
        diff: withForeignKey(diffOf("t"), { targetReferencedPath: path, targetReferencedColumn: "id" }),
      });
      expect({ path, status: key.status, body: key.body }).toEqual({ path, status: 400, body: refusal });
      const own = await post(planted.server, { connection, form: "migration", diff: withTablePath(path) });
      expect({ path, status: own.status, body: own.body }).toEqual({ path, status: 400, body: refusal });
    }
  });

  test("a foreign key whose referenced path is one to three names is written by that path", async () => {
    const planted = plantedWriting(
      { columnDef: "acmeColumn" },
      { acmeColumn: (column: { targetType?: string }, quoted: string) => `${quoted} ${column.targetType ?? ""}` },
    );
    const connection = connectionOf(planted.engine.id);
    const written = async (path: readonly string[]): Promise<string> => {
      const answer = await post(planted.server, {
        connection,
        form: "migration",
        diff: withForeignKey(diffOf("t"), { targetReferencedPath: path, targetReferencedColumn: "id" }),
      });
      expect(answer.status).toBe(200);
      return (answer.body as { text: string }).text;
    };

    expect(await written(["customers"])).toContain('REFERENCES "customers"("id")');
    expect(await written(["s", "customers"])).toContain('REFERENCES "s"."customers"("id")');
    expect(await written(["d", "s", "customers"])).toContain('REFERENCES "d"."s"."customers"("id")');
  });

  test("an export and a bound edit of an engine on the standard writing are refused 400 as written in the browser, and no function of its package is called", async () => {
    let calls = 0;
    const counting: ProviderFunction = () => {
      calls += 1;
      return null;
    };
    const standard = plantedSqlEngine({
      functions: { acmeTyped: counting, acmeBound: counting },
      edit: (engine: EditableEngine) => {
        (engine as Record<string, unknown>).sqlWriting = "standard";
      },
    });
    const connection = connectionOf(standard.engine.id);
    for (const body of [
      { connection, form: "export", format: "sql-insert", fields: ["a"], rows: [{ a: 1 }], firstRow: 0, tabName: "t" },
      { connection, form: "bound-edit", edits: [{ text: randomUUID(), declaredType: null }] },
    ]) {
      expect({ form: body.form, answer: await post(standard.server, body) }).toEqual({
        form: body.form,
        answer: { status: 400, body: { error: SQL_WRITTEN_IN_BROWSER_SENTENCE } },
      });
    }
    expect(calls).toBe(0);
  });

  test("a body over the bound is refused 413 and nothing is called", async () => {
    let calls = 0;
    const planted = plantedWriting(
      { typedLiteral: "acmeTyped" },
      {
        acmeTyped: () => {
          calls += 1;
          return null;
        },
      },
    );
    const cell = "x".repeat(SQL_WRITING_BODY_MAX_BYTES);
    const answer = await post(planted.server, {
      connection: connectionOf(planted.engine.id),
      form: "export",
      format: "sql-insert",
      fields: ["a"],
      rows: [{ a: cell }],
      firstRow: 0,
      tabName: "t",
    });
    expect(answer).toEqual({
      status: 413,
      body: { error: `this request body is larger than ${SQL_WRITING_BODY_MAX_BYTES} bytes` },
    });
    expect(calls).toBe(0);
  });
});
