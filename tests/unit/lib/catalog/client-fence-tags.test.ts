/**
 * The fence tags a client catalog composes (src/lib/catalog/client-fence-tags.ts): every served engine's id and each of
 * its declared `editor.fenceAliases`, each naming that engine, which the fence tag readers (src/lib/sql/fence-tags.ts)
 * read in the browser and in plan mode's draft alike.
 */
import { describe, expect, test } from "bun:test";
import type { ClientCatalog, ClientEngine } from "@/lib/catalog/client-catalog";
import { clientFenceTags, FenceTagConflictError } from "@/lib/catalog/client-fence-tags";
import { publishedClientCatalog } from "../../../helpers/planted-client-catalog";
import { PLANTED_FENCE_ALIAS, PLANTED_FENCE_ENGINE, plantedFenceCatalog } from "../../../helpers/planted-fence-alias";
import { valueImportClosure } from "../../../helpers/value-import-closure";

/** A served engine of a crafted catalog: the first published engine's facts under `id`, declaring `aliases`. */
function crafted(id: string, aliases: readonly string[]): ClientEngine {
  const [template] = publishedClientCatalog().engines;
  return {
    ...template,
    id,
    client: { ...template.client, editor: { ...template.client.editor, fenceAliases: aliases } },
  };
}

/** A crafted catalog serving `engines` and nothing unavailable. */
function catalogOf(...engines: ClientEngine[]): ClientCatalog {
  return { engines, unavailable: [] };
}

describe("a client catalog's fence tags", () => {
  test("the fence tag readers and the catalog's composer load no generated module, no type-id check and no server catalog", () => {
    for (const entry of ["src/lib/sql/fence-tags.ts", "src/lib/catalog/client-fence-tags.ts"]) {
      const { modules, packages, unresolved } = valueImportClosure(entry);
      expect({ entry, unresolved }).toEqual({ entry, unresolved: [] });
      expect({ entry, generated: modules.filter((module) => module.endsWith(".generated.ts")) }).toEqual({
        entry,
        generated: [],
      });
      for (const unloaded of [
        "src/lib/db/type-id.ts",
        "src/lib/db/compatibility.ts",
        "src/lib/db/server-catalog.ts",
        "src/lib/db/claim-grants.ts",
      ]) {
        expect({ entry, unloaded, loaded: modules.includes(unloaded) }).toEqual({ entry, unloaded, loaded: false });
      }
      expect({ entry, node: packages.filter((name) => name.startsWith("node:")) }).toEqual({ entry, node: [] });
    }
  });

  test("a client catalog's fence tags are each served engine's id and aliases, naming that engine, and none of an unavailable engine", () => {
    const planted = plantedFenceCatalog().client;
    const tags = clientFenceTags(planted);
    expect(tags.get(PLANTED_FENCE_ENGINE)).toBe(PLANTED_FENCE_ENGINE);
    expect(tags.get(PLANTED_FENCE_ALIAS)).toBe(PLANTED_FENCE_ENGINE);
    const others = planted.engines.filter(({ id }) => id !== PLANTED_FENCE_ENGINE);
    expect(tags.size).toBe(clientFenceTags(catalogOf(...others)).size + 2);

    const unavailable: ClientCatalog = {
      engines: publishedClientCatalog().engines,
      unavailable: [{ id: PLANTED_FENCE_ENGINE, codes: ["PROVIDER_LOAD_FAILED"] }],
    };
    expect(clientFenceTags(unavailable).has(PLANTED_FENCE_ENGINE)).toBe(false);
    expect(clientFenceTags(unavailable).size).toBe(clientFenceTags(publishedClientCatalog()).size);
  });

  test("the published catalog's fence tags are each published engine's id and its declared aliases", () => {
    const { engines } = publishedClientCatalog();
    const expected = new Map<string, string>([
      ...engines.map(({ id }): [string, string] => [id, id]),
      ...engines.flatMap(({ id, client }) => client.editor.fenceAliases.map((alias): [string, string] => [alias, id])),
    ]);
    const tags = clientFenceTags(publishedClientCatalog());

    // Vacuity: the distribution publishes engines, so the comparison below reads tags.
    expect(engines.length).toBeGreaterThan(0);
    expect(Object.fromEntries([...tags].sort(([a], [b]) => a.localeCompare(b)))).toEqual(
      Object.fromEntries([...expected].sort(([a], [b]) => a.localeCompare(b))),
    );
  });

  test("a catalog's fence tags are composed once per catalog", () => {
    const catalog = publishedClientCatalog();
    expect(clientFenceTags(catalog)).toBe(clientFenceTags(catalog));
    expect(clientFenceTags(publishedClientCatalog())).not.toBe(clientFenceTags(catalog));
  });

  test("a tag two engines name, or a generic tag an engine names, is refused by name as a host defect", () => {
    const cases: readonly [ClientCatalog, string][] = [
      [catalogOf(crafted("acmeone", ["acmetwo"]), crafted("acmetwo", [])), "acmetwo"],
      [catalogOf(crafted("acmeone", []), crafted("acmetwo", ["acmeone"])), "acmeone"],
      [catalogOf(crafted("acmeone", ["acmeql"]), crafted("acmetwo", ["acmeql"])), "acmeql"],
      [catalogOf(crafted("acmeone", []), crafted("acmeone", [])), "acmeone"],
      [catalogOf(crafted("acmeone", ["sql"])), "sql"],
      [catalogOf(crafted("cql", [])), "cql"],
    ];
    for (const [catalog, tag] of cases) {
      let thrown: unknown;
      try {
        clientFenceTags(catalog);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(FenceTagConflictError);
      expect((thrown as Error).name).toBe("FenceTagConflictError");
      expect((thrown as Error).message).toContain(JSON.stringify(tag));
    }
  }, 30_000); // Ten crafted engines, each from a catalog composed of every bundled package.
});
