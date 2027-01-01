/**
 * The object request route, `POST /api/db/objects/request` (src/app/api/db/objects/request/route.ts): for an engine whose
 * dialect row names request functions, it answers the text the package's function wrote for the object's path and the
 * columns its body carries, on Studio's server, with no session opened; a column of another form is refused before any
 * call; an engine whose row names none is refused before any package is called; a
 * declining function answers 422 and a refused answer 502, each in Studio's sentence, quoting nothing the function
 * wrote, the refusal logged once.
 *
 * Engines are planted (tests/helpers/planted-editor-engine.ts), each catalog installed for its case; only `@/lib/auth`
 * is mocked. Every marker is generated at run time, and nothing awaits a timer.
 */
// oxlint-disable no-await-in-loop -- each post runs after the one before, on one rate limiter cleared per post.
import { afterAll, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { DIALECT_REQUEST_MAX_BYTES, type ProviderFunction } from "@libredb/provider-sdk/calls";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import type { ServerCatalog } from "@/lib/db/server-catalog";
import { logger } from "@/lib/logger";
import {
  NAMES_KEY_SENTENCE,
  NOT_WRITTEN_ON_SERVER_SENTENCE,
  PACKAGE_REQUEST_DECLINED_SENTENCE,
  REQUEST_FORM_UNNAMED_SENTENCE,
  REQUEST_COLUMNS_SENTENCE,
  REQUEST_READ_RANGES_SENTENCE,
  UNDECLARED_ROW_ACTION_SENTENCE,
} from "@/lib/provider-host/dialect-requests";
import * as dialectRequests from "@/lib/provider-host/dialect-requests";
import { PackageFunctionError } from "@/lib/provider-host/package-functions";
import { resetCache } from "@/lib/seed";
import { parseResponseJSON } from "../helpers/mock-next";
import { withCatalog } from "../helpers/package-catalog";
import {
  PLANTED_EDITOR_ENGINE_ID,
  PLANTED_ROW_ACTION_MODEL,
  plantedEditorEngine,
} from "../helpers/planted-editor-engine";
import { removeScratch, scratchDirectory } from "../helpers/provider-artifacts";
import { withSqlStatements } from "../helpers/package-catalog";
import { plantedSqlEngine } from "../helpers/planted-sql-engine";

const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mock(async () => ({ role: "admin", username: "admin", iat: 1_700_000_000 })),
  readSession: mock(async () => ({
    kind: "authenticated",
    session: { role: "admin", username: "admin", iat: 1_700_000_000 },
  })),
}));

const requestRoute = await import("@/app/api/db/objects/request/route");

/** A connection of `engine` with its own id and a generated secret. */
function connectionOf(engine: string): Record<string, unknown> {
  return { id: `conn-${randomUUID()}`, name: "Request", type: engine, host: "request.local", password: randomUUID() };
}

/** The status and body the route answers for `body`, with `catalog` installed. */
async function post(catalog: ServerCatalog, body: Record<string, unknown>): Promise<{ status: number; body: unknown }> {
  clearRateLimitState();
  return withCatalog(catalog, async () => {
    const response = await requestRoute.POST(
      new Request("http://localhost:3000/api/db/objects/request", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }) as never,
    );
    return { status: response.status, body: await parseResponseJSON<unknown>(response) };
  });
}

/** A planted engine's catalog whose requests `table` and `select` write. */
function catalogWriting(table: ProviderFunction, select: ProviderFunction = table): ServerCatalog {
  return plantedEditorEngine({ requests: { table, select } }).server;
}

describe("the object request route", () => {
  test("the request route answers the text a package engine's request function wrote", async () => {
    const marker = randomUUID();
    const handed: unknown[] = [];
    const catalog = catalogWriting(
      (path: readonly string[]) => {
        handed.push(path);
        return JSON.stringify({ read: [path[path.length - 1]] }, null, 2);
      },
      (path: readonly string[]) => `walk ${path[path.length - 1]}`,
    );
    const connection = connectionOf(PLANTED_EDITOR_ENGINE_ID);

    expect(await post(catalog, { connection, form: "table", path: ["u1", marker], columns: [] })).toEqual({
      status: 200,
      body: { text: `{\n  "read": [\n    "${marker}"\n  ]\n}` },
    });
    expect(await post(catalog, { connection, form: "select", path: ["u1", marker], columns: [] })).toEqual({
      status: 200,
      body: { text: `walk ${marker}` },
    });
    expect(handed).toEqual([["u1", marker]]);
  });

  test("an error the write raises that is neither a decline nor a package's failure is answered as it is thrown, a server error", async () => {
    const catalog = catalogWriting(() => "unused");
    const thrown = new Error(randomUUID());
    const write = spyOn(dialectRequests, "writePackageRequest").mockImplementation(() => {
      throw thrown;
    });
    const error = spyOn(logger, "error").mockImplementation(() => {});
    try {
      const answer = await post(catalog, {
        connection: connectionOf(PLANTED_EDITOR_ENGINE_ID),
        form: "select",
        path: ["u1", "t1"],
        columns: [],
      });
      expect(write).toHaveBeenCalledTimes(1);
      expect(answer).toEqual({
        status: 500,
        body: { error: thrown.message, code: "INTERNAL_ERROR", statusCode: 500 },
      });
      expect(error).toHaveBeenCalledWith("Unhandled error", thrown, { route: "api/db/objects/request" });
    } finally {
      write.mockRestore();
      error.mockRestore();
    }
  });

  test("the request route refuses an engine whose row names no request function, and quotes nothing of a refused answer", async () => {
    const marker = randomUUID();
    let calls = 0;
    const counting = catalogWriting(() => {
      calls += 1;
      return "walk";
    });
    const planted = connectionOf(PLANTED_EDITOR_ENGINE_ID);

    // The planted engine stating templates and no request functions, so its requests are written in the browser: a
    // bundled engine stood here before LibreDB, the last one, moved into its provider package (#3182).
    const browserWritten = plantedEditorEngine().server;
    expect(await post(browserWritten, { connection: planted, form: "table", path: ["u1", "a"], columns: [] })).toEqual({
      status: 400,
      body: {
        error: "Studio writes this engine's requests in the browser: its provider names no request functions.",
      },
    });
    // A form outside the four and a path that names no object are refused by the route's readers.
    expect(await post(counting, { connection: planted, form: "total", path: ["u1", "a"], columns: [] })).toEqual({
      status: 400,
      body: { error: '"form" must be "table", "select", "count", "insert" or "rowAction"' },
    });
    expect(await post(counting, { connection: planted, form: "table", path: [], columns: [] })).toEqual({
      status: 400,
      body: { error: '"path" must name an object, and an empty path names none' },
    });
    expect(await post(counting, { connection: planted, form: "table", path: ["u1", 7], columns: [] })).toEqual({
      status: 400,
      body: { error: '"path" must be an array of path segments' },
    });
    expect((await post(counting, { form: "table", path: ["u1", "a"], columns: [] })).status).toBe(400);
    expect(calls).toBe(0);

    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      expect(
        await post(
          catalogWriting(() => null),
          { connection: planted, form: "table", path: ["u1", marker], columns: [] },
        ),
      ).toEqual({ status: 422, body: { error: PACKAGE_REQUEST_DECLINED_SENTENCE } });
      expect(logged).not.toHaveBeenCalled();

      const over = catalogWriting(() => `${marker}${"x".repeat(DIALECT_REQUEST_MAX_BYTES)}`);
      const answer = await post(over, { connection: planted, form: "select", path: ["u1", marker], columns: [] });
      const refusal = new PackageFunctionError(
        PLANTED_EDITOR_ENGINE_ID,
        "/editor/dialect/requestFunctions/select",
        "over-bound",
      );
      expect(answer).toEqual({ status: 502, body: { error: refusal.message } });
      expect(JSON.stringify(answer.body)).not.toContain(marker);
      expect(logged).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(logged.mock.calls)).not.toContain(marker);
    } finally {
      logged.mockRestore();
    }
  });

  test("a count request is written by the package's count function on the server", async () => {
    const marker = randomUUID();
    const handed: unknown[] = [];
    const unused = () => {
      throw new Error("a count never calls the tree click's or Generate Query's function");
    };
    const counting = plantedEditorEngine({
      requests: {
        table: unused,
        select: unused,
        count: (path: readonly string[], columns: readonly unknown[], scope: unknown) => {
          handed.push([path, columns, scope]);
          return `count ${path[path.length - 1]}`;
        },
      },
    }).server;
    const connection = connectionOf(PLANTED_EDITOR_ENGINE_ID);
    const columns = [{ name: "a", type: "string" }];
    expect(await post(counting, { connection, form: "count", path: ["u1", marker], columns })).toEqual({
      status: 200,
      body: { text: `count ${marker}` },
    });
    expect(handed).toEqual([[["u1", marker], columns, { namesKey: false, readOnly: false }]]);

    // A row that names no count function is refused before any call, in a sentence quoting nothing.
    let calls = 0;
    const silent = catalogWriting(() => {
      calls += 1;
      return "walk";
    });
    expect(await post(silent, { connection, form: "count", path: ["u1", marker], columns: [] })).toEqual({
      status: 400,
      body: { error: REQUEST_FORM_UNNAMED_SENTENCE },
    });
    expect(calls).toBe(0);
    expect(REQUEST_FORM_UNNAMED_SENTENCE).not.toContain(marker);
  });

  test("Generate Test Data's request is written by the package's insert function on the server, handed the scope and Studio's value writer", async () => {
    const marker = randomUUID();
    const handed: unknown[][] = [];
    const unused = () => {
      throw new Error("an insert never calls the tree click's or Generate Query's function");
    };
    const inserting = plantedEditorEngine({
      requests: {
        table: unused,
        select: unused,
        insert: (...args: unknown[]) => {
          handed.push(args);
          const [path, , scope, value] = args as [
            readonly string[],
            unknown,
            { rows: number },
            (column: string, name: string, type: string, row: number) => string,
          ];
          const emails = Array.from({ length: scope.rows }, (_, row) => value("a", "email", "string", row));
          return `insert ${path[path.length - 1]} ${emails.join(" ")}`;
        },
      },
    }).server;
    const connection = connectionOf(PLANTED_EDITOR_ENGINE_ID);
    const columns = [{ name: "a", type: "string" }];
    const body = { connection, form: "insert", path: ["u1", marker], columns, rows: 2, unique: ["a"] };
    const answered = await post(inserting, body);
    expect(answered.status).toBe(200);
    expect((answered.body as { text: string }).text).toMatch(
      new RegExp(`^insert ${marker} user1\\.([0-9a-f]{6})@example\\.com user2\\.\\1@example\\.com$`),
    );
    expect(handed).toHaveLength(1);
    expect(handed[0]?.slice(0, 3)).toEqual([["u1", marker], columns, { rows: 2, unique: ["a"], readOnly: false }]);
    expect(typeof handed[0]?.[3]).toBe("function");

    // The read-only mode is the served connection's, never a member of the body.
    await post(inserting, { ...body, connection: { ...connection, readOnly: true }, readOnly: false });
    expect(handed[1]?.[2]).toEqual({ rows: 2, unique: ["a"], readOnly: true });

    // A row count that is not a whole number from 1 to 100, and a unique column that names none of the columns, are
    // refused before any call.
    for (const [member, value] of [
      ["rows", 0],
      ["rows", 101],
      ["rows", 2.5],
      ["rows", "2"],
      ["rows", undefined],
      ["unique", ["b"]],
      ["unique", "a"],
      ["unique", undefined],
    ] as const) {
      const refused = await post(inserting, { ...body, [member]: value });
      expect({ member, value, status: refused.status }).toEqual({ member, value, status: 400 });
      expect((refused.body as { error: string }).error).toContain(`"${member}"`);
    }
    expect(handed).toHaveLength(2);

    // A row that names no insert function is refused before any call, in a sentence quoting nothing.
    let calls = 0;
    const silent = catalogWriting(() => {
      calls += 1;
      return "walk";
    });
    expect(await post(silent, { ...body, columns: [], unique: [] })).toEqual({
      status: 400,
      body: { error: REQUEST_FORM_UNNAMED_SENTENCE },
    });
    expect(calls).toBe(0);
  });

  test("an SQL engine's tree click and Generate Query are written by the functions its statement facts name, and its count is refused", async () => {
    const marker = randomUUID();
    const handed: unknown[] = [];
    const planted = plantedSqlEngine({
      edit: withSqlStatements({
        identifierQuoting: null,
        terminator: "semicolon",
        previewTimeWindow: null,
        selectRowBound: "limit",
        constantPredicate: true,
        multiRowInsert: true,
        countExpression: "COUNT(*)",
        requestFunctions: { table: "acmeTreeClick", select: "acmeGenerateQuery" },
      }),
      functions: {
        acmeTreeClick: (path: readonly string[], columns: readonly unknown[]) => {
          handed.push([path, columns]);
          return `SELECT 1 FROM ${path.join(".")};`;
        },
        acmeGenerateQuery: (path: readonly string[]) => `SELECT 2 FROM ${path.join(".")};`,
      },
    });
    const connection = connectionOf(planted.record.id);
    const columns = [{ name: "id", type: "INTEGER" }];
    expect(await post(planted.server, { connection, form: "table", path: ["s", marker], columns })).toEqual({
      status: 200,
      body: { text: `SELECT 1 FROM s.${marker};` },
    });
    expect(handed).toEqual([[["s", marker], columns]]);
    expect(await post(planted.server, { connection, form: "select", path: ["s", marker], columns })).toEqual({
      status: 200,
      body: { text: `SELECT 2 FROM s.${marker};` },
    });
    // Its count is Studio's own, written from its count expression, so the route writes none; nor does it write
    // Generate Test Data's request, which Studio writes from its SQL writing.
    for (const asked of [{ form: "count" }, { form: "insert", rows: 1, unique: [] }]) {
      expect(await post(planted.server, { connection, ...asked, path: ["s", marker], columns })).toEqual({
        status: 400,
        body: { error: REQUEST_FORM_UNNAMED_SENTENCE },
      });
    }
    expect(handed).toHaveLength(1);
  });

  test("the request route hands a package's request function the columns its body carries, and refuses a column of another form", async () => {
    const marker = randomUUID();
    const handed: unknown[][] = [];
    const catalog = catalogWriting(
      () => "walk",
      (...args: never[]) => {
        handed.push(args);
        const [path, columns] = args as unknown as [readonly string[], readonly { name: string; type: string }[]];
        return [path[path.length - 1], ...columns.map(({ name, type }) => `${name} ${type}`)].join("\n");
      },
    );
    const connection = connectionOf(PLANTED_EDITOR_ENGINE_ID);
    const columns = [
      { name: `v${marker}`, type: "Vector(3)" },
      { name: "id", type: "text" },
    ];

    expect(await post(catalog, { connection, form: "select", path: ["u1", marker], columns })).toEqual({
      status: 200,
      body: { text: `${marker}\nv${marker} Vector(3)\nid text` },
    });
    expect(handed).toEqual([[["u1", marker], columns, { namesKey: false, readOnly: false }]]);

    const refused = { status: 400, body: { error: REQUEST_COLUMNS_SENTENCE } };
    const malformed: [string, unknown][] = [
      ["missing", undefined],
      ["not a list", { name: "id", type: "text" }],
      ["a row holding a third member", [{ name: "id", type: "text", nullable: true }]],
      ["a row whose type is a number", [{ name: "id", type: 7 }]],
      ["a row that is a text", ["id"]],
      ["one row past the bound", Array.from({ length: 65_537 }, () => ({ name: "c", type: "t" }))],
    ];
    for (const [name, value] of malformed) {
      const body: Record<string, unknown> = { connection, form: "select", path: ["u1", marker] };
      if (value !== undefined) body.columns = value;
      expect({ name, answer: await post(catalog, body) }).toEqual({ name, answer: refused });
    }
    expect(handed).toHaveLength(1);
    // The bound itself is read.
    const atBound = Array.from({ length: 65_536 }, () => ({ name: "c", type: "t" }));
    expect((await post(catalog, { connection, form: "select", path: ["u1", marker], columns: atBound })).status).toBe(
      200,
    );
    expect(handed).toHaveLength(2);
  });

  test("the route reads namesKey as the literal true and refuses any other value", async () => {
    const marker = randomUUID();
    const handed: unknown[] = [];
    const catalog = catalogWriting((...args: never[]) => {
      handed.push(args[2]);
      const [path, , scope] = args as unknown as [readonly string[], unknown, { namesKey: boolean }];
      return `${scope.namesKey ? "read" : "walk"} ${path[path.length - 1]}`;
    });
    const connection = connectionOf(PLANTED_EDITOR_ENGINE_ID);
    const asked = { connection, form: "table", path: ["u1", marker], columns: [] };

    expect(await post(catalog, { ...asked, namesKey: true })).toEqual({
      status: 200,
      body: { text: `read ${marker}` },
    });
    expect(await post(catalog, asked)).toEqual({ status: 200, body: { text: `walk ${marker}` } });
    expect(handed).toEqual([
      { namesKey: true, readOnly: false },
      { namesKey: false, readOnly: false },
    ]);

    for (const namesKey of [false, "true", 1, null, {}]) {
      expect([namesKey, await post(catalog, { ...asked, namesKey })]).toEqual([
        namesKey,
        { status: 400, body: { error: NAMES_KEY_SENTENCE } },
      ]);
    }
    expect(handed).toHaveLength(2);
  });

  test("the request route hands a package's request function the readable pieces its body carries, and refuses a piece of another form", async () => {
    const marker = randomUUID();
    const handed: unknown[] = [];
    const scoped = (...args: never[]) => {
      handed.push(args[2]);
      return `walk ${marker}`;
    };
    const catalog = catalogWriting(scoped, scoped);
    const connection = connectionOf(PLANTED_EDITOR_ENGINE_ID);
    const asked = { connection, path: ["u1", marker], columns: [] };
    const readRanges = [
      { key: `${marker}/a` },
      { prefix: `${marker}/b/` },
      { start: `${marker}/c`, end: `${marker}/d` },
    ];

    for (const form of ["table", "select"]) {
      expect((await post(catalog, { ...asked, form, readRanges })).status).toBe(200);
    }
    expect((await post(catalog, { ...asked, form: "table", readRanges: [] })).status).toBe(200);
    expect((await post(catalog, { ...asked, form: "table" })).status).toBe(200);
    expect(handed).toEqual([
      { namesKey: false, readRanges, readOnly: false },
      { namesKey: false, readRanges, readOnly: false },
      { namesKey: false, readRanges: [], readOnly: false },
      { namesKey: false, readOnly: false },
    ]);
    // A body that states no pieces hands no member at all: the function reads every piece as readable.
    expect(Object.hasOwn(handed[3] as object, "readRanges")).toBe(false);

    const refused = { status: 400, body: { error: REQUEST_READ_RANGES_SENTENCE } };
    const malformed: [string, unknown][] = [
      ["not a list", { key: marker }],
      ["null", null],
      ["a piece holding another member", [{ key: marker, note: "x" }]],
      ["a key that is a number", [{ key: 1 }]],
      ["a start with no end", [{ start: marker }]],
      ["a key and a prefix", [{ key: marker, prefix: marker }]],
      ["a piece that is a text", [marker]],
      ["one piece past the bound", Array.from({ length: 65_537 }, () => ({ key: "k" }))],
    ];
    for (const [name, value] of malformed) {
      expect({ name, answer: await post(catalog, { ...asked, form: "table", readRanges: value }) }).toEqual({
        name,
        answer: refused,
      });
    }
    expect(handed).toHaveLength(4);
    // The bound itself is read.
    const atBound = Array.from({ length: 65_536 }, () => ({ key: "k" }));
    expect((await post(catalog, { ...asked, form: "table", readRanges: atBound })).status).toBe(200);
    expect(handed).toHaveLength(5);
  });

  test("a request past the bound is refused with Studio's sentence, and one at the bound is answered", async () => {
    // The planted package writes its request from the columns: a text as long as the first column's type reads.
    const catalog = catalogWriting((_path: readonly string[], columns: readonly { type: string }[]) =>
      "x".repeat(Number(columns[0]?.type)),
    );
    const connection = connectionOf(PLANTED_EDITOR_ENGINE_ID);
    const sized = (n: number) => [{ name: "n", type: String(n) }];

    const answered = await post(catalog, {
      connection,
      form: "select",
      path: ["u1", "o"],
      columns: sized(DIALECT_REQUEST_MAX_BYTES),
    });
    expect(answered.status).toBe(200);
    expect(new TextEncoder().encode((answered.body as { text: string }).text).length).toBe(DIALECT_REQUEST_MAX_BYTES);

    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      expect(
        await post(catalog, {
          connection,
          form: "select",
          path: ["u1", "o"],
          columns: sized(DIALECT_REQUEST_MAX_BYTES + 1),
        }),
      ).toEqual({
        status: 502,
        body: {
          error: `The function the provider package engine "${PLANTED_EDITOR_ENGINE_ID}" names for its Generate Query request answered past its slot's bound, so Studio composed nothing from it.`,
        },
      });
      expect(logged).toHaveBeenCalledTimes(1);
    } finally {
      logged.mockRestore();
    }
  });
});

/**
 * A planted engine's catalog declaring `PLANTED_ROW_ACTION_MODEL`'s row actions, whose row action requests `rowAction`
 * writes; its tree click's and Generate Query's functions throw, since no row action calls them.
 */
function catalogWritingRowActions(rowAction: ProviderFunction): ServerCatalog {
  const unused = () => {
    throw new Error("a row action never calls the tree click's or Generate Query's function");
  };
  return plantedEditorEngine({
    model: PLANTED_ROW_ACTION_MODEL,
    requests: { table: unused, select: unused, rowAction },
  }).server;
}

describe("the object request route's row action form", () => {
  test("the request route answers the text a package engine's row action function wrote, handed the action, the kind and the served connection's read-only mode", async () => {
    const marker = randomUUID();
    const handed: unknown[][] = [];
    const catalog = catalogWritingRowActions((...args: never[]) => {
      handed.push(args);
      const [path, actionId, scope] = args as unknown as [
        readonly string[],
        string,
        { kind: string; readOnly: boolean },
      ];
      return `${actionId} ${path.at(-1)} ${scope.kind} ${scope.readOnly}`;
    });
    const own = connectionOf(PLANTED_EDITOR_ENGINE_ID);
    const asked = { form: "rowAction", path: ["shelf", marker], action: "inspect", kind: "widgets" };

    expect(await post(catalog, { ...asked, connection: own })).toEqual({
      status: 200,
      body: { text: `inspect ${marker} widgets false` },
    });
    // The mode is the served connection's, never a member of the body; columns and scope members are not read.
    expect(
      await post(catalog, {
        ...asked,
        action: "trace",
        connection: { ...own, readOnly: true },
        readOnly: false,
        columns: "not read",
        namesKey: "not read",
        readRanges: "not read",
      }),
    ).toEqual({ status: 200, body: { text: `trace ${marker} widgets true` } });
    expect(handed).toEqual([
      [["shelf", marker], "inspect", { kind: "widgets", readOnly: false }],
      [["shelf", marker], "trace", { kind: "widgets", readOnly: true }],
    ]);
  });

  test("the route refuses a row action the engine does not declare for the kind, or a body with no action or kind, at 400 before any call", async () => {
    let calls = 0;
    const catalog = catalogWritingRowActions(() => {
      calls += 1;
      return "inspect";
    });
    const connection = connectionOf(PLANTED_EDITOR_ENGINE_ID);
    const asked = { connection, form: "rowAction", path: ["shelf", "w"], action: "inspect", kind: "widgets" };

    for (const [body, error] of [
      [{ ...asked, action: "undeclared" }, UNDECLARED_ROW_ACTION_SENTENCE],
      [{ ...asked, kind: "gadgets" }, UNDECLARED_ROW_ACTION_SENTENCE],
      [{ ...asked, kind: "missing" }, UNDECLARED_ROW_ACTION_SENTENCE],
      [{ ...asked, action: undefined }, '"action" must be a non-empty string'],
      [{ ...asked, kind: undefined }, '"kind" must be a non-empty string'],
      [{ ...asked, action: 7 }, '"action" must be a non-empty string'],
      [{ ...asked, path: [] }, '"path" must name an object, and an empty path names none'],
    ] as const) {
      expect(await post(catalog, body)).toEqual({ status: 400, body: { error } });
    }
    expect(calls).toBe(0);
  });

  test("a row action the package declines answers 422, and one whose function threw answers 502, quoting nothing", async () => {
    const marker = randomUUID();
    const connection = connectionOf(PLANTED_EDITOR_ENGINE_ID);
    const asked = { connection, form: "rowAction", path: ["shelf", marker], action: "inspect", kind: "widgets" };
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      expect(
        await post(
          catalogWritingRowActions(() => null),
          asked,
        ),
      ).toEqual({
        status: 422,
        body: { error: PACKAGE_REQUEST_DECLINED_SENTENCE },
      });
      expect(logged).not.toHaveBeenCalled();

      const threw = await post(
        catalogWritingRowActions(() => {
          throw new Error(`no such widget ${marker}`);
        }),
        asked,
      );
      const refusal = new PackageFunctionError(
        PLANTED_EDITOR_ENGINE_ID,
        "/editor/dialect/requestFunctions/rowAction",
        "threw",
      );
      expect(threw).toEqual({ status: 502, body: { error: refusal.message } });
      expect(JSON.stringify(threw.body)).not.toContain(marker);
      expect(logged).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(logged.mock.calls)).not.toContain(marker);
    } finally {
      logged.mockRestore();
    }
  });

  test("the route refuses a row action on an engine whose requests are written in the browser", async () => {
    // The planted engine stating templates and no request functions, so its requests are written in the browser: a
    // bundled engine stood here before LibreDB, the last one, moved into its provider package (#3182).
    const browserWritten = plantedEditorEngine().server;
    expect(
      await post(browserWritten, {
        connection: connectionOf(PLANTED_EDITOR_ENGINE_ID),
        form: "rowAction",
        path: ["shelf", "w"],
        action: "inspect",
        kind: "widgets",
      }),
    ).toEqual({ status: 400, body: { error: NOT_WRITTEN_ON_SERVER_SENTENCE } });
  });
});

describe("the object request route reads the read-only mode from the connection it serves", () => {
  /** The seed id of the operator's read-only entry of the planted engine, and of one that states no mode. */
  const READ_ONLY = "requestreadonly";
  const WRITABLE = "requestwritable";
  const seeds = scratchDirectory("studio-object-request-seed-");
  const saved = process.env.SEED_CONFIG_PATH;
  /** The operator's entry `id` as its seed file states it, each secret generated here. */
  const entryOf = (id: string, mode: Record<string, unknown>) => ({
    id,
    name: id,
    type: PLANTED_EDITOR_ENGINE_ID,
    host: "request.local",
    user: "reader",
    password: randomUUID(),
    roles: ["admin"],
    ...mode,
  });

  /**
   * `catalog` with the planted engine's write reach granted `guarded`: a seed may be read-only only on an engine whose
   * writes Studio's gates hold, and the planted engine's own grant leaves them open.
   */
  const guarded = (catalog: ServerCatalog): ServerCatalog => ({
    engines: new Map(
      [...catalog.engines].map(([id, record]) => [
        id,
        id === PLANTED_EDITOR_ENGINE_ID ? { ...record, grants: { ...record.grants, writeReach: "guarded" } } : record,
      ]),
    ),
    unavailable: catalog.unavailable,
    unloadedFieldClasses: catalog.unloadedFieldClasses,
    notInUse: catalog.notInUse,
  });

  beforeAll(() => {
    const file = path.join(seeds, "seed-connections.json");
    const connections = [entryOf(READ_ONLY, { readOnly: true }), entryOf(WRITABLE, {})];
    writeFileSync(file, JSON.stringify({ version: "1", connections }));
    process.env.SEED_CONFIG_PATH = file;
    resetCache();
  });
  afterAll(() => {
    if (saved === undefined) delete process.env.SEED_CONFIG_PATH;
    else process.env.SEED_CONFIG_PATH = saved;
    resetCache();
    removeScratch(seeds);
  });

  test("the request route hands the served connection's read-only mode, whatever the body says of it", async () => {
    const marker = randomUUID();
    const handed: unknown[] = [];
    const scoped = (...args: never[]) => {
      handed.push(args[2]);
      return `walk ${marker}`;
    };
    const catalog = guarded(catalogWriting(scoped, scoped));
    const asked = { form: "table", path: ["u1", marker], columns: [] };
    const own = connectionOf(PLANTED_EDITOR_ENGINE_ID);

    // (a) A caller's own connection in read-only mode, the body claiming otherwise beside it.
    const a = await post(catalog, { ...asked, connection: { ...own, readOnly: true }, readOnly: false });
    // (b) A caller's own connection that states no mode, the body claiming read-only beside it.
    const b = await post(catalog, { ...asked, connection: own, readOnly: true });
    // (c) The operator's read-only entry, named beside an inline copy and a body that both claim it is writable.
    const c = await post(catalog, {
      ...asked,
      connectionId: `seed:${READ_ONLY}`,
      connection: { ...own, id: `seed:${READ_ONLY}`, readOnly: false },
      readOnly: false,
    });
    // (d) The operator's entry that states no mode, named beside an inline copy and a body that both claim read-only.
    const d = await post(catalog, {
      ...asked,
      connectionId: `seed:${WRITABLE}`,
      connection: { ...own, id: `seed:${WRITABLE}`, readOnly: true },
      readOnly: true,
    });
    expect([a, b, c, d].map(({ status }) => status)).toEqual([200, 200, 200, 200]);
    expect(handed).toEqual([
      { namesKey: false, readOnly: true },
      { namesKey: false, readOnly: false },
      { namesKey: false, readOnly: true },
      { namesKey: false, readOnly: false },
    ]);
  });
});
