/**
 * etcd's row of the confirmation gate's vocabulary: describe "the etcd row" moved whole out of the shared test
 * tests/unit/db/destructive-commands.test.ts, with its docblock, its tests' titles, inputs and assertions kept, and the
 * file-local `rowAsks` and `rowDecides` it reads copied. The last line of the shared title "a type id with no row reads
 * none, and one with a row reads it" (describe "a type outside the union (FND-1)") is split into this describe as "the
 * row's typed ask is the guard's own reading of the text"; the shared title keeps its stand-in lines. The rules over
 * every row stay in that file, held on the stand-in row: describe "vocabularyTypedConfirmation" and describe
 * "vocabularySendsToModel". etcd's switch removes tests/unit/db/etcd/ whole and names each title here in its case
 * table.
 */
import { describe, expect, test } from "bun:test";
import { legacyEngineGrants } from "@/lib/db/claim-grants";
import { etcdTypedConfirmation } from "@/lib/db/providers/keyvalue/etcd/guard";
import { rowDecidesAlone, rowNamesAsked } from "@/lib/db/statement-language-row";
import type { DatabaseType } from "@/lib/types";
import { typeStatementLanguageRow, vocabularyTypedConfirmation } from "../../../helpers/browser-gate-by-type";

/** Whether the gate's row reader asks about `query` on `type`'s row: `rowNamesAsked` over `typeStatementLanguageRow`. */
function rowAsks(query: string, type?: DatabaseType): boolean {
  return rowNamesAsked(typeStatementLanguageRow(type), query);
}

/**
 * Whether `type`'s row is the gate's whole answer: `rowDecidesAlone` over `typeStatementLanguageRow` and the grants
 * Studio holds for the engine (`legacyEngineGrants`), the row read first, so a value that is not a type id is refused by
 * name before any grant is read.
 */
function rowDecides(type?: DatabaseType): boolean {
  const row = typeStatementLanguageRow(type);
  return type !== undefined && rowDecidesAlone(row, legacyEngineGrants(type));
}

/**
 * etcd's row (#1089, section 5.5 and E10), read by `guard.ts` over the provider's own parser, so what runs and
 * what asks are one parse. The Gate column of 5.1.3: reads never ask, `lease grant` and `lease keep-alive` ask
 * nothing, a single-key write asks one click, a range delete asks for its prefix or start key, a `lease revoke`
 * for its lease, and a delete of every key or a txn with more than one destructive target for the name.
 */
describe("the etcd row", () => {
  test.each([
    ["a read", "get /app/ --prefix"],
    ["a read of a key spelled like a SQL write", "get /update/drop --prefix"],
    ["a watch", "watch /app/ --prefix"],
    ["a lease grant, which destroys nothing", "lease grant 60"],
    ["a keep-alive, which destroys nothing", "lease keep-alive --once 694d8147df1dc4c8"],
    ["a txn of reads", 'txn\nmod("/app/cfg") > "0"\n\nget /app/cfg\n\n'],
    ["text the parser refuses, which will not run", "compaction 5"],
    ["an empty buffer", ""],
  ])("asks nothing for %s", (_label, text) => {
    expect(rowAsks(text, "etcd")).toBe(false);
    expect(vocabularyTypedConfirmation("etcd", text)).toBeUndefined();
  });

  test.each([
    ["a put", "put /app/cfg value"],
    ["a single-key del", "del /app/cfg"],
    ["a txn that writes", 'txn\nmod("/app/cfg") > "0"\n\nput /app/cfg v\n\n'],
    ["a txn of two single-key dels", "txn\n\ndel /app/a\ndel /app/b\n\n"],
  ])("asks one click for %s, and no typed text", (_label, text) => {
    expect(rowAsks(text, "etcd")).toBe(true);
    expect(vocabularyTypedConfirmation("etcd", text)).toBeUndefined();
  });

  test.each([
    ["a prefix delete, the prefix", "del /App/ --prefix", { type: "text", text: "/App/" }],
    ["a from-key delete, the start key", "del /app/a --from-key", { type: "text", text: "/app/a" }],
    ["a lease revoke, the lease id", "lease revoke 694d8147df1dc4c8", { type: "text", text: "694d8147df1dc4c8" }],
  ] as const)("asks for typed text for %s", (_label, text, ask) => {
    expect(rowAsks(text, "etcd")).toBe(true);
    expect(vocabularyTypedConfirmation("etcd", text)).toEqual(ask);
  });

  test("a delete of every key, and a txn with two destructive targets, ask for the connection's name", () => {
    expect(vocabularyTypedConfirmation("etcd", "del '' --prefix")).toEqual({
      type: "connection-name",
      targets: ["every key"],
    });
    const two = "txn\n\ndel /app/ --prefix\ndel /cfg/ --prefix\n\n";
    const ask = vocabularyTypedConfirmation("etcd", two);
    expect(ask?.type).toBe("connection-name");
    expect(ask).toEqual(etcdTypedConfirmation(two));
    expect(ask?.type === "connection-name" ? ask.targets : []).toHaveLength(2);
  });

  test("the row decides alone, so no SQL keyword test reads an etcd key", () => {
    expect(rowDecides("etcd")).toBe(true);
    // Read as SQL, the key names below are a DELETE and a DROP; read as etcdctl, they are keys a get reads.
    expect(rowAsks("get DELETE FROM users", "etcd")).toBe(false);
    expect(rowAsks("get /drop/table --prefix", "etcd")).toBe(false);
  });

  test("the row's typed ask is the guard's own reading of the text", () => {
    expect(vocabularyTypedConfirmation("etcd", "del /App/ --prefix")).toEqual(
      etcdTypedConfirmation("del /App/ --prefix"),
    );
  });
});
