import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import * as connectionSecrets from "@/lib/storage/connection-secrets";
import * as secretFields from "@/lib/storage/secret-fields";
import {
  CONNECTION_FIELDS,
  type FieldClass,
  SECRET_FIELD_MAPS,
  type SecretFieldRecord,
  SSH_TUNNEL_FIELDS,
  SSL_FIELDS,
  secretFieldValues,
  withoutSecretFields,
  withSecretFieldValues,
} from "@/lib/storage/secret-fields";

const everySecret: SecretFieldRecord = {
  id: "c1",
  name: "every secret",
  type: "postgres",
  host: "db",
  port: 5432,
  user: "app",
  database: "app",
  createdAt: "2026-10-20T00:00:00.000Z",
  password: "pw",
  connectionString: "postgres://app:pw@db/app",
  privateKey: "pk",
  privateKeyPassphrase: "pkp",
  agentPassword: "ap",
  ssl: { mode: "require", caCert: "ca", clientKey: "ck" },
  sshTunnel: {
    enabled: true,
    host: "bastion",
    port: 22,
    username: "tun",
    authMethod: "password",
    password: "tp",
    privateKey: "tk",
    passphrase: "tpp",
  },
};

const EVERY_VALUE = {
  password: "pw",
  connectionString: "postgres://app:pw@db/app",
  privateKey: "pk",
  privateKeyPassphrase: "pkp",
  agentPassword: "ap",
  "ssl.clientKey": "ck",
  "sshTunnel.password": "tp",
  "sshTunnel.privateKey": "tk",
  "sshTunnel.passphrase": "tpp",
};

const bare: SecretFieldRecord = { id: "c2", name: "bare", type: "mysql", createdAt: "2026-10-20T00:00:00.000Z" };

describe("splitting a connection into its public fields and its secrets", () => {
  test("secretFieldValues collects every secret path, and withoutSecretFields keeps the rest", () => {
    expect(secretFieldValues(everySecret, null)).toEqual(EVERY_VALUE);
    expect(withoutSecretFields(everySecret, null)).toEqual({
      id: "c1",
      name: "every secret",
      type: "postgres",
      host: "db",
      port: 5432,
      user: "app",
      database: "app",
      createdAt: "2026-10-20T00:00:00.000Z",
      ssl: { mode: "require", caCert: "ca" },
      sshTunnel: { enabled: true, host: "bastion", port: 22, username: "tun", authMethod: "password" },
    });
  });

  test("joining the split back gives the connection, with a string or a Date createdAt", () => {
    expect(
      withSecretFieldValues(withoutSecretFields(everySecret, null), secretFieldValues(everySecret, null), null),
    ).toEqual(everySecret);
    const dated = { ...everySecret, createdAt: new Date("2026-10-20T00:00:00.000Z") };
    expect(withSecretFieldValues(withoutSecretFields(dated, null), secretFieldValues(dated, null), null)).toEqual(
      dated,
    );
  });

  test("no call mutates its input, and the join copies each container", () => {
    const before = structuredClone(everySecret);
    const stripped = withoutSecretFields(everySecret, null);
    const values = secretFieldValues(everySecret, null);
    const joined = withSecretFieldValues(stripped, values, null);
    expect(everySecret).toEqual(before);
    expect(stripped).toEqual(withoutSecretFields(before, null));
    expect(joined).not.toBe(stripped);
    expect(joined.ssl).not.toBe(stripped.ssl);
    expect(joined.sshTunnel).not.toBe(stripped.sshTunnel);
  });

  test("an empty value is neither collected nor dropped", () => {
    const blank = { ...everySecret, password: "", ssl: { mode: "require" as const, clientKey: "" } };
    const values = secretFieldValues(blank, null);
    expect(values).not.toHaveProperty("password");
    expect(values).not.toHaveProperty(["ssl.clientKey"]);
    expect(withoutSecretFields(blank, null).password).toBe("");
    expect(withoutSecretFields(blank, null).ssl).toEqual({ mode: "require", clientKey: "" });
    expect(withSecretFieldValues(withoutSecretFields(blank, null), values, null)).toEqual(blank);
  });

  test("a connection with no containers and no secrets splits to nothing", () => {
    expect(secretFieldValues(bare, null)).toEqual({});
    expect(withSecretFieldValues(bare, {}, null)).toEqual(bare);
  });
});

describe("the classes of a record's engine", () => {
  /** `everySecret` with two keys core's maps do not name: a text value and a list. */
  const withOthers = { ...everySecret, routeNote: "route-a", roles: ["analyst"] } as SecretFieldRecord;

  test("with no engine classes every walk visits core fields only, as before", () => {
    // Core's secrets, and nothing else: the other text key is neither collected nor withheld.
    expect(Object.keys(secretFieldValues(withOthers, null)).sort()).toEqual(
      Object.keys(secretFieldValues(everySecret, null)).sort(),
    );
    expect(withoutSecretFields(withOthers, null)).toMatchObject({ routeNote: "route-a", roles: ["analyst"] });
    expect(secretFields.identityFields(withOthers, null)).toEqual(secretFields.identityFields(everySecret, null));
    expect(secretFields.nonTextSecretPaths(withOthers, null)).toEqual([]);
    // Such a record holds a text key only its engine can classify, and nothing else does.
    expect(secretFields.unclassifiedFields(withOthers, null)).toEqual(["routeNote"]);
    expect(secretFields.unclassifiedFields(everySecret, null)).toEqual([]);
    expect(secretFields.unclassifiedFields(withOthers, [])).toEqual([]);
  });

  test("a connection's MCP tick is a core field read as public: never sealed, never part of the identity", () => {
    const ticked = { ...everySecret, mcp: true } as SecretFieldRecord;

    expect(CONNECTION_FIELDS.mcp).toBe("public");
    expect(secretFields.identityFields(ticked, null)).toEqual(secretFields.identityFields(everySecret, null));
    expect(Object.hasOwn(secretFieldValues(ticked, null), "mcp")).toBe(false);
    expect(withoutSecretFields(ticked, null)).toMatchObject({ mcp: true });
    expect(secretFields.unclassifiedFields(ticked, null)).toEqual([]);
  });

  test("a connection's column values setting is a core field read as public: never sealed, never part of the identity", () => {
    const ticked = { ...everySecret, agentColumnValues: true } as SecretFieldRecord;

    expect(CONNECTION_FIELDS.agentColumnValues).toBe("public");
    expect(secretFields.identityFields(ticked, null)).toEqual(secretFields.identityFields(everySecret, null));
    expect(withoutSecretFields(ticked, null)).toMatchObject({ agentColumnValues: true });
    expect(secretFields.unclassifiedFields(ticked, null)).toEqual([]);
  });

  test("with classes, a declared field is read at its class, and a stored record's other text key as secret, a list left as it is", () => {
    const declared = [
      { field: "routeNote", class: "public" },
      { field: "tenantToken", class: "secret" },
    ] as const;
    const record = { ...withOthers, tenantToken: "tok", strayText: "stray" } as SecretFieldRecord;

    // A connection in memory: its engine's declared secret is one, an undeclared member is not walked.
    expect(secretFieldValues(record, declared)).toMatchObject({ tenantToken: "tok" });
    expect(Object.hasOwn(secretFieldValues(record, declared), "strayText")).toBe(false);
    expect(withoutSecretFields(record, declared)).toMatchObject({ strayText: "stray", routeNote: "route-a" });
    // A stored record: every other text key is a secret too, a list is not.
    const classes = secretFields.storedRecordClasses(record, declared);
    expect(classes).toEqual([...declared, { field: "strayText", class: "secret" }]);
    expect(secretFields.storedRecordClasses(record, null)).toBeNull();
    expect(secretFieldValues(record, classes)).toMatchObject({ tenantToken: "tok", strayText: "stray" });
    expect(Object.hasOwn(secretFieldValues(record, classes), "routeNote")).toBe(false);
    expect(Object.hasOwn(secretFieldValues(record, classes), "roles")).toBe(false);
    // The join writes a declared secret and an undeclared root path back, and refuses a declared readable one.
    const joined = withSecretFieldValues(
      withoutSecretFields(record, classes),
      secretFieldValues(record, classes),
      classes,
    );
    expect(joined).toEqual(record);
    expect(() => withSecretFieldValues(record, { routeNote: "x" }, classes)).toThrow(
      '"routeNote" is not a secret field of a connection.',
    );
    // A declared secret holding a value that is not text is named; an undeclared one is not secret.
    expect(secretFields.nonTextSecretPaths({ ...record, tenantToken: 7 } as never, classes)).toEqual(["tenantToken"]);
    // A stray `__proto__` member stays a plain member, sealed and written back as one.
    const stray = JSON.parse('{"id":"c2","type":"postgres","__proto__":"leaked"}') as SecretFieldRecord;
    const sealed = secretFields.walkSecretFields(stray, () => "sealed", secretFields.storedRecordClasses(stray, []))
      .connection as Record<string, unknown>;
    expect(Object.getPrototypeOf(sealed)).toBe(Object.prototype);
    expect(Object.getOwnPropertyDescriptor(sealed, "__proto__")?.value).toBe("sealed");
  });

  test("the classes of a record are gone through once for a walk, however many of its fields they name", () => {
    const looks = (length: number): number => {
      let count = 0;
      const names = Array.from({ length }, (_, index) => `field${index}`);
      const classes = names.map((field) => ({
        get field() {
          count += 1;
          return field;
        },
        class: "secret" as const,
      }));
      const record = {
        ...everySecret,
        ...Object.fromEntries(names.map((name) => [name, "text"])),
      } as SecretFieldRecord;
      const walked = Object.keys(secretFieldValues(record, classes)).filter((path) => names.includes(path));
      expect(walked).toEqual(names);
      return count;
    };
    expect(looks(40)).toBe(2 * looks(20));
  });
});

describe("withSecretFieldValues refuses a path it must not write", () => {
  const stripped = withoutSecretFields(everySecret, null);

  for (const values of [
    { host: "x" },
    { ssl: "x" },
    { "ssl.mode": "x" },
    { "sshTunnel.username": "x" },
    { "tunnel.password": "x" },
    JSON.parse('{"__proto__":"x"}') as Record<string, string>,
  ]) {
    const path = Object.keys(values)[0];
    test(`"${path}" is not a secret path`, () => {
      expect(() => withSecretFieldValues(stripped, values, null)).toThrow(
        `"${path}" is not a secret field of a connection.`,
      );
    });
  }

  test("a path whose container the connection does not have", () => {
    expect(() => withSecretFieldValues(bare, { "ssl.clientKey": "x" }, null)).toThrow(
      '"ssl.clientKey" belongs in the connection\'s ssl object, which this connection does not have.',
    );
    expect(() => withSecretFieldValues(bare, { "sshTunnel.password": "x" }, null)).toThrow(
      '"sshTunnel.password" belongs in the connection\'s sshTunnel object, which this connection does not have.',
    );
  });

  test("a container that is not an object, as a hand-edited settings entry can hold", () => {
    const notObjects = [
      { ...bare, ssl: "require" },
      { ...bare, ssl: ["ck"] },
      { ...bare, sshTunnel: true },
      { ...bare, sshTunnel: null },
    ] as unknown as SecretFieldRecord[];
    for (const connection of notObjects) {
      const container = "ssl" in connection ? "ssl" : "sshTunnel";
      const path = container === "ssl" ? "ssl.clientKey" : "sshTunnel.password";
      expect(() => withSecretFieldValues(connection, { [path]: "x" }, null)).toThrow(
        `"${path}" belongs in the connection's ${container} object, which this connection does not have.`,
      );
    }
  });

  test("a container no path writes into is left exactly as it was", () => {
    const connection = { ...bare, ssl: "require" } as unknown as SecretFieldRecord;
    expect(withSecretFieldValues(connection, { password: "x" }, null)).toEqual({
      ...bare,
      ssl: "require",
      password: "x",
    } as unknown as SecretFieldRecord);
  });

  test("the input is unchanged after a throw", () => {
    const connection = { ...bare };
    expect(() => withSecretFieldValues(connection, { password: "x", "ssl.clientKey": "x" }, null)).toThrow();
    expect(connection).toEqual(bare);
  });
});

/**
 * The cases above are samples. These read every field of every map instead, so the paths the join writes cannot
 * drift from the paths the walk visits in either direction: a path written but never walked lets a stored secret
 * overwrite a public field, and a path walked but refused splits a connection that cannot be joined back.
 */
describe("withSecretFieldValues writes exactly the paths walkSecretFields visits, for every field of every map", () => {
  /** Where the fields of each map sit on a connection: at its root (""), or in the container of that name. */
  const placements = new Map<Readonly<Record<string, FieldClass>>, string>([
    [CONNECTION_FIELDS, ""],
    [SSL_FIELDS, "ssl"],
    [SSH_TUNNEL_FIELDS, "sshTunnel"],
  ]);
  const fields = SECRET_FIELD_MAPS.flatMap((map) => {
    const container = placements.get(map);
    if (container === undefined) return [];
    return Object.entries(map).map(([key, fieldClass]) => ({
      key,
      fieldClass,
      container,
      path: container === "" ? key : `${container}.${key}`,
    }));
  });
  const secretPaths = fields.filter(({ fieldClass }) => fieldClass === "secret").map(({ path }) => path);
  const otherPaths = fields.filter(({ fieldClass }) => fieldClass !== "secret").map(({ path }) => path);

  /** Every field that is not a container holds a value of its own, so a value written at the wrong path shows. */
  const valueOf = (path: string) => `value of ${path}`;
  const record: Record<string, unknown> = {};
  for (const { key, fieldClass, container, path } of fields) {
    if (fieldClass === "nested") continue;
    const target = container === "" ? record : ((record[container] ??= {}) as Record<string, unknown>);
    target[key] = valueOf(path);
  }
  const everyField = record as unknown as SecretFieldRecord;

  test("every classification map has a placement here, and every container CONNECTION_FIELDS names is one", () => {
    expect(SECRET_FIELD_MAPS.filter((map) => !placements.has(map))).toEqual([]);
    const containers = Object.entries(CONNECTION_FIELDS)
      .filter(([, fieldClass]) => fieldClass === "nested")
      .map(([key]) => key);
    expect(containers.sort()).toEqual([...placements.values()].filter((container) => container !== "").sort());
  });

  test("the walk collects exactly the secret paths of a connection that sets every field", () => {
    expect(secretPaths).toEqual(expect.arrayContaining(["password", "ssl.clientKey", "sshTunnel.passphrase"]));
    expect(secretFieldValues(everyField, null)).toEqual(
      Object.fromEntries(secretPaths.map((path) => [path, valueOf(path)])),
    );
  });

  test("the join writes every one of them back", () => {
    expect(
      withSecretFieldValues(withoutSecretFields(everyField, null), secretFieldValues(everyField, null), null),
    ).toEqual(everyField);
  });

  test("the join refuses the path of every field the maps do not call secret", () => {
    expect(otherPaths).toEqual(expect.arrayContaining(["host", "ssl", "ssl.caCert", "sshTunnel.hostKeyFingerprint"]));
    const stripped = withoutSecretFields(everyField, null);
    const outcome = (path: string): string => {
      try {
        withSecretFieldValues(stripped, { [path]: "x" }, null);
        return "written";
      } catch (error) {
        return (error as Error).message;
      }
    };
    expect(Object.fromEntries(otherPaths.map((path) => [path, outcome(path)]))).toEqual(
      Object.fromEntries(otherPaths.map((path) => [path, `"${path}" is not a secret field of a connection.`])),
    );
  });
});

describe("one classification, reached through connection-secrets too", () => {
  const isClassificationMap = (value: unknown): boolean => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
    const values = Object.values(value);
    return (
      values.length > 0 &&
      values.every((entry) => entry === "secret" || entry === "public" || entry === "identity" || entry === "nested")
    );
  };

  test("the leaf's classification maps are exactly SECRET_FIELD_MAPS, and connection-secrets re-exports SECRET_FIELD_MAPS", () => {
    const maps = Object.entries(secretFields).filter(([, value]) => isClassificationMap(value));
    expect(maps.map(([, value]) => value)).toEqual(expect.arrayContaining([...SECRET_FIELD_MAPS]));
    expect(maps).toHaveLength(SECRET_FIELD_MAPS.length);
    for (const [, value] of maps) expect(SECRET_FIELD_MAPS).toContain(value as never);
    expect(connectionSecrets.SECRET_FIELD_MAPS).toBe(SECRET_FIELD_MAPS);
  });

  const leafPath = join(import.meta.dir, "../../../../src/lib/storage/secret-fields.ts");

  test("the leaf's imports are type-only and it re-exports nothing", () => {
    const source = readFileSync(leafPath, "utf8");
    expect(source).not.toMatch(/^import(?!\s+type\s)/m);
    expect(source).not.toMatch(/^export\s+(\*|\{)[^;]*\bfrom\s/m);
  });

  test("a bundle of the leaf holds the leaf alone, whatever form an import takes", async () => {
    // The source check above cannot see an import() or a require() inside a function body; the bundler resolves both.
    const { metafile } = await Bun.build({ entrypoints: [leafPath], target: "node", metafile: true });
    const inputs = Object.entries(metafile!.inputs).map(([input, { imports }]) => ({ input: resolve(input), imports }));
    expect(inputs).toEqual([{ input: leafPath, imports: [] }]);
  });
});
