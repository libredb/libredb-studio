import { describe, expect, test } from "bun:test";
import { searchEngines } from "@/lib/catalog/engine-search";

const ACME = { value: "acmesql", label: "Acme SQL", products: ["BetaBase", "Gamma-DB"] };
const ZETA = { value: "mszeta", label: "Zeta Tide", products: [] };
const ENGINES = [ACME, ZETA];

describe("searchEngines", () => {
  test("a search with no letter or digit answers every engine in its order", () => {
    for (const query of ["", "   ", "--"]) {
      expect(searchEngines(ENGINES, query)).toEqual([{ engine: ACME }, { engine: ZETA }]);
    }
  });

  test("a name, a name without its space and an engine's id each find it and name no product", () => {
    expect(searchEngines(ENGINES, "acme sql")).toEqual([{ engine: ACME }]);
    expect(searchEngines(ENGINES, " AcmeSQL ")).toEqual([{ engine: ACME }]);
    expect(searchEngines(ENGINES, "mszeta")).toEqual([{ engine: ZETA }]);
  });

  test("a compatible product finds the engine that serves it and is named, the first of two that match", () => {
    expect(searchEngines(ENGINES, "gammadb")).toEqual([{ engine: ACME, product: "Gamma-DB" }]);
    expect(searchEngines(ENGINES, "b")).toEqual([{ engine: ACME, product: "BetaBase" }]);
  });

  test("a capital I typed with its dot finds the same engine", () => {
    expect(searchEngines(ENGINES, "T\u0130DE")).toEqual([{ engine: ZETA }]);
  });

  test("a text nothing holds answers none", () => {
    expect(searchEngines(ENGINES, "omega")).toEqual([]);
  });
});
