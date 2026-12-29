import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript/ast";
import { AGENT_PACK_READING_REFUSAL_HEADLINES, AGENT_PACK_SHORTFALL_SENTENCES } from "@/lib/agent/languages/client";
import { parseSources } from "../../../../scripts/typescript-syntax.mjs";

/**
 * The names a language pack declares are the pack's: no core module names one.
 *
 * A pack owns the reading refusal codes it alone raises and the verdict shortfalls only its verifiers report. The core
 * reads each through the pack registry that merges the packs' rows, so a new language with a name of its own edits
 * its pack and no core file. The planted cases scan for names generated at run time, so the scan is held whether or
 * not a module pack declares any name today.
 *
 * Held: every `.ts` and `.tsx` file under `src/lib/agent/` outside `src/lib/agent/languages/`, under
 * `src/components/agent/` and under `src/app/api/agent/`. A finding is a string literal, a no-substitution template or
 * a literal type whose whole text is a name a pack declares, keyed `${file}#${innermost named declaration}: "name"`.
 * Only AST nodes are visited, so a comment never counts, and an import specifier is never a name. There is no
 * allowlist: a name the core needs is a name the core owns.
 */

const ROOT = join(import.meta.dir, "..", "..", "..", "..");
const LANGUAGES = "src/lib/agent/languages/";
const HELD = ["src/lib/agent", "src/components/agent", "src/app/api/agent"];

/** Every name a pack owns: its refusal codes and its shortfalls. */
const PACK_NAMES: ReadonlySet<string> = new Set([
  ...Object.keys(AGENT_PACK_READING_REFUSAL_HEADLINES),
  ...Object.keys(AGENT_PACK_SHORTFALL_SENTENCES),
]);

function sourcesUnder(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(join(ROOT, directory))) {
    const path = `${directory}/${entry}`;
    if (statSync(join(ROOT, path)).isDirectory()) files.push(...sourcesUnder(path));
    else if (/\.tsx?$/.test(entry) && !entry.endsWith(".d.ts")) files.push(path);
  }
  return files.sort();
}

const CORE_FILES = HELD.flatMap(sourcesUnder).filter((file) => !file.startsWith(LANGUAGES));

/** The name of the innermost function, method, class, variable, type alias or interface around `node`. */
function declarationOf(node: ts.Node): string {
  for (let at: ts.Node | undefined = node.parent; at !== undefined; at = at.parent) {
    if (
      (ts.isFunctionDeclaration(at) ||
        ts.isMethodDeclaration(at) ||
        ts.isClassDeclaration(at) ||
        ts.isVariableDeclaration(at) ||
        ts.isTypeAliasDeclaration(at) ||
        ts.isInterfaceDeclaration(at)) &&
      at.name !== undefined &&
      (ts.isIdentifier(at.name) || ts.isStringLiteral(at.name))
    ) {
      return at.name.text;
    }
  }
  return "<module>";
}

type Planted = Readonly<Record<string, string>>;

/** A name generated at run time, `label` first: a name no pack and no core file holds. */
const generatedName = (label: string): string => `${label}-${randomUUID()}`;

async function packNameFindings(planted: Planted = {}, names: ReadonlySet<string> = PACK_NAMES): Promise<string[]> {
  const findings: string[] = [];
  const trees = await parseSources(
    CORE_FILES.map((file) => ({
      path: file,
      text: planted[file] ?? readFileSync(join(ROOT, file), "utf8"),
      kind: file.endsWith(".tsx") ? ts.ScriptKind.TSX : undefined,
    })),
  );
  for (const [index, file] of CORE_FILES.entries()) {
    const source = trees[index];
    const visit = (node: ts.Node): void => {
      if (
        (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
        !ts.isImportDeclaration(node.parent) &&
        !ts.isExportDeclaration(node.parent) &&
        names.has(node.text)
      ) {
        findings.push(`${file}#${declarationOf(node)}: ${JSON.stringify(node.text)}`);
      }
      node.forEachChild(visit);
    };
    visit(source);
  }
  return findings;
}

/** A copy of `file` with `statement` planted as the first statement of the function `name`. */
function plantInFunction(file: string, name: string, statement: string): Planted {
  const text = readFileSync(join(ROOT, file), "utf8");
  const marker = new RegExp(`function ${name}\\([^{]*\\{`);
  const match = marker.exec(text);
  if (match === null) throw new Error(`no function ${name} in ${file}`);
  const at = match.index + match[0].length;
  return { [file]: `${text.slice(0, at)}\n${statement}\n${text.slice(at)}` };
}

describe("the agent core names no name a pack declares", () => {
  test("the scan reads real core files", () => {
    expect(CORE_FILES).toContain("src/lib/agent/types.ts");
    expect(CORE_FILES).toContain("src/components/agent/timeline.ts");
    expect(CORE_FILES.some((file) => file.startsWith("src/app/api/agent/"))).toBe(true);
    expect(CORE_FILES.some((file) => file.startsWith(LANGUAGES))).toBe(false);
  });

  test("the real core sources hold no name a pack declares", async () => {
    expect(await packNameFindings()).toEqual([]);
  });

  test("a pack's name compared in a core module or written as a type in a component is a finding, and a comment is not", async () => {
    const name = generatedName("name");
    const literal = JSON.stringify(name);
    expect(
      await packNameFindings(
        {
          ...plantInFunction("src/lib/agent/tools.ts", "producedArtifact", `if (correlationId === ${literal}) {}`),
          ...plantInFunction(
            "src/components/agent/timeline.ts",
            "describeEvent",
            `// ${name} named in a comment\nconst planted: ${literal} | null = null;`,
          ),
        },
        new Set([name]),
      ),
    ).toEqual([
      `src/lib/agent/tools.ts#producedArtifact: ${literal}`,
      `src/components/agent/timeline.ts#planted: ${literal}`,
    ]);
  });

  test("a pack's refusal code or shortfall written in a core module or a component is a finding", async () => {
    const planted = (name: string) => JSON.stringify(name);
    const [code, shortfall] = ["CODE", "shortfall"].map(generatedName);
    expect(
      await packNameFindings(
        {
          ...plantInFunction(
            "src/lib/agent/tools.ts",
            "producedArtifact",
            `const code: ${planted(code)} | null = null;`,
          ),
          ...plantInFunction(
            "src/components/agent/timeline.ts",
            "describeEvent",
            `const shortfall = ${planted(shortfall)};`,
          ),
        },
        new Set([code, shortfall]),
      ),
    ).toEqual([
      `src/lib/agent/tools.ts#code: ${planted(code)}`,
      `src/components/agent/timeline.ts#shortfall: ${planted(shortfall)}`,
    ]);
  });
});
