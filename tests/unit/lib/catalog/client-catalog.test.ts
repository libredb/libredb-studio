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
  connectionEngineRefusal,
  engineOf,
  engineRefusal,
  engineRefusalError,
  readClientCatalog,
  servedEngine,
} from "@/lib/catalog/client-catalog";
import { EngineNotInUseError, ProviderUnavailableError, UnknownProviderError } from "@/lib/db/errors";
import { forgetServerCatalog, installServerCatalog, servedEngineRecord } from "@/lib/db/server-catalog";
import { typeIdRefusal } from "@/lib/db/type-id";
import {
  notInUseTypeSentence,
  UNTYPED_CAPABILITIES_SENTENCE,
  unavailableTypeSentence,
  unknownTypeSentence,
} from "@/lib/db/type-id-sentences";
import { EngineCatalogOutsideProviderError, EngineCatalogValue, useEngineCatalog } from "@/hooks/use-client-catalog";
import { OUTSIDE_THE_UNION, refusalOf, refusalThrownBy } from "../../../helpers/outside-the-union";
import { valueImportClosure } from "../../../helpers/value-import-closure";
import { bundledClientCatalog } from "../../../helpers/engine-catalog";
import {
  PLANTED_REFUSAL_CODE,
  plantedClientCatalog,
  publishedClientCatalog,
  publishedPlantedClientCatalog,
} from "../../../helpers/planted-client-catalog";

afterEach(() => {
  forgetServerCatalog();
});

/** The FND-1 refusal of `value` as the browser's gate answers it: with the word a list shows for the connection. */
const unavailableFor = (value: unknown) => ({ ...typeIdRefusal(value), word: "Unavailable" as const });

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
    expect(catalog.engines.map(({ id }) => id)).toEqual(["acmestoreone", "acmestoretwo"]);

    for (const engine of catalog.engines) {
      expect([engine.id, engineRefusal(catalog, engine.id)]).toEqual([engine.id, null]);
      expect(engineOf(catalog, engine.id)).toBe(engine);
    }

    const bundled = bundledClientCatalog();
    for (const value of refusedValues()) {
      expect(engineOf(catalog, value)).toBeNull();
      expect(engineRefusal(catalog, value)).toStrictEqual(unavailableFor(value));
      expect(engineRefusal(bundled, value)).toStrictEqual(unavailableFor(value));
    }
    // A planted id the bundled catalog does not serve is unknown there, with today's sentence.
    expect(engineRefusal(bundled, "acmestoreone")).toStrictEqual(unavailableFor("acmestoreone"));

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
      word: "Unavailable",
    });
    expect(engineOf(catalog, "acmestoregone")).toBeNull();
    const [refused] = planted.refused;
    if (refused === undefined) throw new Error("the planted catalog refused no package");
    expect(refusal?.sentence).not.toContain(refused.name);
    expect(refusal?.sentence).not.toContain(refused.version);
  });

  test("servedEngine answers a served engine and refuses every other value with engineRefusal's sentence as the error that names it", () => {
    const planted = plantedClientCatalog(["acmestoreone"], ["acmestoregone"]);
    const catalog = planted.client;
    for (const engine of catalog.engines) expect(servedEngine(catalog, engine.id)).toBe(engine);

    const thrownBy = (value: unknown): unknown => {
      try {
        servedEngine(catalog, value);
      } catch (error) {
        return error;
      }
      throw new Error(`servedEngine answered ${String(value)}`);
    };
    for (const value of refusedValues()) {
      const refusal = engineRefusal(catalog, value);
      const thrown = thrownBy(value);
      expect(thrown).toBeInstanceOf(UnknownProviderError);
      expect((thrown as UnknownProviderError).message).toBe(refusal?.sentence as string);
      expect((thrown as UnknownProviderError).reason).toBe(refusal?.reason as UnknownProviderError["reason"]);
      expect((thrown as UnknownProviderError).typeId).toBe(refusal?.reason === "unknown" ? refusal.typeId : undefined);
    }

    const unavailable = thrownBy("acmestoregone");
    expect(unavailable).toBeInstanceOf(ProviderUnavailableError);
    expect((unavailable as ProviderUnavailableError).message).toBe(
      engineRefusal(catalog, "acmestoregone")?.sentence as string,
    );
    expect((unavailable as ProviderUnavailableError).typeId).toBe("acmestoregone");
    expect((unavailable as ProviderUnavailableError).codes).toEqual([PLANTED_REFUSAL_CODE]);
  });

  test("connectionEngineRefusal refuses capabilities without a type and reads every type through the catalog", () => {
    const planted = plantedClientCatalog(["acmestoreone"], ["acmestoregone"]);
    const catalog = planted.client;
    const capabilities = { queryLanguage: "sql" };

    expect(connectionEngineRefusal(catalog, undefined, undefined)).toBeNull();
    expect(connectionEngineRefusal(catalog, undefined, capabilities)).toStrictEqual({
      reason: "absent",
      sentence: UNTYPED_CAPABILITIES_SENTENCE,
      word: "Unavailable",
    });
    for (const engine of catalog.engines) {
      expect([engine.id, connectionEngineRefusal(catalog, engine.id, undefined)]).toEqual([engine.id, null]);
      expect([engine.id, connectionEngineRefusal(catalog, engine.id, capabilities)]).toEqual([engine.id, null]);
    }
    for (const value of refusedValues().filter((value) => value !== undefined)) {
      expect(connectionEngineRefusal(catalog, value, capabilities)).toStrictEqual(engineRefusal(catalog, value));
      expect(connectionEngineRefusal(catalog, value, undefined)).toStrictEqual(engineRefusal(catalog, value));
    }
    expect(connectionEngineRefusal(catalog, "acmestoregone", capabilities)?.reason).toBe("unavailable");

    // Over the bundled catalog it answers what the closed union's gate answers, for every value, with capabilities or
    // without: no type is no connection, or the untyped refusal beside capabilities, and any other value is
    // `typeIdRefusal`'s answer.
    const bundled = bundledClientCatalog();
    for (const value of refusedValues()) {
      for (const handed of [undefined, capabilities]) {
        const closed =
          value !== undefined
            ? unavailableFor(value)
            : handed === undefined
              ? null
              : { reason: "absent" as const, sentence: UNTYPED_CAPABILITIES_SENTENCE, word: "Unavailable" as const };
        expect(connectionEngineRefusal(bundled, value, handed)).toStrictEqual(closed);
      }
    }
  });

  test("servedEngine refuses each value outside the union with the FND-1 refusal servedEngineRecord raises for it, and names no refused package version", () => {
    const planted = publishedPlantedClientCatalog(["acmestoreone"], ["acmestoregone"]);
    const catalog = planted.client;
    installServerCatalog(planted.server);

    // A served published engine and a served planted one answer their entry, by identity.
    for (const id of [publishedClientCatalog().engines[0].id, "acmestoreone"]) {
      expect(servedEngine(catalog, id)).toBe(engineOf(catalog, id) as NonNullable<ReturnType<typeof engineOf>>);
    }

    // Every value outside the union is refused with the FND-1 error the server raises for it.
    for (const [label, value] of OUTSIDE_THE_UNION) {
      expect([label, refusalThrownBy(() => servedEngine(catalog, value))]).toEqual([label, refusalOf(value)]);
      expect([label, refusalThrownBy(() => servedEngineRecord(value))]).toEqual([label, refusalOf(value)]);
    }
    expect(() => servedEngine(catalog, undefined)).toThrow(UnknownProviderError);

    // An id only refused packages name: the server's error, its sentence and codes, naming no package.
    const thrown = (call: () => unknown): unknown => {
      try {
        call();
      } catch (error) {
        return error;
      }
      throw new Error("the call threw nothing");
    };
    const browser = thrown(() => servedEngine(catalog, "acmestoregone"));
    const server = thrown(() => servedEngineRecord("acmestoregone"));
    expect(browser).toBeInstanceOf(ProviderUnavailableError);
    expect(server).toBeInstanceOf(ProviderUnavailableError);
    const unavailable = browser as ProviderUnavailableError;
    expect([unavailable.message, unavailable.typeId, unavailable.codes, unavailable.code]).toEqual([
      (server as ProviderUnavailableError).message,
      "acmestoregone",
      [PLANTED_REFUSAL_CODE],
      (server as ProviderUnavailableError).code,
    ]);
    const [refused] = planted.refused;
    if (refused === undefined) throw new Error("the planted catalog refused no package");
    expect(unavailable.message).not.toContain(refused.name);
    expect(unavailable.message).not.toContain(refused.version);
  });

  test("an id the catalog names twice, or both served and unavailable, is refused by name as a host defect", () => {
    const engines = publishedClientCatalog().engines;
    const first = engines[0].id;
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
      { engines, unavailable: [], notInUse: [{ id: first, name: "Acme", products: [], pastePrefixes: [] }] },
      {
        engines,
        unavailable: [],
        notInUse: [
          { id: "acmeidle", name: "Acme", products: [], pastePrefixes: [] },
          { id: "acmeidle", name: "Acme", products: [], pastePrefixes: [] },
        ],
      },
    ];
    for (const catalog of defects) {
      expect(() => engineRefusal(catalog, "anything")).toThrow(
        "more than once, served, unavailable or not in use: a host defect",
      );
    }
    expect(() => engineOf(defects[0] as ClientCatalog, first)).toThrow(`names "${first}" more than once`);
  });

  test("an engine that is not in use is refused with its own reason, sentence and word, as the error the server raises", () => {
    const name = "Acme Idle";
    const catalog: ClientCatalog = {
      ...plantedClientCatalog(["acmestoreone"], ["acmestoregone"]).client,
      notInUse: [{ id: "acmeidle", name, products: [], pastePrefixes: [] }],
    };
    expect(engineOf(catalog, "acmeidle")).toBeNull();
    const refusal = engineRefusal(catalog, "acmeidle");
    if (refusal === null) throw new Error("an engine not in use was served");
    expect(refusal).toStrictEqual({
      reason: "not-in-use",
      typeId: "acmeidle",
      name,
      sentence: notInUseTypeSentence(name),
      word: "Not in use",
    });
    const error = engineRefusalError(refusal);
    expect(error).toBeInstanceOf(EngineNotInUseError);
    expect([error.message, error.typeId]).toEqual([notInUseTypeSentence(name), "acmeidle"]);
    expect(() => servedEngine(catalog, "acmeidle")).toThrow(EngineNotInUseError);
  });

  test("readClientCatalog refuses each malformed body by name and reads a served body as it is", () => {
    const body = plantedClientCatalog(["acmestoreone"], ["acmestoregone"]).client;
    expect(readClientCatalog(body)).toBe(body);
    const engine = body.engines[0];
    const idle = { id: "acmeidle", name: "Acme Idle", products: ["Acme Fork"], pastePrefixes: ["acme://"] };
    const withIdle = { ...body, notInUse: [idle] };
    expect(readClientCatalog(withIdle)).toBe(withIdle as ClientCatalog);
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
      [{ engines: [], unavailable: [], notInUse: {} }, "has a notInUse that is not an array"],
      [{ engines: [], unavailable: [], notInUse: null }, "has a notInUse that is not an array"],
      [{ engines: [], unavailable: [], notInUse: ["acmeone"] }, "engine 0 not in use is not an object"],
      [{ engines: [], unavailable: [], notInUse: [{ ...idle, id: 1 }] }, "engine 0 not in use has no string id"],
      [{ engines: [], unavailable: [], notInUse: [{ ...idle, name: null }] }, "engine 0 not in use has no string name"],
      [
        { engines: [], unavailable: [], notInUse: [{ ...idle, products: [1] }] },
        "engine 0 not in use has no array of string products",
      ],
      [
        { engines: [], unavailable: [], notInUse: [{ ...idle, pastePrefixes: "acme://" }] },
        "engine 0 not in use has no array of string pastePrefixes",
      ],
      [{ engines: [engine], unavailable: [], notInUse: [{ ...idle, id: engine?.id }] }, `names "${engine?.id}" twice`],
      [{ engines: [], unavailable: [{ id: idle.id, codes: [] }], notInUse: [idle] }, `names "${idle.id}" twice`],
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

  test("servedEngine refuses each value the catalog does not serve with the error the server raises for it, an unavailable one naming no package", () => {
    const planted = plantedClientCatalog(["acmestoreone"], ["acmestoregone"]);
    const catalog = planted.client;
    for (const engine of catalog.engines) expect(servedEngine(catalog, engine.id)).toBe(engine);

    installServerCatalog(planted.server);
    for (const value of [...refusedValues(), "acmestoregone"]) {
      let browser: unknown;
      let server: unknown;
      try {
        servedEngine(catalog, value);
      } catch (error) {
        browser = error;
      }
      try {
        servedEngineRecord(value);
      } catch (error) {
        server = error;
      }
      expect(server).toBeInstanceOf(Error);
      expect([value, (browser as Error)?.constructor]).toEqual([value, (server as Error).constructor]);
      expect([value, browser]).toStrictEqual([value, server]);
    }

    const refused = (() => {
      try {
        servedEngine(catalog, "acmestoregone");
      } catch (error) {
        return error;
      }
      throw new Error("servedEngine answered an unavailable id");
    })();
    expect(refused).toBeInstanceOf(ProviderUnavailableError);
    const unavailable = refused as ProviderUnavailableError;
    expect([unavailable.typeId, unavailable.codes, unavailable.message]).toEqual([
      "acmestoregone",
      [PLANTED_REFUSAL_CODE],
      unavailableTypeSentence("acmestoregone", [PLANTED_REFUSAL_CODE]),
    ]);
    const [package_] = planted.refused;
    if (package_ === undefined) throw new Error("the planted catalog refused no package");
    expect(unavailable.message).not.toContain(package_.name);

    const unknown = `acme-${randomUUID()}`;
    expect(() => servedEngine(catalog, unknown)).toThrow(UnknownProviderError);
    expect(() => servedEngine(catalog, unknown)).toThrow(unknownTypeSentence(unknown));
  });

  test("the hook refuses by name outside a provider", () => {
    expect(() => renderHook(() => useEngineCatalog())).toThrow(EngineCatalogOutsideProviderError);
    // The sentence names every renderer of a catalog: Studio's pages, and the published StudioWorkspace and the wrapper
    // of each published component that reads the catalog, which render the library's.
    expect(() => renderHook(() => useEngineCatalog())).toThrow(
      "useEngineCatalog was called outside an engine catalog provider: Studio's authenticated pages render EngineCatalogProvider and the published StudioWorkspace and each published component that reads the catalog render the library's catalog, so this is a defect of the calling component's place.",
    );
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
