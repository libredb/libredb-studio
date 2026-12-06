import { describe, test, expect } from "bun:test";
import { parseConnectionString, detectConnectionStringType, ENGINE_URI_SCHEMES } from "@/lib/connection-string-parser";

// ─── parseConnectionString ──────────────────────────────────────────────────

/*
  PostgreSQL's paste reader, its libpq keywords, its sslmode reading and its scheme spellings left with PostgreSQL for
  its provider package (#3177), whose own paste reader Studio's server runs, and its cases with it
  (packages/provider-postgres/tests/unit/paste.test.ts); the trim of a pasted text was held only on a PostgreSQL URL here, and no engine left on the legacy path is free to stand in.
  The case-insensitive scheme of #1916 is Studio's reader's, held over a planted URL form in declared-url-form.test.ts.
*/
describe("parseConnectionString", () => {
  // ── Apache Druid: deliberately no scheme (issue #265) ───────────────────

  describe("Druid has no connection-string form", () => {
    // Druid's capabilities set supportsConnectionString: false and its UI config sets
    // showConnectionStringToggle: false, so nothing in the product ever produces or
    // consumes a Druid URI. There is no convention to parse either: Druid's own JDBC
    // driver addresses Avatica (jdbc:avatica:remote:url=http://host:8888/druid/v2/sql/avatica/),
    // which is not a URL this parser could round-trip into host/port/user/password.
    // These tests pin that absence so a future reader does not read it as an omission.
    test("does not invent a druid:// scheme", () => {
      expect(parseConnectionString("druid://localhost:8888")).toBeNull();
      expect(detectConnectionStringType("druid://localhost:8888")).toBeNull();
    });
  });

  // ── Trino: deliberately no scheme (issue #424 Phase 2) ──────────────────

  describe("Trino has no connection-string form", () => {
    // Trino DOES have a canonical URL - `jdbc:trino://host:port/catalog/schema` - and
    // that is exactly why nothing was added here: it is a JDBC URL, not a URI this
    // parser's `new URL()` path can read, and stripping the `jdbc:` prefix to make it
    // one would invent a scheme no Trino tool emits. The provider's capabilities say
    // supportsConnectionString: false and its UI config says
    // showConnectionStringToggle: false, so nothing in the product produces one either.
    test("does not invent a trino:// scheme", () => {
      expect(parseConnectionString("trino://localhost:8080/tpch")).toBeNull();
      expect(detectConnectionStringType("trino://localhost:8080/tpch")).toBeNull();
    });

    test("does not read Trino's own JDBC URL", () => {
      expect(parseConnectionString("jdbc:trino://localhost:8080/tpch/sf1")).toBeNull();
      expect(detectConnectionStringType("jdbc:trino://localhost:8080/tpch/sf1")).toBeNull();
    });
  });

  // ── Cassandra: deliberately no scheme (issue #424 Phase 4) ──────────────

  describe("Cassandra has no connection-string form", () => {
    // The driver takes contact points plus a REQUIRED `localDataCenter`, and no URI
    // convention in use carries the second - so any `cassandra://` form this parser
    // read would drop the one field without which the driver refuses to connect. The
    // provider says supportsConnectionString: false and its UI config says
    // showConnectionStringToggle: false, so nothing in the product produces one either.
    test("does not invent a cassandra:// scheme", () => {
      expect(parseConnectionString("cassandra://localhost:9042/probe")).toBeNull();
      expect(detectConnectionStringType("cassandra://localhost:9042/probe")).toBeNull();
    });

    test("cassandra is absent from the published scheme map", () => {
      expect(ENGINE_URI_SCHEMES.cassandra).toBeUndefined();
    });
  });

  // ── Edge cases ──────────────────────────────────────────────────────────

  describe("edge cases", () => {
    test("returns null for empty string", () => {
      expect(parseConnectionString("")).toBeNull();
    });

    test("returns null for whitespace only", () => {
      expect(parseConnectionString("   ")).toBeNull();
    });

    test("returns null for unknown protocol", () => {
      expect(parseConnectionString("ftp://host/path")).toBeNull();
    });

    test("returns null for plain text", () => {
      expect(parseConnectionString("just some random text")).toBeNull();
    });
  });
});

// ─── detectConnectionStringType ─────────────────────────────────────────────

describe("detectConnectionStringType", () => {
  test("returns null for unknown protocol", () => {
    expect(detectConnectionStringType("ftp://host")).toBeNull();
  });

  test("returns null for empty string", () => {
    expect(detectConnectionStringType("")).toBeNull();
  });

  test("returns null for whitespace-only input", () => {
    expect(detectConnectionStringType("   ")).toBeNull();
  });
});

// ─── Additional generic URL edge cases ──────────────────────────────────────

describe("parseConnectionString: generic URL edge cases", () => {
  test("malformed generic URL triggers catch block and returns null", () => {
    // Invalid URL that will throw in new URL()
    const result = parseConnectionString("postgres://:::invalid");
    expect(result).toBeNull();
  });
});
