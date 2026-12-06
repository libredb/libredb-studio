import { describe, expect, test } from "bun:test";
import { type DialectSpec, QUERY_DIALECTS } from "@/lib/db/query-dialects";
import { shippedEngines } from "../../helpers/shipped-engines";

/** The dialect rows the legacy engine declarations state (`editor.dialect`), in declaration order. */
function legacyDialects() {
  return shippedEngines()
    .filter(({ layout }) => layout === "legacy")
    .flatMap(({ declaration }) => (declaration.editor.dialect === null ? [] : [declaration.editor.dialect]));
}

describe("QUERY_DIALECTS", () => {
  test("holds one record per dialect a legacy declaration states, and nothing else", () => {
    // No legacy declaration states a dialect since LibreDB's, the last, moved into its provider package (#3182), so
    // the registry holds none, as the empty statement does.
    const stated = legacyDialects().map(({ name }) => name);
    expect(Object.keys(QUERY_DIALECTS).sort()).toEqual([...new Set(stated)].sort());
  });

  test("each record holds the answers its legacy declaration states, its tab type the dialect's name", () => {
    // Read from the committed declaration files, never from the generated module the registry is.
    const declared = Object.fromEntries(
      legacyDialects().map(({ name, ...answers }) => [name, { tabType: name, ...answers }]),
    );
    expect(QUERY_DIALECTS as Readonly<Record<string, unknown>>).toEqual(declared);
  });

  test("is frozen, so no reader can change another reader's answer at run time", () => {
    expect(Object.isFrozen(QUERY_DIALECTS)).toBe(true);
  });

  test("freezes every record too, so no reader can turn one dialect's gate on at run time", () => {
    for (const [dialect, spec] of Object.entries(QUERY_DIALECTS)) {
      expect(Object.isFrozen(spec), `the ${dialect} record is mutable`).toBe(true);
    }
  });

  test("a record may decline the SQL export formats, and only the records whose legacy declaration declines them do, so every other shipped engine keeps both", () => {
    // `bun run typecheck` is the assertion for the field: this literal compiles only while `DialectSpec` declares
    // `offersSqlExport`, and bun strips types, so no runtime expect on it could fail. What a declining record does
    // to the menus is pinned by the export gate's own tests.
    const declining: DialectSpec = {
      tabType: "sql",
      offersColumnProfiling: false,
      offersCodeGeneration: false,
      offersCountQuery: false,
      offersSqlExport: false,
      historyMask: null,
      generators: null,
    };
    void declining;
    const declined = new Set(legacyDialects().flatMap(({ name, offersSqlExport }) => (offersSqlExport ? [] : [name])));
    // Kubernetes' move took the last bundled engine whose record declined them, and LibreDB's the last record at all
    // (#3182), so the loop holds whatever records a later declaration states.
    for (const [dialect, spec] of Object.entries(QUERY_DIALECTS as Readonly<Record<string, DialectSpec>>)) {
      expect([dialect, spec.offersSqlExport]).toEqual([dialect, !declined.has(dialect)]);
    }
  });
});
