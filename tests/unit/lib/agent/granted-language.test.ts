import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { grantedAgentLanguage } from "@/lib/agent/granted-language";
import { craftedCatalog } from "../../../helpers/package-catalog";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { servingCommittedPackages, withCatalogInPlaceOf } from "../../../helpers/committed-package-catalog";

// PostgreSQL is served from its provider package (#3177), as boot admits it: each case reads its engine from the
// package's committed manifest, and a crafted catalog is a crafted record of it. LibreDB's package is served beside it
// (#3182), so the language its data declares, libredbkv, is one agent mode holds a pack for.
const served = () => servingCommittedPackages("provider-postgres", "provider-libredb");
beforeAll(() => installServerCatalog(served()));
afterAll(forgetServerCatalog);

describe("grantedAgentLanguage", () => {
  test("an engine is read in the statement language its engine record grants", () => {
    expect(grantedAgentLanguage("postgres")).toBe("sql");
  });

  // Every legacy record grants a statement language since Snowflake, the last that granted none, moved into its
  // package (backlog PP392).

  test("the installed record is what is read, not Studio's tables", async () => {
    const language = await withCatalogInPlaceOf(
      served,
      craftedCatalog({ postgres: { statementLanguage: "libredbkv" } }, {}, served()),
      () => grantedAgentLanguage("postgres"),
    );

    expect<string | null>(language).toBe("libredbkv");
    expect(grantedAgentLanguage("postgres")).toBe("sql");
  });

  test("a granted language agent mode holds no pack for is refused by name, naming the engine and the language", async () => {
    const read = withCatalogInPlaceOf(
      served,
      craftedCatalog({ postgres: { statementLanguage: "acmeql" } }, {}, served()),
      () => grantedAgentLanguage("postgres"),
    );

    await expect(read).rejects.toThrow(
      'postgres is granted the statement language "acmeql", for which agent mode holds no pack',
    );
  });
});
