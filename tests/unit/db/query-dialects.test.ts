import { describe, expect, test } from "bun:test";
import { type DialectSpec, dialectSpec, QUERY_DIALECTS, registeredDialect } from "@/lib/db/query-dialects";
import type { ProviderCapabilities } from "@/lib/db/types";
import { shippedEngines } from "../../helpers/shipped-engines";

function makeCaps(overrides: Partial<ProviderCapabilities> = {}): ProviderCapabilities {
  return {
    queryLanguage: "json",
    supportsExplain: false,
    supportsExternalQueryLimiting: false,
    supportsInlineRowEdit: false,
    supportsMaintenance: false,
    maintenanceOperations: [],
    supportsConnectionString: false,
    schemaRefreshPattern: "",
    defaultPort: null,
    ...overrides,
  };
}

/** The dialect rows the legacy engine declarations state (`editor.dialect`), in declaration order. */
function legacyDialects() {
  return shippedEngines()
    .filter(({ layout }) => layout === "legacy")
    .flatMap(({ declaration }) => (declaration.editor.dialect === null ? [] : [declaration.editor.dialect]));
}

/** A declaration a host may hand `StudioWorkspace` that no shipped provider makes: the union does not allow it. */
function hostDeclaring(dialect: string): ProviderCapabilities {
  return makeCaps({ queryDialect: dialect as ProviderCapabilities["queryDialect"] });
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

describe("registeredDialect and dialectSpec", () => {
  test("a declared, registered dialect is found, with its record", () => {
    for (const dialect of Object.keys(QUERY_DIALECTS) as (keyof typeof QUERY_DIALECTS)[]) {
      const caps = makeCaps({ queryDialect: dialect });
      expect(registeredDialect(caps)).toBe(dialect);
      expect(dialectSpec(caps)).toBe(QUERY_DIALECTS[dialect]);
    }
  });

  test("no dialect declared, and no capabilities yet, find nothing", () => {
    for (const caps of [
      makeCaps(),
      makeCaps({ queryLanguage: "sql" }),
      makeCaps({ queryDialect: undefined }),
      undefined,
    ]) {
      expect(registeredDialect(caps)).toBeUndefined();
      expect(dialectSpec(caps)).toBeUndefined();
    }
  });

  test("a dialect with no record, from a host's own declaration, finds nothing", () => {
    for (const dialect of ["a-later-engine", "Redis", ""]) {
      expect(registeredDialect(hostDeclaring(dialect))).toBeUndefined();
      expect(dialectSpec(hostDeclaring(dialect))).toBeUndefined();
    }
  });

  test("a dialect named like an Object.prototype member is looked up as an own key and finds nothing", () => {
    for (const dialect of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
      expect(registeredDialect(hostDeclaring(dialect))).toBeUndefined();
      expect(dialectSpec(hostDeclaring(dialect))).toBeUndefined();
    }
  });
});
