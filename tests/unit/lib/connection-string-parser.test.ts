import { describe, test, expect } from "bun:test";
import {
  parseConnectionString,
  detectConnectionStringType,
  ENGINE_URI_SCHEMES,
  SNOWFLAKE_PASTE_SENTENCES,
} from "@/lib/connection-string-parser";
import { getDBConfig } from "@/lib/db-ui-config";
import type { SSLMode } from "@/lib/types";

// ─── parseConnectionString ──────────────────────────────────────────────────

describe("parseConnectionString", () => {
  // ── PostgreSQL ──────────────────────────────────────────────────────────

  describe("postgres:// URLs", () => {
    test("parses full postgres URL", () => {
      const result = parseConnectionString("postgres://admin:secret@localhost:5432/mydb");
      expect(result).not.toBeNull();
      expect(result!.type).toBe("postgres");
      expect(result!.host).toBe("localhost");
      expect(result!.port).toBe("5432");
      expect(result!.user).toBe("admin");
      expect(result!.password).toBe("secret");
      expect(result!.database).toBe("mydb");
    });

    test("parses postgresql:// URL", () => {
      const result = parseConnectionString("postgresql://user:pass@db.example.com:5432/appdb");
      expect(result).not.toBeNull();
      expect(result!.type).toBe("postgres");
      expect(result!.host).toBe("db.example.com");
      expect(result!.port).toBe("5432");
      expect(result!.database).toBe("appdb");
    });

    test("uses default port 5432 when port is omitted", () => {
      const result = parseConnectionString("postgres://user:pass@host/db");
      expect(result!.port).toBe("5432");
    });

    test("handles missing database", () => {
      const result = parseConnectionString("postgres://user:pass@host:5432");
      expect(result!.database).toBeUndefined();
    });

    test("handles missing credentials", () => {
      const result = parseConnectionString("postgres://host:5432/db");
      expect(result!.user).toBeUndefined();
      expect(result!.password).toBeUndefined();
      expect(result!.host).toBe("host");
      expect(result!.database).toBe("db");
    });

    test("decodes URL-encoded username and password", () => {
      const result = parseConnectionString("postgres://user%40name:p%40ss%23word@host/db");
      expect(result!.user).toBe("user@name");
      expect(result!.password).toBe("p@ss#word");
    });

    test("percent-decodes the database name, and keeps a broken escape as written", () => {
      expect(parseConnectionString("postgres://us%3Aer:pw@host:5432/my%20db")!.database).toBe("my db");
      expect(parseConnectionString("postgres://u:pw@h:5432/%E5%9C%A8")!.database).toBe("在");
      expect(parseConnectionString("postgres://u:pw@h:5432/my%ZZdb")!.database).toBe("my%ZZdb");
      expect(parseConnectionString("postgres://u:pw@host:5432/")!.database).toBeUndefined();
    });
  });

  describe("postgres:// URL query parameters (libpq keywords)", () => {
    test("reads host, port, user and password from the query string", () => {
      const result = parseConnectionString("postgres:///app?host=db.example.com&port=6543&user=alice&password=secret");
      expect(result!.host).toBe("db.example.com");
      expect(result!.port).toBe("6543");
      expect(result!.user).toBe("alice");
      expect(result!.password).toBe("secret");
      expect(result!.database).toBe("app");
    });

    test("query parameters fill in fields the authority left out", () => {
      const result = parseConnectionString("postgres://localhost/app?user=alice");
      expect(result!.host).toBe("localhost");
      expect(result!.user).toBe("alice");
    });

    test("dbname= overrides the path database the way libpq does", () => {
      const result = parseConnectionString("postgres://alice@localhost/app?dbname=other");
      expect(result!.database).toBe("other");
    });

    test("query parameters override the authority the way libpq does", () => {
      const result = parseConnectionString("postgres://bob@db1.example.com:5432/app?host=db2.example.com&user=alice");
      expect(result!.host).toBe("db2.example.com");
      expect(result!.user).toBe("alice");
      expect(result!.port).toBe("5432");
    });

    test("query parameter values keep their percent-encoding as typed", () => {
      const result = parseConnectionString("postgres:///app?user=us%3Aer&password=pa%24%24word0");
      expect(result!.user).toBe("us:er");
      expect(result!.password).toBe("pa$$word0");
    });

    test("a double-encoded value stays double-encoded, not decoded twice", () => {
      const result = parseConnectionString("postgres:///app?password=literal%252Fvalue");
      expect(result!.password).toBe("literal%2Fvalue");
    });

    test("a plus in a query parameter value is a literal plus", () => {
      const result = parseConnectionString("postgres:///app?password=pa+ss");
      expect(result!.password).toBe("pa+ss");
    });

    test("a percent-encoded UTF-8 value decodes to the typed character", () => {
      const result = parseConnectionString("postgres:///app?user=us%C3%A9r");
      expect(result!.user).toBe("usér");
    });

    test("repeated query keys use the last value", () => {
      const result = parseConnectionString("postgres:///app?host=db1.example.com&host=db2.example.com");
      expect(result!.host).toBe("db2.example.com");
    });

    test("an empty last value still replaces an earlier one", () => {
      const result = parseConnectionString("postgres:///app?password=old&password=");
      expect(result!.password).toBe("");
    });

    test("a percent-encoded keyword name is decoded", () => {
      const result = parseConnectionString("postgres:///app?ho%73t=db.example.com");
      expect(result!.host).toBe("db.example.com");
    });

    test("an authority with only a userinfo and no host parses", () => {
      const result = parseConnectionString("postgresql://@/app?host=db.example.com&user=alice&password=secret");
      expect(result!.host).toBe("db.example.com");
      expect(result!.user).toBe("alice");
      expect(result!.password).toBe("secret");
      expect(result!.database).toBe("app");
    });

    test("a userinfo-only authority falls back to localhost like the empty form", () => {
      const result = parseConnectionString("postgres://alice@/app");
      expect(result!.host).toBe("localhost");
      expect(result!.user).toBe("alice");
    });
  });

  // ── MySQL ───────────────────────────────────────────────────────────────

  describe("mysql:// URLs", () => {
    test("parses full mysql URL", () => {
      const result = parseConnectionString("mysql://root:password@127.0.0.1:3306/testdb");
      expect(result).not.toBeNull();
      expect(result!.type).toBe("mysql");
      expect(result!.host).toBe("127.0.0.1");
      expect(result!.port).toBe("3306");
      expect(result!.user).toBe("root");
      expect(result!.database).toBe("testdb");
    });

    test("uses default port 3306 when port is omitted", () => {
      const result = parseConnectionString("mysql://root:pass@host/db");
      expect(result!.port).toBe("3306");
    });

    test("handles mysql URL without credentials", () => {
      const result = parseConnectionString("mysql://host:3307/db");
      expect(result!.user).toBeUndefined();
      expect(result!.password).toBeUndefined();
      expect(result!.port).toBe("3307");
    });

    test("percent-decodes a non-ASCII database name", () => {
      const result = parseConnectionString("mysql://u:pw@h:3306/caf%C3%A9");
      expect(result!.database).toBe("café");
    });
  });

  // ── Oracle ──────────────────────────────────────────────────────────────

  describe("oracle:// URLs", () => {
    test("parses oracle URL", () => {
      const result = parseConnectionString("oracle://sys:oracle@dbhost:1521/orcl");
      expect(result).not.toBeNull();
      expect(result!.type).toBe("oracle");
      expect(result!.host).toBe("dbhost");
      expect(result!.port).toBe("1521");
      expect(result!.user).toBe("sys");
      expect(result!.database).toBe("orcl");
    });

    test("uses default port 1521 when omitted", () => {
      const result = parseConnectionString("oracle://user:pass@host/db");
      expect(result!.port).toBe("1521");
    });
  });

  // ── Db2 LUW (#786) ──────────────────────────────────────────────────────

  describe("db2:// URLs", () => {
    test("parses a db2 URL into its fields", () => {
      const result = parseConnectionString("db2://db2inst1:secret@db2host:50001/TESTDB");
      expect(result).not.toBeNull();
      expect(result!.type).toBe("db2");
      expect(result!.host).toBe("db2host");
      expect(result!.port).toBe("50001");
      expect(result!.user).toBe("db2inst1");
      expect(result!.password).toBe("secret");
      expect(result!.database).toBe("TESTDB");
      // A plain URL says nothing about TLS, so it leaves the form's mode alone.
      expect(result!.sslMode).toBeUndefined();
      expect(result!.unmappedTLSParam).toBeUndefined();
    });

    test("uses default port 50000 when omitted", () => {
      expect(parseConnectionString("db2://user:pass@host/SAMPLE")!.port).toBe("50000");
    });

    // `verify-system`, not `require`, by D26's rule and the Db2 provider's own: without verified
    // TLS the password can reach a server that impersonates the host, so TLS is verified unless a reader
    // chooses otherwise in the panel. A self-hosted Db2 with a private CA then fails closed on the
    // chain, and its CA certificate is what the panel asks for.
    test.each(["ssl=true", "ssl=1", "ssl=TRUE", "security=SSL", "security=ssl", "Security=SSL"])(
      "?%s asks for verified TLS",
      (query) => {
        const result = parseConnectionString(`db2://u:p@host:50001/TESTDB?${query}`);
        expect(result!.sslMode).toBe("verify-system");
        expect(result!.unmappedTLSParam).toBeUndefined();
      },
    );

    test.each(["ssl=false", "ssl=0"])("?%s asks for plaintext", (query) => {
      const result = parseConnectionString(`db2://u:p@host/TESTDB?${query}`);
      expect(result!.sslMode).toBe("disable");
    });

    test("an unknown value is reported rather than guessed", () => {
      expect(parseConnectionString("db2://u:p@host/TESTDB?ssl=maybe")!.unmappedTLSParam).toBe("ssl=maybe");
      expect(parseConnectionString("db2://u:p@host/TESTDB?security=CLEARTEXT")!.unmappedTLSParam).toBe(
        "security=CLEARTEXT",
      );
    });

    test("db2 publishes its scheme", () => {
      expect(ENGINE_URI_SCHEMES.db2).toBe("db2");
    });
  });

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

    test("trims whitespace before parsing", () => {
      const result = parseConnectionString("  postgres://user:pass@host/db  ");
      expect(result).not.toBeNull();
      expect(result!.type).toBe("postgres");
    });

    test("handles URL with special characters in password", () => {
      const result = parseConnectionString("mysql://root:%23pass%25word@host/db");
      expect(result!.password).toBe("#pass%word");
    });
  });
});

// ─── detectConnectionStringType ─────────────────────────────────────────────

describe("detectConnectionStringType", () => {
  test("detects db2://", () => {
    expect(detectConnectionStringType("db2://host")).toBe("db2");
  });

  test("detects postgres://", () => {
    expect(detectConnectionStringType("postgres://host")).toBe("postgres");
  });

  test("detects postgresql://", () => {
    expect(detectConnectionStringType("postgresql://host")).toBe("postgres");
  });

  test("detects mysql://", () => {
    expect(detectConnectionStringType("mysql://host")).toBe("mysql");
  });

  test("detects oracle://", () => {
    expect(detectConnectionStringType("oracle://host")).toBe("oracle");
  });

  test("returns null for unknown protocol", () => {
    expect(detectConnectionStringType("ftp://host")).toBeNull();
  });

  test("returns null for empty string", () => {
    expect(detectConnectionStringType("")).toBeNull();
  });

  test("is case insensitive", () => {
    expect(detectConnectionStringType("POSTGRES://host")).toBe("postgres");
    expect(detectConnectionStringType("MySQL://host")).toBe("mysql");
  });

  test("trims whitespace before detecting", () => {
    expect(detectConnectionStringType("  postgres://host  ")).toBe("postgres");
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

// ─── TLS carried in the query string ────────────────────────────────────────

// Measured 2026-08-25 against the live engines, and the two measurements are why the
// opportunistic values below are refused rather than mapped:
//   postgres 18, no server certificate:
//     ?sslmode=prefer  -> connects, pg_stat_ssl.ssl = f  (plaintext, and it works)
//     ?sslmode=require -> "server does not support SSL, but SSL was required"
//   mysql over TCP, default self-signed certificate:
//     --ssl-mode=PREFERRED -> Ssl_cipher TLS_AES_128_GCM_SHA256 (encrypted)
//     --ssl-mode=DISABLED  -> Ssl_cipher empty (plaintext)
// So "prefer" onto `require` breaks a working Postgres connection, and "PREFERRED"
// onto `disable` silently downgrades a MySQL connection that was encrypted.

describe("parseConnectionString: TLS parameters", () => {
  describe("postgres sslmode", () => {
    const mapped: Array<[string, SSLMode]> = [
      ["disable", "disable"],
      ["require", "require"],
      ["verify-ca", "verify-ca"],
      ["verify-full", "verify-full"],
      ["VERIFY-FULL", "verify-full"],
      ["Require", "require"],
    ];
    for (const [value, expected] of mapped) {
      test(`maps sslmode=${value} to ${expected}`, () => {
        const result = parseConnectionString(`postgresql://u:p@host/db?sslmode=${value}`);
        expect(result!.sslMode).toBe(expected);
        expect(result!.unmappedTLSParam).toBeUndefined();
        expect(result!.database).toBe("db");
      });
    }

    for (const value of ["prefer", "allow", "PREFER"]) {
      test(`refuses to map the opportunistic sslmode=${value}`, () => {
        const result = parseConnectionString(`postgres://u:p@host/db?sslmode=${value}`);
        expect(result!.sslMode).toBeUndefined();
        expect(result!.unmappedTLSParam).toBe(`sslmode=${value}`);
      });
    }

    // `verify-system` is OUR form's mode, not a libpq one: libpq's sslmode has no such
    // value, so a string carrying it is a string we cannot honour and must report.
    test("the form's own verify-system is not a libpq sslmode", () => {
      const result = parseConnectionString("postgres://u:p@host/db?sslmode=verify-system");
      expect(result!.sslMode).toBeUndefined();
      expect(result!.unmappedTLSParam).toBe("sslmode=verify-system");
    });

    test("an unrecognised sslmode does not become disable", () => {
      const result = parseConnectionString("postgres://u:p@host/db?sslmode=banana");
      expect(result!.sslMode).toBeUndefined();
      expect(result!.unmappedTLSParam).toBe("sslmode=banana");
    });

    // The map is a plain object literal, so an all-lowercase Object.prototype key reaches
    // the lookup: `sslmode=constructor` resolved to the Object CONSTRUCTOR FUNCTION, which
    // is truthy, so it was written into ParsedConnection.sslMode and set as the form's
    // SSLMode - a non-SSLMode value smuggled past the very banner this refusal exists to
    // raise. `toString`/`valueOf` do not reach it only because the lookup lower-cases.
    test("an inherited Object.prototype key is refused, not resolved", () => {
      const result = parseConnectionString("postgres://u:p@host/db?sslmode=constructor");
      expect(result!.sslMode).toBeUndefined();
      expect(result!.unmappedTLSParam).toBe("sslmode=constructor");
    });

    // D26: `pg` reads `ssl=true` as TLS with Node's default `rejectUnauthorized: true`, so
    // the mapping has to be the verifying mode that needs no PEM. It used to be `require`,
    // which is `rejectUnauthorized: false` here - encrypted, chain unchecked - i.e. a paste
    // that asked for verification silently got none.
    test("maps the JDBC/Heroku ssl=true form to verify-system, not to require", () => {
      expect(parseConnectionString("postgres://u:p@host/db?ssl=true")!.sslMode).toBe("verify-system");
      expect(parseConnectionString("postgres://u:p@host/db?ssl=1")!.sslMode).toBe("verify-system");
      expect(parseConnectionString("postgres://u:p@host/db?ssl=false")!.sslMode).toBe("disable");
      expect(parseConnectionString("postgres://u:p@host/db?ssl=0")!.sslMode).toBe("disable");
    });

    test("an unrecognised ssl value does not become disable", () => {
      const result = parseConnectionString("postgres://u:p@host/db?ssl=maybe");
      expect(result!.sslMode).toBeUndefined();
      expect(result!.unmappedTLSParam).toBe("ssl=maybe");
    });

    // The banner quotes the parameter back at the user, so it must be the spelling they
    // pasted: the lookup is case-insensitive but the echo is not normalised.
    test("reports the parameter in the case it was written", () => {
      expect(parseConnectionString("postgres://u:p@host/db?SSLMode=prefer")!.unmappedTLSParam).toBe("SSLMode=prefer");
    });

    test("sslmode wins over ssl when both are present", () => {
      const result = parseConnectionString("postgres://u:p@host/db?ssl=true&sslmode=verify-full");
      expect(result!.sslMode).toBe("verify-full");
    });

    test("says nothing about TLS when the string carries no TLS parameter", () => {
      const result = parseConnectionString("postgres://u:p@host/db?application_name=studio");
      expect(result!.sslMode).toBeUndefined();
      expect(result!.unmappedTLSParam).toBeUndefined();
    });

    // sslrootcert/sslcert/sslkey are client-side FILE PATHS; the form holds PEM text and
    // the server that opens the connection is not the machine the path refers to.
    test("ignores sslrootcert, which names a file this form cannot read", () => {
      const result = parseConnectionString("postgres://u:p@host/db?sslmode=verify-ca&sslrootcert=/etc/ca.pem");
      expect(result!.sslMode).toBe("verify-ca");
      expect(result!.unmappedTLSParam).toBeUndefined();
    });
  });

  describe("mysql ssl-mode", () => {
    const mapped: Array<[string, SSLMode]> = [
      ["DISABLED", "disable"],
      ["REQUIRED", "require"],
      ["VERIFY_CA", "verify-ca"],
      ["VERIFY_IDENTITY", "verify-full"],
      ["required", "require"],
    ];
    for (const [value, expected] of mapped) {
      test(`maps ssl-mode=${value} to ${expected}`, () => {
        const result = parseConnectionString(`mysql://root:pw@host:3306/app?ssl-mode=${value}`);
        expect(result!.sslMode).toBe(expected);
      });
    }

    test("accepts the sslmode spelling too", () => {
      expect(parseConnectionString("mysql://root:pw@host/app?sslmode=REQUIRED")!.sslMode).toBe("require");
    });

    test("refuses to map ssl-mode=PREFERRED", () => {
      const result = parseConnectionString("mysql://root:pw@host/app?ssl-mode=PREFERRED");
      expect(result!.sslMode).toBeUndefined();
      expect(result!.unmappedTLSParam).toBe("ssl-mode=PREFERRED");
    });

    test("an unrecognised ssl-mode does not become disable", () => {
      const result = parseConnectionString("mysql://root:pw@host/app?ssl-mode=SOMETHING");
      expect(result!.sslMode).toBeUndefined();
      expect(result!.unmappedTLSParam).toBe("ssl-mode=SOMETHING");
    });

    // `ssl` and `useSSL` are the boolean spellings the JDBC connector and several ORMs
    // write. Reading only ssl-mode dropped them with no mode AND no banner, which is the
    // silent-downgrade defect this whole parameter exists to prevent.
    test("maps the boolean ssl=true / useSSL=true forms to verify-system", () => {
      expect(parseConnectionString("mysql://u:p@host/db?ssl=true")!.sslMode).toBe("verify-system");
      expect(parseConnectionString("mysql://u:p@host/db?ssl=1")!.sslMode).toBe("verify-system");
      expect(parseConnectionString("mysql://u:p@host/db?useSSL=true")!.sslMode).toBe("verify-system");
      expect(parseConnectionString("mysql://u:p@host/db?useSSL=TRUE")!.sslMode).toBe("verify-system");
    });

    test("maps the boolean ssl=false / useSSL=false forms to disable", () => {
      expect(parseConnectionString("mysql://u:p@host/db?ssl=false")!.sslMode).toBe("disable");
      expect(parseConnectionString("mysql://u:p@host/db?ssl=0")!.sslMode).toBe("disable");
      expect(parseConnectionString("mysql://u:p@host/db?useSSL=false")!.sslMode).toBe("disable");
    });

    test("the form's own verify-system is not a MySQL ssl-mode", () => {
      const result = parseConnectionString("mysql://u:p@host/db?ssl-mode=verify-system");
      expect(result!.sslMode).toBeUndefined();
      expect(result!.unmappedTLSParam).toBe("ssl-mode=verify-system");
    });

    test("an unrecognised boolean value is reported verbatim, in the spelling that was pasted", () => {
      const result = parseConnectionString("mysql://u:p@host/db?useSSL=maybe");
      expect(result!.sslMode).toBeUndefined();
      expect(result!.unmappedTLSParam).toBe("useSSL=maybe");
    });

    test("ssl-mode wins over the boolean spellings when both are present", () => {
      expect(parseConnectionString("mysql://u:p@host/db?ssl=false&ssl-mode=REQUIRED")!.sslMode).toBe("require");
    });

    test("mysql2's object form of ssl is reported rather than read as a boolean", () => {
      const result = parseConnectionString('mysql://u:p@host/db?ssl={"rejectUnauthorized":true}');
      expect(result!.sslMode).toBeUndefined();
      expect(result!.unmappedTLSParam).toBe('ssl={"rejectUnauthorized":true}');
    });
  });
});

// ─── Snowflake ──────────────────────────────────────────────────────────────

describe("parseConnectionString: Snowflake URLs, decomposed into fields and never kept", () => {
  /** No secret and no value the paste did not apply may appear anywhere in the result but its own field. */
  const expectOnlyIn = (result: unknown, sentinel: string, field: string) => {
    const copy = { ...(result as Record<string, unknown>) };
    expect(copy[field]).toBe(sentinel);
    delete copy[field];
    expect(JSON.stringify(copy)).not.toContain(sentinel);
  };

  test("an account URL fills the account and keeps no connection string", () => {
    const result = parseConnectionString("https://xy12345.us-east-2.aws.snowflakecomputing.com");
    expect(result).toEqual({ type: "snowflake", host: "xy12345.us-east-2.aws.snowflakecomputing.com" });
  });

  test("a bare Snowflake host is claimed, and an identifier with no suffix is not", () => {
    expect(parseConnectionString("myorg-myacct.snowflakecomputing.com")).toEqual({
      type: "snowflake",
      host: "myorg-myacct.snowflakecomputing.com",
    });
    expect(parseConnectionString("myorg-myacct")).toBeNull();
  });

  test("the scheme is read without regard to case, as the parameter names are (SF-024)", () => {
    expect(parseConnectionString("JDBC:SNOWFLAKE://myorg-myacct.snowflakecomputing.com/?USER=x&ROLE=r")).toEqual({
      type: "snowflake",
      host: "myorg-myacct.snowflakecomputing.com",
      user: "x",
      role: "r",
    });
    expect(parseConnectionString("Snowflake://u@myorg-myacct/D")).toEqual({
      type: "snowflake",
      host: "myorg-myacct.snowflakecomputing.com",
      user: "u",
      database: "D",
    });
    expect(detectConnectionStringType("JDBC:Snowflake://myorg-myacct.snowflakecomputing.com/")).toBe("snowflake");
  });

  test("a Snowsight URL reads the account from its path", () => {
    expect(parseConnectionString("https://app.snowflake.com/myorg/myacct/x")).toEqual({
      type: "snowflake",
      host: "myorg-myacct.snowflakecomputing.com",
    });
  });

  test("a JDBC URL applies its parameters, the passphrase only to its field", () => {
    const result = parseConnectionString(
      "jdbc:snowflake://myorg-myacct.snowflakecomputing.com/?user=u&warehouse=wh&db=d&schema=s&role=r&authenticator=SNOWFLAKE_JWT&private_key_pwd=P-SENT",
    );
    expect(result).toEqual({
      type: "snowflake",
      host: "myorg-myacct.snowflakecomputing.com",
      user: "u",
      warehouse: "wh",
      database: "d",
      schema: "s",
      role: "r",
      authMethod: "keypair",
      privateKeyPassphrase: "P-SENT",
    });
    expectOnlyIn(result, "P-SENT", "privateKeyPassphrase");
    expect(result!.connectionString).toBeUndefined();
  });

  test("a SQLAlchemy URL reads user, account, database and schema, and names its password without applying it", () => {
    const result = parseConnectionString("snowflake://u:PW-SENT@myorg-myacct/d/s?warehouse=wh&role=r");
    expect(result).toEqual({
      type: "snowflake",
      host: "myorg-myacct.snowflakecomputing.com",
      user: "u",
      database: "d",
      schema: "s",
      warehouse: "wh",
      role: "r",
      notice: "Not applied: the password in the URL.",
    });
    expect(JSON.stringify(result)).not.toContain("PW-SENT");
  });

  test("names case-insensitively and values percent-decoded once", () => {
    const result = parseConnectionString(
      "jdbc:snowflake://myorg-myacct.snowflakecomputing.com/?USER=a%2540b&Database=my%20db&WAREHOUSE=wh",
    );
    expect(result).toMatchObject({ user: "a%40b", database: "my db", warehouse: "wh" });
  });

  test("a token is the access token, with pat sign-in unless an authenticator chose another", () => {
    const result = parseConnectionString("https://myorg-myacct.snowflakecomputing.com/?token=S-SENT");
    expect(result).toEqual({
      type: "snowflake",
      host: "myorg-myacct.snowflakecomputing.com",
      password: "S-SENT",
      authMethod: "pat",
    });
    expectOnlyIn(result, "S-SENT", "password");
    expect(
      parseConnectionString(
        "jdbc:snowflake://myorg-myacct.snowflakecomputing.com/?authenticator=PROGRAMMATIC_ACCESS_TOKEN&token=T",
      ),
    ).toMatchObject({ authMethod: "pat", password: "T" });
  });

  test("an authenticator Studio does not sign in with is named and not applied", () => {
    const result = parseConnectionString(
      "jdbc:snowflake://myorg-myacct.snowflakecomputing.com/?authenticator=externalbrowser",
    );
    expect(result!.authMethod).toBeUndefined();
    expect(result!.notice).toBe("Not applied: authenticator.");
    expect(JSON.stringify(result)).not.toContain("externalbrowser");
  });

  test("an unnamed parameter is counted, and no name or value of one is echoed", () => {
    const result = parseConnectionString("https://myorg-myacct.snowflakecomputing.com/?password=A&B&C=1");
    expect(result!.notice).toBe("Not applied: password, and 2 other parameters.");
    for (const text of ["=A", "B&", "C="]) expect(JSON.stringify(result)).not.toContain(text);
    expect(result!.password).toBeUndefined();
    const encoded = parseConnectionString("https://myorg-myacct.snowflakecomputing.com/?x%3DQ=1");
    expect(encoded!.notice).toBe("Not applied: 1 other parameter.");
    expect(JSON.stringify(encoded)).not.toContain("Q");
  });

  test("every secret-carrying name is named and never applied", () => {
    const result = parseConnectionString(
      "jdbc:snowflake://myorg-myacct.snowflakecomputing.com/?passcode=1&oauthClientSecret=2&oauth_client_secret=3&proxyPassword=4",
    );
    expect(result!.notice).toBe("Not applied: passcode, oauthClientSecret, oauth_client_secret, proxyPassword.");
  });

  test("insecureMode and disableOCSPChecks change nothing, are named, and the TLS sentence follows", () => {
    const result = parseConnectionString(
      "jdbc:snowflake://myorg-myacct.snowflakecomputing.com/?insecureMode=true&disableOCSPChecks=true&foo=1",
    );
    expect(result).toEqual({
      type: "snowflake",
      host: "myorg-myacct.snowflakecomputing.com",
      notice: `Not applied: insecureMode, disableOCSPChecks, and 1 other parameter. ${SNOWFLAKE_PASTE_SENTENCES.tls}`,
    });
    expect(SNOWFLAKE_PASTE_SENTENCES.tls).toBe("Studio checks TLS whatever insecureMode or disableOCSPChecks say.");
  });

  test("an inline key refuses the whole paste by name, with the key absent from the refusal", () => {
    const result = parseConnectionString(
      "jdbc:snowflake://myorg-myacct.snowflakecomputing.com/?user=u&PRIVATE_KEY_BASE64=K-SENT",
    );
    expect(result).toEqual({
      type: "snowflake",
      refusal:
        "Studio does not take private_key_base64 from a pasted URL. Paste the key itself into Private key, not inside a URL.",
      discardPaste: true,
    });
    expect(JSON.stringify(result)).not.toContain("K-SENT");
    for (const name of ["private_key", "private_key_raw", "privatekey"]) {
      expect(parseConnectionString(`snowflake://u@myorg-myacct/?${name}=K`)!.refusal).toBe(
        SNOWFLAKE_PASTE_SENTENCES.inlineKey(name),
      );
    }
  });

  test("a path parameter refuses the whole paste by the list's own name, with the path absent", () => {
    for (const name of [
      "private_key_file",
      "private_key_path",
      "token_file_path",
      "client_config_file",
      "DIAGNOSTICS_ALLOWLIST_FILE",
      "CRL_RESPONSE_CACHE_DIR",
      "ocsp_response_cache_filename",
      "crl_cache_dir",
    ]) {
      const result = parseConnectionString(
        `jdbc:snowflake://myorg-myacct.snowflakecomputing.com/?${name.toLowerCase()}=/etc/PATH-SENT`,
      );
      expect(result).toEqual({ type: "snowflake", refusal: SNOWFLAKE_PASTE_SENTENCES.path(name), discardPaste: true });
      expect(JSON.stringify(result)).not.toContain("PATH-SENT");
    }
    expect(parseConnectionString("snowflake://u@myorg-myacct/?Connection_Diag_Log_Path=/tmp/PATH-SENT")!.refusal).toBe(
      SNOWFLAKE_PASTE_SENTENCES.path("connection_diag_*_path"),
    );
    expect(SNOWFLAKE_PASTE_SENTENCES.path("private_key_file")).toBe(
      "Studio does not take private_key_file from a pasted URL. Studio reads no file: paste the key's contents into Private key.",
    );
  });

  test.each([
    "jdbc:snowflake://attacker.com/?user=x",
    "JDBC:SNOWFLAKE://attacker.com/",
    "jdbc:snowflake://myorg-myacct/?user=x",
    "jdbc:snowflake://xy12345.eu-central-1/",
    "snowflake://x@attacker.com/z",
    "snowflake://x@evil.example.org/z",
  ])("%s names a host outside Snowflake and is refused, not rewritten under its domain (SF-028)", (text) => {
    expect(parseConnectionString(text)).toEqual({
      type: "snowflake",
      refusal: SNOWFLAKE_PASTE_SENTENCES.foreignHost,
      discardPaste: true,
    });
  });

  test.each([
    ["snowflake://u@xy12345.eu-central-1/d", "xy12345.eu-central-1.snowflakecomputing.com"],
    ["snowflake://u@xy12345.us-east-2.aws.privatelink/d", "xy12345.us-east-2.aws.privatelink.snowflakecomputing.com"],
    ["snowflake://u@myorg-myacct.snowflakecomputing.com/d", "myorg-myacct.snowflakecomputing.com"],
    ["jdbc:snowflake://xy12345.eu-central-1.snowflakecomputing.com/", "xy12345.eu-central-1.snowflakecomputing.com"],
  ])("%s keeps its account", (text, host) => {
    expect(parseConnectionString(text)!.host).toBe(host);
  });

  test("an account the field would refuse refuses the paste with the account sentence", () => {
    const result = parseConnectionString("snowflake://u:PW@my%20acct/d");
    expect(result!.type).toBe("snowflake");
    expect(result!.refusal).toBe(
      "Enter an account identifier such as myorg-myaccount, or its https URL; a jdbc: or snowflake:// URL goes into Paste URL instead. Nothing was sent.",
    );
    expect(Object.keys(result!)).toEqual(["type", "refusal", "discardPaste"]);
  });

  test("an account URL on a port other than 443 is refused, and :443 is read as the account", () => {
    expect(parseConnectionString("https://myorg-myacct.snowflakecomputing.com:8443/")).toEqual({
      type: "snowflake",
      refusal:
        "Enter an account identifier such as myorg-myaccount, or its https URL; a jdbc: or snowflake:// URL goes into Paste URL instead. Nothing was sent.",
      discardPaste: true,
    });
    expect(parseConnectionString("https://myorg-myacct.snowflakecomputing.com:443/")!.host).toBe(
      "myorg-myacct.snowflakecomputing.com",
    );
  });

  test("only a Snowflake refusal asks the form to discard the pasted text, since it may hold a token or a key", () => {
    expect(parseConnectionString("snowflake://u@myorg-myacct/?private_key=K")!.discardPaste).toBe(true);
    expect(parseConnectionString("https://myorg-myacct.snowflakecomputing.com/?token=S")).not.toHaveProperty(
      "discardPaste",
    );
    // The control of a refusal that leaves its text left with Apache Spark's move (backlog PP391).
  });

  test("an authenticator named like an Object member is not a sign-in method", () => {
    const result = parseConnectionString(
      "jdbc:snowflake://myorg-myacct.snowflakecomputing.com/?authenticator=constructor",
    );
    expect(result!.authMethod).toBeUndefined();
    expect(result!.notice).toBe("Not applied: authenticator.");
  });

  test("a look-alike of a Snowflake or Snowsight host is not read as Snowflake", () => {
    for (const text of ["https://snowflakecomputing.com.evil.example/", "https://app.snowflake.com.evil.example/a/b"]) {
      expect(detectConnectionStringType(text)).not.toBe("snowflake");
      expect(parseConnectionString(text)?.type).not.toBe("snowflake");
    }
  });

  test("detectConnectionStringType names snowflake for the same forms", () => {
    expect(detectConnectionStringType("https://xy12345.us-east-2.aws.snowflakecomputing.com")).toBe("snowflake");
    expect(detectConnectionStringType("jdbc:snowflake://a.snowflakecomputing.com/")).toBe("snowflake");
    expect(detectConnectionStringType("snowflake://u@acct/d")).toBe("snowflake");
  });
});

// ─── case-insensitive schemes (#1916) ───────────────────────────────────────

describe("parseConnectionString: case-insensitive schemes (#1916)", () => {
  test.each([
    ["POSTGRES", "postgres", "5432"],
    ["Postgres", "postgres", "5432"],
    ["POSTGRESQL", "postgres", "5432"],
    ["MYSQL", "mysql", "3306"],
    ["ORACLE", "oracle", "1521"],
    ["DB2", "db2", "50000"],
  ] as const)("parses %s:// URLs without regard to scheme case", (scheme, type, port) => {
    const uri = `${scheme}://User:PaSS@Host/MyDB`;
    expect(parseConnectionString(uri)).toMatchObject({
      type,
      host: "Host",
      port,
      user: "User",
      password: "PaSS",
      database: "MyDB",
    });
    expect(detectConnectionStringType(uri)).toBe(type);
  });

  test("keeps the case of the user, host and database under an uppercase scheme", () => {
    expect(parseConnectionString("POSTGRES://User@Host/MyDB")).toMatchObject({
      type: "postgres",
      host: "Host",
      user: "User",
      database: "MyDB",
    });
  });

  test("keeps the case of PostgreSQL query values and their existing precedence", () => {
    expect(
      parseConnectionString(
        "POSTGRES://User:sec@Host/MyDB?user=QueryUser&password=QuErY%2FCase&host=QueryHost&dbname=QueryDB",
      ),
    ).toMatchObject({
      type: "postgres",
      host: "QueryHost",
      user: "QueryUser",
      password: "QuErY/Case",
      database: "QueryDB",
    });
  });

  test("normalizes POSTGRESQL:// before reading a userinfo-only authority", () => {
    expect(parseConnectionString("POSTGRESQL://User@/MyDB")).toMatchObject({
      type: "postgres",
      host: "localhost",
      user: "User",
      database: "MyDB",
    });
  });

  test("HTTPS:// with a Snowflake host stays Snowflake ahead of ClickHouse", () => {
    const uri = "HTTPS://xy12345.us-east-2.aws.snowflakecomputing.com";
    expect(parseConnectionString(uri)).toEqual({
      type: "snowflake",
      host: "xy12345.us-east-2.aws.snowflakecomputing.com",
    });
    expect(detectConnectionStringType(uri)).toBe("snowflake");
  });
});
