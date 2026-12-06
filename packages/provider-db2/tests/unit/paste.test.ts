/**
 * Db2's paste reader, `pasteReader` in src/paste.ts, which Studio calls on its server for a pasted `db2://` text. The
 * cases are the legacy reader's suite (tests/unit/lib/connection-string-parser.test.ts and
 * tests/unit/db/connection-string/golden/db2.txt at 704cd08d5), each restated as the paste reading the reader answers:
 * a field the legacy reader set is a field of the reading, and the TLS parameter the legacy dialog named in its "TLS
 * setting not applied" banner (`unmappedTLSParam`) is the reading's caution.
 */
import { describe, expect, test } from "bun:test";
import { checkFunctionAnswer, type PasteReading } from "@libredb/provider-sdk/calls";
import { pasteReader, tlsNotAppliedCaution } from "../../src/paste";

type Read = Extract<PasteReading, { outcome: "read" }>;

/** The reading of `text`, which every Db2 URL `new URL` accepts is. */
function read(text: string): Read {
  const reading = pasteReader(text);
  if (reading.outcome !== "read") throw new Error(`${text} was answered ${reading.outcome}`);
  return reading;
}

const fields = (text: string) => read(text).fields;

describe("Db2's paste reader", () => {
  test("a pasted db2:// URL maps security=SSL and ssl= onto the TLS mode, with the not-applied notice", () => {
    expect(read("db2://u:p@h:50000/d?security=SSL")).toEqual({
      outcome: "read",
      fields: { host: "h", port: "50000", user: "u", password: "p", database: "d", sslMode: "verify-system" },
      notices: [],
      cautions: [],
    });
    expect(fields("db2://h/d?ssl=true")).toEqual({ host: "h", port: "50000", database: "d", sslMode: "verify-system" });
    expect(fields("db2://u:p@host/TESTDB?ssl=false").sslMode).toBe("disable");
    const unknown = read("db2://u:p@host/TESTDB?security=CLEARTEXT");
    expect(unknown.fields.sslMode).toBeUndefined();
    expect(unknown.cautions).toEqual([tlsNotAppliedCaution("security")]);
    expect(unknown.cautions[0]).not.toContain("CLEARTEXT");
  });

  test("parses a db2 URL into its fields, and a plain URL says nothing about TLS", () => {
    expect(read("db2://db2inst1:secret@db2host:50001/TESTDB")).toEqual({
      outcome: "read",
      fields: { host: "db2host", port: "50001", user: "db2inst1", password: "secret", database: "TESTDB" },
      notices: [],
      cautions: [],
    });
  });

  test("uses default port 50000 when omitted", () => {
    expect(fields("db2://user:pass@host/SAMPLE").port).toBe("50000");
  });

  // `verify-system`, not `require`: without verified TLS the password can reach a server that impersonates the host,
  // so TLS is verified unless the person chooses otherwise in the panel.
  for (const query of ["ssl=true", "ssl=1", "ssl=TRUE", "security=SSL", "security=ssl", "Security=SSL"]) {
    test(`?${query} asks for verified TLS`, () => {
      const reading = read(`db2://u:p@host:50001/TESTDB?${query}`);
      expect(reading.fields.sslMode).toBe("verify-system");
      expect(reading.cautions).toEqual([]);
    });
  }

  for (const query of ["ssl=false", "ssl=0"]) {
    test(`?${query} asks for plaintext`, () => {
      expect(fields(`db2://u:p@host/TESTDB?${query}`).sslMode).toBe("disable");
    });
  }

  test("an unknown value sets no mode and is named in the spelling that was pasted", () => {
    expect(read("db2://u:p@host/TESTDB?ssl=maybe").cautions).toEqual([tlsNotAppliedCaution("ssl")]);
    expect(read("db2://u:p@host/TESTDB?Security=CLEARTEXT").cautions).toEqual([tlsNotAppliedCaution("Security")]);
  });

  test("security= is read before ssl=", () => {
    expect(fields("db2://u:p@host/TESTDB?ssl=false&security=SSL").sslMode).toBe("verify-system");
  });

  test("a URL the URL parser rejects, or a user with a broken escape, is not read", () => {
    expect(pasteReader("db2://:::invalid")).toEqual({ outcome: "unclaimed" });
    expect(pasteReader("db2://us%zzer:pw@h/db")).toEqual({ outcome: "unclaimed" });
  });

  test("every reading holds to the SDK's paste reading form", () => {
    for (const text of ["db2://u:p@h:50000/d?security=SSL", "db2://u:p@host/TESTDB?ssl=maybe", "db2://:::invalid"]) {
      expect(checkFunctionAnswer("/connection/connectionString/paste/reader", pasteReader(text), [text])).toEqual({
        kind: "read",
        answer: pasteReader(text),
      });
    }
  });
});
