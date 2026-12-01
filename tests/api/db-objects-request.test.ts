/**
 * The object request route, `POST /api/db/objects/request` (src/app/api/db/objects/request/route.ts): for an engine whose
 * dialect row names request functions, it answers the text the package's function wrote for the object's path, on
 * Studio's server, with no session opened; an engine whose row names none is refused before any package is called; a
 * declining function answers 422 and a refused answer 502, each in Studio's sentence, quoting nothing the function
 * wrote, the refusal logged once.
 *
 * Engines are planted (tests/helpers/planted-editor-engine.ts), each catalog installed for its case; only `@/lib/auth`
 * is mocked. Every marker is generated at run time, and nothing awaits a timer.
 */
// oxlint-disable no-await-in-loop -- each post runs after the one before, on one rate limiter cleared per post.
import { describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { ProviderFunction } from "@libredb/provider-sdk/calls";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import type { ServerCatalog } from "@/lib/db/server-catalog";
import { logger } from "@/lib/logger";
import { PACKAGE_REQUEST_DECLINED_SENTENCE } from "@/lib/provider-host/dialect-requests";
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

    expect(await post(catalog, { connection, form: "table", path: ["u1", marker] })).toEqual({
      status: 200,
      body: { text: `{\n  "read": [\n    "${marker}"\n  ]\n}` },
    });
    expect(await post(catalog, { connection, form: "select", path: ["u1", marker] })).toEqual({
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
    expect(await post(counting, { connection: connectionOf(legacy.id), form: "table", path: ["u1", "a"] })).toEqual({
      status: 400,
      body: {
        error: "Studio writes this engine's requests in the browser: its query dialect names no request functions.",
      },
    });
    // A form outside the two and a path that names no object are refused by the route's readers.
    expect(await post(counting, { connection: planted, form: "count", path: ["u1", "a"] })).toEqual({
      status: 400,
      body: { error: '"form" must be "table" or "select"' },
    });
    expect(await post(counting, { connection: planted, form: "table", path: [] })).toEqual({
      status: 400,
      body: { error: '"path" must name an object, and an empty path names none' },
    });
    expect(await post(counting, { connection: planted, form: "table", path: ["u1", 7] })).toEqual({
      status: 400,
      body: { error: '"path" must be an array of path segments' },
    });
    expect((await post(counting, { form: "table", path: ["u1", "a"] })).status).toBe(400);
    expect(calls).toBe(0);

    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      expect(
        await post(
          catalogWriting(() => null),
          { connection: planted, form: "table", path: ["u1", marker] },
        ),
      ).toEqual({ status: 422, body: { error: PACKAGE_REQUEST_DECLINED_SENTENCE } });
      expect(logged).not.toHaveBeenCalled();

      const over = catalogWriting(() => `${marker}${"x".repeat(16_384)}`);
      const answer = await post(over, { connection: planted, form: "select", path: ["u1", marker] });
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
});
