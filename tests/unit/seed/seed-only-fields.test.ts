import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { SEED_ONLY_FIELDS } from "@/lib/db/connection-fields";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { filterByRoles } from "@/lib/seed/connection-filter";
import { resolveServedConnection, SeedConnectionError } from "@/lib/seed/resolve-connection";
import { type SeedConnection, SeedConfigSchema } from "@/lib/seed/types";
import type { DatabaseConnection } from "@/lib/types";
import { seedBase, seedFileIssues, seedIssues } from "../db/connection-string/fixtures";
import {
  admittedFor,
  admittedManifest,
  type EditableEngine,
  API_KEY_PAIR_REFUSAL,
  packageRow,
  withApiKeyPair,
  withDeclaredFields,
  withEngineRecord,
  withOperatorOnlyFields,
} from "../../helpers/package-catalog";
import { LEGACY_STAND_IN } from "../../helpers/fake-legacy-provider";

/**
 * The fields only one engine's provider reads are refused on every other type, at load by the seed schema and again by
 * the projection gate in `filterByRoles`. These cases hold today's answers; the last one holds that neither module
 * names the owning engine in a comparison, so the rows in SEED_ONLY_FIELDS, and a provider package engine's
 * `connection.seedOnly`, are the only place that fact lives.
 */

/** A planted package engine that takes the API key pair and states it as its seed-only "set" row (`withApiKeyPair`). */
function keyPairPackage(engineId: string) {
  return admittedFor(`${engineId}-pkg`, admittedManifest(engineId, withApiKeyPair));
}

/** Installs a catalog serving the planted key pair engine `engineId` alone. */
function installKeyPair(engineId: string): void {
  const pkg = keyPairPackage(engineId);
  installServerCatalog(
    composeServerCatalog([pkg], [], STUDIO_GRANT_REGISTER.withPackageRows([packageRow(pkg, engineId)])),
  );
}

describe("seed-only fields at load", () => {
  afterEach(() => {
    forgetServerCatalog();
  });

  test("one half of a package engine's seed-only pair alone on another engine is refused once at its path", () => {
    installKeyPair("acmekeypair");
    const issues = seedIssues({ ...seedBase("postgres"), apiKeySecret: "s" });
    expect(issues).toEqual([{ path: ["apiKeySecret"], message: API_KEY_PAIR_REFUSAL }]);
  });
});

/**
 * A provider package engine states its seed-only fields in its manifest (`connection.seedOnly`), and the server's
 * catalog carries the row on the engine's record. A bundled engine's seed is refused for such a field as it is for a
 * bundled engine's row, once the catalog serving the package is installed, and never for a field its own engine reads.
 */
describe("a provider package engine's seed-only fields on another engine's seed", () => {
  const ACME_SENTENCE = (field: string) =>
    `${field} is Acme only: no other engine's provider reads it. Remove ${field} from this connection.`;

  /** Installs a catalog serving one planted package engine whose seed-only row names `fields`. */
  const installSeedOnly = (engineId: string, fields: readonly string[], declared: readonly string[]) => {
    const edit = (engine: EditableEngine) => {
      withDeclaredFields(declared.map((name) => ({ name, class: "identity" as const, cacheKey: false })))(engine);
      engine.connection.seedOnly = {
        fields: [...fields],
        scope: "each",
        refusal: "{field} is Acme only: no other engine's provider reads it. Remove {field} from this connection.",
        projectionRefusal: null,
      };
    };
    const pkg = admittedFor(`${engineId}-pkg`, admittedManifest(engineId, edit));
    const granted = declared.map((field) => ({ field, class: "identity" as const }));
    const register = STUDIO_GRANT_REGISTER.withPackageRows([
      packageRow(pkg, engineId, { connectionFieldClasses: granted }),
    ]);
    installServerCatalog(composeServerCatalog([pkg], [], register));
  };

  const fileIssues = (connection: Record<string, unknown>) => {
    const parsed = SeedConfigSchema.safeParse({ version: "1", connections: [connection] });
    return parsed.success ? [] : parsed.error.issues.map(({ path, message }) => [path.join("."), message]);
  };

  afterEach(() => {
    forgetServerCatalog();
  });

  test("a bundled engine's seed carrying a package engine's seed-only field is refused at its path in the package's words", () => {
    installSeedOnly("acmeseedonly", ["plantedTag"], ["plantedTag"]);
    const tag = `tag-${randomUUID()}`;
    expect(fileIssues({ ...seedBase("postgres"), plantedTag: tag })).toEqual([
      ["connections.0.plantedTag", ACME_SENTENCE("plantedTag")],
    ]);
  });

  /** A planted package engine whose seed-only "each" row names its one declared field `field`. */
  const eachPackage = (engineId: string, field: string) =>
    admittedFor(
      `${engineId}-pkg`,
      admittedManifest(engineId, (engine) => {
        withDeclaredFields([{ name: field, class: "identity", cacheKey: false }])(engine);
        engine.connection.seedOnly = {
          fields: [field],
          scope: "each",
          refusal: "{field} is Acme only: no other engine's provider reads it. Remove {field} from this connection.",
          projectionRefusal: null,
        };
      }),
    );

  test("on postgres a package engine's seed-only issue comes before a set row's issue", () => {
    // The "each" rows are refused before the "set" rows, so a package engine's field keeps its place before the
    // planted key pair engine's set row, whatever order the entry lists them in and whatever the engines' ids.
    const each = eachPackage("acmeseedonly", "plantedTag");
    const pair = keyPairPackage("acmekeypair");
    const register = STUDIO_GRANT_REGISTER.withPackageRows([
      packageRow(each, "acmeseedonly", { connectionFieldClasses: [{ field: "plantedTag", class: "identity" }] }),
      packageRow(pair, "acmekeypair"),
    ]);
    installServerCatalog(composeServerCatalog([pair, each], [], register));
    const issues = seedFileIssues({ ...seedBase("postgres"), apiKeyId: "k", plantedTag: `tag-${randomUUID()}` });
    expect(issues.map((i) => i.path)).toEqual([["plantedTag"], ["apiKeyId"]]);
    expect(issues.map((i) => i.message)).toEqual([ACME_SENTENCE("plantedTag"), API_KEY_PAIR_REFUSAL]);
  });

  test("a seed carrying several engines' seed-only fields is refused in the catalog's id order, whatever order it lists them in", () => {
    // Two planted package engines, acmeseedone and acmeseedtwo, each with a seed-only field, listed against the id
    // order of their engines, and the planted key pair engine's set row last, though its id sorts first.
    const one = eachPackage("acmeseedone", "plantedOne");
    const two = eachPackage("acmeseedtwo", "plantedTwo");
    const pair = keyPairPackage("acmekeypair");
    const register = STUDIO_GRANT_REGISTER.withPackageRows([
      packageRow(one, "acmeseedone", { connectionFieldClasses: [{ field: "plantedOne", class: "identity" }] }),
      packageRow(two, "acmeseedtwo", { connectionFieldClasses: [{ field: "plantedTwo", class: "identity" }] }),
      packageRow(pair, "acmekeypair"),
    ]);
    installServerCatalog(composeServerCatalog([two, pair, one], [], register));
    const parsed = SeedConfigSchema.safeParse({
      version: "1",
      connections: [{ ...seedBase("postgres"), apiKeyId: "k", plantedTwo: "b", plantedOne: "a" }],
    });
    const issues = parsed.success ? [] : parsed.error.issues.map(({ path }) => ({ path: path.slice(2) }));
    expect(issues.map((i) => i.path)).toEqual([["plantedOne"], ["plantedTwo"], ["apiKeyId"]]);
  });

  test("a package engine's seed-only row never refuses a field the seed's own engine reads", () => {
    // The stand-in's record is crafted to state a seed-only row of its own naming a field, and a planted package engine
    // declares the same name for itself, set only by its seeds: the package's row refuses it on no seed of the
    // stand-in, whose own engine reads it.
    const shared = "acmeSharedPolicy";
    const pkg = admittedFor("acmeseedpolicy-pkg", admittedManifest("acmeseedpolicy", withOperatorOnlyFields([shared])));
    const register = STUDIO_GRANT_REGISTER.withPackageRows([
      packageRow(pkg, "acmeseedpolicy", { connectionFieldClasses: [{ field: shared, class: "identity" }] }),
    ]);
    installServerCatalog(
      withEngineRecord(composeServerCatalog([pkg], [], register), LEGACY_STAND_IN.type, (engine) => ({
        ...engine,
        connection: Object.freeze({
          ...engine.connection,
          seedOnly: Object.freeze({
            fields: Object.freeze([shared]) as never,
            kind: "each" as const,
            refusal: "{field} is the stand-in's only.",
            projectionRefusal: null,
          }),
        }),
      })),
    );
    const policy = `policy-${randomUUID()}`;
    expect(fileIssues({ ...seedBase(LEGACY_STAND_IN.type), [shared]: policy })).toEqual([]);
    // A seed of an engine that reads no such field is refused for it, by both rows.
    const libredb = {
      id: "test-libredb",
      name: "Test LibreDB",
      type: "libredb",
      database: "/srv/orders.libredb",
      roles: ["admin"],
    };
    expect(fileIssues({ ...libredb, [shared]: policy }).map(([path]) => path)).toEqual([
      `connections.0.${shared}`,
      `connections.0.${shared}`,
    ]);
  });

  /**
   * Installs a catalog serving one planted package engine that declares `fields` with no dialog, each identity and
   * granted, its seed-only row naming them.
   */
  const installOperatorOnly = (engineId: string, fields: readonly string[]) => {
    const pkg = admittedFor(`${engineId}-pkg`, admittedManifest(engineId, withOperatorOnlyFields(fields)));
    const granted = fields.map((field) => ({ field, class: "identity" as const }));
    const register = STUDIO_GRANT_REGISTER.withPackageRows([
      packageRow(pkg, engineId, { connectionFieldClasses: granted }),
    ]);
    installServerCatalog(composeServerCatalog([pkg], [], register));
  };

  test("a seed-only field is the declaration's, and an inline connection setting one is refused", async () => {
    installOperatorOnly("acmeoperator", ["acmePolicy"]);
    const policy = `policy-${randomUUID()}`;
    // The operator's seed file sets it on its own engine's entry, and the listed copy carries it to the server.
    const loaded = SeedConfigSchema.safeParse({
      version: "1",
      connections: [{ ...seedBase("postgres"), type: "acmeoperator", acmePolicy: policy }],
    });
    expect(loaded.error?.issues).toBeUndefined();
    const [listed] = filterByRoles(loaded.data?.connections ?? [], ["admin"]);
    expect((listed as unknown as Record<string, unknown>).acmePolicy).toBe(policy);
    // Another engine's seed carrying it is refused at its path, in its owner's words.
    expect(fileIssues({ ...seedBase("postgres"), acmePolicy: policy })).toEqual([
      ["connections.0.acmePolicy", "acmePolicy is set only by the operator's seed file."],
    ]);
    // A connection a browser or a client supplies that sets it is refused by name, in core's one sentence, whatever it
    // holds; an engine that does not declare the name is not refused for it.
    for (const value of [policy, "", null]) {
      const inline = { id: "inline", name: "Inline", type: "acmeoperator", host: "h", acmePolicy: value };
      // oxlint-disable-next-line no-await-in-loop -- each refusal is read before the next request.
      const refused = await resolveServedConnection(
        { connection: inline as unknown as DatabaseConnection },
        { role: "admin", username: "test" },
      ).then(
        () => null,
        (error: unknown) => error,
      );
      expect(refused).toBeInstanceOf(SeedConnectionError);
      expect(refused).toMatchObject({
        statusCode: 400,
        message:
          "acmePolicy is set only on a seed connection, by the operator's seed file: a connection a browser or a client supplies cannot set it. Remove acmePolicy from this connection.",
      });
    }
    const other = { id: "inline", name: "Inline", type: "postgres", host: "h", acmePolicy: policy };
    const { connection } = await resolveServedConnection(
      { connection: other as unknown as DatabaseConnection },
      { role: "admin", username: "test" },
    );
    expect(connection.type).toBe("postgres");
  });
});

describe("seed-only fields at projection", () => {
  const inMemory = (extra: Partial<SeedConnection>): SeedConnection =>
    ({ id: "x", name: "X", type: "postgres", host: "h", port: 5432, roles: ["*"], ...extra }) as SeedConnection;

  afterEach(() => {
    forgetServerCatalog();
  });

  test("an in-memory seed of another engine with a package engine's seed-only field is refused in its projection words", () => {
    installKeyPair("acmekeypair");
    expect(() => filterByRoles([inMemory({ apiKeyId: "k" })], ["admin"])).toThrow(
      'Seed connection "x" of type "postgres" carries an Acme Key API key pair.',
    );
  });

  test("an empty API key id is not a pair", () => {
    installKeyPair("acmekeypair");
    expect(() => filterByRoles([inMemory({ apiKeyId: "" })], ["admin"])).not.toThrow();
  });
});

describe("no engine named in a comparison", () => {
  // No bundled engine states a seed-only row since Elasticsearch moved into its provider package, and a package engine
  // states its own in its manifest, so any engine may own one: every bundled engine id, read at run time, so none is
  // named here either.
  const OWNERS = new Set<string>(Object.keys(SEED_ONLY_FIELDS));
  if (OWNERS.size === 0) throw new Error("SEED_ONLY_FIELDS is keyed by no engine: the scan would find nothing");
  const COMPARISONS = new Set([
    ts.SyntaxKind.EqualsEqualsEqualsToken,
    ts.SyntaxKind.ExclamationEqualsEqualsToken,
    ts.SyntaxKind.EqualsEqualsToken,
    ts.SyntaxKind.ExclamationEqualsToken,
  ]);

  const ownerLiterals = (file: string): string[] => {
    const path = join(import.meta.dir, "../../../src/lib/seed", file);
    const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
    const found: string[] = [];
    const isOwner = (n: ts.Node) => ts.isStringLiteralLike(n) && OWNERS.has(n.text);
    const visit = (node: ts.Node): void => {
      if (ts.isBinaryExpression(node) && COMPARISONS.has(node.operatorToken.kind)) {
        for (const side of [node.left, node.right]) if (isOwner(side)) found.push(side.getText(source));
      }
      if (ts.isCaseClause(node) && isOwner(node.expression)) found.push(node.expression.getText(source));
      ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
  };

  test.each(["types.ts", "connection-filter.ts"])("%s", (file) => {
    expect(ownerLiterals(file)).toEqual([]);
  });
});
