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
import type { BundledEngineId } from "@/lib/db/engine-catalog/catalog.generated";
import {
  admittedFor,
  admittedManifest,
  type EditableEngine,
  packageRow,
  withDeclaredFields,
  withOperatorOnlyFields,
} from "../../helpers/package-catalog";

/**
 * The fields only one engine's provider reads are refused on every other type, at load by the seed schema and again by
 * the projection gate in `filterByRoles`. These cases hold today's answers; the last one holds that neither module
 * names the owning engine in a comparison, so the rows in SEED_ONLY_FIELDS, and a provider package engine's
 * `connection.seedOnly`, are the only place that fact lives.
 */

const OPCUA_SENTENCE = (field: string) =>
  `${field} is OPC UA only: no other engine's provider reads it, so this connection would be listed as carrying it and would not. Remove ${field} from this connection.`;

const API_KEY_PREFIX = "apiKeyId and apiKeySecret are Elasticsearch-only.";

describe("seed-only fields at load", () => {
  test("an OPC UA field on postgres is refused at its path", () => {
    // Parsed as a seed file's entry: OPC UA declares its client identity paths for itself, so the core connection schema
    // names them nowhere, and the file's schema of every bundled engine takes them to refuse them with OPC UA's sentence.
    for (const field of ["clientCertificatePath", "clientPrivateKeyPath"]) {
      const issues = seedFileIssues({ ...seedBase("postgres"), [field]: "/c" });
      expect(issues.map(({ path, message }) => ({ path, message }))).toEqual([
        { path: [field], message: OPCUA_SENTENCE(field) },
      ]);
    }
  });

  test("opcua carries all five of its fields with no seed-only issue", () => {
    // Parsed as a seed file's entry: OPC UA declares its mode and pin for itself, so only its file schema reads them.
    const issues = seedFileIssues({
      ...seedBase("opcua"),
      securityMode: "SignAndEncrypt",
      serverCertificateThumbprint: "a".repeat(64),
      securityPolicyUri: "http://opcfoundation.org/UA/SecurityPolicy#Basic256Sha256",
      clientCertificatePath: "/c",
      clientPrivateKeyPath: "/k",
    });
    expect(issues.filter((i) => i.message.includes("OPC UA only"))).toEqual([]);
  });

  test("the API key secret alone on opensearch is refused once at its path", () => {
    const issues = seedIssues({ ...seedBase("opensearch"), apiKeySecret: "s" });
    expect(issues).toHaveLength(1);
    expect(issues[0].path).toEqual(["apiKeySecret"]);
    expect(issues[0].message.startsWith(API_KEY_PREFIX)).toBe(true);
  });

  test("on mysql the OPC UA issue comes before the API key issue", () => {
    // Parsed as a seed file's entry: OPC UA declares its mode for itself, so the core connection schema names it nowhere.
    const issues = seedFileIssues({ ...seedBase("mysql"), securityMode: "None", apiKeyId: "k" });
    expect(issues.map((i) => i.path)).toEqual([["securityMode"], ["apiKeyId"]]);
    expect(issues[0].message).toBe(OPCUA_SENTENCE("securityMode"));
    expect(issues[1].message.startsWith(API_KEY_PREFIX)).toBe(true);
  });

  test("a seed carrying several engines' seed-only fields is refused in the catalog's id order, whatever order it lists them in", () => {
    // Listed against the id order of their engines, opcua then netconf, and elasticsearch's set row first. Parsed as a
    // seed file's entry: NETCONF declares its host key pin for itself, so the core connection schema names it nowhere,
    // and the file's schema of every bundled engine takes it to refuse it with NETCONF's sentence at its place.
    const parsed = SeedConfigSchema.safeParse({
      version: "1",
      connections: [{ ...seedBase("postgres"), apiKeyId: "k", securityMode: "None", hostKeyFingerprint: "SHA256:abc" }],
    });
    const issues = parsed.success ? [] : parsed.error.issues.map(({ path }) => ({ path: path.slice(2) }));
    expect(issues.map((i) => i.path)).toEqual([["hostKeyFingerprint"], ["securityMode"], ["apiKeyId"]]);
    const listed = ["elasticsearch", "netconf", "opcua"];
    expect(
      Object.keys(SEED_ONLY_FIELDS).filter(
        (type) => SEED_ONLY_FIELDS[type as BundledEngineId] !== null && listed.includes(type),
      ),
    ).toEqual(listed);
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
    // Beside a bundled engine's seed-only field, in the catalog's id order: acmeseedonly before opcua.
    expect(fileIssues({ ...seedBase("postgres"), securityMode: "None", plantedTag: tag })).toEqual([
      ["connections.0.plantedTag", ACME_SENTENCE("plantedTag")],
      ["connections.0.securityMode", OPCUA_SENTENCE("securityMode")],
    ]);
  });

  test("a package engine's seed-only row never refuses a field the seed's own engine reads", () => {
    // securityPolicyUri is a field OPC UA declares for itself and its own row names: a package engine that declares the
    // same name for itself, set only by its seeds, refuses it on no OPC UA seed.
    installOperatorOnly("acmeseedpolicy", ["securityPolicyUri"]);
    const policy = "http://opcfoundation.org/UA/SecurityPolicy#None";
    expect(fileIssues({ ...seedBase("opcua"), securityPolicyUri: policy })).toEqual([]);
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
    ({ id: "x", name: "X", type: "opensearch", host: "h", port: 9200, roles: ["*"], ...extra }) as SeedConnection;

  test("an in-memory opensearch seed with an API key id is refused", () => {
    expect(() => filterByRoles([inMemory({ apiKeyId: "k" })], ["admin"])).toThrow(
      'Seed connection "x" of type "opensearch" carries an Elasticsearch API key pair.',
    );
  });

  test("an empty API key id is not a pair", () => {
    expect(() => filterByRoles([inMemory({ apiKeyId: "" })], ["admin"])).not.toThrow();
  });
});

describe("no owning engine named in a comparison", () => {
  const OWNERS = new Set(["opcua", "elasticsearch"]);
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
