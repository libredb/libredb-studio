import { describe, expect, test } from "bun:test";
import { CONNECTION_FORM_URI_MODE, CONNECTION_STRING_ACCEPTED, SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { createDatabaseProvider } from "@/lib/db/factory";
import { DB_UI_CONFIG } from "@/lib/db-ui-config";
import type { DatabaseType } from "@/lib/types";
import { CENSUS_CONNECTION } from "../../helpers/census-connection";
import { censusOf } from "../../helpers/engine-census";
import { legacyEngineIds, shippedEngines } from "../../helpers/shipped-engines";
import { legacyRows } from "../../helpers/legacy-rows";
import { publishedServerCatalog } from "../../helpers/planted-client-catalog";
import { nonEmptySubjects } from "../../helpers/served-subjects";

/**
 * The two connection-string records of Spec A section 7, each held equal to its source of truth.
 *
 * Both are static because their readers decide before anything is built: the seed schema refuses a
 * `connectionString` at load where `CONNECTION_STRING_ACCEPTED` answers false, and the environment-URL source
 * of PR A2 will keep a pasted URI verbatim only where `CONNECTION_FORM_URI_MODE` answers true. The seed layer
 * must not read `DB_UI_CONFIG` itself, because `src/lib/db-ui-config.ts` value-imports the React icon
 * components.
 *
 * Nothing here connects: `createDatabaseProvider` is a switch over dynamic imports and a constructor, the
 * reading `CENSUS_CONNECTION` documents.
 */
describe("CONNECTION_FORM_URI_MODE against the connection form (Spec A section 7)", () => {
  test("answers for every shipped type-id and for nothing else", () => {
    expect(Object.keys(CONNECTION_FORM_URI_MODE).sort()).toEqual([...SHIPPED_DATABASE_TYPES].sort());
  });

  test("is frozen, so no reader can change an answer at run time", () => {
    expect(Object.isFrozen(CONNECTION_FORM_URI_MODE)).toBe(true);
  });

  test.each([...SHIPPED_DATABASE_TYPES])("%s: the record answers what the form's toggle declares", (type) => {
    expect(legacyRows(CONNECTION_FORM_URI_MODE)[type]).toBe(legacyRows(DB_UI_CONFIG)[type].showConnectionStringToggle);
  });

  test("offers a URI mode exactly where the legacy declaration states dialogOffersUri", () => {
    // Vacuity over every shipped engine: a record that answered false everywhere would pass the census above against a
    // form that also offered nothing.
    const offering = shippedEngines().filter(
      ({ declaration }) => declaration.connection.connectionString.dialogOffersUri,
    );
    expect(offering.length).toBeGreaterThan(0);
    expect(offering.length).toBeLessThan(shippedEngines().length);
    expect<readonly string[]>(
      SHIPPED_DATABASE_TYPES.filter((type) => legacyRows(CONNECTION_FORM_URI_MODE)[type]),
    ).toEqual(offering.filter(({ layout }) => layout === "legacy").map(({ id }) => id));
  });
});

/**
 * The declared exceptions of Spec A section 7, where the record follows what the provider does with
 * `connectionString` instead of its `supportsConnectionString` flag: the legacy engines whose census states
 * `connectionStringFlagDisagrees`, each with the behaviour the record follows in its module's comment. The census holds
 * every other type to its flag; each type here is pinned by a behavioural test instead. None is left since SQL Server,
 * the last, moved into its provider package, so the list is read rather than bounded below.
 */
const CENSUS_EXCEPTIONS: readonly DatabaseType[] = legacyEngineIds().filter(
  (id) => censusOf(id).connectionStringFlagDisagrees,
);

describe("CONNECTION_STRING_ACCEPTED against each provider's own declaration (Spec A section 7)", () => {
  test("answers for every shipped type-id and for nothing else", () => {
    expect(Object.keys(CONNECTION_STRING_ACCEPTED).sort()).toEqual([...SHIPPED_DATABASE_TYPES].sort());
  });

  test("is frozen, so no reader can change an answer at run time", () => {
    expect(Object.isFrozen(CONNECTION_STRING_ACCEPTED)).toBe(true);
  });

  test.each(SHIPPED_DATABASE_TYPES.filter((type) => !CENSUS_EXCEPTIONS.includes(type)))(
    "%s: the record answers what its provider declares",
    async (type) => {
      const provider = await createDatabaseProvider(legacyRows(CENSUS_CONNECTION)[type]);
      expect(legacyRows(CONNECTION_STRING_ACCEPTED)[type]).toBe(
        provider.getCapabilities().supportsConnectionString === true,
      );
    },
  );

  test("the record and the flag disagree on exactly the census exceptions", async () => {
    // Measured, not restated: a third disagreement, or a flag corrected to match its provider, fails here.
    const providers = await Promise.all(
      SHIPPED_DATABASE_TYPES.map((type) => createDatabaseProvider(legacyRows(CENSUS_CONNECTION)[type])),
    );
    const disagreeing = SHIPPED_DATABASE_TYPES.filter(
      (type, index) =>
        legacyRows(CONNECTION_STRING_ACCEPTED)[type] !==
        (providers[index].getCapabilities().supportsConnectionString === true),
    );
    expect<readonly string[]>([...disagreeing].sort()).toEqual([...CENSUS_EXCEPTIONS].sort());
  });

  test.each([...SHIPPED_DATABASE_TYPES])("%s declares supportsConnectionString as a boolean", async (type) => {
    // The comparison above reads anything but `true` as not accepting, so only this can tell a provider that
    // declared the flag some other way from one that declared false.
    const provider = await createDatabaseProvider(legacyRows(CENSUS_CONNECTION)[type]);
    expect(typeof provider.getCapabilities().supportsConnectionString).toBe("boolean");
  });

  test("accepts a connection string exactly where the legacy declaration states it accepted, and refuses it on every other shipped engine", () => {
    // Vacuity over every shipped engine: some accept a connection string, and not every one.
    const accepting = shippedEngines().filter(({ declaration }) => declaration.connection.connectionString.accepted);
    expect(accepting.length).toBeGreaterThan(0);
    expect(accepting.length).toBeLessThan(shippedEngines().length);
    const legacyAccepting = accepting.filter(({ layout }) => layout === "legacy").map(({ id }) => id);
    expect<readonly string[]>(
      SHIPPED_DATABASE_TYPES.filter((type) => legacyRows(CONNECTION_STRING_ACCEPTED)[type]),
    ).toEqual(legacyAccepting);
    expect(SHIPPED_DATABASE_TYPES.filter((type) => !legacyRows(CONNECTION_STRING_ACCEPTED)[type])).toEqual(
      SHIPPED_DATABASE_TYPES.filter((type) => !legacyAccepting.includes(type)),
    );
  });

  test("every type whose form offers a URI mode also has a provider that reads the string", () => {
    const formOnly = SHIPPED_DATABASE_TYPES.filter(
      (type) => legacyRows(CONNECTION_FORM_URI_MODE)[type] && !legacyRows(CONNECTION_STRING_ACCEPTED)[type],
    );
    expect(formOnly).toEqual([]);
  });
});

/**
 * The two connection-string facts of every published engine's record (`EngineRecord.connection`), read from its
 * package's manifest: the form offers a URI mode only where the engine accepts the string the mode writes.
 */
describe("each published record's connection-string facts", () => {
  const records = [...publishedServerCatalog().engines.values()];

  test("every engine whose form offers a URI mode also accepts a connection string", () => {
    const offering = nonEmptySubjects(
      "the published engines whose form offers a URI mode",
      records.filter(({ connection }) => connection.dialogOffersUri),
    );
    expect(offering.filter(({ connection }) => !connection.connectionStringAccepted).map(({ id }) => id)).toEqual([]);
  });

  test("some published engines accept a connection string, and not every one", () => {
    const accepting = records.filter(({ connection }) => connection.connectionStringAccepted);
    expect(accepting.length).toBeGreaterThan(0);
    expect(accepting.length).toBeLessThan(records.length);
  });
});
