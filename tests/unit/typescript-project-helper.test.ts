/**
 * A TypeScript project read from one configuration file (tests/helpers/typescript-project.ts): the configuration's
 * options, a module name resolved as the compiler resolves it, and a program over root files with its checker, each
 * live for one callback.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as ts from "typescript/ast";
import { type TypeScriptProject, withTypeScriptProject } from "../helpers/typescript-project";

let root: string;

/** Writes `files` under the fixture root. */
function write(files: Readonly<Record<string, string>>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

/** `path` under the fixture root, written as the compiler writes a path: with `/` separators. */
function compilerPath(path: string): string {
  return join(root, path).replaceAll("\\", "/");
}

beforeAll(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), "typescript-project-")));
  write({
    "tsconfig.json": JSON.stringify({
      compilerOptions: { module: "esnext", moduleResolution: "bundler", strict: true, paths: { "@/*": ["./src/*"] } },
      include: ["src/**/*.ts"],
    }),
    "broken/tsconfig.json": JSON.stringify({ compilerOptions: { moduleResolution: "no-such-resolution" } }),
    "src/lib/shapes.ts": "export interface Shape { readonly sides: number; readonly name: string }\n",
    "src/lib/index.ts": 'export type { Shape } from "./shapes";\nexport const unit = 1;\n',
    "src/app/page.ts": 'import { unit } from "@/lib";\nexport const page = unit;\n',
    "node_modules/library/package.json": JSON.stringify({ name: "library", version: "1.0.0", types: "index.d.ts" }),
    "node_modules/library/index.d.ts": "export declare const value: number;\n",
  });
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("withTypeScriptProject", () => {
  test("reads the options the configuration file states", async () => {
    const options = await withTypeScriptProject(join(root, "tsconfig.json"), async (project) => project.options);
    expect(options.paths).toEqual({ "@/*": ["./src/*"] });
    expect(options.strict).toBe(true);
  });

  test("resolves an alias, a relative name and a package as the configuration says, and an unknown name to nothing", async () => {
    const page = join(root, "src/app/page.ts");
    const [alias, relative, library, missing] = await withTypeScriptProject(join(root, "tsconfig.json"), (project) =>
      Promise.all([
        project.resolveModuleName("@/lib", page),
        project.resolveModuleName("../lib/shapes", page),
        project.resolveModuleName("library", page),
        project.resolveModuleName("no-such-module", page),
      ]),
    );
    expect(alias?.resolvedFileName).toBe(compilerPath("src/lib/index.ts"));
    expect(alias?.isExternalLibraryImport).toBe(false);
    expect(relative?.resolvedFileName).toBe(compilerPath("src/lib/shapes.ts"));
    expect(library?.resolvedFileName).toBe(compilerPath("node_modules/library/index.d.ts"));
    expect(library?.isExternalLibraryImport).toBe(true);
    expect(missing).toBeUndefined();
  });

  test("builds a program over root files with the configuration's options and answers through its checker", async () => {
    const entry = join(root, "src/lib/index.ts");
    const { exported, properties } = await withTypeScriptProject(join(root, "tsconfig.json"), async (project) => {
      const { program, checker } = await project.createProgram([entry], { noEmit: true });
      expect(program.getCompilerOptions().noEmit).toBe(true);
      const source = await program.getSourceFile(entry);
      if (source === undefined) throw new Error("the entry is not in the program");
      const moduleSymbol = await checker.getSymbolAtLocation(source);
      if (moduleSymbol === undefined) throw new Error("the entry is not a module");
      const shapes = await program.getSourceFile(join(root, "src/lib/shapes.ts"));
      const shape = shapes?.statements.find(ts.isInterfaceDeclaration);
      if (shape === undefined) throw new Error("shapes.ts declares no interface");
      const type = await checker.getTypeAtLocation(shape.name);
      return {
        exported: (await checker.getExportsOfModule(moduleSymbol)).map((symbol) => symbol.name).sort(),
        properties: (await checker.getPropertiesOfType(type)).map((symbol) => symbol.name).sort(),
      };
    });
    expect(exported).toEqual(["Shape", "unit"]);
    expect(properties).toEqual(["name", "sides"]);
  });

  test("refuses a configuration file the compiler reports an error in", async () => {
    await expect(withTypeScriptProject(join(root, "broken/tsconfig.json"), async () => "not reached")).rejects.toThrow(
      "broken/tsconfig.json",
    );
  });

  test("stops the compiler when the callback settles, by returning or by throwing", async () => {
    let kept: TypeScriptProject | undefined;
    await withTypeScriptProject(join(root, "tsconfig.json"), async (project) => {
      kept = project;
    });
    await expect(kept?.resolveModuleName("@/lib", join(root, "src/app/page.ts"))).rejects.toThrow();
    await expect(
      withTypeScriptProject(join(root, "tsconfig.json"), async (project) => {
        kept = project;
        throw new Error("the callback failed");
      }),
    ).rejects.toThrow("the callback failed");
    await expect(kept?.resolveModuleName("@/lib", join(root, "src/app/page.ts"))).rejects.toThrow();
  });
});
