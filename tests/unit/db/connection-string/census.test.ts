/**
 * The connection string registry: one row per shipped type id, each composed from its declaration's connection string
 * (docs/providers/CONTRACT.md, clause M-74) and the functions Studio's connection string function table binds to the
 * names it gives, each the export of that engine's own module beside its provider.
 *
 * The rows are compared here with their source, the declarations and the engine modules; what each row does is held by
 * the golden files, the paste tests, the parser tests and the seed tests, which read the same rows.
 */
import { describe, expect, test } from "bun:test";
import path from "node:path";
import type { EngineDeclaration } from "@libredb/provider-sdk/manifest";
import { admittedDeclarations } from "../../../../scripts/generate-engine-catalog";
import { ENGINE_URI_SCHEMES as PARSER_ENGINE_URI_SCHEMES } from "@/lib/connection-string-parser";
import {
  CONNECTION_STRING,
  CONNECTION_STRING_FUNCTIONS,
  connectionStringFor,
  ENGINE_URI_SCHEMES,
} from "@/lib/db/connection-string";
import { NO_CONNECTION_CONNECTION_STRING } from "@/lib/db/connection-string/no-connection";
import { EXTERNAL_DATABASE_TYPES } from "@/lib/db/compatibility";
import { OUTSIDE_THE_UNION, refusalOf, refusalThrownBy } from "../../../helpers/outside-the-union";
import type { BundledEngineId } from "@/lib/db/engine-catalog/catalog.generated";
import { engineModulePath } from "../../../helpers/engine-module-path";
import { legacyRows } from "../../../helpers/legacy-rows";

const ROOT = path.join(import.meta.dir, "..", "..", "..", "..");
const PROVIDERS = "src/lib/db/providers/";

const ALL: readonly BundledEngineId[] = [...EXTERNAL_DATABASE_TYPES];
const sorted = (values: Iterable<string>) => [...values].sort();
const idsWhere = (has: (id: BundledEngineId) => boolean) => ALL.filter(has).sort();
const ADMITTED: readonly EngineDeclaration[] = admittedDeclarations();

/** The admitted declaration of `id`. */
function declared(id: string): EngineDeclaration {
  const declaration = ADMITTED.find((d) => d.id === id);
  if (declaration === undefined) throw new Error(`no admitted declaration of ${id}`);
  return declaration;
}

/** The export of each slot kind of the table, named for its engine as `<ID>_<SUFFIX>`. */
const SLOT_EXPORTS = [
  ["urlTlsReaders", "URL_TLS"],
  ["pasteReaders", "PASTE_READER"],
  ["seedChecks", "SEED_CHECK"],
] as const;

/**
 * The module of each engine whose declaration names a connection string function, read from the tree by the
 * placements the registry uses (tests/helpers/engine-module-path.ts): beside the provider as
 * `<type-id>-connection-string.ts`, or inside its directory as `connection-string.ts`. An engine that names none has no
 * module.
 */
const PLACED: readonly (readonly [string, string])[] = ALL.flatMap((id) => {
  const file = engineModulePath(ROOT, id, "connection-string");
  return file === null ? [] : [[id, file] as const];
});

/** The exports of each engine's module, keyed by its id, for every engine that has one. */
const EXPORTS: ReadonlyMap<string, Record<string, unknown>> = new Map(
  await Promise.all(
    PLACED.map(
      async ([id, file]) =>
        [
          id,
          (await import(`@/lib/db/providers/${file.slice(PROVIDERS.length, -".ts".length)}`)) as Record<
            string,
            unknown
          >,
        ] as const,
    ),
  ),
);

/** The exports of the module of `id`, or none for an engine without one. */
const moduleOf = (id: string): Record<string, unknown> => EXPORTS.get(id) ?? {};

describe("connection string registry census", () => {
  test("one row per shipped type id", () => {
    expect(Object.keys(CONNECTION_STRING).sort()).toEqual([...ALL].sort());
    expect(Object.isFrozen(CONNECTION_STRING)).toBe(true);
  });

  test("each row is its declaration's connection string composed with Studio's function table", () => {
    for (const id of ALL) {
      const { scheme, urlTls, paste, seedCheck } = declared(id).connection.connectionString;
      const row = legacyRows(CONNECTION_STRING)[id];
      const exported = moduleOf(id);
      const prefix = (id as string).toUpperCase();

      expect(Object.keys(row)).toEqual(["scheme", "readTls", "paste", "validateSeed"]);
      expect(Object.isFrozen(row)).toBe(true);
      expect(row.scheme).toBe(scheme);
      expect(row.readTls).toBe(urlTls === null ? null : (exported[`${prefix}_URL_TLS`] as typeof row.readTls));
      expect(row.validateSeed).toBe(
        seedCheck === null ? null : (exported[`${prefix}_SEED_CHECK`] as typeof row.validateSeed),
      );
      if (paste === null) {
        expect(row.paste).toBeNull();
        continue;
      }
      const reader = exported[`${prefix}_PASTE_READER`] as Record<"claims" | "names" | "parse", unknown>;
      expect(Object.keys(row.paste ?? {})).toEqual(["catchAll", "claims", "names", "parse", "formats"]);
      expect(Object.isFrozen(row.paste)).toBe(true);
      expect(row.paste?.catchAll).toBe(paste.catchAll);
      expect(row.paste?.claims).toBe(reader.claims as never);
      expect(row.paste?.names).toBe(reader.names as never);
      expect(row.paste?.parse).toBe(reader.parse as never);
      expect(row.paste?.formats).toEqual(paste.formats);
      expect(Object.isFrozen(row.paste?.formats)).toBe(true);
    }
  });

  test("each function the table binds for an engine is the export of that engine's own module", () => {
    const bound: string[] = [];
    const foreign: string[] = [];
    for (const [kind, suffix] of SLOT_EXPORTS) {
      for (const [id, slots] of Object.entries(CONNECTION_STRING_FUNCTIONS[kind])) {
        const exported = moduleOf(id);
        for (const held of Object.values(slots ?? {})) {
          // Listed by engine and slot, so a function bound under another engine fails naming the engine it is under.
          if (held !== exported[`${id.toUpperCase()}_${suffix}`]) foreign.push(`${id}.${suffix}`);
          bound.push(`${id}.${suffix}`);
        }
      }
    }
    expect(foreign).toEqual([]);
    // No bundled declaration names a function since PostgreSQL's moved into its provider package (#3177), so nothing is
    // bound until the legacy declarations leave in M18a (PP398).
    expect(bound).toEqual([]);
    // Every engine that names a function has a module, and every module is that of an engine that names one.
    expect(sorted(new Set(bound.map((name) => name.split(".")[0] as string)))).toEqual(sorted(EXPORTS.keys()));
  });

  test("rows are pairwise distinct objects", () => {
    expect(new Set(Object.values(legacyRows(CONNECTION_STRING))).size).toBe(ALL.length);
    const pastes = Object.values(legacyRows(CONNECTION_STRING)).flatMap((row) =>
      row.paste === null ? [] : [row.paste],
    );
    expect(new Set(pastes).size).toBe(pastes.length);
  });

  test("the scheme, URL TLS and seed check rows are the ones the committed declarations state, and some engines have none", () => {
    const stating = (member: "scheme" | "urlTls" | "seedCheck") =>
      idsWhere((id) => declared(id).connection.connectionString[member] !== null);
    for (const [row, member] of [
      ["scheme", "scheme"],
      ["readTls", "urlTls"],
    ] as const) {
      // No committed declaration states a scheme or a URL TLS reader since PostgreSQL's moved into its provider package
      // (#3177), the last that did.
      const declaring = stating(member);
      expect({ member, declaring }).toEqual({ member, declaring: [] });
      expect(idsWhere((id) => legacyRows(CONNECTION_STRING)[id][row] !== null)).toEqual(declaring);
    }
    // No committed declaration states a seed check since the last that did moved into its package, and no row holds one.
    expect(stating("seedCheck")).toEqual([]);
    expect(idsWhere((id) => legacyRows(CONNECTION_STRING)[id].validateSeed !== null)).toEqual([]);
    for (const id of ALL) {
      const scheme = legacyRows(CONNECTION_STRING)[id].scheme;
      if (scheme !== null) expect(scheme).toBe(id);
    }
  });

  test("connectionStringFor answers no connection with its own spec", () => {
    expect(connectionStringFor(undefined)).toBe(NO_CONNECTION_CONNECTION_STRING);
    expect(NO_CONNECTION_CONNECTION_STRING).toEqual({ scheme: null, readTls: null, paste: null, validateSeed: null });
    // A type id's own row had LibreDB's legacy engine as its last subject: its provider package serves it since #3182,
    // and the by-type table goes with the legacy machinery (backlog PP398).
  });

  test.each(OUTSIDE_THE_UNION)("connectionStringFor refuses %s by name", (_label, value) => {
    expect(refusalThrownBy(() => connectionStringFor(value as string))).toEqual(refusalOf(value));
  });

  test("the scheme map is derived inside the registry, and the parser re-exports that same object", () => {
    expect(PARSER_ENGINE_URI_SCHEMES).toBe(ENGINE_URI_SCHEMES);
    const withScheme = Object.entries(legacyRows(CONNECTION_STRING)).filter(([, spec]) => spec.scheme !== null);
    expect(Object.fromEntries(withScheme.map(([type, spec]) => [type, spec.scheme]))).toEqual(
      ENGINE_URI_SCHEMES as Record<string, string>,
    );
  });
});
