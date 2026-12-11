/**
 * The plan grammar a MySQL session measures at open and answers as its refinement's explain (src/session.ts
 * `probeExplainFormat`, src/provider.ts `refinementOf`), as the legacy provider measured it at connect
 * (src/lib/db/providers/sql/mysql.ts at a3e79b594): `mysql-json` where `EXPLAIN FORMAT=JSON` answers, `mysql-text`
 * where only a plain `EXPLAIN` does (TiDB, Apache Doris, StarRocks and SingleStore), and Explain withdrawn where
 * neither does. Each server here is a fake connection that accepts or refuses a statement by its text.
 */
import { describe, expect, test } from "bun:test";
import manifest from "../../libredb-provider.json";
import { refinementOf } from "../../src/provider";
import { probeExplainFormat } from "../../src/session";

/** A connection whose server answers a statement `accepts` admits with `rows`, and refuses every other. */
function server(accepts: (sql: string) => boolean, rows: readonly Record<string, unknown>[] = []) {
  const sent: string[] = [];
  const answer = async (sql: string) => {
    sent.push(sql);
    if (!accepts(sql)) throw Object.assign(new Error("You have an error in your SQL syntax"), { errno: 1064 });
    return [rows, []];
  };
  return {
    sent,
    connection: { query: answer, execute: answer } as unknown as Parameters<typeof probeExplainFormat>[0],
  };
}

describe("the explain grammar a MySQL session states", () => {
  test("a server refusing EXPLAIN FORMAT=JSON states mysql-text, and one refusing both withdraws Explain", async () => {
    const json = server(() => true);
    expect(await probeExplainFormat(json.connection)).toBe("mysql-json");
    expect(json.sent).toEqual(["EXPLAIN FORMAT=JSON SELECT 1"]);

    const text = server((sql) => !sql.startsWith("EXPLAIN FORMAT=JSON"));
    expect(await probeExplainFormat(text.connection)).toBe("mysql-text");

    // A server refusing both for SELECT 1 is asked again against a table of its database (#1393).
    const tableOnly = server(
      (sql) => !sql.endsWith("SELECT 1") && !sql.startsWith("EXPLAIN FORMAT=JSON"),
      [{ name: "customers" }],
    );
    expect(await probeExplainFormat(tableOnly.connection)).toBe("mysql-text");
    expect(tableOnly.sent.at(-1)).toBe("EXPLAIN SELECT * FROM `customers` LIMIT 0");

    const neither = server((sql) => !sql.startsWith("EXPLAIN"));
    expect(await probeExplainFormat(neither.connection)).toBeUndefined();

    const unmeasured = { measuredMaintenance: () => undefined, openNamedKinds: () => [] };
    expect(refinementOf({ ...unmeasured, explainFormat: () => "mysql-json" })).toEqual({ explain: "mysql-json" });
    expect(refinementOf({ ...unmeasured, explainFormat: () => "mysql-text" })).toEqual({ explain: "mysql-text" });
    expect(refinementOf({ ...unmeasured, explainFormat: () => undefined })).toEqual({ explain: null });

    // A MariaDB server's session names its two kinds, which the manifest states as served where the open names them
    // (HATA-021); a MySQL server's names none.
    expect(
      refinementOf({ ...unmeasured, explainFormat: () => "mysql-json", openNamedKinds: () => ["package", "sequence"] }),
    ).toEqual({ explain: "mysql-json", objectKinds: ["package", "sequence"] });

    // Every format the session may state is one the manifest declares.
    const editor = manifest.engines[0]?.editor as { explainFormat: string; explainFormatAlternatives: string[] };
    expect([editor.explainFormat, ...editor.explainFormatAlternatives]).toEqual(["mysql-json", "mysql-text"]);
  });
});
