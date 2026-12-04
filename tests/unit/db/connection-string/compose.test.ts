/**
 * Composing an engine's connection string from its declaration (docs/providers/CONTRACT.md, clause M-74): a declaration
 * names its URL TLS reader, paste reader and seed check and never carries one, and `CONNECTION_STRING_FUNCTIONS`,
 * Studio's connection string function table, binds each name to the function Studio's own source holds for that engine
 * at that slot. A name the table holds no function for at that slot is refused by name, with no default.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { admittedDeclarations, type BundledDeclaration } from "../../../../scripts/generate-engine-catalog";
import {
  CONNECTION_STRING_FUNCTIONS,
  type ConnectionStringFunctions,
  composeConnectionString,
} from "@/lib/db/connection-string";
import { type ConnectionStringEntry, projectConnectionStrings } from "@/lib/db/engine-catalog/projection";
import type { DatabaseType } from "@/lib/types";
import { fixtureEngineDeclaration } from "../../../helpers/fixture-engine-declaration";
import type { BundledEngineId } from "@/lib/db/engine-catalog/catalog.generated";

const ADMITTED: readonly BundledDeclaration[] = admittedDeclarations();
const STRINGS = projectConnectionStrings(ADMITTED);

/** The projected connection string entry of `type`. */
function entryOf(type: string): ConnectionStringEntry {
  const entry = STRINGS[type];
  if (entry === undefined) throw new Error(`no connection string entry for ${type}`);
  return entry;
}

const sorted = (list: readonly string[]) => [...list].sort();

describe("composing a connection string", () => {
  test("a declaration naming a function Studio holds none for is refused by name when its connection string is composed", () => {
    const fixture = fixtureEngineDeclaration(ADMITTED.find((d) => d.id === "postgres") as BundledDeclaration);
    const naming = {
      ...fixture,
      connection: {
        ...fixture.connection,
        connectionString: { ...fixture.connection.connectionString, seedCheck: "seedCheck" },
      },
    };
    const acmefoo = projectConnectionStrings([naming]).acmefoo as ConnectionStringEntry;

    expect(() => composeConnectionString("acmefoo" as BundledEngineId, acmefoo, CONNECTION_STRING_FUNCTIONS)).toThrow(
      'acmefoo names the function "seedCheck", which Studio holds no function for.',
    );
    // The fixture as committed names none, so it composes.
    const plain = projectConnectionStrings([fixture]).acmefoo as ConnectionStringEntry;
    expect(composeConnectionString("acmefoo" as BundledEngineId, plain, CONNECTION_STRING_FUNCTIONS)).toEqual({
      scheme: null,
      readTls: null,
      paste: null,
      validateSeed: null,
    });

    // PostgreSQL's URL TLS reader renamed: no default, no skipped slot.
    const renamed: ConnectionStringEntry = { ...entryOf("postgres"), urlTls: "urlTlsV2" };
    expect(() => composeConnectionString("postgres", renamed, CONNECTION_STRING_FUNCTIONS)).toThrow(
      'postgres names the function "urlTlsV2", which Studio holds no function for.',
    );
    // A name on an engine the table holds nothing for.
    const duckdb: ConnectionStringEntry = { ...entryOf("duckdb"), seedCheck: "seedCheck" };
    expect(() => composeConnectionString("duckdb", duckdb, CONNECTION_STRING_FUNCTIONS)).toThrow(
      'duckdb names the function "seedCheck", which Studio holds no function for.',
    );

    // With an empty table, every engine that names a function is refused, and every other one composes.
    const empty: ConnectionStringFunctions = { urlTlsReaders: {}, pasteReaders: {}, seedChecks: {} };
    const refused: string[] = [];
    const composed: string[] = [];
    for (const [type, entry] of Object.entries(STRINGS)) {
      try {
        composeConnectionString(type as BundledEngineId, entry, empty);
        composed.push(type);
      } catch (error) {
        expect((error as Error).message).toMatch(
          new RegExp(`^${type} names the function "\\w+", which Studio holds no function for\\.$`),
        );
        refused.push(type);
      }
    }
    const namingAFunction = Object.entries(STRINGS)
      .filter(([, entry]) => entry.urlTls !== null || entry.paste !== null || entry.seedCheck !== null)
      .map(([type]) => type);
    expect(namingAFunction.length).toBeGreaterThan(0);
    expect(refused).toEqual(namingAFunction);
    expect(composed.length).toBe(ADMITTED.length - namingAFunction.length);
  });

  test("a name Studio holds only for another slot is refused by name", () => {
    const postgres = entryOf("postgres");
    const snowflake = entryOf("snowflake");

    for (const [type, entry, name] of [
      ["postgres", { ...postgres, urlTls: "pasteReader" }, "pasteReader"],
      ["postgres", { ...postgres, seedCheck: "urlTls" }, "urlTls"],
      ["snowflake", { ...snowflake, seedCheck: "pasteReader" }, "pasteReader"],
      [
        "snowflake",
        { ...snowflake, paste: { reader: "seedCheck", catchAll: false, formats: ["snowflake://"] } },
        "seedCheck",
      ],
    ] as const satisfies readonly (readonly [DatabaseType, ConnectionStringEntry, string])[]) {
      expect(() => composeConnectionString(type, entry, CONNECTION_STRING_FUNCTIONS)).toThrow(
        `${type} names the function "${name}", which Studio holds no function for.`,
      );
    }
  });

  test("a declaration stating a URL form composes Studio's reader over it and binds no function", () => {
    const secret = randomUUID();
    const entry: ConnectionStringEntry = {
      scheme: "acmeurlform",
      urlTls: null,
      paste: {
        reader: null,
        catchAll: false,
        formats: ["acmeurlform://"],
        urlForm: {
          schemes: [{ scheme: "acmeurlform", defaultPort: 7443, tls: "require" }],
          user: false,
          database: false,
          queryParameter: "ticket",
        },
      },
      seedCheck: null,
    };
    const empty: ConnectionStringFunctions = { urlTlsReaders: {}, pasteReaders: {}, seedChecks: {} };
    const composed = composeConnectionString("acmeurlform" as BundledEngineId, entry, empty);

    expect(composed.scheme).toBe("acmeurlform");
    expect(composed.paste?.formats).toEqual(["acmeurlform://"]);
    expect(composed.paste?.catchAll).toBe(false);
    expect(composed.paste?.claims("acmeurlform://db.example.test")).toBe(true);
    expect(composed.paste?.parse(`acmeurlform://db.example.test?ticket=${secret}`)).toEqual({
      type: "acmeurlform",
      host: "db.example.test",
      port: "7443",
      password: secret,
      sslMode: "require",
    } as unknown as ReturnType<NonNullable<typeof composed.paste>["parse"]>);
    expect(Object.isFrozen(composed.paste)).toBe(true);
  });

  test("Studio's connection string function table holds exactly the functions the committed declarations name, each at its own slot", () => {
    const named = (read: (d: BundledDeclaration) => string | null) =>
      Object.fromEntries(
        ADMITTED.flatMap((d) => {
          const name = read(d);
          return name === null ? [] : [[d.id, [name]]];
        }),
      );
    const held = (table: Readonly<Partial<Record<DatabaseType, Readonly<Record<string, unknown>>>>>) =>
      Object.fromEntries(Object.entries(table).map(([type, slots]) => [type, sorted(Object.keys(slots ?? {}))]));

    expect(held(CONNECTION_STRING_FUNCTIONS.urlTlsReaders)).toEqual(named((d) => d.connection.connectionString.urlTls));
    expect(held(CONNECTION_STRING_FUNCTIONS.pasteReaders)).toEqual(
      named((d) => d.connection.connectionString.paste?.reader ?? null),
    );
    expect(held(CONNECTION_STRING_FUNCTIONS.seedChecks)).toEqual(named((d) => d.connection.connectionString.seedCheck));
    expect(Object.isFrozen(CONNECTION_STRING_FUNCTIONS)).toBe(true);
    for (const table of Object.values(CONNECTION_STRING_FUNCTIONS)) {
      expect(Object.isFrozen(table)).toBe(true);
      expect(Object.values(table).every((slots) => Object.isFrozen(slots))).toBe(true);
    }
    // Each paste reader is frozen and holds exactly its three operations.
    for (const slots of Object.values(CONNECTION_STRING_FUNCTIONS.pasteReaders)) {
      for (const reader of Object.values(slots ?? {})) {
        expect(Object.isFrozen(reader)).toBe(true);
        expect(Object.keys(reader)).toEqual(["claims", "names", "parse"]);
      }
    }
  });
});
