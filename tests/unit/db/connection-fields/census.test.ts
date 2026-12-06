/**
 * Studio's connection-field vocabulary, src/lib/db/connection-fields.ts, a module the seed loader can load: the closed
 * vocabulary of field names, the seed-only refusal writer, and an import graph that reaches neither React's icon set
 * nor src/lib/db-ui-config.ts.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import ts from "typescript";
import { CONNECTION_FIELD_DESCRIPTORS, type SeedOnlyFields, seedOnlyRefusal } from "@/lib/db/connection-fields";

const ROOT = join(import.meta.dir, "..", "..", "..", "..");
const MODULE = join(ROOT, "src/lib/db/connection-fields.ts");

/** Every specifier a module loads at run time: value imports and re-exports, never a type-only one. */
function valueImports(path: string): string[] {
  const file = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue;
    const specifier = statement.moduleSpecifier;
    if (specifier === undefined || !ts.isStringLiteral(specifier)) continue;
    if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause;
      if (clause?.isTypeOnly === true) continue;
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
function reachedSpecifiers(entry: string): string[] {
  const seen = new Set<string>();
  const specifiers = new Set<string>();
  const queue = [entry];
  while (queue.length > 0) {
    const path = queue.pop() as string;
    if (seen.has(path)) continue;
    seen.add(path);
    for (const specifier of valueImports(path)) {
      specifiers.add(specifier);
      const local = resolveLocal(path, specifier);
      if (local !== null) queue.push(local);
    }
  }
  return [...specifiers];
}

describe("the connection-field vocabulary (src/lib/db/connection-fields.ts)", () => {
  // Rows keeping today's lists had LibreDB's as their last row: no engine is served by the legacy path since its move
  // into its provider package (#3182), and the rows go with the legacy machinery (backlog PP398).

  test("no engine-only field name is in core's closed vocabulary", () => {
    // Each engine that takes a name of the dialog's vocabulary: its bundled package's manifest. A name one engine alone takes is engine knowledge in core; it leaves with its engine, as an engine's own
    // declared field. The list only shrinks.
    const takers = new Map<string, string[]>();
    const take = (id: string, fields: readonly string[]) => {
      for (const field of fields) takers.set(field, [...(takers.get(field) ?? []), id]);
    };
    const packages = join(ROOT, "packages");
    for (const directory of readdirSync(packages).filter((name) => name.startsWith("provider-"))) {
      const manifest = join(packages, directory, "libredb-provider.json");
      if (!existsSync(manifest)) continue;
      const { engines } = JSON.parse(readFileSync(manifest, "utf8")) as {
        engines: { id: string; connection: { fields: string[] } }[];
      };
      for (const engine of engines) take(engine.id, engine.connection.fields);
    }
    const single = Object.fromEntries(
      Object.keys(CONNECTION_FIELD_DESCRIPTORS)
        .filter((name) => takers.get(name)?.length === 1)
        .map((name) => [name, takers.get(name)?.[0]]),
    );
    expect(single).toEqual({
      authMethod: "snowflake",
      role: "snowflake",
      location: "bigquery",
      region: "s3",
      namespaces: "kubernetes",
      tlsServerName: "kubernetes",
      authSource: "mongodb",
      apiKeyId: "elasticsearch",
      apiKeySecret: "elasticsearch",
      localDataCenter: "cassandra",
      serviceName: "oracle",
      instanceName: "mssql",
    });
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

  test("its import graph reaches neither the icon set nor the dialog's table", () => {
    const reached = reachedSpecifiers(MODULE);
    expect(reached.filter((specifier) => specifier === "lucide-react" || specifier === "@/lib/db-ui-config")).toEqual(
      [],
    );
  });
});
