import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "@typescript/typescript6";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { filterByRoles } from "@/lib/seed/connection-filter";
import { resolveServedConnection, SeedConnectionError } from "@/lib/seed/resolve-connection";
import { SeedConfigSchema } from "@/lib/seed/types";
import type { DatabaseConnection } from "@/lib/types";
import { seedBase } from "../db/connection-string/fixtures";
import { admittedFor, admittedManifest, packageRow, withOperatorOnlyFields } from "../../helpers/package-catalog";
import { servingCommittedPackagesBeside } from "../../helpers/committed-package-catalog";
import { publishedEngineIds } from "../../helpers/served-subjects";

/**
 * The fields only one engine's provider reads are set only where that engine's record says. These cases hold today's
 * answers; the last one holds that neither seed module names an engine in a comparison, so a provider package engine's
 * `connection.seedOnly` is the only place that fact lives.
 */

// The refusal of a package engine's seed-only field on a bundled engine's seed, at load and at projection, left with
// LibreDB's move into its provider package (#3182): no engine is bundled, and a package engine's seed refuses a member
// its package does not declare by name, whoever's seed-only row names it (tests/unit/seed/types.test.ts). The bundled
// seed-only rows go with the legacy machinery (backlog PP398).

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
    // Another engine's seed carrying it was refused at its path in its owner's words by the bundled schema, which parses
    // no engine since LibreDB's move into its provider package (#3182): a package engine's seed refuses it as a member
    // its package does not declare (backlog PP398).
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
