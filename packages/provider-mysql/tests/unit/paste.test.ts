/**
 * MySQL's paste reader, `pasteReader` in src/paste.ts, which Studio calls on its server for a pasted `mysql://` text.
 * The cases are the legacy reader's suite (tests/unit/lib/connection-string-parser.test.ts and
 * tests/unit/db/connection-string/golden/mysql.txt at a3e79b594), each restated as the paste reading the reader
 * answers: a field the legacy reader set is a field of the reading, and the TLS parameter the legacy dialog named in
 * its "TLS setting not applied" banner (`unmappedTLSParam`) is the reading's caution.
 */
import { describe, expect, test } from "bun:test";
import { checkFunctionAnswer, type PasteReading } from "@libredb/provider-sdk/calls";
import { pasteReader, tlsNotAppliedCaution } from "../../src/paste";

type Read = Extract<PasteReading, { outcome: "read" }>;

/** The reading of `text`, which every MySQL URL `new URL` accepts is. */
function read(text: string): Read {
  const reading = pasteReader(text);
  if (reading.outcome !== "read") throw new Error(`${text} was answered ${reading.outcome}`);
  return reading;
}

const fields = (text: string) => read(text).fields;

describe("MySQL's paste reader", () => {
  test("a pasted mysql:// URL maps ssl-mode, sslmode, ssl and useSSL onto the TLS mode, with the not-applied notice for a value it cannot map", () => {
    expect(read("mysql://u:p@h:3306/d?ssl-mode=REQUIRED")).toEqual({
      outcome: "read",
      fields: { host: "h", port: "3306", user: "u", password: "p", database: "d", sslMode: "require" },
      notices: [],
      cautions: [],
    });
    expect(fields("mysql://h/d?sslmode=VERIFY_IDENTITY").sslMode).toBe("verify-full");
    expect(fields("mysql://h/d?useSSL=true").sslMode).toBe("verify-system");
    expect(fields("mysql://h/d?ssl=0").sslMode).toBe("disable");
    const preferred = read("mysql://root:pw@host/app?ssl-mode=PREFERRED");
    expect(preferred.fields.sslMode).toBeUndefined();
    expect(preferred.cautions).toEqual([tlsNotAppliedCaution("ssl-mode")]);
    expect(preferred.cautions[0]).not.toContain("PREFERRED");
  });

  test("the golden cases of the legacy reader read the same fields", () => {
    expect(fields("mysql://h/d?sslmode=VERIFY_IDENTITY")).toEqual({
      host: "h",
      port: "3306",
      database: "d",
      sslMode: "verify-full",
    });
    expect(fields("mysql://h/d?useSSL=true")).toEqual({
      host: "h",
      port: "3306",
      database: "d",
      sslMode: "verify-system",
    });
    expect(fields("mysql://h/d?ssl=0")).toEqual({ host: "h", port: "3306", database: "d", sslMode: "disable" });
  });

  describe("mysql:// URLs", () => {
    test("parses full mysql URL", () => {
      expect(fields("mysql://root:password@127.0.0.1:3306/testdb")).toEqual({
        host: "127.0.0.1",
        port: "3306",
        user: "root",
        password: "password",
        database: "testdb",
      });
    });

    test("uses default port 3306 when port is omitted", () => {
      expect(fields("mysql://root:pass@host/db").port).toBe("3306");
    });

    test("handles mysql URL without credentials", () => {
      const read = fields("mysql://host:3307/db");
      expect(read.user).toBeUndefined();
      expect(read.password).toBeUndefined();
      expect(read.port).toBe("3307");
    });

    test("percent-decodes a non-ASCII database name", () => {
      expect(fields("mysql://u:pw@h:3306/caf%C3%A9").database).toBe("café");
    });

    test("handles URL with special characters in password", () => {
      expect(fields("mysql://root:%23pass%25word@host/db").password).toBe("#pass%word");
    });

    test("an empty host reads as localhost, and an empty path is no database", () => {
      expect(fields("mysql:///app")).toEqual({ host: "localhost", port: "3306", database: "app" });
      expect(fields("mysql://h:3306/").database).toBeUndefined();
    });

    test("a URL the URL parser rejects, or a user with a broken escape, is not read", () => {
      expect(pasteReader("mysql://:::invalid")).toEqual({ outcome: "unclaimed" });
      expect(pasteReader("mysql://us%zzer:pw@h/db")).toEqual({ outcome: "unclaimed" });
    });
  });

  describe("mysql ssl-mode", () => {
    for (const [value, expected] of [
      ["DISABLED", "disable"],
      ["REQUIRED", "require"],
      ["VERIFY_CA", "verify-ca"],
      ["VERIFY_IDENTITY", "verify-full"],
      ["required", "require"],
    ] as const) {
      test(`maps ssl-mode=${value} to ${expected}`, () => {
        expect(fields(`mysql://root:pw@host:3306/app?ssl-mode=${value}`).sslMode).toBe(expected);
      });
    }

    test("accepts the sslmode spelling too", () => {
      expect(fields("mysql://root:pw@host/app?sslmode=REQUIRED").sslMode).toBe("require");
    });

    test("an unrecognised ssl-mode does not become disable", () => {
      const reading = read("mysql://root:pw@host/app?ssl-mode=SOMETHING");
      expect(reading.fields.sslMode).toBeUndefined();
      expect(reading.cautions).toEqual([tlsNotAppliedCaution("ssl-mode")]);
    });

    // `ssl` and `useSSL` are the boolean spellings the JDBC connector and several ORMs write. Reading only ssl-mode
    // dropped them with no mode and no caution, the silent downgrade the TLS read exists to prevent.
    test("maps the boolean ssl=true / useSSL=true forms to verify-system", () => {
      expect(fields("mysql://u:p@host/db?ssl=true").sslMode).toBe("verify-system");
      expect(fields("mysql://u:p@host/db?ssl=1").sslMode).toBe("verify-system");
      expect(fields("mysql://u:p@host/db?useSSL=true").sslMode).toBe("verify-system");
      expect(fields("mysql://u:p@host/db?useSSL=TRUE").sslMode).toBe("verify-system");
    });

    test("maps the boolean ssl=false / useSSL=false forms to disable", () => {
      expect(fields("mysql://u:p@host/db?ssl=false").sslMode).toBe("disable");
      expect(fields("mysql://u:p@host/db?ssl=0").sslMode).toBe("disable");
      expect(fields("mysql://u:p@host/db?useSSL=false").sslMode).toBe("disable");
    });

    test("the form's own verify-system is not a MySQL ssl-mode", () => {
      const reading = read("mysql://u:p@host/db?ssl-mode=verify-system");
      expect(reading.fields.sslMode).toBeUndefined();
      expect(reading.cautions).toEqual([tlsNotAppliedCaution("ssl-mode")]);
    });

    test("an unrecognised boolean value is named in the spelling that was pasted", () => {
      const reading = read("mysql://u:p@host/db?useSSL=maybe");
      expect(reading.fields.sslMode).toBeUndefined();
      expect(reading.cautions).toEqual([tlsNotAppliedCaution("useSSL")]);
    });

    test("ssl-mode wins over the boolean spellings when both are present", () => {
      expect(fields("mysql://u:p@host/db?ssl=false&ssl-mode=REQUIRED").sslMode).toBe("require");
    });

    test("mysql2's object form of ssl is named rather than read as a boolean", () => {
      const reading = read('mysql://u:p@host/db?ssl={"rejectUnauthorized":true}');
      expect(reading.fields.sslMode).toBeUndefined();
      expect(reading.cautions).toEqual([tlsNotAppliedCaution("ssl")]);
    });

    test("an inherited Object.prototype key is refused, not resolved", () => {
      const reading = read("mysql://u:p@host/db?ssl-mode=constructor");
      expect(reading.fields.sslMode).toBeUndefined();
      expect(reading.cautions).toEqual([tlsNotAppliedCaution("ssl-mode")]);
    });

    test("says nothing about TLS when the string carries no TLS parameter", () => {
      const reading = read("mysql://u:p@host/db?charset=utf8mb4");
      expect(reading.fields.sslMode).toBeUndefined();
      expect(reading.cautions).toEqual([]);
    });
  });

  test("every reading holds to the SDK's paste reading form", () => {
    for (const text of [
      "mysql://u:p@h:3306/d?ssl-mode=REQUIRED",
      "mysql://root:pw@host/app?ssl-mode=PREFERRED",
      "mysql:///app",
      "mysql://:::invalid",
    ]) {
      expect(checkFunctionAnswer("/connection/connectionString/paste/reader", pasteReader(text), [text])).toEqual({
        kind: "read",
        answer: pasteReader(text),
      });
    }
  });
});
