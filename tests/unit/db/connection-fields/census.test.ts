/**
 * Studio's connection-field vocabulary, src/lib/db/connection-fields.ts, a module the seed loader can load: the closed
 * vocabulary of field names, the seed-only refusal writer, and an import graph that reaches neither React's icon set
 * nor src/lib/db-ui-config.ts.
 * Below it, the close of #3309: no core table, SDK enum, connection type or core source names a field one engine
 * declares for itself. The engines are the bundled set's (scripts/bundled-set.mjs) and the SDK's schema is the
 * installed SDK's (tests/helpers/sdk-files.ts); the SDK's own source is the plugins repository's to scan.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import * as ts from "typescript/ast";
import { CONNECTION_FIELD_DESCRIPTORS, type SeedOnlyFields, seedOnlyRefusal } from "@/lib/db/connection-fields";
import { SeedConnectionSchema } from "@/lib/seed/types";
import { CONNECTION_FIELDS } from "@/lib/storage/secret-fields";
import type { DatabaseConnection } from "@/lib/types";
import { bundledPackages } from "../../../../scripts/bundled-set.mjs";
import { parseSources, type SyntaxParser, withSyntaxParser } from "../../../../scripts/typescript-syntax.mjs";
import { trackedFiles } from "../../../helpers/repo-text-scope";
import { sdkSchemaFile } from "../../../helpers/sdk-files";
import { SINGLE_ENGINE_FIELDS, SINGLE_ENGINE_NAMES } from "../../../helpers/single-engine-fields";

const ROOT = join(import.meta.dir, "..", "..", "..", "..");
const MODULE = join(ROOT, "src/lib/db/connection-fields.ts");

/** Every specifier a module loads at run time: value imports and re-exports, never a type-only one. */
async function valueImports(path: string, parser: SyntaxParser): Promise<string[]> {
  const file = await parser.parse(path, readFileSync(path, "utf8"));
  const found: string[] = [];
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue;
    const specifier = statement.moduleSpecifier;
    if (specifier === undefined || !ts.isStringLiteral(specifier)) continue;
    if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause;
      if (clause?.phaseModifier === ts.SyntaxKind.TypeKeyword) continue;
      const bindings = clause?.namedBindings;
      const onlyTypes =
        clause !== undefined &&
        clause.name === undefined &&
        bindings !== undefined &&
        ts.isNamedImports(bindings) &&
        bindings.elements.every((element) => element.isTypeOnly);
      if (onlyTypes) continue;
    } else if (statement.isTypeOnly) continue;
    found.push(specifier.text);
  }
  return found;
}

/** The repository file a specifier names, or null for a package. */
function resolveLocal(from: string, specifier: string): string | null {
  const base = specifier.startsWith("@/")
    ? join(ROOT, "src", specifier.slice(2))
    : specifier.startsWith(".")
      ? join(dirname(from), specifier)
      : null;
  if (base === null) return null;
  for (const candidate of [`${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")]) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`${specifier}, imported by ${from}, resolves to no file`);
}

/** Every specifier the module's run-time import graph reaches, followed through repository files. */
async function reachedSpecifiers(entry: string): Promise<string[]> {
  const seen = new Set<string>();
  const specifiers = new Set<string>();
  const queue = [entry];
  await withSyntaxParser(async (parser) => {
    while (queue.length > 0) {
      const path = queue.pop() as string;
      if (seen.has(path)) continue;
      seen.add(path);
      // oxlint-disable-next-line no-await-in-loop -- the imports of each file name the files parsed after it.
      for (const specifier of await valueImports(path, parser)) {
        specifiers.add(specifier);
        const local = resolveLocal(path, specifier);
        if (local !== null) queue.push(local);
      }
    }
  });
  return [...specifiers];
}

describe("control 3.41: the connection-field vocabulary (src/lib/db/connection-fields.ts)", () => {
  // Rows keeping today's lists had LibreDB's as their last row: no engine is served by the legacy path since its move
  // into its provider package (#3182), and the rows go with the legacy machinery (backlog PP398).

  test("no engine-only field name is in core's closed vocabulary", () => {
    // Each engine that takes a name of the dialog's vocabulary: its bundled package's manifest. A name one engine alone takes is engine knowledge in core; it leaves with its engine, as an engine's own
    // declared field. The list only shrinks.
    const takers = new Map<string, string[]>();
    const take = (id: string, fields: readonly string[]) => {
      for (const field of fields) takers.set(field, [...(takers.get(field) ?? []), id]);
    };
    for (const { manifestFile } of bundledPackages(ROOT)) {
      const { engines } = JSON.parse(readFileSync(manifestFile, "utf8")) as {
        engines: { id: string; connection: { fields: string[] } }[];
      };
      for (const engine of engines) take(engine.id, engine.connection.fields);
    }
    const single = Object.fromEntries(
      Object.keys(CONNECTION_FIELD_DESCRIPTORS)
        .filter((name) => takers.get(name)?.length === 1)
        .map((name) => [name, takers.get(name)?.[0]]),
    );
    expect(single).toEqual({});
  });

  test("a seed-only refusal writes each value in its place once, a value holding a placeholder or a replacement pattern included", () => {
    const row: SeedOnlyFields = {
      fields: ["registerMap"],
      kind: "each",
      refusal: "{field} and {field} again, but never {id} or {type}.",
    };

    expect(seedOnlyRefusal(row, "registerMap")).toBe("registerMap and registerMap again, but never {id} or {type}.");
    expect(seedOnlyRefusal(row, "{field}$&$1$$")).toBe(
      "{field}$&$1$$ and {field}$&$1$$ again, but never {id} or {type}.",
    );
  });

  test("a fresh process loads the module on its own", () => {
    const run = Bun.spawnSync(["bun", "-e", `await import(${JSON.stringify(MODULE)})`], { cwd: ROOT });
    expect(run.stderr.toString()).toBe("");
    expect(run.exitCode).toBe(0);
  });

  test("its import graph reaches neither the icon set nor the dialog's table", async () => {
    const reached = await reachedSpecifiers(MODULE);
    expect(reached.filter((specifier) => specifier === "lucide-react" || specifier === "@/lib/db-ui-config")).toEqual(
      [],
    );
  });
});

/** The eight of the eleven names no ordinary word shares; location, region and namespaces are held by the tables. */
const DISTINCTIVE = [
  "authSource",
  "serviceName",
  "instanceName",
  "localDataCenter",
  "apiKeyId",
  "apiKeySecret",
  "authMethod",
  "tlsServerName",
] as const;

/** The trees of core source and the VS Code extension's the word scan reads. */
const SCANNED = ["src/", "bin/", "scripts/", "vscode-extension/src/"];

/** The SSH tunnel's own sign-in method, a member of `sshTunnel`, never an engine's connection field. */
const SSH_TUNNEL = "the SSH tunnel's own authMethod, a member of sshTunnel, not an engine's connection field";
/** A Kubernetes Service's name, which resource discovery reads and writes, never an Oracle connection field. */
const KUBERNETES_SERVICE = "a Kubernetes Service's name in resource discovery, not Oracle's connection field";
/** The governance contract v1 is published and versioned: its wire keys change only with a new contract version. */
const GOVERNANCE = "a wire key of the published governance contract v1, which changes only with its version";

/**
 * Each scanned file that still names one of the eight, the names it may name, and why. The list only shrinks: a file
 * that no longer names an allowed name fails here until its entry goes.
 */
const ALLOWED: Readonly<Record<string, { readonly names: readonly string[]; readonly reason: string }>> = {
  "scripts/core-engine-prose.lists.json": {
    names: ["authSource"],
    reason: `the generated prose baseline quoting the governance vector script's line: ${GOVERNANCE}`,
  },
  "scripts/generate-governance-vectors.ts": {
    names: ["apiKeyId", "apiKeySecret", "authSource", "instanceName", "serviceName"],
    reason: `the vectors of the published governance contract v1: ${GOVERNANCE}`,
  },
  "src/hooks/use-connection-form.ts": { names: ["authMethod"], reason: SSH_TUNNEL },
  "src/hooks/use-connection-payload.ts": { names: ["authMethod"], reason: SSH_TUNNEL },
  "src/lib/db/provider-cache-key.ts": { names: ["authMethod"], reason: SSH_TUNNEL },
  "src/lib/db/tunnel-decision.ts": { names: ["authMethod"], reason: SSH_TUNNEL },
  "src/lib/governance/contract.ts": {
    names: ["apiKeyId", "apiKeySecret", "authSource", "instanceName", "serviceName"],
    reason: GOVERNANCE,
  },
  "src/lib/seed/kubernetes-discovery-contract.ts": { names: ["serviceName"], reason: KUBERNETES_SERVICE },
  "src/lib/seed/kubernetes-discovery-export.ts": { names: ["serviceName"], reason: KUBERNETES_SERVICE },
  "src/lib/seed/resource-discovery-kinds.ts": { names: ["serviceName"], reason: KUBERNETES_SERVICE },
  "src/lib/ssh/tunnel.ts": { names: ["authMethod"], reason: SSH_TUNNEL },
  "src/lib/storage/secret-fields.ts": { names: ["authMethod"], reason: SSH_TUNNEL },
  "src/lib/types.ts": { names: ["authMethod"], reason: SSH_TUNNEL },
};

/** The property names of the object literal a module's top-level `const` of that name is set to, read from its source. */
async function literalKeys(path: string, name: string): Promise<string[]> {
  const [file] = await parseSources([{ path, text: readFileSync(path, "utf8") }]);
  let found: ts.ObjectLiteralExpression | undefined;
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name) {
      const literal = (function inner(expression: ts.Node): ts.ObjectLiteralExpression | undefined {
        if (ts.isObjectLiteralExpression(expression)) return expression;
        return expression.forEachChild(inner);
      })(node);
      if (literal !== undefined) found = literal;
      return;
    }
    node.forEachChild(visit);
  };
  visit(file);
  if (found === undefined) throw new Error(`${path} sets no const ${name} to an object literal`);
  return found.properties.flatMap((property) =>
    !ts.isSpreadAssignment(property) &&
    property.name !== undefined &&
    (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))
      ? [property.name.text]
      : [],
  );
}

/** The one engine name type the eleven are, by the engine that declares each. */
type SingleEngineName = (typeof SINGLE_ENGINE_FIELDS)[keyof typeof SINGLE_ENGINE_FIELDS][number];

describe("control 3.41: no core table names a field one engine declares (#3309)", () => {
  test("none of the eleven is a key of core's field tables, the seed schema or the VS Code prompt table", async () => {
    const named = (keys: readonly string[]) => keys.filter((key) => SINGLE_ENGINE_NAMES.includes(key));
    expect(named(Object.keys(CONNECTION_FIELD_DESCRIPTORS))).toEqual([]);
    expect(named(Object.keys(CONNECTION_FIELDS))).toEqual([]);
    expect(named(Object.keys(SeedConnectionSchema.shape))).toEqual([]);
    expect(
      named(await literalKeys(join(ROOT, "vscode-extension/src/host/connections/field-prompts.ts"), "FIELD_PROMPTS")),
    ).toEqual([]);
  });

  test("none of the eleven is a member of the SDK's field name enums", () => {
    const schema = JSON.parse(readFileSync(sdkSchemaFile(ROOT), "utf8")) as {
      $defs: Record<string, { enum?: string[] }>;
    };
    for (const definition of ["fieldName", "secretFieldName", "identityFieldName", "publicFieldName"]) {
      const members = schema.$defs[definition]?.enum;
      if (members === undefined) throw new Error(`the manifest schema has no enum $defs/${definition}`);
      expect({ definition, named: members.filter((member) => SINGLE_ENGINE_NAMES.includes(member)) }).toEqual({
        definition,
        named: [],
      });
    }
  });

  test("DatabaseConnection types none of the eleven as a member", () => {
    // A type-level hold, read by the typecheck: a member of one of the eleven names makes the left side false.
    const typesNone: [Extract<keyof DatabaseConnection, SingleEngineName>] extends [never] ? true : false = true;
    expect(typesNone).toBe(true);
  });

  test("no scanned source names one of the eight distinctive names outside its allowance", () => {
    const words = new RegExp(`(?<![\\w$])(${DISTINCTIVE.join("|")})(?![\\w$])`, "g");
    const found: Record<string, string[]> = {};
    for (const path of trackedFiles(ROOT).filter((file) => SCANNED.some((tree) => file.startsWith(tree)))) {
      const names = new Set([...readFileSync(join(ROOT, path), "utf8").matchAll(words)].map((match) => match[1]));
      if (names.size > 0) found[path] = [...names].sort();
    }
    const allowed = Object.fromEntries(Object.entries(ALLOWED).map(([path, { names }]) => [path, [...names].sort()]));
    expect(found, "a field one engine declares lives in its package's manifest, never in core").toEqual(allowed);
  }, 60_000);
});
