/**
 * MongoDB's paste reader, `pasteReader` in src/paste.ts, which Studio calls on its server for a pasted `mongodb://` or
 * `mongodb+srv://` text. The cases are the legacy reader's suite (tests/unit/lib/connection-string-parser.test.ts and
 * tests/unit/db/connection-string/golden/mongodb.txt at 99045ca7a), each restated as the paste reading the reader
 * answers: a field the legacy reader set is a field of the reading, and a member the legacy dialog turned into a
 * sentence (`credentialsAmbiguous`, `tlsFileParam`, `unmappedTLSParam`) is the reading's caution.
 */
import { describe, expect, test } from "bun:test";
import { checkFunctionAnswer, type PasteReading } from "@libredb/provider-sdk/calls";
import { AMBIGUOUS_CREDENTIALS_CAUTION, pasteReader, tlsFileCaution, tlsNotAppliedCaution } from "../../src/paste";

type Read = Extract<PasteReading, { outcome: "read" }>;

/** The reading of `text`, which every MongoDB paste is. */
function read(text: string): Read {
  const reading = pasteReader(text);
  if (reading.outcome !== "read") throw new Error(`${text} was answered ${reading.outcome}`);
  return reading;
}

const fields = (text: string) => read(text).fields;

describe("MongoDB's paste reader", () => {
  test("the paste reads mongodb:// and mongodb+srv://, keeps the connection string whole, maps the TLS options and refuses ambiguous credentials", () => {
    expect(read("mongodb://user:pass@localhost:27017/mydb")).toEqual({
      outcome: "read",
      fields: {
        connectionString: "mongodb://user:pass@localhost:27017/mydb",
        database: "mydb",
        user: "user",
        password: "pass",
        host: "localhost",
        port: "27017",
      },
      notices: [],
      cautions: [],
    });
    // An SRV string names a DNS name, so it fills no Host; the driver verifies TLS for it on its own.
    expect(read("mongodb+srv://user:pass@cluster0.abcde.mongodb.net/appdb")).toEqual({
      outcome: "read",
      fields: {
        connectionString: "mongodb+srv://user:pass@cluster0.abcde.mongodb.net/appdb",
        sslMode: "verify-system",
        database: "appdb",
        user: "user",
        password: "pass",
      },
      notices: [],
      cautions: [],
    });
    expect(fields("mongodb://u:p@host:27017/db?tls=true").sslMode).toBe("verify-system");
    expect(fields("mongodb://h:27017/db?tls=true&tlsInsecure=true").sslMode).toBe("require");
    expect(read("mongodb://user:pass@host:27017/db?tls=true&tlsCAFile=global-bundle.pem")).toMatchObject({
      fields: { sslMode: "verify-ca" },
      cautions: [tlsFileCaution("tlsCAFile")],
    });
    // More than one unescaped "@" before the host: the credentials are not split, and the string is kept to be fixed.
    expect(read("mongodb://user:p@ss:w#rd@realhost/db")).toEqual({
      outcome: "read",
      fields: { connectionString: "mongodb://user:p@ss:w#rd@realhost/db" },
      notices: [],
      cautions: [AMBIGUOUS_CREDENTIALS_CAUTION],
    });
  });

  test("the golden case of the legacy reader reads the same fields", () => {
    expect(fields("mongodb://u:p@h:27017/d?tls=true")).toEqual({
      connectionString: "mongodb://u:p@h:27017/d?tls=true",
      sslMode: "verify-system",
      database: "d",
      user: "u",
      password: "p",
      host: "h",
      port: "27017",
    });
  });

  describe("mongodb:// and mongodb+srv:// URLs", () => {
    test("preserves full connection string", () => {
      const uri = "mongodb://user:pass@host1:27017,host2:27018/mydb?replicaSet=rs0";
      expect(fields(uri).connectionString).toBe(uri);
    });

    test("parses mongodb URL without credentials", () => {
      const read = fields("mongodb://localhost:27017/mydb");
      expect(read.user).toBeUndefined();
      expect(read.password).toBeUndefined();
      expect(read.database).toBe("mydb");
    });

    test("parses mongodb URL with query parameters", () => {
      expect(fields("mongodb://user:pass@host/db?authSource=admin")).toMatchObject({ database: "db", user: "user" });
    });

    test("decodes URL-encoded password in mongodb URL", () => {
      expect(fields("mongodb://user:p%40ss@host/db").password).toBe("p@ss");
    });

    test("a malformed percent-escape keeps the pasted string and fills no field it could not read", () => {
      // The database is decoded first, so nothing after it is set either.
      const pasted = "mongodb://user:pass@localhost:27017/my%zzdb";
      expect(read(pasted)).toEqual({
        outcome: "read",
        fields: { connectionString: pasted },
        notices: [],
        cautions: [],
      });
    });

    test("handles mongodb URL without database path", () => {
      expect(fields("mongodb://localhost:27017").database).toBeUndefined();
    });

    test("plain mongodb:// with no TLS parameter says nothing about TLS", () => {
      expect(fields("mongodb://user:pass@host:27017/appdb").sslMode).toBeUndefined();
    });
  });

  describe("ambiguous credentials (#842)", () => {
    test("a properly percent-encoded password never triggers it", () => {
      const reading = read("mongodb://user:p%40ss@host/db");
      expect(reading.cautions).toEqual([]);
      expect(reading.fields.password).toBe("p@ss");
    });

    test("a normal multi-host replica set string never triggers it", () => {
      const reading = read("mongodb://user:pass@host1:27017,host2:27018/mydb?replicaSet=rs0");
      expect(reading.cautions).toEqual([]);
      expect(reading.fields.host).toBe("host1");
    });

    test("a string with no credentials never triggers it", () => {
      expect(read("mongodb://host:27017/db").cautions).toEqual([]);
    });

    // The driver accepts this string: its authority ends at the first "/" or "?".
    test("an @ in an option value after a bare ? never triggers it", () => {
      const reading = read("mongodb://user:pass@host:27017?appName=me@laptop");
      expect(reading.cautions).toEqual([]);
      expect(reading.fields).toMatchObject({ user: "user", password: "pass" });
    });

    test("the TLS mode is still read beside the ambiguous credentials", () => {
      expect(read("mongodb+srv://u:p@ss@cluster.example.net/db")).toMatchObject({
        fields: { sslMode: "verify-system" },
        cautions: [AMBIGUOUS_CREDENTIALS_CAUTION],
      });
    });
  });

  // AWS DocumentDB's console gives out `tlsCAFile=global-bundle.pem`, which the driver reads as a path on the server
  // process rather than the machine that pasted it (#842).
  describe("tlsCAFile (#842)", () => {
    test("pins an SRV string to verify-ca as well", () => {
      expect(fields("mongodb+srv://user:pass@cluster0.example.net/db?tlsCAFile=ca.pem").sslMode).toBe("verify-ca");
    });

    test("leaves a relaxed certificate check on require", () => {
      expect(fields("mongodb://user:pass@host/db?tls=true&tlsCAFile=ca.pem&tlsInsecure=true").sslMode).toBe("require");
    });

    test("leaves TLS off when the URI turns it off, and still says the file is the server's to read", () => {
      expect(read("mongodb://user:pass@host/db?tls=false&tlsCAFile=ca.pem")).toMatchObject({
        fields: { sslMode: "disable" },
        cautions: [tlsFileCaution("tlsCAFile")],
      });
    });

    test("is absent for a string with no file-path TLS parameter", () => {
      expect(read("mongodb://user:pass@host:27017/db?tls=true").cautions).toEqual([]);
    });

    test("the caution names the parameter and quotes no value of the text", () => {
      const [caution] = read("mongodb://h/db?tls=true&tlsCAFile=/secret/place/ca.pem").cautions;
      expect(caution).toBe(tlsFileCaution("tlsCAFile"));
      expect(caution).not.toContain("/secret/place");
    });
  });

  describe("TLS options", () => {
    test("mongodb ssl=true, the driver's own deprecated alias, maps the same way", () => {
      expect(fields("mongodb://u:p@host:27017/db?ssl=true").sslMode).toBe("verify-system");
    });

    test("mongodb tls=false is explicit plaintext", () => {
      expect(fields("mongodb://u:p@host:27017/db?tls=false").sslMode).toBe("disable");
    });

    test("a relaxing tls option keeps the paste on require, not on the verifying mode", () => {
      expect(fields("mongodb://h:27017/db?tls=true&tlsAllowInvalidCertificates=true").sslMode).toBe("require");
      expect(fields("mongodb+srv://h/db?tlsAllowInvalidCertificates=true").sslMode).toBe("require");
    });

    test("a relaxing option that is off does not weaken the mode", () => {
      expect(fields("mongodb://h:27017/db?tls=true&tlsInsecure=false").sslMode).toBe("verify-system");
    });

    test("a relaxing option cannot turn plaintext into TLS", () => {
      expect(fields("mongodb://h:27017/db?tlsInsecure=true").sslMode).toBeUndefined();
      expect(fields("mongodb://h:27017/db?tls=false&tlsInsecure=true").sslMode).toBe("disable");
    });

    test("a non-boolean tls value sets no mode and is named in the not-applied caution", () => {
      const reading = read("mongodb://u:p@host:27017/db?tls=maybe");
      expect(reading.fields.sslMode).toBeUndefined();
      expect(reading.cautions).toEqual([tlsNotAppliedCaution("tls")]);
      expect(reading.cautions[0]).not.toContain("maybe");
    });
  });

  describe("edge cases", () => {
    test("MongoDB URL with username only (no password)", () => {
      const read = fields("mongodb://admin@localhost:27017/mydb");
      expect(read.user).toBe("admin");
      expect(read.password).toBeUndefined();
      expect(read.database).toBe("mydb");
    });

    test("MongoDB+SRV without database path", () => {
      const read = fields("mongodb+srv://user:pass@cluster.example.com");
      expect(read.user).toBe("user");
      expect(read.database).toBeUndefined();
    });

    test("MongoDB replica set URL (multiple hosts, the first taken)", () => {
      expect(fields("mongodb://user:pass@host1:27017,host2:27018,host3:27019/mydb?replicaSet=rs0")).toMatchObject({
        host: "host1",
        port: "27017",
        database: "mydb",
      });
    });

    test("MongoDB encoded database name", () => {
      expect(fields("mongodb://user:pass@host:27017/my%20db").database).toBe("my db");
    });

    test("MongoDB with no slash after host (no database path) fills no host", () => {
      const read = fields("mongodb://localhost:27017");
      expect(read.database).toBeUndefined();
      expect(read.host).toBeUndefined();
    });
  });

  test("every reading holds to the SDK's paste reading form", () => {
    for (const text of [
      "mongodb://user:pass@localhost:27017/mydb",
      "mongodb+srv://user:pass@cluster0.abcde.mongodb.net/appdb",
      "mongodb://user:p@ss:w#rd@realhost/db",
      "mongodb://user:pass@host:27017/db?tls=true&tlsCAFile=global-bundle.pem",
      "mongodb://u:p@host:27017/db?tls=maybe",
      "mongodb://user:pass@localhost:27017/my%zzdb",
    ]) {
      expect(checkFunctionAnswer("/connection/connectionString/paste/reader", pasteReader(text), [text])).toEqual({
        kind: "read",
        answer: pasteReader(text),
      });
    }
  });
});
