/**
 * A pasted `libsql://` URL read by Studio's connection string reader. Every token is generated at run time, and every
 * host is a reserved example name (RFC 2606).
 */
import { describe, expect, test } from "bun:test";
import { detectConnectionStringType, parseConnectionString } from "@/lib/connection-string-parser";

/** A token whose letters are of both cases, generated at run time, so a reader that folds case changes it. */
function mixedCaseToken(): string {
  return [...crypto.getRandomValues(new Uint8Array(12))]
    .map((byte, index) => {
      const letter = String.fromCharCode(97 + (byte % 26));
      return index % 2 === 0 ? letter.toUpperCase() : letter;
    })
    .join("");
}

describe("libsql:// URLs", () => {
  test("parses the URL Turso's own CLI prints, token and all", () => {
    const token = crypto.randomUUID();
    const host = "libredb-probe-424.aws-eu-west-1.example.com";
    const result = parseConnectionString(`libsql://${host}?authToken=${token}`);

    expect(result).not.toBeNull();
    expect(result!.type).toBe("libsql");
    expect(result!.host).toBe(host);
    // 443 under required TLS: `libsql://` has no plaintext form, and Turso serves
    // every database over HTTPS on a hostname that identifies the database.
    expect(result!.port).toBe("443");
    expect(result!.sslMode).toBe("require");
    // The credential is a TOKEN, and it rides in the query string rather than in
    // the authority - so it lands in `password`, which is the field the provider
    // sends as a bearer credential.
    expect(result!.password).toBe(token);
  });

  test("keeps an explicit port, for a self-hosted server behind TLS", () => {
    expect(parseConnectionString(`libsql://sqld.example.com:8443?authToken=${crypto.randomUUID()}`)!.port).toBe("8443");
  });

  test("falls back to a token written in the authority", () => {
    const token = crypto.randomUUID();
    expect(parseConnectionString(`libsql://ignored:${token}@db.example.com`)!.password).toBe(token);
  });

  test("names no database, because on libSQL the database IS the host", () => {
    expect(parseConnectionString(`libsql://db.example.com?authToken=${crypto.randomUUID()}`)!.database).toBeUndefined();
  });

  test("carries no token when the URL holds none, rather than an empty one", () => {
    expect(parseConnectionString("libsql://db.example.com")!.password).toBeUndefined();
  });

  test("answers null for a libsql:// string that is not a URL", () => {
    expect(parseConnectionString("libsql://:::bad")).toBeNull();
  });

  test("detects the scheme without parsing it", () => {
    expect(detectConnectionStringType(`libsql://db.example.com?authToken=${crypto.randomUUID()}`)).toBe("libsql");
  });
});

test("LIBSQL:// preserves the authToken value's case", () => {
  const token = mixedCaseToken();
  expect(token).not.toBe(token.toLowerCase());
  expect(token).not.toBe(token.toUpperCase());
  expect(parseConnectionString(`LIBSQL://Db-Org.example.com?authToken=${token}`)).toMatchObject({
    type: "libsql",
    host: "Db-Org.example.com",
    port: "443",
    password: token,
    sslMode: "require",
  });
});
