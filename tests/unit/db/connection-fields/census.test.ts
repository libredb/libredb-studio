/**
 * Each engine's connection fields and seed-only fields, projected from each engine's declaration into
 * src/lib/db/connection-fields.ts, a module the seed loader can load: one row per type-id in both records, the dialog's
 * table holding each row by reference, and an import graph that reaches neither React's icon set nor
 * src/lib/db-ui-config.ts. This census holds each projection to its own source, the engine's declaration, while the
 * behaviour those rows drive rests on tests/security/provider-trust-material.test.ts,
 * tests/security/provider-declared-fields.test.ts and the seed tests under tests/unit/seed/.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import ts from "typescript";
import { DB_UI_CONFIG } from "@/lib/db-ui-config";
import { EXTERNAL_DATABASE_TYPES } from "@/lib/db/compatibility";
import {
  CONNECTION_FIELD_DESCRIPTORS,
  CONNECTION_FIELDS,
  REFUSED_CONNECTION_FIELDS,
  SEED_ONLY_FIELDS,
  type SeedOnlyFields,
  seedOnlyProjectionRefusal,
  seedOnlyRefusal,
} from "@/lib/db/connection-fields";
import type { BundledEngineId } from "@/lib/db/engine-catalog/catalog.generated";
import { censusOf } from "../../../helpers/engine-census";
import { legacyEngineIds } from "../../../helpers/shipped-engines";
import { legacyRows } from "../../../helpers/legacy-rows";

const ROOT = join(import.meta.dir, "..", "..", "..", "..");
const MODULE = join(ROOT, "src/lib/db/connection-fields.ts");
const EVERY_TYPE = [...EXTERNAL_DATABASE_TYPES].sort();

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

describe("the connection-field records (src/lib/db/connection-fields.ts)", () => {
  test("each record has exactly one row per type-id", () => {
    expect(Object.keys(CONNECTION_FIELDS).sort()).toEqual(EVERY_TYPE);
    expect(Object.keys(SEED_ONLY_FIELDS).sort()).toEqual(EVERY_TYPE);
    expect(Object.keys(REFUSED_CONNECTION_FIELDS).sort()).toEqual(EVERY_TYPE);
  });

  test("the dialog's table holds each engine's row by reference, never a copy", () => {
    for (const id of EVERY_TYPE as BundledEngineId[]) {
      expect(legacyRows(DB_UI_CONFIG)[id].connectionFields).toBe(legacyRows(CONNECTION_FIELDS)[id]);
    }
  });

  // Rows keeping today's lists had LibreDB's as their last row: no engine is served by the legacy path since its move
  // into its provider package (#3182), and the rows go with the legacy machinery (backlog PP398).

  test("exactly the engines whose census states seed-only fields declare them", () => {
    const declared = (Object.keys(SEED_ONLY_FIELDS) as BundledEngineId[]).filter(
      (id) => legacyRows(SEED_ONLY_FIELDS)[id] !== null,
    );
    const stated = legacyEngineIds().filter((id) => censusOf(id).seedOnlyRefusals !== null);
    expect(declared.sort()).toEqual([...stated].sort());
    for (const id of declared) {
      expect({ id, fields: [...(legacyRows(SEED_ONLY_FIELDS)[id]?.fields ?? [])].map(String).sort() }).toEqual({
        id,
        fields: Object.keys(censusOf(id).seedOnlyRefusals ?? {}).sort(),
      });
    }
  });

  test("a seed-only field is in no other engine's connection fields, so no engine's seed is refused for its own box", () => {
    for (const [owner, row] of Object.entries(legacyRows(SEED_ONLY_FIELDS))) {
      if (row === null) continue;
      for (const [type, fields] of Object.entries(legacyRows(CONNECTION_FIELDS))) {
        if (type === owner) continue;
        expect({ type, shared: fields.filter((field) => row.fields.includes(field)) }).toEqual({ type, shared: [] });
      }
    }
  });

  test("no engine-only field name is in core's closed vocabulary", () => {
    // Each engine that takes a name of the dialog's vocabulary: its row of the dialog's table, or its bundled package's
    // manifest. A name one engine alone takes is engine knowledge in core; it leaves with its engine, as an engine's own
    // declared field. The list only shrinks.
    const takers = new Map<string, string[]>();
    const take = (id: string, fields: readonly string[]) => {
      for (const field of fields) takers.set(field, [...(takers.get(field) ?? []), id]);
    };
    for (const [id, fields] of Object.entries(legacyRows(CONNECTION_FIELDS))) take(id, fields);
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

  test("both records are frozen", () => {
    expect(Object.isFrozen(CONNECTION_FIELDS)).toBe(true);
    expect(Object.isFrozen(SEED_ONLY_FIELDS)).toBe(true);
    expect(Object.isFrozen(REFUSED_CONNECTION_FIELDS)).toBe(true);
    for (const row of Object.values(legacyRows(REFUSED_CONNECTION_FIELDS))) expect(Object.isFrozen(row)).toBe(true);
    // Each key is a connection field the dialog's descriptor table knows.
    for (const row of Object.values(legacyRows(REFUSED_CONNECTION_FIELDS))) {
      for (const key of Object.keys(row)) expect(Object.hasOwn(CONNECTION_FIELD_DESCRIPTORS, key)).toBe(true);
    }
  });

  test("a seed-only refusal writes each value in its place once, a value holding a placeholder or a replacement pattern included", () => {
    const row: SeedOnlyFields = {
      fields: ["registerMap"],
      kind: "each",
      refusal: "{field} and {field} again, but never {id} or {type}.",
      projectionRefusal: 'Seed "{id}" of "{type}", "{id}" again, never {field}.',
    };

    expect(seedOnlyRefusal(row, "registerMap")).toBe("registerMap and registerMap again, but never {id} or {type}.");
    expect(seedOnlyRefusal(row, "{field}$&$1$$")).toBe(
      "{field}$&$1$$ and {field}$&$1$$ again, but never {id} or {type}.",
    );
    expect(seedOnlyProjectionRefusal(row, "{type}$&", "{id}$'")).toBe(
      `Seed "{type}$&" of "{id}$'", "{type}$&" again, never {field}.`,
    );
    // A row that declares no projection refusal is refused by its fields' names when one is asked of it.
    const unprojected: SeedOnlyFields = {
      fields: ["acmeNoteOne", "acmeNoteTwo"] as unknown as SeedOnlyFields["fields"],
      kind: "each",
      refusal: "{field} is planted only.",
      projectionRefusal: null,
    };
    expect(() => seedOnlyProjectionRefusal(unprojected, "seed-one", "postgres")).toThrow(
      "The seed-only fields acmeNoteOne, acmeNoteTwo declare no projection refusal",
    );
  });

  test("a refused field is in no row of its own engine's connection fields or seed-only fields", () => {
    for (const id of EVERY_TYPE as BundledEngineId[]) {
      const declared: readonly string[] = [
        ...legacyRows(CONNECTION_FIELDS)[id],
        ...(legacyRows(SEED_ONLY_FIELDS)[id]?.fields ?? []),
      ];
      const both = Object.keys(legacyRows(REFUSED_CONNECTION_FIELDS)[id]).filter((field) => declared.includes(field));
      expect({ id, both }).toEqual({ id, both: [] });
    }
  });

  test("the refused fields and their sentences, named per engine", () => {
    const refusing = (EVERY_TYPE as BundledEngineId[])
      .filter((id) => Object.keys(legacyRows(REFUSED_CONNECTION_FIELDS)[id]).length > 0)
      .map((id) => [id, Object.keys(legacyRows(REFUSED_CONNECTION_FIELDS)[id])]);
    const stated = legacyEngineIds().flatMap((id) => {
      const refused = censusOf(id).refusedConnectionFields;
      return refused === null ? [] : [[id, Object.keys(refused)]];
    });
    // No legacy engine refuses a connection field since the search engines' move took the last; the equality below
    // still holds every census to the table.
    expect(Object.fromEntries(refusing)).toEqual(Object.fromEntries(stated));
    for (const id of EVERY_TYPE as BundledEngineId[]) {
      for (const [field, sentence] of Object.entries(legacyRows(REFUSED_CONNECTION_FIELDS)[id])) {
        expect({ id, field, sentence: typeof sentence }).toEqual({ id, field, sentence: "string" });
        expect((sentence as string).trim().length).toBeGreaterThan(0);
        expect((sentence as string).trim()).toBe(sentence as string);
      }
    }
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
