import { afterAll, afterEach, beforeAll, describe, expect, it, spyOn } from "bun:test";
import { readFileSync } from "fs";
import path from "path";
import { z } from "zod";
import {
  describeIssues,
  entriesFromConfig,
  parseSeedConfigText,
  seedConfigFormatOf,
  unavailableFromConfig,
} from "@/lib/seed/sources/config-text";
import { OperatorSourceError } from "@/lib/seed/sources/types";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { servingCommittedPackages } from "../../../helpers/committed-package-catalog";

// PostgreSQL is served from its provider package (#3177), as boot admits it: each case reads its engine from the
// package's committed manifest.
beforeAll(() => installServerCatalog(servingCommittedPackages("provider-postgres")));
afterAll(forgetServerCatalog);

const FIXTURES = path.resolve(__dirname, "../../../fixtures/seed-connections");
const fixturePath = (name: string): string => path.join(FIXTURES, name);
const fixtureText = (name: string): string => readFileSync(fixturePath(name), "utf8");

/** The OperatorSourceError `run` throws; any other outcome fails the test. */
function sourceErrorOf(run: () => unknown): OperatorSourceError {
  try {
    run();
  } catch (err) {
    if (err instanceof OperatorSourceError) return err;
    throw err;
  }
  throw new Error("expected an OperatorSourceError, and nothing was thrown");
}

const connection = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  name: `Connection ${id}`,
  type: "postgres",
  host: `${id}.internal`,
  roles: ["admin"],
  ...extra,
});

describe("OperatorSourceError", () => {
  it("is an Error with its name, its code and the cause it was given", () => {
    const cause = new Error("parser detail");
    const error = new OperatorSourceError("unparseable", "Failed to parse seed config at X: Y", { cause });

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("OperatorSourceError");
    expect(error.code).toBe("unparseable");
    expect(error.message).toBe("Failed to parse seed config at X: Y");
    expect(error.cause).toBe(cause);
  });
});

describe("seedConfigFormatOf", () => {
  it.each([
    ["seed-connections.json", "json"],
    ["seed-connections.yaml", "yaml"],
    ["seed-connections.yml", "yaml"],
    // The extension is compared as written, as the seed file loader always did.
    ["seed-connections.JSON", "yaml"],
    ["SEED_CONFIG_INLINE", "yaml"],
  ] as const)("reads %s as %s", (name, format) => {
    expect(seedConfigFormatOf(name)).toBe(format);
  });
});

describe("describeIssues", () => {
  it("writes each issue as its dotted path and its message, joined by '; '", () => {
    const schema = z.object({
      a: z.string({ error: "a is wrong" }),
      b: z.object({ c: z.number({ error: "c is wrong" }) }),
    });
    const parsed = schema.safeParse({ a: 1, b: { c: "x" } });
    if (parsed.success) throw new Error("the premise: this input is refused");

    expect(describeIssues(parsed.error)).toBe("a: a is wrong; b.c: c is wrong");
  });

  it("writes an issue with an empty path as its message alone, with no leading ': '", () => {
    const rootOnly = z
      .object({})
      .refine(() => false, { message: "root is wrong" })
      .safeParse({});
    if (rootOnly.success) throw new Error("the premise: this input is refused");

    expect(describeIssues(rootOnly.error)).toBe("root is wrong");
  });
});

describe("parseSeedConfigText", () => {
  it("parses and validates a YAML config", () => {
    const config = parseSeedConfigText(fixtureText("valid-config.yaml"), "/seed/valid.yaml", "yaml", false);

    expect(config.version).toBe("1");
    expect(config.connections.map((conn) => conn.id)).toEqual([
      "test-postgres",
      "test-analytics",
      "test-uri",
      "test-replica",
    ]);
  });

  it("parses and validates a JSON config", () => {
    const config = parseSeedConfigText(fixtureText("valid-config.json"), "/seed/valid.json", "json", false);

    expect(config.connections.map((conn) => conn.id)).toEqual(["test-postgres"]);
  });

  // A parser's message quotes the line it failed on, and in a seed file that line can hold a plaintext password.
  it("says where YAML fails to parse, with the code, the line and the column, and quotes none of it", () => {
    const origin = fixturePath("malformed-secret-config.yaml");
    const error = sourceErrorOf(() =>
      parseSeedConfigText(fixtureText("malformed-secret-config.yaml"), origin, "yaml", false),
    );

    expect(error.code).toBe("unparseable");
    expect(error.message).toBe(`Failed to parse seed config at ${origin}: BAD_SCALAR_START at line 8, column 15`);
    // Control: the parser's own message quotes the password, and stays reachable as the cause.
    expect((error.cause as Error).message).toContain("CanaryPlaintextPassword");
  });

  // `parse` from `yaml` hands a warning to process.emitWarning, which prints the quoted source line to stderr outside
  // the logger; an unquoted password that starts with "!" is an unresolved tag, and its warning names the password.
  it("fails on a YAML warning, names its code and position only, and prints nothing", () => {
    const TEST_PASSWORD = "TEST_PASSWORD";
    const emitWarning = spyOn(process, "emitWarning").mockImplementation(() => {});
    const consoleWarn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const text = [
        'version: "1"',
        "connections:",
        "  - id: tagged",
        "    name: Tagged",
        "    type: postgres",
        "    host: db.internal",
        `    password: !${TEST_PASSWORD}`,
        "",
      ].join("\n");
      const error = sourceErrorOf(() => parseSeedConfigText(text, "/seed/tagged.yaml", "yaml", false));

      expect(error.code).toBe("unparseable");
      expect(error.message).toBe(
        "Failed to parse seed config at /seed/tagged.yaml: TAG_RESOLVE_FAILED at line 7, column 15",
      );
      expect(error.message).not.toContain(TEST_PASSWORD);
      expect(emitWarning).not.toHaveBeenCalled();
      expect(consoleWarn).not.toHaveBeenCalled();
    } finally {
      emitWarning.mockRestore();
      consoleWarn.mockRestore();
    }
  });

  it("says YAML fails to load without quoting an alias it names", () => {
    const origin = fixturePath("malformed-alias-config.yaml");
    const error = sourceErrorOf(() =>
      parseSeedConfigText(fixtureText("malformed-alias-config.yaml"), origin, "yaml", false),
    );

    expect(error.code).toBe("unparseable");
    expect(error.message).toBe(`Failed to parse seed config at ${origin}: the file is not valid YAML`);
    expect((error.cause as Error).message).toContain("CanaryAliasPassword");
  });

  // A binary scalar answers a Buffer, so the schema's refusal of it in a text field names a Buffer.
  it.each([
    ["the core schema", ""],
    ["YAML 1.1", "%YAML 1.1\n---\n"],
  ])("refuses a binary scalar in a text field with the sentence it always had, under %s", (_schema, head) => {
    const text = [
      `${head}version: "1"`,
      "connections:",
      "  - id: binary",
      "    name: !!binary aGVsbG8=",
      "    type: postgres",
      "    host: db.internal",
      '    roles: ["*"]',
      "",
    ].join("\n");
    const error = sourceErrorOf(() => parseSeedConfigText(text, "/seed/binary.yaml", "yaml", false));

    expect(error.code).toBe("invalid");
    expect(error.message).toContain("expected string, received Buffer");
  });

  it("says JSON fails to parse without quoting it", () => {
    const origin = fixturePath("malformed-secret-config.json");
    const error = sourceErrorOf(() =>
      parseSeedConfigText(fixtureText("malformed-secret-config.json"), origin, "json", false),
    );

    expect(error.code).toBe("unparseable");
    expect(error.message).toBe(`Failed to parse seed config at ${origin}: the file is not valid JSON`);
    expect((error.cause as Error).message).toContain("CanaryPlaintextPassword");
  });

  it("names the origin of a config the schema refuses", () => {
    const origin = fixturePath("invalid-config.yaml");
    const error = sourceErrorOf(() => parseSeedConfigText(fixtureText("invalid-config.yaml"), origin, "yaml", false));

    expect(error.code).toBe("invalid");
    expect(error.message.startsWith(`Invalid seed config at ${origin}: `)).toBe(true);
  });

  it("writes every schema issue with the issue format of describeIssues", () => {
    const text = JSON.stringify({ version: "2", connections: [] });
    const error = sourceErrorOf(() => parseSeedConfigText(text, "SEED_CONFIG_INLINE", "json", false));

    expect(error.message).toBe(
      'Invalid seed config at SEED_CONFIG_INLINE: version: Invalid input: expected "1"; connections: At least one connection is required',
    );
  });

  it("refuses two connections with one id inside one config", () => {
    const text = JSON.stringify({ version: "1", connections: [connection("dup"), connection("dup")] });
    const error = sourceErrorOf(() => parseSeedConfigText(text, "/seed/dup.json", "json", false));

    expect(error.code).toBe("invalid");
    expect(error.message).toBe(
      'Invalid seed config at /seed/dup.json: connections.1.id: Connection id "dup" is declared more than once',
    );
  });

  it("names the fields of a refused connection and none of their values", () => {
    // The type is a number: a type that is text and names no provider is an entry of its own (FND-1), whose other fields
    // are not read, so it would not show the password refused.
    const values = ["Canary_Id_Value", "1234567890", "9876543210", "canary-color-value", "canary-role-value"];
    const text = JSON.stringify({
      version: "1",
      connections: [
        {
          id: values[0],
          name: "Refused",
          type: Number(values[1]),
          password: Number(values[2]),
          color: values[3],
          roles: [values[4]],
        },
      ],
    });
    const error = sourceErrorOf(() => parseSeedConfigText(text, "/seed/refused.json", "json", false));

    expect(error.code).toBe("invalid");
    for (const field of ["connections.0.id", "connections.0.type", "connections.0.password", "connections.0.color"]) {
      expect(error.message).toContain(`${field}: `);
    }
    for (const value of values) expect(error.message).not.toContain(value);
  });

  describe("custom roles (OIDC_ROLE_PREFIX)", () => {
    const origProvider = process.env.NEXT_PUBLIC_AUTH_PROVIDER;
    const origPrefix = process.env.OIDC_ROLE_PREFIX;

    afterEach(() => {
      if (origProvider !== undefined) process.env.NEXT_PUBLIC_AUTH_PROVIDER = origProvider;
      else delete process.env.NEXT_PUBLIC_AUTH_PROVIDER;

      if (origPrefix !== undefined) process.env.OIDC_ROLE_PREFIX = origPrefix;
      else delete process.env.OIDC_ROLE_PREFIX;
    });

    it("refuses a custom role under NEXT_PUBLIC_AUTH_PROVIDER=openshift, prefix or not, with the unchanged message", () => {
      process.env.NEXT_PUBLIC_AUTH_PROVIDER = "openshift";
      process.env.OIDC_ROLE_PREFIX = "team-";

      const text = JSON.stringify({
        version: "1",
        connections: [connection("analytics", { roles: ["team-data"] })],
      });
      const error = sourceErrorOf(() => parseSeedConfigText(text, "/seed/custom.json", "json", false));
      expect(error.code).toBe("invalid");
      expect(error.message).toContain('requires NEXT_PUBLIC_AUTH_PROVIDER="oidc" and OIDC_ROLE_PREFIX to be set');
    });

    it("throws the invalid-mode message under an unknown NEXT_PUBLIC_AUTH_PROVIDER value", () => {
      process.env.NEXT_PUBLIC_AUTH_PROVIDER = "oidc2";
      process.env.OIDC_ROLE_PREFIX = "team-";

      const text = JSON.stringify({
        version: "1",
        connections: [connection("analytics", { roles: ["team-data"] })],
      });
      expect(() => parseSeedConfigText(text, "/seed/custom.json", "json", false)).toThrow(
        "NEXT_PUBLIC_AUTH_PROVIDER must be local, oidc or openshift",
      );
    });

    it("refuses a custom role when NEXT_PUBLIC_AUTH_PROVIDER is not oidc", () => {
      delete process.env.NEXT_PUBLIC_AUTH_PROVIDER;
      process.env.OIDC_ROLE_PREFIX = "team-";

      const text = JSON.stringify({
        version: "1",
        connections: [connection("analytics", { roles: ["team-data"] })],
      });
      const error = sourceErrorOf(() => parseSeedConfigText(text, "/seed/custom.json", "json", false));
      expect(error.code).toBe("invalid");
      expect(error.message).toContain('connection "analytics" declares custom role "team-data"');
      expect(error.message).toContain("/seed/custom.json");
    });

    it("holds a custom role on an entry whose type names no provider to the rules of every role", () => {
      delete process.env.NEXT_PUBLIC_AUTH_PROVIDER;
      process.env.OIDC_ROLE_PREFIX = "team-";

      const text = JSON.stringify({
        version: "1",
        connections: [connection("pg"), connection("acme", { type: "acmefoo", roles: ["team-data"] })],
      });
      const error = sourceErrorOf(() => parseSeedConfigText(text, "/seed/custom.json", "json", false));
      expect(error.code).toBe("invalid");
      expect(error.message).toContain('connection "acme" declares custom role "team-data"');

      process.env.NEXT_PUBLIC_AUTH_PROVIDER = "oidc";
      const admitted = parseSeedConfigText(text, "/seed/custom.json", "json", false);
      expect(admitted.unavailable.map((entry) => entry.roles)).toEqual([["team-data"]]);

      const reserved = JSON.stringify({
        version: "1",
        connections: [connection("acme", { type: "acmefoo", roles: ["Admin"] })],
      });
      expect(sourceErrorOf(() => parseSeedConfigText(reserved, "/seed/custom.json", "json", false)).message).toContain(
        'connection "acme" declares reserved role "Admin"',
      );
    });

    it("refuses a custom role when OIDC_ROLE_PREFIX is not set", () => {
      process.env.NEXT_PUBLIC_AUTH_PROVIDER = "oidc";
      delete process.env.OIDC_ROLE_PREFIX;

      const text = JSON.stringify({
        version: "1",
        connections: [connection("analytics", { roles: ["team-data"] })],
      });
      const error = sourceErrorOf(() => parseSeedConfigText(text, "/seed/custom.json", "json", false));
      expect(error.code).toBe("invalid");
      expect(error.message).toContain('connection "analytics" declares custom role "team-data"');
    });

    it("refuses a custom role that does not start with OIDC_ROLE_PREFIX", () => {
      process.env.NEXT_PUBLIC_AUTH_PROVIDER = "oidc";
      process.env.OIDC_ROLE_PREFIX = "team-";

      const text = JSON.stringify({
        version: "1",
        connections: [connection("analytics", { roles: ["group-data"] })],
      });
      const error = sourceErrorOf(() => parseSeedConfigText(text, "/seed/custom.json", "json", false));
      expect(error.code).toBe("invalid");
      expect(error.message).toContain(
        'connection "analytics" declares role "group-data", which does not start with OIDC_ROLE_PREFIX "team-"',
      );
    });

    it("refuses reserved role ADMIN in any case even when prefix matches it", () => {
      process.env.NEXT_PUBLIC_AUTH_PROVIDER = "oidc";
      process.env.OIDC_ROLE_PREFIX = "A";

      const text = JSON.stringify({
        version: "1",
        connections: [connection("analytics", { roles: ["ADMIN"] })],
      });
      const error = sourceErrorOf(() => parseSeedConfigText(text, "/seed/custom.json", "json", false));
      expect(error.code).toBe("invalid");
      expect(error.message).toBe(
        'Invalid seed config at /seed/custom.json: connection "analytics" declares reserved role "ADMIN"',
      );
    });

    it("refuses reserved role User in any case even when prefix matches it", () => {
      process.env.NEXT_PUBLIC_AUTH_PROVIDER = "oidc";
      process.env.OIDC_ROLE_PREFIX = "U";

      const text = JSON.stringify({
        version: "1",
        connections: [connection("analytics", { roles: ["User"] })],
      });
      const error = sourceErrorOf(() => parseSeedConfigText(text, "/seed/custom.json", "json", false));
      expect(error.code).toBe("invalid");
      expect(error.message).toBe(
        'Invalid seed config at /seed/custom.json: connection "analytics" declares reserved role "User"',
      );
    });

    it("refuses reserved roles in non-OIDC mode as well", () => {
      delete process.env.NEXT_PUBLIC_AUTH_PROVIDER;
      delete process.env.OIDC_ROLE_PREFIX;

      const text = JSON.stringify({
        version: "1",
        connections: [connection("analytics", { roles: ["admin", "USER"] })],
      });
      const error = sourceErrorOf(() => parseSeedConfigText(text, "/seed/custom.json", "json", false));
      expect(error.code).toBe("invalid");
      expect(error.message).toBe(
        'Invalid seed config at /seed/custom.json: connection "analytics" declares reserved role "USER"',
      );
    });

    it("accepts custom roles matching OIDC_ROLE_PREFIX under oidc provider", () => {
      process.env.NEXT_PUBLIC_AUTH_PROVIDER = "oidc";
      process.env.OIDC_ROLE_PREFIX = "team-";

      const text = JSON.stringify({
        version: "1",
        connections: [connection("analytics", { roles: ["team-data", "admin"] })],
      });
      const config = parseSeedConfigText(text, "/seed/custom.json", "json", false);
      expect(config.connections[0].roles).toEqual(["team-data", "admin"]);
    });
  });
});

describe("entriesFromConfig", () => {
  it("merges each config's own defaults into its own entries only", () => {
    const withDefaults = parseSeedConfigText(
      JSON.stringify({
        version: "1",
        defaults: { managed: false, environment: "staging", ssl: { mode: "require" } },
        connections: [connection("a"), connection("b", { environment: "production" })],
      }),
      "/seed/one.json",
      "json",
      false,
    );
    const withoutDefaults = parseSeedConfigText(
      JSON.stringify({ version: "1", connections: [connection("c")] }),
      "/seed/two.json",
      "json",
      false,
    );

    const shape = (entries: ReturnType<typeof entriesFromConfig>) =>
      entries.map((entry) => [
        entry.origin,
        entry.literal,
        entry.connection.id,
        entry.connection.managed,
        entry.connection.environment,
        entry.connection.ssl?.mode,
      ]);

    expect(shape(entriesFromConfig(withDefaults, "/seed/one.json", false))).toEqual([
      ["/seed/one.json", false, "a", false, "staging", "require"],
      ["/seed/one.json", false, "b", false, "production", "require"],
    ]);
    expect(shape(entriesFromConfig(withoutDefaults, "/seed/two.json", true))).toEqual([
      ["/seed/two.json", true, "c", undefined, undefined, undefined],
    ]);
  });

  it("leaves every ${ENV} reference for the loader to resolve", () => {
    const config = parseSeedConfigText(fixtureText("valid-config.yaml"), "/seed/valid.yaml", "yaml", false);

    expect(entriesFromConfig(config, "/seed/valid.yaml", false)[0]?.connection.password).toBe("${TEST_PG_PASSWORD}");
  });
});

describe("unavailableFromConfig", () => {
  it("hands back each entry whose type names no provider with its origin, its environment defaulted as a connection's", () => {
    const text = JSON.stringify({
      version: "1",
      defaults: { managed: false, environment: "staging" },
      connections: [
        connection("pg"),
        connection("acme", { type: "acmefoo", password: "CANARY-7f3a" }),
        connection("zeta", { type: "zetadb", environment: "production" }),
      ],
    });
    const config = parseSeedConfigText(text, "/seed/one.json", "json", false);

    expect(entriesFromConfig(config, "/seed/one.json", false).map((entry) => entry.connection.id)).toEqual(["pg"]);
    expect(unavailableFromConfig(config, "/seed/one.json")).toEqual([
      {
        entry: { id: "acme", name: "Connection acme", type: "acmefoo", roles: ["admin"], environment: "staging" },
        origin: "/seed/one.json",
      },
      {
        entry: { id: "zeta", name: "Connection zeta", type: "zetadb", roles: ["admin"], environment: "production" },
        origin: "/seed/one.json",
      },
    ]);
  });

  it("leaves the environment unset with no default", () => {
    const config = parseSeedConfigText(
      JSON.stringify({ version: "1", connections: [connection("acme", { type: "acmefoo" })] }),
      "/seed/two.json",
      "json",
      false,
    );
    expect(unavailableFromConfig(config, "/seed/two.json")).toEqual([
      { entry: { id: "acme", name: "Connection acme", type: "acmefoo", roles: ["admin"] }, origin: "/seed/two.json" },
    ]);
  });
});
