import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { DatabaseConfigError } from "@/lib/db/errors";
import { createDatabaseProvider, type ExecutionProfile, executionContextFor } from "@/lib/db/factory";
import type { ProviderExecutionContext } from "@/lib/db/types";
import type { DatabaseConnection, DatabaseType } from "@/lib/types";
import { censusOf, type FileAccessPosture } from "../../helpers/engine-census";
import { legacyRegisterTable } from "../../helpers/legacy-register";
import { legacyEngineIds } from "../../helpers/shipped-engines";
import { legacyRows } from "../../helpers/legacy-rows";
import { publishedServerCatalog } from "../../helpers/planted-client-catalog";
import { nonEmptySubjects } from "../../helpers/served-subjects";

const readsFileAccessPosture = legacyRegisterTable("readsFileAccessPosture");
const deniedFileAccessRefusal = legacyRegisterTable("deniedFileAccessRefusal");

/**
 * The denied file access refusal of every shipped engine's legacy row in the grant register, Studio's review of
 * `policy.deniedFileAccessRefusal`, against what each engine that reads the file-access posture does when it opens
 * under the context an MCP open gives a caller whose file access is denied.
 *
 * The grant is static because MCP decides before any provider exists: `list_connections` and
 * `inspect_schema` ask it whether any open of a listed connection can succeed for its caller, and no
 * provider declares the fact. So the failure that matters is the review row, the provider factory and `connect()`
 * disagreeing: a refusing row's sentence must be what the factory refuses with before the provider is built, and
 * what the provider's own `connect()` raises for a handle built with that context, and a null row must open a real
 * file, under both MCP profiles. How to build each refusing engine's provider without the factory and a real file of
 * each posture engine are each engine's census (`fileAccessPosture`, tests/helpers/engine-census/), so a new posture
 * engine fails until its census answers for it.
 */

const MCP_PROFILES: readonly ExecutionProfile[] = ["agent-read-only", "agent-operations"];
const POSTURE_ENGINES = SHIPPED_DATABASE_TYPES.filter((type) => readsFileAccessPosture[type]);

/** Each legacy engine whose census states a file-access posture, with that posture. */
const POSTURE_CENSUS: ReadonlyMap<string, FileAccessPosture> = new Map(
  legacyEngineIds().flatMap((id) => {
    const posture = censusOf(id).fileAccessPosture;
    return posture === null ? [] : [[id, posture] as const];
  }),
);

/** The census posture of `type`, which every posture engine states. */
function postureOf(type: DatabaseType): FileAccessPosture {
  const posture = POSTURE_CENSUS.get(type);
  if (posture === undefined) throw new Error(`${type} reads the file-access posture, and its census states none`);
  return posture;
}

const dir = mkdtempSync(join(tmpdir(), "libredb-refuses-denied-"));
const realFile = (type: DatabaseType) => join(dir, `real.${type}`);
const connectionOf = (type: DatabaseType, database: string): DatabaseConnection => ({
  id: `census-${type}`,
  name: "census",
  type,
  database,
  createdAt: new Date(0),
});

let savedEnabled: string | undefined;

// A first DuckDB native open on a Windows runner takes most of a minute, so the files are written once.
beforeAll(async () => {
  // The factory refuses an engine LIBREDB_ENABLED_PROVIDERS leaves out, so a developer's setting is set aside.
  savedEnabled = process.env.LIBREDB_ENABLED_PROVIDERS;
  delete process.env.LIBREDB_ENABLED_PROVIDERS;
  await Promise.all(POSTURE_ENGINES.map((type) => postureOf(type).writeFile(realFile(type))));
}, 180_000);

afterAll(() => {
  if (savedEnabled === undefined) delete process.env.LIBREDB_ENABLED_PROVIDERS;
  else process.env.LIBREDB_ENABLED_PROVIDERS = savedEnabled;
  rmSync(dir, { recursive: true, force: true });
});

/** What the provider factory settles to: the refusal it threw, or null when it built a provider. */
async function buildRefusalOf(
  type: DatabaseType,
  database: string,
  context: ProviderExecutionContext,
): Promise<unknown> {
  return createDatabaseProvider(connectionOf(type, database), {}, context).then(
    () => null,
    (error: unknown) => error,
  );
}

/** What the provider's own `connect()` raises when it is built without the factory. */
async function connectRefusalOf(
  type: DatabaseType,
  database: string,
  context: ProviderExecutionContext,
): Promise<unknown> {
  const refusal = postureOf(type).refusal;
  if (refusal === null) throw new Error(`${type}'s census states no refusal, so it is never built without the factory`);
  const provider = await refusal.buildWithoutFactory(connectionOf(type, database), context);
  const raised = await provider.connect().then(
    () => null,
    (error: unknown) => error,
  );
  expect(provider.isConnected()).toBe(false);
  return raised;
}

describe("each published record's denied file access refusal", () => {
  test("holds a sentence only for an engine that reads the file-access posture", () => {
    const records = [...publishedServerCatalog().engines.values()];
    const refusing = nonEmptySubjects(
      "the published engines granted a denied file access refusal",
      records.filter(({ grants }) => grants.deniedFileAccessRefusal !== null),
    );
    expect(refusing.filter(({ grants }) => !grants.readsFileAccessPosture).map(({ id }) => id)).toEqual([]);
  });
});

describe("the legacy rows' denied file access refusal", () => {
  test("each refusing engine's row holds the sentence its census states, and a posture engine whose census states no refusal confines the handle", () => {
    for (const id of legacyEngineIds()) {
      const sentence = censusOf(id).fileAccessPosture?.refusal?.sentence ?? null;
      expect({ id, refusal: legacyRows(deniedFileAccessRefusal)[id] }).toEqual({ id, refusal: sentence });
    }
  });

  test("the census knows how to build each refusing engine without the factory and a real file of each posture engine", () => {
    expect([...POSTURE_CENSUS].flatMap(([id, posture]) => (posture.refusal === null ? [] : [id])).sort()).toEqual(
      SHIPPED_DATABASE_TYPES.filter((type) => legacyRows(deniedFileAccessRefusal)[type] !== null).sort(),
    );
    expect([...POSTURE_CENSUS.keys()].sort()).toEqual([...POSTURE_ENGINES].sort());
  });

  test.each(POSTURE_ENGINES.flatMap((type) => MCP_PROFILES.map((profile) => [type, profile] as const)))(
    "%s under %s with file access denied: the factory and connect() answer what the row says",
    async (type, profile) => {
      const context = executionContextFor(profile, { allowExternalFileAccess: false });
      expect(context).toMatchObject({ readOnly: true, allowExternalFileAccess: false });
      const sentence = legacyRows(deniedFileAccessRefusal)[type];
      if (sentence !== null) {
        // Refused by the factory before the provider is built, and by the provider's own connect() before it opens
        // anything: a path that does not exist gets the same refusal and is still absent after it, and a real file is
        // refused alike, so the refusal is the posture's and not the file's.
        const missing = join(dir, `missing-${type}-${profile}`);
        const refusals = await Promise.all([
          buildRefusalOf(type, missing, context),
          buildRefusalOf(type, realFile(type), context),
          connectRefusalOf(type, missing, context),
          connectRefusalOf(type, realFile(type), context),
        ]);
        for (const refusal of refusals) {
          expect(refusal).toBeInstanceOf(DatabaseConfigError);
          const { message, provider } = refusal as DatabaseConfigError;
          expect([message, provider]).toEqual([sentence, type]);
        }
        expect(existsSync(missing)).toBe(false);
      } else {
        const provider = await createDatabaseProvider(connectionOf(type, realFile(type)), {}, context);
        await provider.connect();
        try {
          expect(provider.isConnected()).toBe(true);
        } finally {
          await provider.disconnect();
        }
      }
    },
    180_000,
  );
});
