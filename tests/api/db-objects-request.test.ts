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
import { describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { DIALECT_REQUEST_MAX_BYTES, type ProviderFunction } from "@libredb/provider-sdk/calls";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import type { ServerCatalog } from "@/lib/db/server-catalog";
import { logger } from "@/lib/logger";
import {
  NAMES_KEY_SENTENCE,
  PACKAGE_REQUEST_DECLINED_SENTENCE,
  REQUEST_COLUMNS_SENTENCE,
} from "@/lib/provider-host/dialect-requests";
import { PackageFunctionError } from "@/lib/provider-host/package-functions";
import { parseResponseJSON } from "../helpers/mock-next";
import { withCatalog } from "../helpers/package-catalog";
import { PLANTED_EDITOR_ENGINE_ID, plantedEditorEngine } from "../helpers/planted-editor-engine";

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

  test("the request route refuses an engine whose row names no request function, and quotes nothing of a refused answer", async () => {
    const marker = randomUUID();
    let calls = 0;
    const counting = catalogWriting(() => {
      calls += 1;
      return "walk";
    });
    const planted = connectionOf(PLANTED_EDITOR_ENGINE_ID);

    // A bundled engine whose dialect row Studio's own functions write, chosen by its record, never by its id.
    const legacy = [...counting.engines.values()].find(
      (record) => record.source.package === null && record.client.editor.dialect?.generators === null,
    );
    if (legacy === undefined) throw new Error("no bundled engine states a dialect written by Studio's functions");
    expect(
      await post(counting, { connection: connectionOf(legacy.id), form: "table", path: ["u1", "a"], columns: [] }),
    ).toEqual({
      status: 400,
      body: {
        error: "Studio writes this engine's requests in the browser: its query dialect names no request functions.",
      },
    });
    // A form outside the two and a path that names no object are refused by the route's readers.
    expect(await post(counting, { connection: planted, form: "count", path: ["u1", "a"], columns: [] })).toEqual({
      status: 400,
      body: { error: '"form" must be "table" or "select"' },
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
    expect(handed).toEqual([[["u1", marker], columns, { namesKey: false }]]);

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
    expect(handed).toEqual([{ namesKey: true }, { namesKey: false }]);

    for (const namesKey of [false, "true", 1, null, {}]) {
      expect([namesKey, await post(catalog, { ...asked, namesKey })]).toEqual([
        namesKey,
        { status: 400, body: { error: NAMES_KEY_SENTENCE } },
      ]);
    }
    expect(handed).toHaveLength(2);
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
