/**
 * TypeScript 7's syntax trees for the tests and scripts that read source code as a tree
 * (scripts/typescript-syntax.mts): a parser lives for one callback, its trees outlive it, and its syntax errors are the
 * compiler's parse errors for the file as its path names it. The imported module names of a tree are the literal
 * specifiers its code names, in source order.
 */
import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import path from "node:path";
import * as ts from "typescript/ast";
import { importedModuleNames, parseSources, withSyntaxParser } from "../../../scripts/typescript-syntax.mjs";

const ROOT = path.join(import.meta.dir, "../../..");

/** The kinds of every node of a tree, in the order a depth-first walk meets them. */
function kinds(node: ts.Node): string[] {
  const found: string[] = [ts.SyntaxKind[node.kind]];
  node.forEachChild((child) => {
    found.push(...kinds(child));
  });
  return found;
}

describe("withSyntaxParser", () => {
  test("a tree stays readable after the parser that made it stops", async () => {
    const source = await withSyntaxParser((parser) => parser.parse("src/a.ts", "export const a = f(1);\n"));
    expect(kinds(source)).toContain("CallExpression");
    const [statement] = source.statements;
    expect(statement?.getText(source)).toBe("export const a = f(1);");
  });

  test("a path is read in the syntax its extension names unless a kind is given", async () => {
    const text = "const a = <div>{b}</div>;\n";
    const [asTs, asTsx] = await withSyntaxParser((parser) =>
      Promise.all([parser.parse("src/a.ts", text), parser.parse("src/a.ts", text, ts.ScriptKind.TSX)]),
    );
    expect(kinds(asTs)).not.toContain("JsxElement");
    expect(kinds(asTsx)).toContain("JsxElement");
    expect((await parseSources([{ path: "src/b.tsx", text }]))[0]?.languageVariant).toBe(ts.LanguageVariant.JSX);
  });

  test("a tree's fileName is the path resolved against the repository root", async () => {
    const [relative, absolute] = await parseSources([
      { path: "src/a.ts", text: "" },
      { path: "/elsewhere/b.ts", text: "" },
    ]);
    expect<string>(relative.fileName).toBe(path.join(ROOT, "src/a.ts").replaceAll("\\", "/"));
    expect<string>(absolute.fileName).toBe(path.resolve(ROOT, "/elsewhere/b.ts").replaceAll("\\", "/"));
  });

  test("the syntax errors of a file are its parse errors, in a declaration file as in any other", async () => {
    const errors = await withSyntaxParser(async (parser) => ({
      valid: await parser.syntaxErrors("src/a.ts", "export const a = 1;\n"),
      missing: await parser.syntaxErrors("src/b.ts", "export const b = ;\n"),
      declaration: await parser.syntaxErrors("src/c.d.ts", "export declare const c: ;\n"),
      jsxInTs: await parser.syntaxErrors("src/d.ts", 'const d = <Icon type="x" />;\n'),
      jsxInTsx: await parser.syntaxErrors("src/e.tsx", 'const e = <Icon type="x" />;\n'),
    }));
    const where = (list: readonly { code: number; pos: number }[]) => list.map((error) => `${error.code}@${error.pos}`);
    expect(where(errors.valid)).toEqual([]);
    expect(where(errors.missing)).toEqual(["1109@17"]);
    expect(where(errors.declaration)).toEqual(["1110@24"]);
    expect(errors.jsxInTs.length).toBeGreaterThan(0);
    expect(where(errors.jsxInTsx)).toEqual([]);
    expect(errors.missing[0]?.text).toBe("Expression expected.");
    expect(errors.missing[0]?.startPosition).toEqual({ line: 0, character: 17 });
  });

  test("more requests than a parser keeps in flight all settle, each with its own file's answer", async () => {
    const sources = Array.from({ length: 40 }, (_, i) => ({
      path: `src/m${i}.ts`,
      text: i % 2 === 0 ? `export const m${i} = ${i};\n` : `export const m${i} = ;\n`,
    }));
    const [trees, errors] = await withSyntaxParser((parser) =>
      Promise.all([
        Promise.all(sources.map((source) => parser.parse(source.path, source.text))),
        Promise.all(sources.map((source) => parser.syntaxErrors(source.path, source.text))),
      ]),
    );
    expect(trees.map((tree) => tree.statements[0]?.getText(tree))).toEqual(sources.map(({ text }) => text.trim()));
    expect(errors.map((list) => list.map((error) => error.code))).toEqual(
      sources.map((_, i) => (i % 2 === 0 ? [] : [1109])),
    );
  });

  test("two syntax error reads of one path at once are refused, since the file holds one text", async () => {
    await expect(
      withSyntaxParser((parser) =>
        Promise.all([
          parser.syntaxErrors("src/a.ts", "const a = 1;\n"),
          parser.syntaxErrors("src/a.ts", "const a = ;\n"),
        ]),
      ),
    ).rejects.toThrow("src/a.ts");
  });

  test("the syntax errors of many files read at once are the errors each file has read alone", async () => {
    const files = [
      { path: "src/a.ts", text: "export const a = 1;\n" },
      { path: "src/b.ts", text: "export const b = ;\n" },
      { path: "src/c.d.ts", text: "export declare const c: ;\n" },
      { path: "src/d.ts", text: 'const d = <Icon type="x" />;\n' },
      { path: "src/e.tsx", text: 'const e = <Icon type="x" />;\n' },
      { path: "src/f.js", text: "const f: number = 1;\n" },
    ];
    const { alone, together } = await withSyntaxParser(async (parser) => ({
      alone: await Promise.all(files.map((file) => parser.syntaxErrors(file.path, file.text))),
      together: await parser.syntaxErrorsOf(files),
    }));
    expect(together.map((errors) => errors.length > 0)).toEqual([false, true, true, true, false, true]);
    expect(JSON.stringify(together)).toBe(JSON.stringify(alone));
  });

  test("a path given twice in one read of syntax errors is refused", async () => {
    await expect(
      withSyntaxParser((parser) =>
        parser.syntaxErrorsOf([
          { path: "src/a.ts", text: "const a = 1;\n" },
          { path: "src/a.ts", text: "const a = ;\n" },
        ]),
      ),
    ).rejects.toThrow("src/a.ts");
  });

  test("the parser stops when its callback throws, and a parse after that is refused", async () => {
    let escaped: { parse(path: string, text: string): Promise<unknown> } | undefined;
    await expect(
      withSyntaxParser(async (parser) => {
        escaped = parser;
        throw new Error("the callback failed");
      }),
    ).rejects.toThrow("the callback failed");
    await expect(escaped?.parse("src/a.ts", "const a = 1;\n")).rejects.toThrow();
  });

  test("a parser that stalls at the start, on answers, or at the end fails by name with what it was waiting for", async () => {
    const never = (): Promise<never> => new Promise(() => {});
    const fakeApi = (mode: "start" | "after-init" | "answers" | "end") => {
      let calls = 0;
      return {
        getCanonicalFileName: (file: string) => {
          if (mode === "start") throw new Error("API has not been initialized");
          return file;
        },
        createSourceFile: async (fileName: string) => {
          calls++;
          if (mode === "start" || mode === "after-init" || (mode === "answers" && calls > 1)) return never();
          return {
            sourceFile: { fileName } as unknown as ts.SourceFile,
            dispose: async () => {},
          };
        },
        createProgram: async () => never(),
        close: async () => {
          if (mode === "end") return never();
        },
      };
    };

    await expect(
      withSyntaxParser((parser) => parser.parse("src/a.ts", "const a = 1;\n"), {
        stallTimeoutMs: 20,
        api: fakeApi("start") as never,
      }),
    ).rejects.toThrow(/waiting for the start.*0\/1 answered.*1 in flight.*src\/a\.ts/);

    await expect(
      withSyntaxParser((parser) => parser.parse("src/a.ts", "const a = 1;\n"), {
        stallTimeoutMs: 20,
        api: fakeApi("after-init") as never,
      }),
    ).rejects.toThrow(/waiting for 1 answers.*0\/1 answered.*1 in flight.*src\/a\.ts/);

    await expect(
      withSyntaxParser(
        async (parser) => {
          await parser.parse("src/a.ts", "const a = 1;\n");
          await parser.parse("src/b.ts", "const b = 2;\n");
        },
        { stallTimeoutMs: 20, api: fakeApi("answers") as never },
      ),
    ).rejects.toThrow(/waiting for 1 answers.*1\/2 answered.*1 in flight.*src\/b\.ts/);

    await expect(
      withSyntaxParser((parser) => parser.parse("src/a.ts", "const a = 1;\n"), {
        stallTimeoutMs: 20,
        api: fakeApi("end") as never,
      }),
    ).rejects.toThrow(/waiting for the end.*api\.close\(\).*1\/1 answered/);
  });

  test("a parser whose answers keep arriving past the stall limit does not time out", async () => {
    const slowApi = {
      getCanonicalFileName: (file: string) => file,
      createSourceFile: async (fileName: string) => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return {
          sourceFile: { fileName } as unknown as ts.SourceFile,
          dispose: async () => {},
        };
      },
      createProgram: async () => {
        throw new Error("unused");
      },
      close: async () => {},
    };

    const files = await withSyntaxParser(
      async (parser) => {
        const out: string[] = [];
        for (const name of ["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts", "src/e.ts"]) {
          // oxlint-disable-next-line no-await-in-loop -- sequential parses verify the stall timer resets per answer
          const tree = await parser.parse(name, `export const x = "${name}";\n`);
          out.push(tree.fileName);
        }
        return out;
      },
      { stallTimeoutMs: 25, api: slowApi as never },
    );
    expect(files).toEqual(
      ["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts", "src/e.ts"].map((name) =>
        path.join(ROOT, name).replaceAll("\\", "/"),
      ),
    );
  });

  test("a parser whose compiler process exits unexpectedly fails immediately with exit code and signal", async () => {
    const never = (): Promise<never> => new Promise(() => {});
    const emitter = new EventEmitter();
    const client: { process: EventEmitter | undefined } = { process: undefined };
    const crashingApi = {
      client,
      getCanonicalFileName: (file: string) => file,
      createSourceFile: async () => {
        client.process = emitter;
        queueMicrotask(() => emitter.emit("exit", null, "SIGKILL"));
        return never();
      },
      createProgram: async () => never(),
      close: async () => {},
    };

    await expect(
      withSyntaxParser((parser) => parser.parse("src/a.ts", "const a = 1;\n"), {
        stallTimeoutMs: 5_000,
        api: crashingApi as never,
      }),
    ).rejects.toThrow(/exited unexpectedly.*code=null, signal=SIGKILL.*0\/1 answered.*1 in flight.*src\/a\.ts/);

    const cleanEmitter = new EventEmitter();
    const cleanClient = { process: cleanEmitter };
    const cleanApi = {
      client: cleanClient,
      getCanonicalFileName: (file: string) => file,
      createSourceFile: async (fileName: string) => ({
        sourceFile: { fileName } as unknown as ts.SourceFile,
        dispose: async () => {},
      }),
      createProgram: async () => never(),
      close: async () => {
        cleanEmitter.emit("exit", 0, null);
      },
    };

    const tree = await withSyntaxParser((parser) => parser.parse("src/b.ts", "const b = 2;\n"), {
      stallTimeoutMs: 5_000,
      api: cleanApi as never,
    });
    expect(tree.fileName).toBe(path.join(ROOT, "src/b.ts").replaceAll("\\", "/"));
  });
});

describe("importedModuleNames", () => {
  test("the names are the literal specifiers of every import form, in source order, duplicates kept", async () => {
    const text = [
      'import a from "default";',
      'import "side-effect";',
      'import type { B } from "type-only";',
      'import * as c from "namespace";',
      'export { d } from "re-export";',
      'export * from "star";',
      'export type { E } from "type-export";',
      'import f = require("import-equals");',
      'export import g = require("export-import-equals");',
      'type H = typeof import("import-type");',
      'const i = () => import("dynamic");',
      "const j = () => import(`dynamic-template`);",
      'const k = require("require");',
      "const l = require(`require-template`);",
      'import m from "default";',
      "",
    ].join("\n");
    const [source] = await parseSources([{ path: "src/a.ts", text }]);
    expect(importedModuleNames(source)).toEqual([
      "default",
      "side-effect",
      "type-only",
      "namespace",
      "re-export",
      "star",
      "type-export",
      "import-equals",
      "export-import-equals",
      "import-type",
      "dynamic",
      "dynamic-template",
      "require",
      "require-template",
      "default",
    ]);
  });

  test("an augmented or declared module, a require property or new require, and an AMD dependency are names", async () => {
    const augmenting = [
      "export {};",
      'declare module "augmented" {',
      "  interface Extra {}",
      "}",
      'const a = module.require("module-require");',
      'const b = new require("new-require");',
      'define(["amd-a", "amd-b"], function (a, b) {});',
      'define("own-name", ["amd-c"], function (c) {});',
      "",
    ].join("\n");
    const declaring = 'declare module "declared" {\n  export const d: 1;\n}\n';
    const [module, script] = await parseSources([
      { path: "src/a.ts", text: augmenting },
      { path: "src/b.d.ts", text: declaring },
    ]);
    expect(importedModuleNames(module)).toEqual([
      "augmented",
      "module-require",
      "new-require",
      "amd-a",
      "amd-b",
      "amd-c",
    ]);
    expect(importedModuleNames(script)).toEqual(["declared"]);
  });

  test("a path in a comment, a string, a regular expression or JSDoc, or a call without a literal, is not a name", async () => {
    const text = [
      '// import "line-comment";',
      '/* const a = require("block-comment"); */',
      '/** @import { T } from "jsdoc-import" */',
      '/** @param {import("jsdoc-type").P} p */',
      "function f(p) {",
      "  const plain = \"import x from 'plain-string'\";",
      '  const pattern = /import("regular-expression")/;',
      "  const name = p.name;",
      "  return [plain, pattern, import(name), require(name), import(`a${name}`)];",
      "}",
      'module.exports = { f, g: require("kept") };',
      "",
    ].join("\n");
    const [source] = await parseSources([{ path: "src/a.js", text }]);
    expect(importedModuleNames(source)).toEqual(["kept"]);
  });
});
