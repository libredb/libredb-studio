/**
 * SQLite's connection string: its record accepts the string although its provider's flag says false, because the
 * provider opens the string as the database file path, and a seed that names its file that way still loads. Each case
 * was SQLite's row of a shared census (tests/unit/db/connection-string-records.test.ts, tests/unit/seed/types.test.ts).
 */
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONNECTION_STRING_ACCEPTED } from "@/lib/db/compatibility";
import { createDatabaseProvider } from "@/lib/db/factory";
import { SeedConnectionSchema } from "@/lib/seed/types";
import { censusConnection } from "../../../helpers/census-connection";

const sqliteDir = mkdtempSync(join(tmpdir(), "libredb-connection-string-records-"));

afterAll(() => {
  rmSync(sqliteDir, { recursive: true, force: true });
});

describe("SQLite's connection string", () => {
  test("the record accepts the string although the provider's flag still says false", async () => {
    // If the flag is corrected to true, this fails: SQLite's census then states no disagreement, and the shared census
    // covers it.
    const provider = await createDatabaseProvider(censusConnection("sqlite"));
    expect(provider.getCapabilities().supportsConnectionString).toBe(false);
    expect(CONNECTION_STRING_ACCEPTED.sqlite).toBe(true);
  });

  test("a file: connection string with no database opens, and creates, the file it names", async () => {
    // The behaviour the record follows (sqlite.ts getDatabasePath): without it, the exception above would be a guess.
    const file = join(sqliteDir, "x.db");
    const provider = await createDatabaseProvider({
      id: "connection-string-sqlite",
      name: "Connection string sqlite",
      type: "sqlite",
      connectionString: `file:${file}`,
      createdAt: new Date(0),
    });
    await provider.connect();
    try {
      expect(existsSync(file)).toBe(true);
    } finally {
      await provider.disconnect();
    }
  });

  // design 3.9: sqlite's flag says false, but its provider opens the string as the database file path, so a
  // seed that works on main keeps working.
  test("SeedConnectionSchema still loads a sqlite seed whose connectionString names its database file", () => {
    const result = SeedConnectionSchema.safeParse({
      id: "app-file",
      name: "App file",
      type: "sqlite",
      connectionString: "file:/data/app.db",
      roles: ["admin"],
    });
    expect(result.success).toBe(true);
    expect(result.data?.connectionString).toBe("file:/data/app.db");
  });
});
