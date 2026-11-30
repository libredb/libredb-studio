/**
 * libSQL's connection form, read through the dialog's config (`getDBConfig`) and the predicate the modal reads
 * (`takesConnectionField`); the rules over every engine are tests/unit/lib/db-ui-config.test.ts.
 */
import { expect, test } from "bun:test";
import { getDBConfig, takesConnectionField } from "@/lib/db-ui-config";

test("libSQL takes a user and no database", () => {
  // A user for sqld's HTTP Basic auth beside the token box; and the database IS the host.
  expect(takesConnectionField("libsql", "user")).toBe(true);
  expect(takesConnectionField("libsql", "database")).toBe(false);
  expect(takesConnectionField("libsql", "host")).toBe(true);
  expect(takesConnectionField("libsql", "password")).toBe(true);
});

test("libSQL names the user, because its transport sends one as HTTP Basic", () => {
  // Pinned by name: the transport reads `config.user` for a server started with SQLD_HTTP_AUTH, and a list without it
  // would leave that server reachable from the form only through sqld's lenient header parsing, which is the Redis ACL
  // user again.
  expect(getDBConfig("libsql").connectionFields).toContain("user");
});

test("libSQL declares when its Username box is filled, and labels and explains its token box", () => {
  const libsql = getDBConfig("libsql");
  expect(libsql).toMatchObject({
    label: "libSQL",
    defaultPort: "8080",
    showConnectionStringToggle: true,
    connectionFields: ["host", "port", "user", "password", "connectionString"],
  });
  expect(libsql.fieldHints).toEqual({
    user: "Only for a self-hosted libSQL server started with SQLD_HTTP_AUTH, which checks a user name and password as HTTP Basic: the Auth Token box then takes the password. Leave it empty for Turso Cloud and for a server that checks tokens.",
    password:
      "Turso Cloud mints this per database (`turso db tokens create`). A self-hosted libSQL server started without authentication takes none - leave it empty.",
  });
  // The words the dialog chose by type id before the entry declared them (engine contract, row 8).
  expect(libsql.fieldLabels).toEqual({ password: "Auth Token" });
});
