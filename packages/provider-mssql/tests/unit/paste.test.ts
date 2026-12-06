/**
 * SQL Server's paste reader, `pasteReader` in src/paste.ts, which Studio calls on its server for a pasted `mssql://`,
 * `sqlserver://` or ADO.NET (`Server=...;`) text. The cases are the legacy reader's suite
 * (tests/unit/lib/connection-string-parser.test.ts and tests/unit/db/connection-string/golden/mssql.txt at 99045ca7a),
 * each restated as the paste reading the reader answers: a field the legacy reader set is a field of the reading, and
 * a member the legacy dialog turned into a sentence (`unsupportedServerProtocol`, `unmappedTLSParam`) is the reading's
 * caution.
 */
import { describe, expect, test } from "bun:test";
import { checkFunctionAnswer, type PasteReading } from "@libredb/provider-sdk/calls";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { pasteReader, serverProtocolCaution, tlsNotAppliedCaution } from "../../src/paste";

type Read = Extract<PasteReading, { outcome: "read" }>;

/** The reading of `text`, which every SQL Server text the reader is handed and can split is. */
function read(text: string): Read {
  const reading = pasteReader(text);
  if (reading.outcome !== "read") throw new Error(`${text} was answered ${reading.outcome}`);
  return reading;
}

const fields = (text: string) => read(text).fields;

describe("SQL Server's paste reader", () => {
  test("an ADO.NET string and a URL's Encrypt pair fill the form, and the formats name Server=... (ADO.NET)", () => {
    expect(read("Server=myserver,1434;Database=mydb;User Id=sa;Password=secret;")).toEqual({
      outcome: "read",
      fields: { host: "myserver", port: "1434", user: "sa", password: "secret", database: "mydb" },
      notices: [],
      cautions: [],
    });
    expect(fields("Server=sql,1433;Database=db;Encrypt=True;TrustServerCertificate=True;").sslMode).toBe("require");
    expect(fields("mssql://sa:pw@host:1433/db?encrypt=true&trustServerCertificate=true")).toEqual({
      host: "host",
      port: "1433",
      user: "sa",
      password: "pw",
      database: "db",
      sslMode: "require",
    });
    expect(fields("sqlserver://sa:pw@host/db?encrypt=false").sslMode).toBe("disable");
    const [engine] = manifestJson.engines;
    expect(engine?.connection.connectionString.paste.formats).toEqual([
      "mssql://",
      "sqlserver://",
      "Server=… (ADO.NET)",
    ]);
  });

  test("the golden cases of the legacy reader read the same fields", () => {
    expect(fields("mssql://h/d?encrypt=true")).toEqual({
      host: "h",
      port: "1433",
      database: "d",
      sslMode: "verify-full",
    });
    expect(fields("mssql://h/d?encrypt=yes&trustServerCertificate=no").sslMode).toBe("verify-full");
    expect(fields("mssql://h/d?encrypt=strict").sslMode).toBe("verify-full");
    expect(fields("mssql://h/d?encrypt=false").sslMode).toBe("disable");
    expect(fields("Server=h,1433;Database=d;User Id=u;Password=p;Encrypt=true;TrustServerCertificate=false")).toEqual({
      host: "h",
      port: "1433",
      user: "u",
      password: "p",
      database: "d",
      sslMode: "verify-full",
    });
  });

  describe("mssql:// and sqlserver:// URLs", () => {
    test("parses mssql URL", () => {
      expect(fields("mssql://sa:pass@sqlserver:1433/master")).toMatchObject({
        host: "sqlserver",
        port: "1433",
        database: "master",
      });
    });

    test("parses sqlserver:// URL", () => {
      expect(fields("sqlserver://sa:pass@host:1434/testdb").port).toBe("1434");
    });

    test("uses default port 1433 when omitted", () => {
      expect(fields("mssql://sa:pass@host/db").port).toBe("1433");
    });

    test("a URL the URL parser rejects, or a user with a broken escape, is not read", () => {
      expect(pasteReader("mssql://:::bad")).toEqual({ outcome: "unclaimed" });
      expect(pasteReader("mssql://us%zzer:pw@h/db")).toEqual({ outcome: "unclaimed" });
    });
  });

  describe("ADO.NET format", () => {
    test("uses default port when not specified in Server", () => {
      expect(fields("Server=myserver;Database=mydb;")).toMatchObject({ host: "myserver", port: "1433" });
    });

    test("handles Initial Catalog and UID/PWD aliases", () => {
      expect(fields("Server=host;Initial Catalog=testdb;UID=admin;PWD=pass123;")).toMatchObject({
        database: "testdb",
        user: "admin",
        password: "pass123",
      });
    });

    test("the keyword is read in any letter case and with a space before its =", () => {
      expect(fields("SERVER=myserver;Database=mydb;").host).toBe("myserver");
      expect(fields("server =myserver;Database=mydb;").host).toBe("myserver");
    });

    test("strips the tcp: protocol prefix the Azure portal writes in Server", () => {
      expect(
        fields(
          "Server=tcp:myserver.database.windows.net,1433;Initial Catalog=mydb;Persist Security Info=False;User ID=myuser;Password=secret;MultipleActiveResultSets=False;Encrypt=True;TrustServerCertificate=False;Connection Timeout=30;",
        ),
      ).toEqual({
        host: "myserver.database.windows.net",
        port: "1433",
        user: "myuser",
        password: "secret",
        database: "mydb",
        sslMode: "verify-full",
      });
    });

    test("strips the tcp: prefix case-insensitively and without a port", () => {
      expect(fields("Server=TCP:myserver;Database=mydb;")).toMatchObject({ host: "myserver", port: "1433" });
    });

    test("keeps a host that only starts with the letters tcp", () => {
      expect(fields("Server=tcp-gateway,1433;").host).toBe("tcp-gateway");
    });

    test("names a named-pipes server instead of writing it into host", () => {
      expect(read("Server=np:myserver;Database=mydb;User Id=sa;")).toEqual({
        outcome: "read",
        fields: { user: "sa", database: "mydb" },
        notices: [],
        cautions: [serverProtocolCaution("np")],
      });
    });

    test("names a shared-memory server, in the protocol's own spelling", () => {
      const reading = read("Server=LPC:myserver;");
      expect(reading.fields.host).toBeUndefined();
      expect(reading.cautions).toEqual([serverProtocolCaution("lpc")]);
    });

    test("ADO.NET with trailing semicolons and empty parts", () => {
      expect(fields("Server=host;Database=db;;;")).toMatchObject({ host: "host", database: "db" });
    });

    test("ADO.NET with no user/password", () => {
      const read = fields("Server=myhost;Database=testdb;");
      expect(read.user).toBeUndefined();
      expect(read.password).toBeUndefined();
      expect(read.database).toBe("testdb");
    });
  });

  describe("SQL Server Encrypt / TrustServerCertificate", () => {
    test("Encrypt=True without TrustServerCertificate validates the chain and the name", () => {
      expect(fields("Server=sql;Database=db;Encrypt=True;").sslMode).toBe("verify-full");
    });

    test("Encrypt=yes with TrustServerCertificate=false is verify-full", () => {
      expect(fields("Server=sql;Encrypt=yes;TrustServerCertificate=no;").sslMode).toBe("verify-full");
    });

    test("Encrypt=Strict is verify-full", () => {
      expect(fields("Server=sql;Encrypt=Strict;").sslMode).toBe("verify-full");
    });

    test("Encrypt=False is disable", () => {
      expect(fields("Server=sql;Encrypt=False;").sslMode).toBe("disable");
      expect(fields("Server=sql;Encrypt=no;").sslMode).toBe("disable");
    });

    test("an absent Encrypt says nothing: the two .NET drivers default it differently", () => {
      const reading = read("Server=sql;Database=db;User Id=sa;Password=pw;");
      expect(reading.fields.sslMode).toBeUndefined();
      expect(reading.cautions).toEqual([]);
    });

    test("an unrecognised Encrypt does not become disable", () => {
      const reading = read("Server=sql;Encrypt=Maybe;");
      expect(reading.fields.sslMode).toBeUndefined();
      expect(reading.cautions).toEqual([tlsNotAppliedCaution("Encrypt")]);
      expect(reading.cautions[0]).not.toContain("Maybe");
    });

    test("an unrecognised TrustServerCertificate is named rather than guessed", () => {
      const reading = read("Server=sql;Encrypt=True;TrustServerCertificate=Sometimes;");
      expect(reading.fields.sslMode).toBeUndefined();
      expect(reading.cautions).toEqual([tlsNotAppliedCaution("TrustServerCertificate")]);
    });
  });

  test("every reading holds to the SDK's paste reading form", () => {
    for (const text of [
      "Server=myserver,1434;Database=mydb;User Id=sa;Password=secret;",
      "Server=np:myserver;Database=mydb;User Id=sa;",
      "Server=sql;Encrypt=Maybe;",
      "mssql://sa:pw@host:1433/db?encrypt=true&trustServerCertificate=true",
      "mssql://:::bad",
    ]) {
      expect(checkFunctionAnswer("/connection/connectionString/paste/reader", pasteReader(text), [text])).toEqual({
        kind: "read",
        answer: pasteReader(text),
      });
    }
  });
});
