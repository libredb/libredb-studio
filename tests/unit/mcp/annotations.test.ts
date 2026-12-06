/**
 * The hints `inspect_schema` carries on one token's tools/list (#2252, part 3): the helper that reads the grant of
 * the engines a token reaches whose metadata read changes state.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { UnknownProviderError } from "@/lib/db/errors";
import { unknownTypeSentence } from "@/lib/db/type-id";
import { MCP_READ_ONLY_ANNOTATIONS } from "@/lib/mcp/output";
import { metadataReadAnnotations } from "@/lib/mcp/tools/annotations";
import type { DatabaseType } from "@/lib/types";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { servingCommittedPackages } from "../../helpers/committed-package-catalog";

// PostgreSQL is served from its provider package (#3177), as boot admits it: each case reads its engine from the
// package's committed manifest.
beforeAll(() => installServerCatalog(servingCommittedPackages("provider-postgres")));
afterAll(forgetServerCatalog);

const STATE_CHANGING = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;

describe("metadataReadAnnotations", () => {
  test("without a reach answers the read-only hints the full handler registers", () => {
    expect(metadataReadAnnotations()).toBe(MCP_READ_ONLY_ANNOTATIONS);
  });

  test("answers the read-only hints for an empty reach and for a reach of engines whose rows are false", () => {
    expect(metadataReadAnnotations(new Set())).toBe(MCP_READ_ONLY_ANNOTATIONS);
    // A reach of postgres, served from its provider package: no shipped type holds a false row since DuckDB's move into
    // its provider package, so the reach of two has no second engine (backlog PP398).
    expect(metadataReadAnnotations(new Set<DatabaseType>(["postgres"]))).toBe(MCP_READ_ONLY_ANNOTATIONS);
  });

  test("reads the grants of the reader it is given", () => {
    const changed =
      (change: Partial<Record<DatabaseType, boolean>>) =>
      (type: DatabaseType): { metadataReadChangesState: boolean } => ({
        metadataReadChangesState: change[type] ?? false,
      });
    expect(metadataReadAnnotations(new Set<DatabaseType>(["postgres"]), changed({ postgres: true }))).toEqual(
      STATE_CHANGING,
    );
    expect(
      metadataReadAnnotations(
        new Set<DatabaseType>(["databend", "libredb"]),
        changed({ databend: false, libredb: false }),
      ),
    ).toBe(MCP_READ_ONLY_ANNOTATIONS);
  });

  // A reach is built from listed connections MCP can serve, which leaves out a type that names no provider (FND-1); one
  // that holds such a type anyway is refused by name rather than read as a row of the table, inherited keys included.
  test("refuses a reach that holds a type that is no type id", () => {
    for (const type of ["acmefoo", "constructor"]) {
      expect(() => metadataReadAnnotations(new Set([type]) as ReadonlySet<DatabaseType>)).toThrow(UnknownProviderError);
      expect(() => metadataReadAnnotations(new Set(["postgres", type]) as ReadonlySet<DatabaseType>)).toThrow(
        unknownTypeSentence(type),
      );
    }
  });

  test("sets no idempotentHint in either answer", () => {
    expect(metadataReadAnnotations(new Set<DatabaseType>(["postgres"]))).not.toHaveProperty("idempotentHint");
    expect(
      metadataReadAnnotations(new Set<DatabaseType>(["postgres"]), () => ({ metadataReadChangesState: true })),
    ).not.toHaveProperty("idempotentHint");
  });
});
