/**
 * The library's declaration build (scripts/build-lib-declarations.ts): rolldown with rolldown-plugin-dts and its
 * TypeScript 7 generator, run by `build:lib` after tsup, whose own declaration step is off. It takes tsup's entries and
 * externals from tsup.config.ts, keeps every dependency and peer dependency of package.json external as tsup's
 * declaration step did, and writes each entry's declarations under the names the package.json exports map gives its
 * `types` conditions.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ExternalOption } from "rolldown";
import tsupConfig from "../../../tsup.config";
import { declarationBuild } from "../../../scripts/build-lib-declarations";

const ROOT = path.join(import.meta.dir, "../../..");

interface PackageJson {
  readonly dependencies: Record<string, string>;
  readonly peerDependencies: Record<string, string>;
  readonly exports: Record<string, string | Record<string, { readonly types: string; readonly default: string }>>;
}

const PACKAGE = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as PackageJson;

if (typeof tsupConfig === "function" || Array.isArray(tsupConfig)) {
  throw new Error("tsup.config.ts exports no single options object");
}
const TSUP = tsupConfig;

const build = declarationBuild(TSUP, PACKAGE);

/** Whether rolldown keeps `id` external under an array option: a string matches the id exactly, a pattern tests it. */
function externalUnder(option: ExternalOption | undefined, id: string): boolean {
  if (!Array.isArray(option)) throw new Error("the declaration build's external option is not a list");
  return option.some((entry) => (typeof entry === "string" ? entry === id : entry.test(id)));
}

describe("the declaration build follows tsup.config.ts and package.json", () => {
  test("builds tsup's entries", () => {
    expect(build.input.input).toEqual(TSUP.entry as Record<string, string>);
  });

  test("emits only declarations, with TypeScript 7's generator over tsconfig.lib.json, running no external code", () => {
    expect(build.dts).toEqual({
      tsconfig: "tsconfig.lib.json",
      dtsOnly: true,
      generator: "tsgo",
      tsgo: { runExternalCode: false },
    });
  });

  test("keeps tsup's externals external", () => {
    for (const entry of TSUP.external ?? []) {
      expect(build.input.external).toContain(entry);
    }
  });

  test("keeps every dependency and peer dependency external, with its subpaths, and nothing of the package's own", () => {
    const names = [...Object.keys(PACKAGE.dependencies), ...Object.keys(PACKAGE.peerDependencies)];
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      expect(externalUnder(build.input.external, name)).toBe(true);
      expect(externalUnder(build.input.external, `${name}/sub/path`)).toBe(true);
      // A longer name that only starts with the dependency's is not that dependency, unless tsup's own list keeps it.
      expect(externalUnder(build.input.external, `${name}-other`)).toBe(externalUnder(TSUP.external, `${name}-other`));
    }
    expect(externalUnder(build.input.external, "@/lib/utils")).toBe(false);
    expect(externalUnder(build.input.external, "./workspace")).toBe(false);
  });

  test("writes each entry's declarations where the exports map's import and require conditions name them", () => {
    const written = (format: "import" | "require", entry: string): string => {
      const output = build.outputs[format];
      const fileName = output.entryFileNames;
      if (typeof fileName !== "string") throw new Error(`the ${format} output names its entries by a function`);
      return `./${path.posix.join(output.dir ?? "", fileName.replace("[name]", entry))}`;
    };
    for (const entry of Object.keys(TSUP.entry as Record<string, string>)) {
      const conditions = PACKAGE.exports[entry === "index" ? "." : `./${entry}`];
      if (typeof conditions !== "object") throw new Error(`package.json exports no conditions for ${entry}`);
      expect(written("import", entry)).toBe(conditions.import?.types);
      expect(written("require", entry)).toBe(conditions.require?.types);
    }
  });
});
