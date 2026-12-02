/**
 * The standalone shell's server request writer (src/hooks/server-request.ts): it posts the active connection's payload,
 * the request form, the object's path and its columns' names and types to `POST /api/db/objects/request`, answers the text the route wrote, and
 * rejects with the route's sentence where it refused. `fetch` is replaced per case; nothing awaits a timer.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { httpServerRequestWriter } from "@/hooks/server-request";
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

describe("httpServerRequestWriter", () => {
  test("posts the connection payload, the form, the path and the columns' names and types, and answers the text the route wrote", async () => {
    const text = `walk ${randomUUID()}`;
    const seen = answering(200, { text });
    const columns: ColumnSchema[] = [
      { name: "vector", type: "Vector(3)", nullable: true, isPrimary: false, provenance: "sampled" },
      { name: "id", type: "text", nullable: false, isPrimary: true },
    ];

    expect(await httpServerRequestWriter(connection)("select", ["u1", "coil"], columns)).toBe(text);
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
    await expect(httpServerRequestWriter(connection)("table", ["u1"], [])).rejects.toThrow(sentence);

    answering(502, {});
    await expect(httpServerRequestWriter(connection)("table", ["u1"], [])).rejects.toThrow(
      "The object request failed with HTTP 502",
    );

    answering(200, { text: 7 });
    await expect(httpServerRequestWriter(connection)("table", ["u1"], [])).rejects.toThrow(
      "The object request answered no text.",
    );
  });
});
