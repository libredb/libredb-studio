/**
 * PostgreSQL's paste reader, `pasteReader` in src/paste.ts, which Studio calls on its server for a pasted
 * `postgres://` or `postgresql://` text. The cases are the legacy reader's suite
 * (tests/unit/lib/connection-string-parser.test.ts and tests/unit/db/connection-string/golden/postgres.txt at
 * 704cd08d5), each restated as the paste reading the reader answers: a field the legacy reader set is a field of the
 * reading, and the TLS parameter the legacy dialog named in its "TLS setting not applied" banner (`unmappedTLSParam`)
 * is the reading's caution.
 */
import { describe, expect, test } from "bun:test";
import { checkFunctionAnswer, type PasteReading } from "@libredb/provider-sdk/calls";
import { pasteReader, tlsNotAppliedCaution } from "../../src/paste";

type Read = Extract<PasteReading, { outcome: "read" }>;

/** The reading of `text`, which every PostgreSQL URL `new URL` accepts is. */
function read(text: string): Read {
  const reading = pasteReader(text);
  if (reading.outcome !== "read") throw new Error(`${text} was answered ${reading.outcome}`);
  return reading;
}

const fields = (text: string) => read(text).fields;

describe("PostgreSQL's paste reader", () => {
  test("a pasted postgres URL reads libpq's query keywords, a userinfo-only authority and sslmode", () => {
    expect(read("postgres:///app?host=db.example.com&port=6543&user=alice&password=secret")).toEqual({
      outcome: "read",
      fields: { host: "db.example.com", port: "6543", user: "alice", password: "secret", database: "app" },
      notices: [],
      cautions: [],
    });
    expect(fields("postgres://alice@localhost/app?dbname=other").database).toBe("other");
    expect(fields("postgresql://@/app?host=db.example.com&user=alice&password=secret")).toEqual({
      host: "db.example.com",
      port: "5432",
      user: "alice",
      password: "secret",
      database: "app",
    });
    expect(fields("postgres://alice@/app")).toEqual({
      host: "localhost",
      port: "5432",
      user: "alice",
      database: "app",
    });
    expect(fields("postgres://u:p@h:5432/d?sslmode=verify-full").sslMode).toBe("verify-full");
    const prefer = read("postgres://u:p@host/db?sslmode=prefer");
    expect(prefer.fields.sslMode).toBeUndefined();
    expect(prefer.cautions).toEqual([tlsNotAppliedCaution("sslmode")]);
    expect(prefer.cautions[0]).not.toContain("prefer");
  });

  test("the golden cases of the legacy reader read the same fields", () => {
    expect(fields("postgres://u:p@h:5432/d?sslmode=verify-full")).toEqual({
      host: "h",
      port: "5432",
      user: "u",
      password: "p",
      database: "d",
      sslMode: "verify-full",
    });
    expect(fields("postgres://u:p@h/d?ssl=true").sslMode).toBe("verify-system");
    expect(fields("postgres://u:p@h/d?sslmode=disable&ssl=true").sslMode).toBe("disable");
    expect(fields("postgresql://h/d?SSLMODE=require")).toEqual({
      host: "h",
      port: "5432",
      database: "d",
      sslMode: "require",
    });
  });

  describe("postgres:// URLs", () => {
    test("parses full postgres URL", () => {
      expect(fields("postgres://admin:secret@localhost:5432/mydb")).toEqual({
        host: "localhost",
        port: "5432",
        user: "admin",
        password: "secret",
        database: "mydb",
      });
    });

    test("parses postgresql:// URL", () => {
      expect(fields("postgresql://user:pass@db.example.com:5432/appdb")).toMatchObject({
        host: "db.example.com",
        port: "5432",
        database: "appdb",
      });
    });

    test("uses default port 5432 when port is omitted", () => {
      expect(fields("postgres://user:pass@host/db").port).toBe("5432");
    });

    test("handles missing database", () => {
      expect(fields("postgres://user:pass@host:5432").database).toBeUndefined();
    });

    test("handles missing credentials", () => {
      expect(fields("postgres://host:5432/db")).toEqual({ host: "host", port: "5432", database: "db" });
    });

    test("decodes URL-encoded username and password", () => {
      expect(fields("postgres://user%40name:p%40ss%23word@host/db")).toMatchObject({
        user: "user@name",
        password: "p@ss#word",
      });
    });

    test("percent-decodes the database name, and keeps a broken escape as written", () => {
      expect(fields("postgres://us%3Aer:pw@host:5432/my%20db").database).toBe("my db");
      expect(fields("postgres://u:pw@h:5432/%E5%9C%A8").database).toBe("在");
      expect(fields("postgres://u:pw@h:5432/my%ZZdb").database).toBe("my%ZZdb");
      expect(fields("postgres://u:pw@host:5432/").database).toBeUndefined();
    });

    test("a URL the URL parser rejects, or a user with a broken escape, is not read", () => {
      expect(pasteReader("postgres://:::invalid")).toEqual({ outcome: "unclaimed" });
      expect(pasteReader("postgres://us%zzer:pw@h/db")).toEqual({ outcome: "unclaimed" });
    });
  });

  describe("postgres:// URL query parameters (libpq keywords)", () => {
    test("query parameters fill in fields the authority left out", () => {
      expect(fields("postgres://localhost/app?user=alice")).toMatchObject({ host: "localhost", user: "alice" });
    });

    test("query parameters override the authority the way libpq does", () => {
      expect(fields("postgres://bob@db1.example.com:5432/app?host=db2.example.com&user=alice")).toMatchObject({
        host: "db2.example.com",
        user: "alice",
        port: "5432",
      });
    });

    test("query parameter values are percent-decoded once", () => {
      expect(fields("postgres:///app?user=us%3Aer&password=pa%24%24word0")).toMatchObject({
        user: "us:er",
        password: "pa$$word0",
      });
    });

    test("a double-encoded value stays double-encoded, not decoded twice", () => {
      expect(fields("postgres:///app?password=literal%252Fvalue").password).toBe("literal%2Fvalue");
    });

    test("a plus in a query parameter value is a literal plus", () => {
      expect(fields("postgres:///app?password=pa+ss").password).toBe("pa+ss");
    });

    test("a percent-encoded UTF-8 value decodes to the typed character", () => {
      expect(fields("postgres:///app?user=us%C3%A9r").user).toBe("usér");
    });

    test("repeated query keys use the last value", () => {
      expect(fields("postgres:///app?host=db1.example.com&host=db2.example.com").host).toBe("db2.example.com");
    });

    test("an empty last value still replaces an earlier one", () => {
      expect(fields("postgres:///app?password=old&password=").password).toBe("");
    });

    test("a percent-encoded keyword name is decoded", () => {
      expect(fields("postgres:///app?ho%73t=db.example.com").host).toBe("db.example.com");
    });
  });

  describe("postgres sslmode", () => {
    for (const [value, expected] of [
      ["disable", "disable"],
      ["require", "require"],
      ["verify-ca", "verify-ca"],
      ["verify-full", "verify-full"],
      ["VERIFY-FULL", "verify-full"],
      ["Require", "require"],
    ] as const) {
      test(`maps sslmode=${value} to ${expected}`, () => {
        const reading = read(`postgresql://u:p@host/db?sslmode=${value}`);
        expect(reading.fields.sslMode).toBe(expected);
        expect(reading.cautions).toEqual([]);
        expect(reading.fields.database).toBe("db");
      });
    }

    // Measured against PostgreSQL 18 with no server certificate: sslmode=prefer connects in plaintext and works, while
    // require refuses, so the opportunistic values map onto no mode rather than either end.
    for (const value of ["prefer", "allow", "PREFER"]) {
      test(`refuses to map the opportunistic sslmode=${value}`, () => {
        const reading = read(`postgres://u:p@host/db?sslmode=${value}`);
        expect(reading.fields.sslMode).toBeUndefined();
        expect(reading.cautions).toEqual([tlsNotAppliedCaution("sslmode")]);
      });
    }

    test("the form's own verify-system is not a libpq sslmode", () => {
      const reading = read("postgres://u:p@host/db?sslmode=verify-system");
      expect(reading.fields.sslMode).toBeUndefined();
      expect(reading.cautions).toEqual([tlsNotAppliedCaution("sslmode")]);
    });

    test("an unrecognised sslmode does not become disable", () => {
      const reading = read("postgres://u:p@host/db?sslmode=banana");
      expect(reading.fields.sslMode).toBeUndefined();
      expect(reading.cautions).toEqual([tlsNotAppliedCaution("sslmode")]);
    });

    test("an inherited Object.prototype key is refused, not resolved", () => {
      const reading = read("postgres://u:p@host/db?sslmode=constructor");
      expect(reading.fields.sslMode).toBeUndefined();
      expect(reading.cautions).toEqual([tlsNotAppliedCaution("sslmode")]);
    });

    // pg reads `ssl=true` as TLS with Node's default certificate verification, so it maps onto the verifying mode.
    test("maps the JDBC/Heroku ssl=true form to verify-system, not to require", () => {
      expect(fields("postgres://u:p@host/db?ssl=true").sslMode).toBe("verify-system");
      expect(fields("postgres://u:p@host/db?ssl=1").sslMode).toBe("verify-system");
      expect(fields("postgres://u:p@host/db?ssl=false").sslMode).toBe("disable");
      expect(fields("postgres://u:p@host/db?ssl=0").sslMode).toBe("disable");
    });

    test("an unrecognised ssl value does not become disable", () => {
      const reading = read("postgres://u:p@host/db?ssl=maybe");
      expect(reading.fields.sslMode).toBeUndefined();
      expect(reading.cautions).toEqual([tlsNotAppliedCaution("ssl")]);
    });

    test("names the parameter in the case it was written", () => {
      expect(read("postgres://u:p@host/db?SSLMode=prefer").cautions).toEqual([tlsNotAppliedCaution("SSLMode")]);
    });

    test("sslmode wins over ssl when both are present", () => {
      expect(fields("postgres://u:p@host/db?ssl=true&sslmode=verify-full").sslMode).toBe("verify-full");
    });

    test("says nothing about TLS when the string carries no TLS parameter", () => {
      const reading = read("postgres://u:p@host/db?application_name=studio");
      expect(reading.fields.sslMode).toBeUndefined();
      expect(reading.cautions).toEqual([]);
    });

    // sslrootcert, sslcert and sslkey are client-side file paths; the form holds PEM text and the server that opens the
    // connection is not the machine the path refers to.
    test("ignores sslrootcert, which names a file this form cannot read", () => {
      const reading = read("postgres://u:p@host/db?sslmode=verify-ca&sslrootcert=/etc/ca.pem");
      expect(reading.fields.sslMode).toBe("verify-ca");
      expect(reading.cautions).toEqual([]);
    });
  });

  test("every reading holds to the SDK's paste reading form", () => {
    for (const text of [
      "postgres:///app?host=db.example.com&port=6543&user=alice&password=secret",
      "postgres://u:p@host/db?sslmode=prefer",
      "postgres:///app?password=old&password=",
      "postgres://:::invalid",
    ]) {
      expect(checkFunctionAnswer("/connection/connectionString/paste/reader", pasteReader(text), [text])).toEqual({
        kind: "read",
        answer: pasteReader(text),
      });
    }
  });
});
