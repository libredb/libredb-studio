import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EXTERNAL_DATABASE_TYPES } from "@/lib/db/compatibility";
import { LEGACY_ENGINES } from "@/lib/provider-host/legacy-adapter/records";
import { channelEnabledEngines, HELD_BACK } from "../../src/backend/channel";
import { backendForkOptions } from "../../src/host/fork-options";
import { committedPackageCatalog, PACKAGE_ENGINE, plantedPackageCatalog } from "../fakes/package-catalog";

describe("the VS Code channel's enabled engines", () => {
  it("the backend enables every served external engine HELD_BACK does not hold, in the catalog's order", () => {
    assert.deepEqual(
      channelEnabledEngines(LEGACY_ENGINES),
      EXTERNAL_DATABASE_TYPES.filter((type) => !Object.hasOwn(HELD_BACK, type)),
    );
  });

  it("holds back the engines whose driver the VSIX does not ship", () => {
    assert.deepEqual(Object.keys(HELD_BACK).sort(), ["db2", "duckdb"]);
    for (const reason of Object.values(HELD_BACK)) assert.ok(reason.length > 0);
  });

  it("names only served external engines, enabled or held back", () => {
    // Db2 and DuckDB are held back as bundled provider packages' engines, so the served set is the legacy records and
    // their packages.
    const { engines } = committedPackageCatalog("provider-db2", "provider-duckdb");
    assert.deepEqual(
      [...channelEnabledEngines(engines), ...Object.keys(HELD_BACK)].filter(
        (id) => engines.get(id)?.client.location !== "external",
      ),
      [],
    );
  });

  it("a served package engine is enabled", () => {
    const { engines } = plantedPackageCatalog();
    assert.deepEqual(channelEnabledEngines(engines), [...channelEnabledEngines(LEGACY_ENGINES), PACKAGE_ENGINE]);
  });

  it("the host passes the backend no engine list", () => {
    const before = process.env.LIBREDB_ENABLED_PROVIDERS;
    process.env.LIBREDB_ENABLED_PROVIDERS = randomUUID();
    try {
      const { env } = backendForkOptions("/ext");
      assert.ok(env);
      assert.equal(Object.hasOwn(env, "LIBREDB_ENABLED_PROVIDERS"), false);
    } finally {
      if (before === undefined) delete process.env.LIBREDB_ENABLED_PROVIDERS;
      else process.env.LIBREDB_ENABLED_PROVIDERS = before;
    }
  });
});
