/**
 * The standalone shell's server request writer (src/hooks/server-request.ts): it posts the active connection's payload,
 * the request form, the object's path and its columns' names and types to `POST /api/db/objects/request`, with
 * `namesKey: true` only where the path names one key and the object's readable pieces only where the scope states them,
 * never a read-only mode, answers the text the route wrote, and
 * rejects with the route's sentence where it refused; its row action writer posts the row action form, the path, the
 * action's id and the object's kind, and nothing else. `fetch` is replaced per case; nothing awaits a timer.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  httpServerRequestWriter,
  httpServerRowActionWriter,
  httpServerTestDataWriter,
  httpSqlWriter,
} from "@/hooks/server-request";
import type { ColumnSchema, DatabaseConnection } from "@/lib/types";

const connection: DatabaseConnection = {
  id: "conn-request",
  name: "conn",
  type: "acmeeditorjson" as DatabaseConnection["type"],
  createdAt: new Date("2026-01-01"),
};

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Replaces `fetch` with one answering `status` and `body`, and records what it was sent. */
function answering(status: number, body: unknown): { url: string; body: unknown } {
  const seen = { url: "", body: undefined as unknown };
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    seen.url = String(url);
    seen.body = JSON.parse(String(init.body));
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return seen;
}

/** The scope of a tree click, whose path names no single key. */
const NO_KEY = { namesKey: false } as const;

describe("httpServerRequestWriter", () => {
  test("posts namesKey true only where the path names one key, and nothing where it names none", async () => {
    const text = `read ${randomUUID()}`;
    const seen = answering(200, { text });
    expect(await httpServerRequestWriter(connection)("table", ["0", "cache:*"], [], { namesKey: true })).toBe(text);
    expect(seen.body).toMatchObject({ form: "table", path: ["0", "cache:*"], namesKey: true });

    expect(await httpServerRequestWriter(connection)("table", ["0", "cache:*"], [], NO_KEY)).toBe(text);
    expect(Object.hasOwn(seen.body as object, "namesKey")).toBe(false);
  });

  test("posts readRanges only where the scope states them, an empty list included, and never readOnly", async () => {
    const text = `read ${randomUUID()}`;
    const seen = answering(200, { text });
    const readRanges = [{ key: randomUUID() }, { prefix: `${randomUUID()}/` }, { start: "a", end: "b" }];
    const readOnlyConnection = { ...connection, readOnly: true };

    await httpServerRequestWriter(readOnlyConnection)("table", ["0", "app/"], [], { namesKey: false, readRanges });
    expect(seen.body).toMatchObject({ form: "table", path: ["0", "app/"], readRanges });
    expect(Object.hasOwn(seen.body as object, "readOnly")).toBe(false);

    await httpServerRequestWriter(readOnlyConnection)("select", ["0", "app/"], [], { namesKey: false, readRanges: [] });
    expect((seen.body as { readRanges?: unknown }).readRanges).toEqual([]);
    expect(Object.hasOwn(seen.body as object, "readOnly")).toBe(false);

    await httpServerRequestWriter(readOnlyConnection)("table", ["0", "app/"], [], NO_KEY);
    expect(Object.keys(seen.body as object).filter((key) => key === "readRanges" || key === "readOnly")).toEqual([]);
  });

  test("posts the connection payload, the form, the path and the columns' names and types, and answers the text the route wrote", async () => {
    const text = `walk ${randomUUID()}`;
    const seen = answering(200, { text });
    const columns: ColumnSchema[] = [
      { name: "vector", type: "Vector(3)", nullable: true, isPrimary: false, provenance: "sampled" },
      { name: "id", type: "text", nullable: false, isPrimary: true },
    ];

    expect(await httpServerRequestWriter(connection)("select", ["u1", "coil"], columns, NO_KEY)).toBe(text);
    expect(seen.url.endsWith("/api/db/objects/request")).toBe(true);
    expect(seen.body).toEqual({
      connection: { ...connection, createdAt: connection.createdAt.toISOString() },
      form: "select",
      path: ["u1", "coil"],
      columns: [
        { name: "vector", type: "Vector(3)" },
        { name: "id", type: "text" },
      ],
    });
  });

  test("rejects with the route's sentence where it refused, and names a body that holds no text", async () => {
    const sentence = `refused ${randomUUID()}`;
    answering(422, { error: sentence });
    await expect(httpServerRequestWriter(connection)("table", ["u1"], [], NO_KEY)).rejects.toThrow(sentence);

    answering(502, {});
    await expect(httpServerRequestWriter(connection)("table", ["u1"], [], NO_KEY)).rejects.toThrow(
      "The object request failed with HTTP 502",
    );

    answering(200, { text: 7 });
    await expect(httpServerRequestWriter(connection)("table", ["u1"], [], NO_KEY)).rejects.toThrow(
      "The object request answered no text.",
    );
  });
});

describe("httpServerRowActionWriter", () => {
  test("the row action writer posts the form, the path, the action's id and its kind, and no columns, key mark or mode", async () => {
    const text = `inspect ${randomUUID()}`;
    const seen = answering(200, { text });
    const readOnlyConnection = { ...connection, readOnly: true };

    expect(
      await httpServerRowActionWriter(readOnlyConnection)(["shelf", "widget-1"], { id: "inspect", kind: "widgets" }),
    ).toBe(text);
    expect(seen.url.endsWith("/api/db/objects/request")).toBe(true);
    expect(seen.body).toEqual({
      connection: { ...readOnlyConnection, createdAt: connection.createdAt.toISOString() },
      form: "rowAction",
      path: ["shelf", "widget-1"],
      action: "inspect",
      kind: "widgets",
    });

    const sentence = `refused ${randomUUID()}`;
    answering(400, { error: sentence });
    await expect(
      httpServerRowActionWriter(connection)(["shelf", "w"], { id: "inspect", kind: "widgets" }),
    ).rejects.toThrow(sentence);
    answering(502, {});
    await expect(
      httpServerRowActionWriter(connection)(["shelf", "w"], { id: "inspect", kind: "widgets" }),
    ).rejects.toThrow("The object request failed with HTTP 502");
    answering(200, {});
    await expect(
      httpServerRowActionWriter(connection)(["shelf", "w"], { id: "inspect", kind: "widgets" }),
    ).rejects.toThrow("The object request answered no text.");
  });
});

describe("httpServerTestDataWriter", () => {
  test("posts the insert form, the path, each column's name and type alone, the row count and the unique columns, and no mode", async () => {
    const text = `insert ${randomUUID()}`;
    const seen = answering(200, { text });
    const readOnlyConnection = { ...connection, readOnly: true };
    const row: ColumnSchema = { name: "email", type: "string", nullable: true, isPrimary: false };

    expect(
      await httpServerTestDataWriter(readOnlyConnection)(["shop", "users"], [row], { rows: 25, unique: ["email"] }),
    ).toBe(text);
    expect(seen.url.endsWith("/api/db/objects/request")).toBe(true);
    expect(seen.body).toEqual({
      connection: { ...readOnlyConnection, createdAt: connection.createdAt.toISOString() },
      form: "insert",
      path: ["shop", "users"],
      columns: [{ name: "email", type: "string" }],
      rows: 25,
      unique: ["email"],
    });

    const sentence = `refused ${randomUUID()}`;
    answering(400, { error: sentence });
    await expect(httpServerTestDataWriter(connection)(["shop", "users"], [], { rows: 5, unique: [] })).rejects.toThrow(
      sentence,
    );
  });
});

describe("httpSqlWriter", () => {
  test("answers the arm the input's form asks for, and refuses the other arm with that form's sentence", async () => {
    const text = `written ${randomUUID()}`;
    const values = [`ACME(?) ${randomUUID()}`];
    const binds = [randomUUID()];
    const exportInput = {
      form: "export",
      format: "sql-insert",
      fields: ["a"],
      rows: [],
      firstRow: 0,
      tabName: "t",
    } as const;
    const migration = { form: "migration", diff: { hasChanges: false } } as never as { form: "migration"; diff: never };
    const boundEdit = { form: "bound-edit", edits: [{ text: "x", declaredType: null }] } as const;

    const seen = answering(200, { text });
    expect(await httpSqlWriter(connection).write(exportInput)).toEqual({ text });
    expect(seen.url).toEndWith("/api/db/sql-writing");
    expect(await httpSqlWriter(connection).write(migration)).toEqual({ text });
    answering(200, { values, binds });
    expect(await httpSqlWriter(connection).write(boundEdit)).toEqual({ values, binds });

    // The other arm, which Studio's server never answers for the form, is refused before any caller reads it.
    await expect(httpSqlWriter(connection).write(exportInput)).rejects.toThrow(
      "Studio's server answered an export with no text.",
    );
    await expect(httpSqlWriter(connection).write(migration)).rejects.toThrow(
      "Studio's server answered this migration with no text.",
    );
    answering(200, { text });
    await expect(httpSqlWriter(connection).write(boundEdit)).rejects.toThrow(
      "Studio's server answered values that do not match these edits.",
    );
  });

  test("rejects with the route's sentence where it refused, the status where it answered none, and a body of neither form", async () => {
    const exportInput = {
      form: "export",
      format: "sql-insert",
      fields: ["a"],
      rows: [],
      firstRow: 0,
      tabName: "t",
    } as const;
    const sentence = `refused ${randomUUID()}`;
    answering(422, { error: sentence });
    await expect(httpSqlWriter(connection).write(exportInput)).rejects.toThrow(sentence);

    answering(503, {});
    await expect(httpSqlWriter(connection).write(exportInput)).rejects.toThrow(
      "The SQL writing request failed with HTTP 503",
    );

    answering(200, { values: [randomUUID()], binds: [7] });
    await expect(httpSqlWriter(connection).write(exportInput)).rejects.toThrow(
      "The SQL writing request answered neither a text nor values and binds.",
    );
  });
});
