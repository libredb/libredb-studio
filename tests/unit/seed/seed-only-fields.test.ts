import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript/ast";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { filterByRoles } from "@/lib/seed/connection-filter";
import { resolveServedConnection, SeedConnectionError } from "@/lib/seed/resolve-connection";
import { SeedConfigSchema } from "@/lib/seed/types";
import type { DatabaseConnection } from "@/lib/types";
import { parseSources } from "../../../scripts/typescript-syntax.mjs";
import { seedBase } from "../db/connection-string/fixtures";
import { admittedFor, admittedManifest, packageRow, withOperatorOnlyFields } from "../../helpers/package-catalog";
import { servingCommittedPackagesBeside } from "../../helpers/committed-package-catalog";
import { publishedEngineIds } from "../../helpers/served-subjects";

/**
 * The fields only one engine's provider reads are set only where that engine's record says. These cases hold today's
 * answers; the last one holds that neither seed module names an engine in a comparison, so a provider package engine's
 * `connection.seedOnly` is the only place that fact lives.
 */

/**
 * A provider package engine states its seed-only fields in its manifest (`connection.seedOnly`), and the server's
 * catalog carries the row on the engine's record: its own seeds set them, and a connection a browser or a client
 * supplies is refused for them.
 */
describe("a provider package engine's seed-only fields on another engine's seed", () => {
  afterEach(() => {
    forgetServerCatalog();
  });

  /**
   * Installs a catalog serving one planted package engine that declares `fields` with no dialog, each identity and
   * granted, its seed-only row naming them.
   */
  const installOperatorOnly = (engineId: string, fields: readonly string[]) => {
    const pkg = admittedFor(`${engineId}-pkg`, admittedManifest(engineId, withOperatorOnlyFields(fields)));
    const granted = fields.map((field) => ({ field, class: "identity" as const }));
    // Beside LibreDB's package, which serves the other engine's connection (#3182).
    installServerCatalog(
      servingCommittedPackagesBeside(
        [pkg],
        [packageRow(pkg, engineId, { connectionFieldClasses: granted })],
        "provider-libredb",
      ),
    );
  };

  test("a seed-only field is the declaration's, and an inline connection setting one is refused", async () => {
    installOperatorOnly("acmeoperator", ["acmePolicy"]);
    const policy = `policy-${randomUUID()}`;
    // The operator's seed file sets it on its own engine's entry, and the listed copy carries it to the server.
    const loaded = SeedConfigSchema.safeParse({
      version: "1",
      connections: [{ ...seedBase("libredb"), type: "acmeoperator", acmePolicy: policy }],
    });
    expect(loaded.error?.issues).toBeUndefined();
    const [listed] = filterByRoles(loaded.data?.connections ?? [], ["admin"]);
    expect((listed as unknown as Record<string, unknown>).acmePolicy).toBe(policy);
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
    const other = { id: "inline", name: "Inline", type: "libredb", database: "/data/app.libredb", acmePolicy: policy };
    const { connection } = await resolveServedConnection(
      { connection: other as unknown as DatabaseConnection },
      { role: "admin", username: "test" },
    );
    expect(connection.type).toBe("libredb");
  });
  test("another engine's seed carrying them is refused once per field, in the sentence their package declares", () => {
    installOperatorOnly("acmeoperator", ["acmePolicy", "acmeZone"]);
    // Its seed-only row is an "each" row: one refusal per field present, at the field, with {field} written as the field.
    const loaded = SeedConfigSchema.safeParse({
      version: "1",
      connections: [
        {
          id: "app",
          name: "App",
          type: "libredb",
          database: "/data/app.libredb",
          roles: ["admin"],
          acmeZone: "z",
          acmePolicy: "p",
        },
      ],
    });
    expect(loaded.error?.issues.map((issue) => [issue.path.join("."), issue.message])).toEqual([
      ["connections.0.acmeZone", 'Seed connection "app": acmeZone is set only by the operator\'s seed file.'],
      ["connections.0.acmePolicy", 'Seed connection "app": acmePolicy is set only by the operator\'s seed file.'],
    ]);
  });
});

describe("no engine named in a comparison", () => {
  // No engine is bundled since LibreDB moved into its provider package (#3182), and a package engine states its seed-only
  // row in its manifest, so any engine may own one: every published engine id, read at run time, so none is named here
  // either.
  const OWNERS = new Set<string>(publishedEngineIds());
  if (OWNERS.size === 0) throw new Error("no engine is published: the scan would find nothing");
  const COMPARISONS = new Set([
    ts.SyntaxKind.EqualsEqualsEqualsToken,
    ts.SyntaxKind.ExclamationEqualsEqualsToken,
    ts.SyntaxKind.EqualsEqualsToken,
    ts.SyntaxKind.ExclamationEqualsToken,
  ]);

  const ownerLiterals = async (file: string): Promise<string[]> => {
    const path = join(import.meta.dir, "../../../src/lib/seed", file);
    const [source] = await parseSources([{ path, text: readFileSync(path, "utf8") }]);
    const found: string[] = [];
    const isOwner = (n: ts.Node) => ts.isStringLiteralLikeNode(n) && OWNERS.has(n.text);
    const visit = (node: ts.Node): void => {
      if (ts.isBinaryExpression(node) && COMPARISONS.has(node.operatorToken.kind)) {
        for (const side of [node.left, node.right]) if (isOwner(side)) found.push(side.getText(source));
      }
      if (ts.isCaseClause(node) && isOwner(node.expression)) found.push(node.expression.getText(source));
      node.forEachChild(visit);
    };
    visit(source);
    return found;
  };

  test.each(["types.ts", "connection-filter.ts"])("%s", async (file) => {
    expect(await ownerLiterals(file)).toEqual([]);
  });
});
