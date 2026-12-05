import assert from "node:assert/strict";
import { engineCatalog } from "../../src/backend/engine-catalog";
import { BackendCatalog, listsEngine } from "../../src/host/backend-catalog";
import type { EngineCatalog } from "../../src/protocol";
import { committedPackageCatalog } from "../fakes/package-catalog";

/**
 * Two external engines enabled: PostgreSQL's legacy record and DuckDB's, served from its provider package since its move
 * out of the legacy records.
 */
const CATALOG: EngineCatalog = engineCatalog(committedPackageCatalog("provider-duckdb").engines, [
  "postgres",
  "duckdb",
]);

describe("BackendCatalog", () => {
  it("loads once, and loads again after a failed load", async () => {
    let loads = 0;
    const failing = new BackendCatalog({ generation: 1 }, async () => {
      loads += 1;
      if (loads === 1) throw new Error("down");
      return { generation: 1, catalog: CATALOG };
    });
    await assert.rejects(failing.read(), { message: "down" });
    assert.equal(await failing.read(), CATALOG);
    assert.equal(await failing.read(), CATALOG);
    assert.equal(loads, 2);
  });

  it("a new backend's catalog replaces the cached one", async () => {
    const link = { generation: 1 };
    const catalogs = new Map<number, EngineCatalog>([
      [1, { engines: [], pasteFormats: "first" }],
      [2, { engines: [], pasteFormats: "second" }],
    ]);
    const loaded: number[] = [];
    const cache = new BackendCatalog(link, async () => {
      loaded.push(link.generation);
      return { generation: link.generation, catalog: catalogs.get(link.generation) as EngineCatalog };
    });
    assert.equal(await cache.read(), catalogs.get(1));
    assert.equal(await cache.read(), catalogs.get(1));
    assert.deepEqual(loaded, [1]);
    link.generation = 2;
    assert.equal(await cache.read(), catalogs.get(2));
    assert.equal(await cache.read(), catalogs.get(2));
    assert.deepEqual(loaded, [1, 2]);
  });

  it("current answers only the current backend's list, and starts nothing", async () => {
    const link = { generation: 1 };
    let loads = 0;
    const cache = new BackendCatalog(link, async () => {
      loads += 1;
      return { generation: link.generation, catalog: CATALOG };
    });
    assert.equal(cache.current(), undefined);
    assert.equal(loads, 0);
    await cache.read();
    assert.equal(cache.current(), CATALOG);
    link.generation = 2;
    assert.equal(cache.current(), undefined);
    assert.equal(loads, 1);
  });

  it("fires onDidChange when it keeps an answer, and not for a cached answer or a failed load", async () => {
    const link = { generation: 1 };
    let fail = true;
    const cache = new BackendCatalog(link, async () => {
      if (fail) throw new Error("down");
      return { generation: link.generation, catalog: CATALOG };
    });
    let fired = 0;
    cache.onDidChange(() => {
      fired += 1;
    });
    await assert.rejects(cache.read(), { message: "down" });
    assert.equal(fired, 0);
    fail = false;
    await cache.read();
    assert.equal(fired, 1);
    await cache.read();
    assert.equal(fired, 1);
    link.generation = 2;
    await cache.read();
    assert.equal(fired, 2);
    cache.dispose();
    link.generation = 3;
    await cache.read();
    assert.equal(fired, 2);
  });
});

describe("listsEngine", () => {
  it("lists an engine by its exact id only", () => {
    assert.equal(listsEngine(CATALOG, "postgres"), true);
    assert.equal(listsEngine(CATALOG, "duckdb"), true);
    for (const type of ["Postgres", " postgres", "postgresql", "constructor", "__proto__", "toString", ""]) {
      assert.equal(listsEngine(CATALOG, type), false, JSON.stringify(type));
    }
  });
});
