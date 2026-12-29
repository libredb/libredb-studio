/**
 * The Cytoscape host (graph view spec, Architecture)
 *
 * `cytoscape-host.ts` is the one module that loads `cytoscape` and `cytoscape-fcose`,
 * and it loads them with a dynamic `import()` only when the view asks, so nothing
 * touches `window` at module load or on the server. These tests drive the real
 * libraries headlessly through the loader the view takes as its injectable factory,
 * and a syntactic guard keeps every other source file from importing either package.
 */
import { describe, expect, spyOn, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import * as ts from "typescript/ast";
import {
  type CytoscapeFactory,
  FIT_PADDING,
  MAX_FIT_ZOOM,
  MAX_ZOOM,
  MIN_ZOOM,
  fcoseLayout,
  fitGraph,
  loadCytoscape,
} from "@/components/results-graph/cytoscape-host";
import { importedModuleNames, parseSources, withSyntaxParser } from "../../../scripts/typescript-syntax.mjs";
import { platformTimeoutMs } from "../../helpers/platform-timeout";

const ROOT = join(import.meta.dir, "..", "..", "..");
const HOST = "src/components/results-graph/cytoscape-host.ts";
const PACKAGES = new Set(["cytoscape", "cytoscape-fcose"]);

const elements = [
  { data: { id: "a" } },
  { data: { id: "b" } },
  { data: { id: "c" } },
  { data: { id: "ab", source: "a", target: "b" } },
  { data: { id: "bc", source: "b", target: "c" } },
];

/** Every module under `dir`; declaration files emit no code, so they are left out. */
function sourceFiles(dir: string): string[] {
  return readdirSync(join(ROOT, dir)).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(join(ROOT, path)).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx|mts|cts|js|mjs)$/.test(name) && !name.endsWith(".d.ts") ? [path.split(sep).join("/")] : [];
  });
}

/** How many files one parse holds at once: a tree is dropped once its imports are read, which bounds the memory. */
const PARSE_CHUNK = 200;

/** Either package each of `files` imports, in their order, by the module names its syntax tree holds. */
function importedPackages(files: readonly { path: string; text: string }[]): Promise<string[][]> {
  return withSyntaxParser(async (parser) => {
    const found: string[][] = [];
    for (let start = 0; start < files.length; start += PARSE_CHUNK) {
      const chunk = files.slice(start, start + PARSE_CHUNK);
      // oxlint-disable-next-line no-await-in-loop -- the chunks are parsed in turn to bound the memory
      const trees = await Promise.all(chunk.map(({ path, text }) => parser.parse(path, text)));
      found.push(...trees.map((tree) => importedModuleNames(tree).filter((name) => PACKAGES.has(name))));
    }
    return found;
  });
}

/** Static import declarations of either package that are not `import type`. */
async function runtimeStaticImports(source: string): Promise<string[]> {
  const [file] = (await parseSources([{ path: "host.ts", text: source }])) as [ts.SourceFile];
  return file.statements.flatMap((statement) =>
    ts.isImportDeclaration(statement) &&
    ts.isStringLiteral(statement.moduleSpecifier) &&
    PACKAGES.has(statement.moduleSpecifier.text) &&
    statement.importClause?.phaseModifier !== ts.SyntaxKind.TypeKeyword
      ? [statement.moduleSpecifier.text]
      : [],
  );
}

async function headless(create: CytoscapeFactory) {
  const make = await create();
  return make({ headless: true, styleEnabled: true, elements });
}

describe("loadCytoscape", () => {
  test("returns a factory that builds a working Cytoscape instance", async () => {
    const cy = await headless(loadCytoscape);
    try {
      expect(cy.nodes().map((node) => node.id())).toEqual(["a", "b", "c"]);
      expect(cy.edges().map((edge) => edge.id())).toEqual(["ab", "bc"]);
    } finally {
      cy.destroy();
    }
  });

  test("registers fcose, so the layout it names runs and places every node", async () => {
    const cy = await headless(loadCytoscape);
    try {
      cy.layout(fcoseLayout()).run();
      const positions = cy.nodes().map((node) => node.position());
      for (const { x, y } of positions) {
        expect(Number.isFinite(x) && Number.isFinite(y)).toBe(true);
      }
      expect(new Set(positions.map(({ x, y }) => `${x},${y}`)).size).toBe(3);
    } finally {
      cy.destroy();
    }
  });

  test("can be called again, as a remounted view does, without a warning and without breaking the first instance", async () => {
    const warn = spyOn(console, "warn");
    const error = spyOn(console, "error");
    const first = await headless(loadCytoscape);
    const second = await headless(loadCytoscape);
    try {
      second.layout(fcoseLayout()).run();
      first.layout(fcoseLayout()).run();
      expect(second.nodes()).toHaveLength(3);
      for (const cy of [first, second]) {
        expect(new Set(cy.nodes().map((node) => `${node.position().x},${node.position().y}`)).size).toBe(3);
      }
      expect(warn).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
      error.mockRestore();
      first.destroy();
      second.destroy();
    }
  });
});

describe("fcoseLayout", () => {
  test("randomizes the first placement and never animates, so a run ends when run() returns", () => {
    expect(fcoseLayout()).toMatchObject({ name: "fcose", randomize: true, animate: false });
  });

  test("leaves the fit to fitGraph, and spaces nodes and components by their captions", () => {
    expect(fcoseLayout()).toEqual({
      name: "fcose",
      randomize: true,
      animate: false,
      fit: false,
      nodeDimensionsIncludeLabels: true,
      packComponents: true,
      nodeSeparation: 75,
      idealEdgeLength: 60,
      tilingPaddingVertical: 16,
      tilingPaddingHorizontal: 16,
    });
  });

  test("returns a fresh object each call, so a caller may add a handler to it", () => {
    expect(fcoseLayout()).not.toBe(fcoseLayout());
  });
});

describe("fitGraph", () => {
  /** A headless canvas has no size to fit to, so the fit is stood in for by the zoom it would reach. */
  async function fitted(zoom: number) {
    const make = await loadCytoscape();
    const cy = make({ headless: true, styleEnabled: true, elements, minZoom: MIN_ZOOM, maxZoom: MAX_ZOOM });
    const fit = spyOn(cy, "fit").mockImplementation(() => cy.zoom(zoom));
    const center = spyOn(cy, "center");
    fitGraph(cy);
    return { cy, fit, center };
  }

  test("the bounds leave room to zoom in past the fit cap by hand", () => {
    expect({ MIN_ZOOM, MAX_FIT_ZOOM, MAX_ZOOM, FIT_PADDING }).toEqual({
      MIN_ZOOM: 0.1,
      MAX_FIT_ZOOM: 1,
      MAX_ZOOM: 3,
      FIT_PADDING: 30,
    });
  });

  test("fits every element with the padding, and keeps a fit that zooms out", async () => {
    const { cy, fit, center } = await fitted(0.4);
    try {
      expect(fit).toHaveBeenCalledWith(undefined, FIT_PADDING);
      expect(cy.zoom()).toBeCloseTo(0.4);
      expect(center).not.toHaveBeenCalled();
    } finally {
      cy.destroy();
    }
  });

  test("a fit that would zoom past the cap is set to the cap and centred, so a small graph is not blown up", async () => {
    const { cy, center } = await fitted(2.5);
    try {
      expect(cy.zoom()).toBe(MAX_FIT_ZOOM);
      expect(center).toHaveBeenCalledTimes(1);
    } finally {
      cy.destroy();
    }
  });

  test("a fit that lands exactly on the cap is left as it is", async () => {
    const { cy, center } = await fitted(1);
    try {
      expect(cy.zoom()).toBe(1);
      expect(center).not.toHaveBeenCalled();
    } finally {
      cy.destroy();
    }
  });
});

describe("the host is the only way in", () => {
  // Parses every module under src/: 4.8 s to 5.0 s as one of four copies of this file on one core with coverage, at
  // bun's 5 s default, where it timed out once.
  test(
    "no source file but the host imports cytoscape or cytoscape-fcose, even for types",
    async () => {
      const others = sourceFiles("src").filter((path) => path !== HOST);
      const imported = await importedPackages(
        others.map((path) => ({ path, text: readFileSync(join(ROOT, path), "utf8") })),
      );
      const offenders = others.filter((_, index) => (imported[index] as string[]).length > 0);
      expect(offenders).toEqual([]);
    },
    platformTimeoutMs(40_000),
  );

  test("the host loads both packages, and only through a dynamic import", async () => {
    const source = readFileSync(join(ROOT, HOST), "utf8");
    const [imported] = await importedPackages([{ path: HOST, text: source }]);
    expect(new Set(imported)).toEqual(PACKAGES);
    expect(await runtimeStaticImports(source)).toEqual([]);
  });

  test("the guard sees a static runtime import and passes a type-only one", async () => {
    expect(await runtimeStaticImports('import cytoscape from "cytoscape";')).toEqual(["cytoscape"]);
    expect(await runtimeStaticImports('import { type Core } from "cytoscape";')).toEqual(["cytoscape"]);
    expect(await runtimeStaticImports('import type { Core } from "cytoscape";')).toEqual([]);
    expect(await importedPackages([{ path: "x.ts", text: 'const m = await import("cytoscape-fcose");' }])).toEqual([
      ["cytoscape-fcose"],
    ]);
  });

  test("the file walk reaches nested source files", () => {
    expect(sourceFiles("src")).toContain("src/lib/db/graph/result-graph.ts");
    expect(sourceFiles("src")).not.toContain("src/types/cytoscape-fcose.d.ts");
  });
});
