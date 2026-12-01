/**
 * ClickHouse's paste reader: ClickHouse's cases moved out of the shared tests tests/unit/lib/connection-string-parser.test.ts
 * and tests/unit/lib/db/server-catalog.test.ts, each with its title, describe path, inputs and assertions kept, but for
 * the passwords written into a pasted URL, which are generated at run time here. The rules over every paste reader stay
 * in those files. ClickHouse's switch removes tests/unit/db/clickhouse/ whole and names each title here in its case
 * table.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { GrantRegister } from "@libredb/grant-register";
import { detectConnectionStringType, parseConnectionString } from "@/lib/connection-string-parser";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { CONNECTION_STRING_PASTES, ENGINE_URI_SCHEMES } from "@/lib/db/connection-string";
import { type AdmittedForCatalog, catalogConflicts, composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { admittedFor, admittedManifest, withUrlForm } from "../../../helpers/package-catalog";

describe("parseConnectionString", () => {
  describe("clickhouse://, http:// and https:// URLs", () => {
    test("parses a full clickhouse:// URL", () => {
      const secret = randomUUID();
      const result = parseConnectionString(`clickhouse://libredb:${secret}@127.0.0.1:8123/demo`);
      expect(result).not.toBeNull();
      expect(result!.type).toBe("clickhouse");
      expect(result!.host).toBe("127.0.0.1");
      expect(result!.port).toBe("8123");
      expect(result!.user).toBe("libredb");
      expect(result!.password).toBe(secret);
      expect(result!.database).toBe("demo");
    });

    test("uses the HTTP port 8123 when clickhouse:// omits it, not the native 9000", () => {
      const result = parseConnectionString(`clickhouse://libredb:${randomUUID()}@ch-host/demo`);
      expect(result!.type).toBe("clickhouse");
      expect(result!.host).toBe("ch-host");
      expect(result!.port).toBe("8123");
    });

    test("parses a plain http:// endpoint as ClickHouse", () => {
      const result = parseConnectionString(`http://libredb:${randomUUID()}@localhost:18123/demo`);
      expect(result!.type).toBe("clickhouse");
      expect(result!.port).toBe("18123");
      expect(result!.database).toBe("demo");
    });

    test("uses 8123 for an http:// endpoint with no port", () => {
      const result = parseConnectionString("http://ch-host/demo");
      expect(result!.type).toBe("clickhouse");
      expect(result!.port).toBe("8123");
      expect(result!.user).toBeUndefined();
      expect(result!.password).toBeUndefined();
    });

    test("uses 8443 for an https:// endpoint with no port", () => {
      const result = parseConnectionString("https://ch.example.clickhouse.cloud/default");
      expect(result!.type).toBe("clickhouse");
      expect(result!.host).toBe("ch.example.clickhouse.cloud");
      expect(result!.port).toBe("8443");
      expect(result!.database).toBe("default");
    });

    test("respects an explicit port on an https:// endpoint", () => {
      const result = parseConnectionString(`https://user:${randomUUID()}@ch.example.clickhouse.cloud:9440/default`);
      expect(result!.port).toBe("9440");
    });

    // Without this the fields alone cannot express TLS, so a pasted ClickHouse Cloud
    // URL would connect as plaintext HTTP to an https port and fail opaquely.
    test("carries the TLS intent of an https:// endpoint", () => {
      expect(parseConnectionString("https://ch.example.clickhouse.cloud/default")!.sslMode).toBe("require");
    });

    // http:// is an explicit choice, not an absent one: pasting it must be able to
    // turn TLS OFF, or a form still holding "require" from a previous edit would
    // send HTTPS to a plaintext endpoint.
    test("carries the plaintext intent of an http:// endpoint", () => {
      expect(parseConnectionString("http://ch-host:8123/demo")!.sslMode).toBe("disable");
    });

    // clickhouse:// names no transport, so it is the one scheme that must defer to
    // whatever TLS setting the form already carries.
    test("leaves the TLS intent unset for the scheme-neutral clickhouse:// form", () => {
      expect(parseConnectionString("clickhouse://ch-host:8123/demo")!.sslMode).toBeUndefined();
    });

    test("leaves the database undefined when the URL carries no path", () => {
      const result = parseConnectionString("clickhouse://ch-host:8123");
      expect(result!.type).toBe("clickhouse");
      expect(result!.database).toBeUndefined();
    });

    test("decodes URL-encoded credentials", () => {
      const secret = randomUUID();
      const result = parseConnectionString(`https://user%40corp:p%40${secret}%23@ch-host/demo`);
      expect(result!.user).toBe("user@corp");
      expect(result!.password).toBe(`p@${secret}#`);
    });

    test("returns null for a malformed ClickHouse URL", () => {
      expect(parseConnectionString("clickhouse://:::bad")).toBeNull();
      expect(parseConnectionString("http://:::bad")).toBeNull();
      expect(parseConnectionString("https://:::bad")).toBeNull();
    });
  });

  describe("Druid has no connection-string form", () => {
    test("http:// and https:// stay ClickHouse, even on Druid's Router port", () => {
      // The consequence of Druid having no scheme (#265), recorded rather than hidden: the generic
      // HTTP schemes were claimed by ClickHouse first (issue #264), so pasting a Druid
      // Router URL selects ClickHouse. A Druid connection is made through the form
      // fields instead, which is why its form has no paste toggle at all.
      expect(detectConnectionStringType("http://localhost:8888")).toBe("clickhouse");
      expect(parseConnectionString("http://localhost:8888")!.type).toBe("clickhouse");
    });
  });

  describe("Trino has no connection-string form", () => {
    test("http:// and https:// stay ClickHouse, even on the coordinator port", () => {
      // Same consequence Druid records: the generic HTTP schemes were claimed by
      // ClickHouse first (issue #264), and two engines cannot own one scheme. A Trino
      // connection is made through the form fields, which is why its form has no paste
      // toggle at all.
      expect(detectConnectionStringType("http://localhost:8080")).toBe("clickhouse");
      expect(parseConnectionString("http://localhost:8080")!.type).toBe("clickhouse");
    });
  });
});

describe("detectConnectionStringType", () => {
  test("detects clickhouse://", () => {
    expect(detectConnectionStringType("clickhouse://host")).toBe("clickhouse");
  });

  test("detects a bare http:// and https:// endpoint as clickhouse", () => {
    // ClickHouse is the only provider addressed over plain HTTP, so the generic
    // schemes are unambiguous.
    expect(detectConnectionStringType("http://host:8123/demo")).toBe("clickhouse");
    expect(detectConnectionStringType("https://ch.example.clickhouse.cloud")).toBe("clickhouse");
  });
});

describe("parseConnectionString: TLS parameters", () => {
  describe("engines whose scheme already decides", () => {
    test("an https:// ClickHouse URL keeps require", () => {
      expect(parseConnectionString("https://host/default?sslmode=prefer")!.sslMode).toBe("require");
    });
  });
});

describe("parseConnectionString: Snowflake URLs, decomposed into fields and never kept", () => {
  test("every other https:// paste still resolves to ClickHouse", () => {
    const clickhouse = parseConnectionString("https://myacct.clickhouse.cloud:8443");
    expect(clickhouse!.type).toBe("clickhouse");
    expect(clickhouse!.host).toBe("myacct.clickhouse.cloud");
    expect(parseConnectionString("https://snowflakecomputing.com.evil.example/")!.type).toBe("clickhouse");
    expect(parseConnectionString("https://app.snowflake.com.evil.example/a/b")!.type).toBe("clickhouse");
  });
});

describe("parseConnectionString: case-insensitive schemes (#1916)", () => {
  test.each([["CLICKHOUSE", "clickhouse", "8123"]] as const)(
    "parses %s:// URLs without regard to scheme case",
    (scheme, type, port) => {
      const secret = randomUUID().toUpperCase();
      const uri = `${scheme}://User:${secret}@Host/MyDB`;
      expect(parseConnectionString(uri)).toMatchObject({
        type,
        host: "Host",
        port,
        user: "User",
        password: secret,
        database: "MyDB",
      });
      expect(detectConnectionStringType(uri)).toBe(type);
    },
  );

  test.each([
    ["HTTP", "8123", "disable"],
    ["HTTPS", "8443", "require"],
  ])("parses %s:// as ClickHouse when the host is not Snowflake's", (scheme, port, sslMode) => {
    const secret = randomUUID().toUpperCase();
    const uri = `${scheme}://User:${secret}@ch-host/MyDB`;
    expect(parseConnectionString(uri)).toMatchObject({
      type: "clickhouse",
      host: "ch-host",
      port,
      user: "User",
      password: secret,
      database: "MyDB",
      sslMode,
    });
    expect(detectConnectionStringType(uri)).toBe("clickhouse");
  });
});

describe("the set rules", () => {
  /** `name version rule` of each conflict, the set read against `register` (Studio's own unless named). */
  const named = (packages: readonly AdmittedForCatalog[], register: GrantRegister = STUDIO_GRANT_REGISTER) =>
    catalogConflicts(packages, register).map(({ name, version, rule }) => `${name} ${version} ${rule}`);

  /** A package `name` serving engine `id`, whose paste states a URL form listing `schemes`. */
  const formPackage = (name: string, id: string, schemes: readonly string[]) =>
    admittedFor(
      name,
      admittedManifest(id, withUrlForm({ schemes: schemes.map((scheme) => [scheme, 7000, null] as const) })),
    );

  /**
   * The schemes a bundled paste row claims, read from its own formats: the leading scheme of each format, kept only
   * where the row claims the bare text `<scheme>://`, so the test spells no reader's knowledge of its own.
   */
  const claimedSchemes = (paste: (typeof CONNECTION_STRING_PASTES)[number]["paste"]) =>
    paste.formats
      .map((format) => /^[a-z][a-z0-9+.-]*/.exec(format)?.[0])
      .filter((scheme): scheme is string => scheme !== undefined && paste.claims(`${scheme}://`));

  // The catch-all member: ClickHouse's reader is the bundled paste row that reads `http://` and `https://` as its own.
  test("a URL form's scheme a bundled paste reader claims, as its own, as an alias or as the catch-all, refuses the package as paste-scheme", () => {
    const canonical = new Set(Object.values(ENGINE_URI_SCHEMES));
    const catchAll = CONNECTION_STRING_PASTES.filter(({ paste }) => paste.catchAll)
      .flatMap(({ paste }) => claimedSchemes(paste))
      .find((scheme) => !canonical.has(scheme));
    const quiet = admittedFor("acme-quiet", admittedManifest("acmequiet"));
    for (const scheme of [catchAll]) {
      expect(scheme).toBeDefined();
      const claimant = formPackage("acme-url-claimant", "acmeurlclaim", [`acmeurlclaim`, scheme as string]);
      expect(named([claimant, quiet])).toEqual(["acme-url-claimant 1.0.0 paste-scheme"]);
      expect(() => composeServerCatalog([claimant], [], STUDIO_GRANT_REGISTER)).toThrow(
        "the admitted packages still conflict",
      );
    }
  });
});
