/**
 * The TLS parameter of a connection string that mysql2 would not read: the parameters the legacy provider refused by
 * name before any socket opened (tests/unit/db/mysql/tunnel-tls-identity.test.ts "MySQL TLS a connection string asks
 * for" at a3e79b594), read here from the copied reader itself, and the boolean and mode spellings Studio's parser read
 * the same way (tests/unit/lib/connection-string-parser.test.ts, its mysql TLS cases, at a3e79b594).
 *
 * mysql2 copies every query parameter of a connection string into an option of the same name, and `ssl` is the only
 * TLS option among them, so `ssl-mode`, `sslmode` and `useSSL` become options it ignores: a string that asks for TLS
 * through one of them would connect in plaintext.
 */
import { describe, expect, test } from "bun:test";
import { mysqlStringTLSTheDriverIgnores } from "../../src/connection-string-tls";

const ignored = (query: string) => mysqlStringTLSTheDriverIgnores(`mysql://reader@127.0.0.1:3306/app${query}`);

describe("mysqlStringTLSTheDriverIgnores", () => {
  test.each([
    "ssl-mode=REQUIRED",
    "ssl-mode=VERIFY_CA",
    "ssl-mode=VERIFY_IDENTITY",
    "sslmode=required",
    "sslmode=verify_ca",
    "sslmode=Verify_Identity",
    "useSSL=true",
    "usessl=TRUE",
    "useSSL=1",
    // mysql2 reads `ssl` by that exact name only, so `SSL=true` is an option it ignores as well.
    "SSL=true",
  ])("names %s, as written, as TLS the driver ignores", (parameter) => {
    expect(ignored(`?${parameter}`)).toBe(parameter);
  });

  test.each(["?ssl-mode=DISABLED", "?sslmode=PREFERRED", "?useSSL=false", "?ssl=0", ""])(
    "answers null for %p, which asks for no encryption the driver would drop",
    (query) => {
      expect(ignored(query)).toBeNull();
    },
  );

  test("answers null for the ssl parameter mysql2 reads itself, a boolean or its object form", () => {
    expect(ignored("?ssl=true")).toBeNull();
    expect(ignored('?ssl={"rejectUnauthorized":true}')).toBeNull();
  });

  test("a mode is read before a boolean flag, so the mode decides", () => {
    expect(ignored("?useSSL=true&ssl-mode=DISABLED")).toBeNull();
    expect(ignored("?ssl=false&ssl-mode=REQUIRED")).toBe("ssl-mode=REQUIRED");
  });

  test("a value no TLS table maps, and the form's own verify-system, ask for no mode and are not named", () => {
    expect(ignored("?useSSL=maybe")).toBeNull();
    expect(ignored("?ssl-mode=verify-system")).toBeNull();
    // An Object.prototype key is no table entry.
    expect(ignored("?sslmode=constructor")).toBeNull();
  });

  test("a string new URL rejects is left to the driver's own parse", () => {
    expect(mysqlStringTLSTheDriverIgnores("not a url?ssl-mode=REQUIRED")).toBeNull();
  });
});
