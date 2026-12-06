/**
 * The plan grammar a PostgreSQL session measures at open and answers as its refinement's explain (src/session.ts
 * `probeExplainFormat`, src/provider.ts `refinementOf`), as the legacy provider measured it at connect
 * (src/lib/db/providers/sql/postgres.ts at 704cd08d5): `postgres-json` where `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)`
 * answers, `postgres-text-analyze` where only `EXPLAIN ANALYZE` does (CockroachDB), `postgres-text` where only a plain
 * `EXPLAIN` does (Materialize, RisingWave), and Explain withdrawn where none does. Each server here is a fake client
 * that accepts or refuses a statement by its text.
 */
import { describe, expect, test } from "bun:test";
import manifest from "../../libredb-provider.json";
import { refinementOf } from "../../src/provider";
import { probeExplainFormat } from "../../src/session";

/** A client whose server answers a statement `accepts` admits, and refuses every other. */
function server(accepts: (sql: string) => boolean) {
  const sent: string[] = [];
  const client = {
    query: async (sql: string) => {
      sent.push(sql);
      if (!accepts(sql)) throw Object.assign(new Error("syntax error"), { code: "42601" });
      return { rows: [], fields: [] };
    },
  } as unknown as Parameters<typeof probeExplainFormat>[0];
  return { sent, client };
}

describe("the explain grammar a PostgreSQL session states", () => {
  test("a relative refusing the JSON plan states the text plan it answers, and one refusing every form withdraws Explain", async () => {
    const json = server(() => true);
    expect(await probeExplainFormat(json.client)).toBe("postgres-json");
    expect(json.sent).toEqual(["EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT 1"]);

    expect(await probeExplainFormat(server((sql) => !sql.startsWith("EXPLAIN (")).client)).toBe(
      "postgres-text-analyze",
    );
    expect(await probeExplainFormat(server((sql) => sql === "EXPLAIN SELECT 1").client)).toBe("postgres-text");
    const none = server(() => false);
    expect(await probeExplainFormat(none.client)).toBeNull();
    expect(none.sent).toEqual([
      "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT 1",
      "EXPLAIN ANALYZE SELECT 1",
      "EXPLAIN SELECT 1",
    ]);

    const measured = { measuredMaintenance: () => undefined, routineGuard: () => true };
    expect(refinementOf({ ...measured, explainFormat: () => "postgres-text" })).toEqual({ explain: "postgres-text" });
    expect(refinementOf({ ...measured, explainFormat: () => null })).toEqual({ explain: null });
    // A session that measured nothing, under the read-only profile, states no format: the declared one stands.
    expect(refinementOf({ ...measured, explainFormat: () => undefined })).toBeUndefined();

    const editor = manifest.engines[0]?.editor as { explainFormat: string; explainFormatAlternatives: string[] };
    expect([editor.explainFormat, ...editor.explainFormatAlternatives]).toEqual([
      "postgres-json",
      "postgres-text-analyze",
      "postgres-text",
    ]);
  });
});
