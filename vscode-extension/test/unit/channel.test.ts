import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { channelEnabledEngines, HELD_BACK } from "../../src/backend/channel";
import { backendForkOptions } from "../../src/host/fork-options";
import {
  committedPackageCatalog,
  PACKAGE_ENGINE,
  plantedPackageCatalog,
  publishedPackageCatalog,
} from "../fakes/package-catalog";

describe("the VS Code channel's enabled engines", () => {
  it("the backend enables every served external engine HELD_BACK does not hold, in the catalog's order", () => {
    // Over the published catalog, every engine of which is served by a provider package: the external ones are read
    // from each record's location, and HELD_BACK's engines are among them, so both halves of the rule are walked.
    const { engines } = publishedPackageCatalog();
    const external = [...engines.values()]
      .filter(({ client }) => client.location === "external")
      .map(({ id }): string => id);
    assert.ok(external.length > 0);
    for (const held of Object.keys(HELD_BACK)) assert.ok(external.includes(held), held);
    assert.deepEqual(
      channelEnabledEngines(engines),
      external.filter((type) => !Object.hasOwn(HELD_BACK, type)),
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
    assert.deepEqual(channelEnabledEngines(engines), [PACKAGE_ENGINE]);
  });

  it("the host passes the backend no engine list", () => {
    const before = process.env.LIBREDB_ENABLED_PROVIDERS;
    process.env.LIBREDB_ENABLED_PROVIDERS = randomUUID();
    try {
      const { env } = backendForkOptions("/ext", "/data");
      assert.ok(env);
      assert.equal(Object.hasOwn(env, "LIBREDB_ENABLED_PROVIDERS"), false);
    } finally {
      if (before === undefined) delete process.env.LIBREDB_ENABLED_PROVIDERS;
      else process.env.LIBREDB_ENABLED_PROVIDERS = before;
    }
  });
});
