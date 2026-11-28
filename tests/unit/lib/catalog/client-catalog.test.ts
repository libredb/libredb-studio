/**
 * The browser's engine catalog store (src/lib/catalog/client-catalog.ts) and its hook (src/hooks/use-client-catalog.ts):
 * one client type gate on the engines GET /api/engines serves, the shape check of the route's body, and the hook that
 * refuses by name outside a provider.
 *
 * Every catalog here is the browser's copy, the composed catalog's canonical text parsed back; the planted packages are
 * built in memory, their names and versions generated at run time, their ids neutral.
 */
import "../../../setup-dom";

import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import {
  type ClientCatalog,
  ClientCatalogShapeError,
  engineOf,
  engineRefusal,
  readClientCatalog,
} from "@/lib/catalog/client-catalog";
import { ProviderUnavailableError } from "@/lib/db/errors";
import { forgetServerCatalog, installServerCatalog, servedEngineRecord } from "@/lib/db/server-catalog";
import { typeIdRefusal } from "@/lib/db/type-id";
import { EngineCatalogOutsideProviderError, EngineCatalogValue, useEngineCatalog } from "@/hooks/use-client-catalog";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { valueImportClosure } from "../../../helpers/value-import-closure";
import { bundledClientCatalog } from "../../../helpers/engine-catalog";
import { PLANTED_REFUSAL_CODE, plantedClientCatalog } from "../../../helpers/planted-client-catalog";

afterEach(() => {
  forgetServerCatalog();
});

/** Every value that names no served engine, of every refusal reason. */
function refusedValues(): unknown[] {
  return [
    undefined,
    null,
    "",
    5,
    true,
    [],
    {},
    "constructor",
    "__proto__",
    "toString",
    "acmestoreone ",
    "AcmeStoreOne",
    `acme-${randomUUID()}`,
  ];
}

describe("client catalog store", () => {
  test("a served id is accepted, an unknown id is refused with the FND-1 sentence, an unavailable id with a sentence naming no package", () => {
    const planted = plantedClientCatalog(["acmestoreone", "acmestoretwo"], ["acmestoregone"]);
    const catalog = planted.client;
    expect(catalog.engines.map(({ id }) => id)).toEqual([...SHIPPED_DATABASE_TYPES, "acmestoreone", "acmestoretwo"]);

    for (const engine of catalog.engines) {
      expect([engine.id, engineRefusal(catalog, engine.id)]).toEqual([engine.id, null]);
      expect(engineOf(catalog, engine.id)).toBe(engine);
    }

    const bundled = bundledClientCatalog();
    for (const value of refusedValues()) {
      expect(engineOf(catalog, value)).toBeNull();
      expect(engineRefusal(catalog, value)).toStrictEqual(typeIdRefusal(value));
      expect(engineRefusal(bundled, value)).toStrictEqual(typeIdRefusal(value));
    }
    // A planted id the bundled catalog does not serve is unknown there, with today's sentence.
    expect(engineRefusal(bundled, "acmestoreone")).toStrictEqual(typeIdRefusal("acmestoreone"));

    // The unavailable id: its codes and the server's own sentence, which names no package.
    installServerCatalog(planted.server);
    let served: unknown;
    try {
      servedEngineRecord("acmestoregone");
    } catch (error) {
      served = error;
    }
    expect(served).toBeInstanceOf(ProviderUnavailableError);
    const refusal = engineRefusal(catalog, "acmestoregone");
    expect(refusal).toStrictEqual({
      reason: "unavailable",
      typeId: "acmestoregone",
      codes: [PLANTED_REFUSAL_CODE],
      sentence: (served as ProviderUnavailableError).message,
    });
    expect(engineOf(catalog, "acmestoregone")).toBeNull();
    const [refused] = planted.refused;
    if (refused === undefined) throw new Error("the planted catalog refused no package");
    expect(refusal?.sentence).not.toContain(refused.name);
    expect(refusal?.sentence).not.toContain(refused.version);
  });

  test("an id the catalog names twice, or both served and unavailable, is refused by name as a host defect", () => {
    const engines = bundledClientCatalog().engines;
    const first = SHIPPED_DATABASE_TYPES[0] as string;
    const defects: ClientCatalog[] = [
      { engines, unavailable: [{ id: first, codes: [PLANTED_REFUSAL_CODE] }] },
      { engines: [...engines, ...engines.slice(0, 1)], unavailable: [] },
      {
        engines,
        unavailable: [
          { id: "acmestoregone", codes: [PLANTED_REFUSAL_CODE] },
          { id: "acmestoregone", codes: [PLANTED_REFUSAL_CODE] },
        ],
      },
    ];
    for (const catalog of defects) {
      expect(() => engineRefusal(catalog, "anything")).toThrow("more than once, served or unavailable: a host defect");
    }
    expect(() => engineOf(defects[0] as ClientCatalog, first)).toThrow(`names "${first}" more than once`);
  });

  test("readClientCatalog refuses each malformed body by name and reads a served body as it is", () => {
    const body = plantedClientCatalog(["acmestoreone"], ["acmestoregone"]).client;
    expect(readClientCatalog(body)).toBe(body);
    const engine = body.engines[0];
    const malformed: [unknown, string][] = [
      [null, "is not an object"],
      ["text", "is not an object"],
      [[], "is not an object"],
      [{ unavailable: [] }, "has no engines array"],
      [{ engines: {}, unavailable: [] }, "has no engines array"],
      [{ engines: [] }, "has no unavailable array"],
      [{ engines: [null], unavailable: [] }, "engine 0 is not an object"],
      [{ engines: [{ ...engine, id: 5 }], unavailable: [] }, "engine 0 has no string id"],
      [{ engines: [{ ...engine, client: null }], unavailable: [] }, "engine 0 has no client object"],
      [{ engines: [{ ...engine, grants: [] }], unavailable: [] }, "engine 0 has no grants object"],
      [{ engines: [engine, engine], unavailable: [] }, `names "${engine?.id}" twice`],
      [{ engines: [], unavailable: [7] }, "unavailable engine 0 is not an object"],
      [{ engines: [], unavailable: [{ id: null, codes: [] }] }, "unavailable engine 0 has no string id"],
      [
        { engines: [], unavailable: [{ id: "acmeone", codes: "x" }] },
        "unavailable engine 0 has no array of string codes",
      ],
      [
        { engines: [], unavailable: [{ id: "acmeone", codes: [1] }] },
        "unavailable engine 0 has no array of string codes",
      ],
      [{ engines: [engine], unavailable: [{ id: engine?.id, codes: [] }] }, `names "${engine?.id}" twice`],
    ];
    for (const [value, reason] of malformed) {
      let thrown: unknown;
      try {
        readClientCatalog(value);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(ClientCatalogShapeError);
      expect((thrown as Error).name).toBe("ClientCatalogShapeError");
      expect((thrown as Error).message).toContain("GET /api/engines");
      expect((thrown as Error).message).toContain(reason);
    }
  });

  test("the hook refuses by name outside a provider", () => {
    expect(() => renderHook(() => useEngineCatalog())).toThrow(EngineCatalogOutsideProviderError);
    expect(() => renderHook(() => useEngineCatalog())).toThrow(/useEngineCatalog/);
    const catalog = bundledClientCatalog();
    // React's createElement types require `children` among the props; the children go in the third argument.
    const props = { catalog } as Parameters<typeof EngineCatalogValue>[0];
    const wrapper = ({ children }: { children: ReactNode }) => createElement(EngineCatalogValue, props, children);
    const { result } = renderHook(() => useEngineCatalog(), { wrapper });
    expect(result.current).toBe(catalog);
  });

  test("the store and the hook load no generated module, no grant reader, no server catalog and no Node builtin", () => {
    for (const entry of [
      "src/lib/catalog/client-catalog.ts",
      "src/lib/db/type-id-sentences.ts",
      "src/lib/catalog/client-catalog-of.ts",
      "src/hooks/use-client-catalog.ts",
    ]) {
      const closure = valueImportClosure(entry);
      expect([entry, closure.unresolved]).toEqual([entry, []]);
      expect([entry, closure.modules.filter((path) => path.endsWith(".generated.ts"))]).toEqual([entry, []]);
      for (const forbidden of [
        "src/lib/db/claim-grants.ts",
        "src/lib/db/server-catalog.ts",
        "src/lib/db/type-id.ts",
        "src/lib/db/compatibility.ts",
      ]) {
        expect([entry, closure.modules.includes(forbidden)]).toEqual([entry, false]);
      }
      expect([entry, closure.packages.filter((name) => name.startsWith("node:"))]).toEqual([entry, []]);
    }
  });
});
