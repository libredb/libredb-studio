import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import Database from "better-sqlite3";
import * as ts from "typescript/ast";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { logger } from "@/lib/logger";
import { UNDECRYPTABLE_WARNING_PREFIX, withCredentialEncryption } from "@/lib/storage/encrypting-provider";
import * as encryption from "@/lib/storage/encryption";
import { closeStorageProvider, getStorageProvider } from "@/lib/storage/factory";
import { ResealRefused, resealStore } from "@/lib/storage/reseal";
import { openSetting, sealSetting } from "@/lib/storage/settings-record";
import type { ServerStorageProvider } from "@/lib/storage/types";
import type { DatabaseConnection } from "@/lib/types";
import { MemoryStorageProvider } from "../helpers/memory-storage-provider";
import { admittedFor, admittedManifest, packageRow, withDeclaredFields } from "../helpers/package-catalog";
import { sealVersionOne, sealVersionOneSpelled } from "../helpers/storage-envelope-v1";
import { parseSources } from "../../scripts/typescript-syntax.mjs";

/**
 * Property: a credential the server store seals opens only in the place it was sealed for: the row's owner, the
 * connection (or account), the field, and the connection's identity fields (docs/STORAGE.md, "Where a sealed value
 * opens"). Anywhere else it is omitted and named, as an undecryptable value is, and never returned raw. A sealed setting
 * opens only for its name and destination, so neither kind opens in the other's place.
 *
 * The first describe edits a real SQLite store with raw SQL, as an operator's tool or a restored backup would, and reads
 * it back through the provider the storage factory hands out. The second holds that no seal or open site bypasses the
 * binding: only the four storage modules that need the key import ./encryption.ts, and every seal or open it exports
 * takes a binding. The third holds that the operator re-seal never retires version 1 while it leaves a value only an
 * engine the server does not serve could seal for its place (docs/STORAGE.md, "Re-sealing the store"): run while the
 * engine is away, it either refuses and changes nothing, or completes, and once the engine is served every credential
 * reads back.
 */

const KEYS = ["STORAGE_PROVIDER", "STORAGE_SQLITE_PATH", "JWT_SECRET", "STORAGE_ENCRYPTION_KEY"] as const;

describe("control 3.1: a sealed credential opens only where it was stored", () => {
  const saved: Record<string, string | undefined> = {};
  const dir = mkdtempSync(join(tmpdir(), "libredb-envelope-binding-"));
  const path = join(dir, "store.db");
  let provider: ServerStorageProvider;
  const secret = { c1: randomUUID(), c2: randomUUID(), tunnel: randomUUID(), c3: randomUUID(), factor: randomUUID() };

  const record = (id: string, overrides: Record<string, unknown> = {}) =>
    ({
      id,
      name: id,
      type: "postgres",
      host: `${id}.internal`,
      user: "app",
      ...overrides,
    }) as unknown as DatabaseConnection;

  beforeAll(async () => {
    for (const key of KEYS) saved[key] = process.env[key];
    process.env.STORAGE_PROVIDER = "sqlite";
    process.env.STORAGE_SQLITE_PATH = path;
    process.env.JWT_SECRET = randomBytes(32).toString("base64url");
    delete process.env.STORAGE_ENCRYPTION_KEY;
    encryption.resetStorageEncryptionKey();
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      provider = (await getStorageProvider())!;
    } finally {
      warn.mockRestore();
    }
  });

  afterAll(async () => {
    await closeStorageProvider();
    for (const key of KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    encryption.resetStorageEncryptionKey();
    rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await provider.setCollection("alice", "connections", [
      record("c1", { password: secret.c1 }),
      record("c2", { password: secret.c2, sshTunnel: { enabled: true, host: "bastion", password: secret.tunnel } }),
    ]);
    await provider.setCollection("bob", "connections", [record("c3", { password: secret.c3 })]);
    await provider.deleteAccount("ada@example.com");
    await provider.deleteAccount("bob@example.com");
    for (const [email, totpSecret] of [
      ["ada@example.com", secret.factor],
      ["bob@example.com", null],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one account write at a time on the store.
      await provider.insertAccount({
        email,
        passwordHash: "scrypt$hash",
        role: "user",
        totpSecret,
        totpPending: null,
        disabled: false,
        sessionVersion: 1,
        createdAt: "t",
        updatedAt: "t",
      });
    }
  });

  /** The stored list of `owner`, edited by `edit` and written back with raw SQL. */
  function editRow(owner: string, edit: (list: Record<string, unknown>[]) => void): void {
    const db = new Database(path);
    try {
      const row = db
        .prepare("SELECT data FROM user_storage WHERE user_id = ? AND collection = 'connections'")
        .get(owner) as { data: string };
      const list = JSON.parse(row.data);
      edit(list);
      db.prepare("UPDATE user_storage SET data = ? WHERE user_id = ? AND collection = 'connections'").run(
        JSON.stringify(list),
        owner,
      );
    } finally {
      db.close();
    }
  }

  function storedList(owner: string): Record<string, Record<string, string>>[] {
    const db = new Database(path);
    try {
      const row = db
        .prepare("SELECT data FROM user_storage WHERE user_id = ? AND collection = 'connections'")
        .get(owner) as { data: string };
      return JSON.parse(row.data);
    } finally {
      db.close();
    }
  }

  /** Reads `owner`'s connections through the provider, with the warning lines it logged. */
  async function read(owner: string): Promise<{ list: DatabaseConnection[]; warnings: string[] }> {
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const list = (await provider.getCollection(owner, "connections")) ?? [];
      const warnings = warn.mock.calls.map((call) => String(call[0]));
      return { list, warnings: warnings.filter((line) => line.startsWith(UNDECRYPTABLE_WARNING_PREFIX)) };
    } finally {
      warn.mockRestore();
    }
  }

  test("a value read back where it was stored opens, and the store holds none in the clear", async () => {
    const { list, warnings } = await read("alice");

    expect([list[0].password, list[1].password, list[1].sshTunnel?.password]).toEqual([
      secret.c1,
      secret.c2,
      secret.tunnel,
    ]);
    expect(warnings).toEqual([]);
    expect(JSON.stringify(storedList("alice"))).not.toContain(secret.c1);
  });

  test("a password moved to another connection of the row does not open", async () => {
    editRow("alice", (list) => {
      list[1].password = list[0].password;
    });

    const { list, warnings } = await read("alice");

    expect(list[0].password).toBe(secret.c1);
    expect("password" in list[1]).toBe(false);
    expect(warnings).toEqual([expect.stringContaining("c2 password (unopenable)")]);
  });

  test("a password moved into another connection's tunnel password does not open", async () => {
    editRow("alice", (list) => {
      (list[1].sshTunnel as Record<string, unknown>).password = list[0].password;
    });

    const { list, warnings } = await read("alice");

    expect(list[1].sshTunnel?.password).toBeUndefined();
    expect(warnings).toEqual([expect.stringContaining("c2 sshTunnel.password (unopenable)")]);
  });

  test("a password moved into another owner's row does not open", async () => {
    const moved = storedList("alice")[0].password;
    editRow("bob", (list) => {
      list.push({ ...list[0], id: "c1", host: "c1.internal", password: moved });
    });

    const { list, warnings } = await read("bob");

    expect(list[0].password).toBe(secret.c3);
    expect("password" in list[1]).toBe(false);
    expect(warnings).toEqual([expect.stringContaining("c1 password (unopenable)")]);
  });

  test("a password whose connection's host changed does not open", async () => {
    editRow("alice", (list) => {
      list[0].host = "elsewhere.example";
    });

    const { list, warnings } = await read("alice");

    expect("password" in list[0]).toBe(false);
    expect(JSON.stringify(list)).not.toContain(secret.c1);
    expect(warnings).toEqual([expect.stringContaining("c1 password (unopenable)")]);
  });

  test("an unsealed or non-text value beside a v2 value of its record is never handed back", async () => {
    const unsealedValue = randomUUID();
    await provider.setCollection("alice", "connections", [record("c1", { password: secret.c1 })]);
    editRow("alice", (list) => {
      list[0].connectionString = unsealedValue;
    });
    const asText = await read("alice");
    expect(asText.list[0].password).toBe(secret.c1);
    expect("connectionString" in asText.list[0]).toBe(false);
    expect(asText.warnings).toEqual([expect.stringContaining("c1 connectionString (mixed)")]);

    editRow("alice", (list) => {
      list[0].connectionString = [unsealedValue];
    });
    const asList = await read("alice");
    expect("connectionString" in asList.list[0]).toBe(false);
    expect(JSON.stringify(asList.list)).not.toContain(unsealedValue);
    expect(asList.warnings).toEqual([expect.stringContaining("c1 connectionString (not-text)")]);
  });

  test("a version 1 envelope from another account's row sent as a password is refused and never opened", async () => {
    const bobs = randomUUID();
    editRow("bob", (list) => {
      list[0].password = sealVersionOne(bobs);
    });
    editRow("alice", (list) => {
      list.push({ ...record("c3"), password: sealVersionOne(randomUUID()) } as never);
    });
    const bobsValue = String(storedList("bob")[0].password);
    const alicesValue = String(storedList("alice")[2].password);
    const before = storedList("alice")[2];
    const { list } = await read("alice");
    /** Alice's list as read, with `password` at c3. */
    const sending = (password: string) => {
      const copy = structuredClone(list);
      (copy.find((connection) => connection.id === "c3") as DatabaseConnection).password = password;
      return copy;
    };

    // Bob's value at the same connection id and field, sent by alice.
    await expect(provider.setCollection("alice", "connections", sending(bobsValue))).rejects.toMatchObject({
      refused: [{ id: "c3", reason: "sealed-value", stored: true }],
      detail: expect.stringContaining(
        "connections[2] cannot be stored: password holds a sealed value that is not the one the store holds there for this connection.",
      ),
    });
    expect(storedList("alice")[2]).toEqual(before);
    expect(JSON.stringify(storedList("alice"))).not.toContain(bobsValue);

    // Her own held value, written back, is kept.
    await provider.setCollection("alice", "connections", sending(alicesValue));
    expect(String(storedList("alice")[2].password)).toBe(alicesValue);
    expect(JSON.stringify((await read("alice")).list)).not.toContain(bobs);
  });

  test("a value with one ciphertext bit flipped does not open", async () => {
    editRow("alice", (list) => {
      const [version, iv, body] = String(list[0].password).split(":");
      const bytes = Buffer.from(body, "base64url");
      bytes[0] ^= 0x01;
      list[0].password = `${version}:${iv}:${bytes.toString("base64url")}`;
    });

    const { list } = await read("alice");

    expect("password" in list[0]).toBe(false);
  });

  test("the warning names each value with its connection id, field and reason in one line", async () => {
    editRow("alice", (list) => {
      list[0].host = "elsewhere.example";
      list[1].user = "admin";
    });

    const { warnings } = await read("alice");

    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(
      "3 field(s) were omitted: c1 password (unopenable), c2 password (unopenable), c2 sshTunnel.password (unopenable)",
    );
  });

  test("a sealed setting put into a connection's password does not open", async () => {
    const value = randomUUID();
    const { sealed } = sealSetting({ name: "LLM_API_KEY", value, destination: { provider: "openai", address: "" } });
    editRow("alice", (list) => {
      list[0].password = sealed;
    });

    const { list, warnings } = await read("alice");

    expect("password" in list[0]).toBe(false);
    expect(JSON.stringify(list)).not.toContain(value);
    expect(JSON.stringify(list)).not.toContain(sealed);
    expect(warnings).toEqual([expect.stringContaining("c1 password (unopenable)")]);
  });

  test("a connection's sealed password put into a setting does not open", () => {
    const sealed = String(storedList("alice")[0].password);

    expect(sealed).toStartWith("v2:");
    for (const name of ["LLM_API_KEY", "password", "c1"]) {
      expect(openSetting(name, sealed, { provider: "openai", address: "" })).toBeNull();
    }
  });

  test("a factor moved to another account reads as unusable", async () => {
    const db = new Database(path);
    try {
      db.prepare(
        "UPDATE accounts SET totp_secret = (SELECT totp_secret FROM accounts WHERE email = 'ada@example.com') WHERE email = 'bob@example.com'",
      ).run();
    } finally {
      db.close();
    }
    const error = spyOn(logger, "error").mockImplementation(() => {});
    try {
      expect((await provider.getAccount("ada@example.com"))?.totpSecret).toBe(secret.factor);
      expect((await provider.getAccount("bob@example.com"))?.totpSecret).toBe("!unopenable");
      expect(error.mock.calls.map((call) => String(call[0])).join("\n")).toContain("bob@example.com (totpSecret)");
    } finally {
      error.mockRestore();
    }
  });
});

describe("control 3.1: no seal or open site bypasses the binding", () => {
  const ROOT = join(import.meta.dir, "..", "..");
  const SRC = join(ROOT, "src");

  /** Every .ts/.tsx file under src, as forward-slash paths relative to the repository root. */
  function sources(): string[] {
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
          files.push(relative(ROOT, full).split(sep).join("/"));
        }
      }
    };
    walk(SRC);
    return files;
  }

  /** The trees of `files`, in their order, from one parser. */
  function parse(files: readonly string[]): Promise<ts.SourceFile[]> {
    return parseSources(
      files.map((file) => ({
        path: file,
        text: readFileSync(join(ROOT, file), "utf8"),
        kind: file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
      })),
    );
  }

  /** Whether `file`, parsed as `source`, imports src/lib/storage/encryption.ts, statically or through a dynamic import. */
  function importsEncryption(file: string, source: ts.SourceFile): boolean {
    const dir = file.split("/").slice(0, -1).join("/");
    const resolves = (specifier: string): boolean => {
      if (specifier === "@/lib/storage/encryption") return true;
      if (!specifier.startsWith(".")) return false;
      const parts = [...dir.split("/"), ...specifier.split("/")];
      const resolved: string[] = [];
      for (const part of parts) {
        if (part === "..") resolved.pop();
        else if (part !== ".") resolved.push(part);
      }
      return resolved.join("/") === "src/lib/storage/encryption";
    };
    let found = false;
    const visit = (node: ts.Node): void => {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
        if (ts.isStringLiteral(node.moduleSpecifier) && resolves(node.moduleSpecifier.text)) found = true;
      }
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const [first] = node.arguments;
        if (first && ts.isStringLiteral(first) && resolves(first.text)) found = true;
      }
      node.forEachChild(visit);
    };
    visit(source);
    return found;
  }

  test("only the four storage modules that seal, open or sign import the storage key code", async () => {
    const files = sources();
    const trees = await parse(files);
    expect(files.filter((file, index) => importsEncryption(file, trees[index])).sort()).toEqual([
      "src/lib/storage/connection-secrets.ts",
      "src/lib/storage/encrypting-provider.ts",
      "src/lib/storage/reseal.ts",
      "src/lib/storage/settings-record.ts",
    ]);
  }, 60_000);

  test("no other source carries the key's derivation string", () => {
    const carriers = sources().filter((file) =>
      readFileSync(join(ROOT, file), "utf8").includes("libredb-studio/storage-encryption/v1"),
    );
    expect(carriers).toEqual(["src/lib/storage/encryption.ts"]);
  }, 60_000);

  test("no other source carries the derivation string of the settings record's key", () => {
    const carriers = sources().filter((file) =>
      readFileSync(join(ROOT, file), "utf8").includes("libredb-studio/settings-record/v1"),
    );
    expect(carriers).toEqual(["src/lib/storage/encryption.ts"]);
  }, 60_000);

  test("encryption.ts exports exactly the version, the binding-taking seal and opens, the version 1 and version 2 shape checks, the read rule, the settings signature and its check, the key check and reset, and its messages", () => {
    expect(Object.keys(encryption).sort()).toEqual(
      [
        "ENVELOPE_VERSION",
        "STORAGE_ENCRYPTION_KEY_MISSING_MESSAGE",
        "STORAGE_ENCRYPTION_KEY_TOO_SHORT_MESSAGE",
        "isVersionOneEnvelope",
        "isVersionTwoEnvelope",
        "openSecret",
        "readStoredSecret",
        "requireStorageEncryptionKey",
        "resetStorageEncryptionKey",
        "sealSecret",
        "settingsRecordHolds",
        "signSettingsRecord",
        "storedSecretRead",
      ].sort(),
    );
  });

  test("every seal or open it exports takes an EnvelopeBinding", async () => {
    const takesBinding: Record<string, boolean> = {};
    const visit = (node: ts.Node): void => {
      if (
        ts.isFunctionDeclaration(node) &&
        node.name &&
        ["sealSecret", "openSecret", "readStoredSecret"].includes(node.name.text)
      ) {
        takesBinding[node.name.text] = node.parameters.some(
          (parameter) =>
            parameter.type !== undefined &&
            ts.isTypeReferenceNode(parameter.type) &&
            ts.isIdentifier(parameter.type.typeName) &&
            parameter.type.typeName.text === "EnvelopeBinding",
        );
      }
      node.forEachChild(visit);
    };
    const [encryptionSource] = await parse(["src/lib/storage/encryption.ts"]);
    visit(encryptionSource);

    expect(takesBinding).toEqual({ sealSecret: true, openSecret: true, readStoredSecret: true });
  });
});

describe("control 3.1: version 1 is never retired over a credential the re-seal did not seal", () => {
  /** A planted package engine's id, never a shipped one. */
  const ENGINE = "acmestore";
  const OWNER = "alice";
  const NOW = new Date("2026-12-09T06:00:00.000Z");
  const saved: Record<string, string | undefined> = {};

  /**
   * Installs a catalog serving the planted engine, which declares a secret field, an identity and a public field its
   * row grants, and an identity field with no grant.
   */
  function serve(): void {
    const pkg = admittedFor(
      "acme-store",
      admittedManifest(
        ENGINE,
        withDeclaredFields([
          { name: "tenantToken", class: "secret", cacheKey: true },
          { name: "plannedRoute", class: "identity", cacheKey: false },
          { name: "shownNote", class: "public", cacheKey: false },
          { name: "ungrantedRoute", class: "identity", cacheKey: false },
        ]),
      ),
    );
    const granted = [
      { field: "plannedRoute", class: "identity" },
      { field: "shownNote", class: "public" },
    ] as const;
    const register = STUDIO_GRANT_REGISTER.withPackageRows([
      packageRow(pkg, ENGINE, { connectionFieldClasses: granted }),
    ]);
    installServerCatalog(composeServerCatalog([pkg], [], register));
  }

  beforeEach(() => {
    saved.JWT_SECRET = process.env.JWT_SECRET;
    saved.STORAGE_ENCRYPTION_KEY = process.env.STORAGE_ENCRYPTION_KEY;
    process.env.JWT_SECRET = randomBytes(32).toString("base64url");
    delete process.env.STORAGE_ENCRYPTION_KEY;
    encryption.resetStorageEncryptionKey();
  });

  afterEach(() => {
    forgetServerCatalog();
    for (const key of ["JWT_SECRET", "STORAGE_ENCRYPTION_KEY"] as const) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    encryption.resetStorageEncryptionKey();
  });

  /** A store wrapped as the server wraps it, initialized, with the logger's warnings silenced. */
  async function sealing(store: MemoryStorageProvider): Promise<ServerStorageProvider> {
    const wrapped = withCredentialEncryption(store);
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      await wrapped.initialize();
    } finally {
      warn.mockRestore();
    }
    return wrapped;
  }

  type Planted = DatabaseConnection & Record<string, unknown>;
  const base = () => ({
    id: `c-${randomUUID()}`,
    name: "Planted",
    type: ENGINE,
    host: "store.internal",
    port: 7000,
    createdAt: "2026-01-01T00:00:00.000Z",
  });
  // Each stored record as a version before envelope version 2 left it, with the credentials it holds; a number in a
  // field core does not classify makes a record that holds only core secrets one its engine alone can read.
  const CASES: {
    name: string;
    stored: () => Promise<{ record: Record<string, unknown>; credentials: Record<string, string> }>;
    refused: boolean;
  }[] = [
    {
      name: "a version 1 core secret",
      refused: true,
      stored: async () => {
        const password = randomUUID();
        return {
          record: { ...base(), password: sealVersionOne(password), plannedPort: 7001 },
          credentials: { password },
        };
      },
    },
    {
      name: "a version 1 core secret with base64 padding",
      refused: true,
      stored: async () => {
        const password = randomUUID();
        return {
          record: { ...base(), password: sealVersionOneSpelled(password, "padded"), plannedPort: 7001 },
          credentials: { password },
        };
      },
    },
    {
      name: "a version 1 value in the field its package declares secret, in the standard base64 alphabet",
      refused: true,
      stored: async () => {
        const tenantToken = randomUUID();
        return {
          record: { ...base(), tenantToken: sealVersionOneSpelled(tenantToken, "standard-alphabet") },
          credentials: { tenantToken },
        };
      },
    },
    {
      name: "an unsealed core secret",
      refused: true,
      stored: async () => {
        const password = randomUUID();
        return { record: { ...base(), password, plannedPort: 7001 }, credentials: { password } };
      },
    },
    {
      name: "a version 1 value under sshTunnel",
      refused: true,
      stored: async () => {
        const tunnel = randomUUID();
        const sshTunnel = { enabled: true, host: "bastion.internal", password: sealVersionOne(tunnel) };
        return { record: { ...base(), sshTunnel, plannedPort: 7001 }, credentials: { "sshTunnel.password": tunnel } };
      },
    },
    {
      name: "a version 1 value in the field its package declares secret",
      refused: true,
      stored: async () => {
        const tenantToken = randomUUID();
        return { record: { ...base(), tenantToken: sealVersionOne(tenantToken) }, credentials: { tenantToken } };
      },
    },
    {
      name: "plain text in a field its package declares with no grant",
      refused: true,
      stored: async () => {
        const ungrantedRoute = randomUUID();
        return { record: { ...base(), ungrantedRoute }, credentials: { ungrantedRoute } };
      },
    },
    {
      name: "a text key its package does not declare",
      refused: true,
      stored: async () => {
        const strayText = randomUUID();
        return { record: { ...base(), strayText }, credentials: { strayText } };
      },
    },
    {
      name: "a record this version sealed whole as version 2",
      refused: false,
      stored: async () => {
        const credentials = { password: randomUUID(), tenantToken: randomUUID() };
        serve();
        const writer = new MemoryStorageProvider();
        await (
          await sealing(writer)
        ).setCollection(OWNER, "connections", [{ ...base(), ...credentials } as unknown as Planted]);
        forgetServerCatalog();
        const [record] = JSON.parse(writer.row(OWNER, "connections")!) as Planted[];
        return { record: record!, credentials };
      },
    },
  ];

  const valueAt = (record: Planted | undefined, path: string): unknown =>
    path.startsWith("sshTunnel.")
      ? (record?.sshTunnel as Record<string, unknown> | undefined)?.[path.slice("sshTunnel.".length)]
      : record?.[path];

  for (const { name, stored, refused } of CASES) {
    test(`a re-seal while the engine is not served, then a read once it is: ${name}`, async () => {
      const { record, credentials } = await stored();
      const store = new MemoryStorageProvider();
      store.putRow(OWNER, "connections", JSON.stringify([record]));
      const rows = new Map(store.rows);

      let refusal: unknown;
      try {
        await resealStore(store, NOW);
      } catch (error) {
        refusal = error;
      }

      expect({ name, refused: refusal !== undefined }).toEqual({ name, refused });
      if (refusal !== undefined) {
        expect(refusal).toBeInstanceOf(ResealRefused);
        expect(store.rows).toEqual(rows);
        expect(store.marker).toBeUndefined();
      } else {
        expect(store.marker).toBe("v2");
      }
      serve();
      const [read] = ((await (await sealing(store)).getCollection(OWNER, "connections")) ?? []) as Planted[];
      for (const [path, value] of Object.entries(credentials)) {
        expect({ name, path, read: valueAt(read, path) }).toEqual({ name, path, read: value });
      }
    });
  }
});
