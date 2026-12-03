/**
 * Redis's paste reader: Redis's cases moved out of the shared test tests/unit/lib/connection-string-parser.test.ts,
 * under their describe paths, with their titles, inputs, assertions and comments kept, but for each password in a URI's
 * userinfo, generated at run time (mixed case where the case asserts the case is kept) and asserted on the generated
 * value. "parses %s:// URLs without regard to scheme case" holds Redis's row as a one-row table, so its printed title
 * is exact. The rules over every scheme stay in that file on its other engines. Redis's switch removes
 * tests/unit/db/redis/ whole and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { detectConnectionStringType, parseConnectionString } from "@/lib/connection-string-parser";

/** A password generated at run time, lowercase hex. */
const generated = (): string => randomUUID().replaceAll("-", "");

/** A password generated at run time whose letter case a reader could lose. */
const mixedCase = (): string => `Pa${generated().slice(0, 12)}SS`;

describe("parseConnectionString", () => {
  describe("redis:// and rediss:// URLs", () => {
    test("parses redis URL", () => {
      const password = generated();
      const result = parseConnectionString(`redis://default:${password}@redis-host:6379/0`);
      expect(result).not.toBeNull();
      expect(result!.type).toBe("redis");
      expect(result!.host).toBe("redis-host");
      expect(result!.port).toBe("6379");
      expect(result!.user).toBe("default");
      expect(result!.password).toBe(password);
      expect(result!.database).toBe("0");
    });

    test("parses rediss (TLS) URL", () => {
      const result = parseConnectionString(`rediss://user:${generated()}@tls-host:6380/1`);
      expect(result).not.toBeNull();
      expect(result!.type).toBe("redis");
      expect(result!.host).toBe("tls-host");
      expect(result!.port).toBe("6380");
    });

    test("uses default port 6379 when omitted", () => {
      const result = parseConnectionString("redis://host/0");
      expect(result!.port).toBe("6379");
    });

    // rediss:// IS the transport, exactly as https:// is for ClickHouse: ioredis only
    // negotiates TLS when a `tls` option is present, and that option is built from
    // `config.ssl`, so dropping the scheme sends plaintext to a TLS-only port and the
    // paste fails with a bare "Connection is closed." (measured, redis.md 4.3).
    test("carries the TLS intent of a rediss:// endpoint", () => {
      expect(parseConnectionString(`rediss://user:${generated()}@tls-host:6380/1`)!.sslMode).toBe("require");
    });

    // The plain scheme is an explicit plaintext choice, not an absent one, so pasting
    // it must be able to clear a "require" the form is still holding.
    test("carries the plaintext intent of a redis:// endpoint", () => {
      expect(parseConnectionString("redis://redis-host:6379/0")!.sslMode).toBe("disable");
    });
  });
});

describe("detectConnectionStringType", () => {
  test("detects redis://", () => {
    expect(detectConnectionStringType("redis://host")).toBe("redis");
  });

  test("detects rediss://", () => {
    expect(detectConnectionStringType("rediss://host")).toBe("redis");
  });
});

describe("parseConnectionString: TLS parameters", () => {
  describe("engines whose scheme already decides", () => {
    test("a rediss:// query string does not override the scheme's require", () => {
      expect(parseConnectionString("rediss://host:6379?sslmode=disable")!.sslMode).toBe("require");
    });

    test("a redis:// query string does not override the scheme's plaintext", () => {
      expect(parseConnectionString("redis://host:6379/0?sslmode=require")!.sslMode).toBe("disable");
    });
  });
});

describe("parseConnectionString: case-insensitive schemes (#1916)", () => {
  test.each([["Redis", "redis", "6379"]] as const)(
    "parses %s:// URLs without regard to scheme case",
    (scheme, type, port) => {
      const password = mixedCase();
      const uri = `${scheme}://User:${password}@Host/MyDB`;
      expect(parseConnectionString(uri)).toMatchObject({
        type,
        host: "Host",
        port,
        user: "User",
        password,
        database: "MyDB",
      });
      expect(detectConnectionStringType(uri)).toBe(type);
    },
  );

  test("REDISS:// still requires TLS and Redis:// still selects plaintext", () => {
    const password = mixedCase();
    expect(parseConnectionString(`REDISS://User:${password}@Host/MyDB`)).toMatchObject({
      type: "redis",
      host: "Host",
      port: "6379",
      user: "User",
      password,
      database: "MyDB",
      sslMode: "require",
    });
    expect(parseConnectionString("Redis://Host")!.sslMode).toBe("disable");
  });
});
