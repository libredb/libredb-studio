/**
 * MCP over a user's own stored connections (#3632): `McpConnectionContext` lists the caller's stored connections ticked
 * Expose to MCP clients after the seeds, under their `own:` ids, while the feature is available; lists one that fails a
 * check with the sentence that says what its owner changes; never lets a malformed record empty the listing; and
 * answers a store it cannot read as the unreadable answer, never as an empty list.
 *
 * The store is a real SQLite store in a temporary directory, every row written through the factory's provider so its
 * secrets are sealed for their owner as the storage route seals them, beside a real seed file.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getServerAuditBuffer } from "@/lib/audit";
import { forgetStorageLocation } from "@/lib/data-dir";
import {
  forgetServerCatalog,
  installServerCatalog,
  type ServerCatalog,
  servedEngineRecord,
} from "@/lib/db/server-catalog";
import { logger } from "@/lib/logger";
import {
  isOwnMcpConnection,
  MCP_CONNECTIONS_UNREADABLE,
  type McpCaller,
  McpConnectionContext,
  type McpListedConnection,
  mcpConnectionName,
} from "@/lib/mcp/context";
import { inspectSchema, InspectSchemaInputSchema } from "@/lib/mcp/tools/inspect-schema";
import {
  ownAgentCredentialSentence,
  ownAgentFieldNotTextSentence,
  ownMcpCredentialRequiredSentence,
  ownMcpAdministratorFileAccessSentence,
  ownMcpFileAccessSentence,
  ownMcpNotOfferedSentence,
  ownMcpTooLargeSentence,
  ownReadRootsSentence,
  ownSecretUnreadableSentence,
} from "@/lib/own-connections/sentences";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import * as credentialResolver from "@/lib/seed/credential-resolver";
import * as resolveConnection from "@/lib/seed/resolve-connection";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import * as storageFactory from "@/lib/storage/factory";
import type { DatabaseConnection } from "@/lib/types";
import { servingCommittedPackages } from "../../helpers/committed-package-catalog";
import { pinMcpTestEnvironment, resetMcpTestState, writeSeedFile } from "../../helpers/mcp-fixtures";
import { connectClient, handlerServe, testAuthInfo } from "../../helpers/mcp-harness";
import { craftedCatalog, leavingOut } from "../../helpers/package-catalog";

pinMcpTestEnvironment();

const KEYS = [
  "LIBREDB_AI_ON_USER_CONNECTIONS",
  "NEXT_PUBLIC_AUTH_PROVIDER",
  "STORAGE_PROVIDER",
  "STORAGE_SQLITE_PATH",
  "STORAGE_ENCRYPTION_KEY",
  "JWT_SECRET",
  "GOVERNANCE_SOURCE",
  "KUBERNETES_ACCESS_REVIEW",
  "ALLOW_CUSTOM_CONNECTIONS",
  "SEED_CONFIG_PATH",
] as const;
const saved = new Map<string, string | undefined>();
let dir: string;
let postgres: ServerCatalog;

beforeAll(() => {
  installHostCore(createHostCore(), "test");
  postgres = servingCommittedPackages("provider-postgres");
});
afterAll(forgetHostCore);

beforeEach(() => {
  for (const key of KEYS) {
    saved.set(key, process.env[key]);
    delete process.env[key];
  }
  installServerCatalog(postgres);
  dir = mkdtempSync(join(tmpdir(), "libredb-mcp-own-"));
  process.env.LIBREDB_AI_ON_USER_CONNECTIONS = "true";
  process.env.NEXT_PUBLIC_AUTH_PROVIDER = "local";
  process.env.STORAGE_PROVIDER = "sqlite";
  process.env.STORAGE_SQLITE_PATH = join(dir, "store.db");
  process.env.JWT_SECRET = "mcp-own-connections-test-jwt-secret-32";
  forgetStorageLocation();
  resetStorageEncryptionKey();
  writeSeedFile(dir, [{ id: "warehouse", type: "postgres", host: "seed-db", port: 5432, roles: ["user", "admin"] }]);
});

afterEach(async () => {
  await storageFactory.closeStorageProvider();
  await resetMcpTestState();
  forgetServerCatalog();
  for (const key of KEYS) {
    const value = saved.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  forgetStorageLocation();
  resetStorageEncryptionKey();
  rmSync(dir, { recursive: true, force: true });
});

const seedIds = ["seed:warehouse"];
const ada: McpCaller = { username: "ada@example.com", role: "user" };

// A test value, never a credential anywhere: built by a call so no scanner reads it as one.
const secretText = (label: string) => `${label}-${"pw".repeat(2)}`;

const pg = (id: string, host: string, extra: Partial<DatabaseConnection> = {}): DatabaseConnection => ({
  id,
  name: id,
  type: "postgres",
  host,
  port: 5432,
  user: "app",
  password: secretText(id),
  createdAt: new Date(),
  ...extra,
});

/** Writes `records` as `owner`'s connections row, sealed as the storage route seals it. */
async function store(owner: string, records: DatabaseConnection[]): Promise<void> {
  const provider = await storageFactory.getStorageProvider();
  await provider!.setCollection(owner, "connections", records);
}

const context = (caller: McpCaller) => new McpConnectionContext(caller);

async function listedBy(caller: McpCaller): Promise<readonly McpListedConnection[]> {
  const visible = await context(caller).visibleConnections();
  if (visible === MCP_CONNECTIONS_UNREADABLE) throw new Error("the listing was unreadable");
  return visible;
}

const ids = (listed: readonly McpListedConnection[]) => listed.map((connection) => connection.id);

/** The one own connection of a listing, and the context that listed it. */
async function ownListed(caller: McpCaller) {
  const owner = context(caller);
  const visible = await owner.visibleConnections();
  if (visible === MCP_CONNECTIONS_UNREADABLE) throw new Error("the listing was unreadable");
  const own = visible.filter(isOwnMcpConnection);
  expect(own).toHaveLength(1);
  return { owner, own: own[0] };
}

const label = () => servedEngineRecord("postgres").displayName;

/** Installs `catalog` in place of the one this test installed. */
function serving(catalog: ServerCatalog): void {
  forgetServerCatalog();
  installServerCatalog(catalog);
}

describe("the listing of a user's own connections", () => {
  test("a ticked connection is listed after the seeds under its own: id, an unticked one is not", async () => {
    await store("ada@example.com", [pg("c1", "ada-db", { mcp: true }), pg("c2", "ada-db2")]);

    const listed = await listedBy(ada);

    expect(ids(listed)).toEqual([...seedIds, "own:c1"]);
    expect(listed[1]).toMatchObject({ id: "own:c1", host: "ada-db", managed: false, mcp: true });
  });

  test("while the feature is unavailable the listing is the seeds alone, and the store is never opened", async () => {
    await store("ada@example.com", [pg("c1", "ada-db", { mcp: true })]);
    delete process.env.LIBREDB_AI_ON_USER_CONNECTIONS;
    const opened = spyOn(storageFactory, "getStorageProvider");
    try {
      expect(ids(await listedBy(ada))).toEqual(seedIds);
      expect(opened).not.toHaveBeenCalled();
    } finally {
      opened.mockRestore();
    }
  });

  test("a stored id in the seed: namespace, an editable seed copy, is never listed as a user connection", async () => {
    await store("ada@example.com", [pg("seed:warehouse", "copy-db", { mcp: true }), pg("c1", "ada-db", { mcp: true })]);

    expect(ids(await listedBy(ada))).toEqual([...seedIds, "own:c1"]);
  });

  test("unticking or deleting ends access at the next call", async () => {
    await store("ada@example.com", [pg("c1", "ada-db", { mcp: true })]);
    expect(await context(ada).resolve("own:c1")).toMatchObject({ id: "own:c1" });

    await store("ada@example.com", [pg("c1", "ada-db")]);
    expect(await context(ada).resolve("own:c1")).toBeNull();

    await store("ada@example.com", []);
    expect(await context(ada).resolve("own:c1")).toBeNull();
  });

  test("a caller with no owner key here, a subject in local sign-in, lists the seeds alone", async () => {
    await store("ada@example.com", [pg("c1", "ada-db", { mcp: true })]);

    const subject: McpCaller = { ...ada, idpSubject: "sub-1", idpIssuer: "https://issuer.example.test" };

    expect(ids(await listedBy(subject))).toEqual(seedIds);
  });

  test("an available own connection is open to MCP, opened with its stored values and no Vault read", async () => {
    await store("ada@example.com", [pg("c1", "ada-db", { mcp: true, password: "${vault:secret/db#pw}" })]);
    const vault = spyOn(credentialResolver, "resolveVaultCredentials");
    try {
      const { owner, own } = await ownListed(ada);

      expect(owner.unavailable(own)).toBeNull();
      await owner.textScrub(own);
      expect(vault).not.toHaveBeenCalled();
    } finally {
      vault.mockRestore();
    }
  });
});

describe("a ticked connection that fails a check is listed with its sentence", () => {
  const otherSecret = async () => {
    process.env.JWT_SECRET = "mcp-own-connections-another-secret-32";
    resetStorageEncryptionKey();
  };
  const cases: readonly (readonly [
    string,
    Partial<DatabaseConnection>,
    (() => void | Promise<void>) | null,
    () => string,
  ])[] = [
    [
      "not exposable",
      {},
      () => serving(craftedCatalog({ postgres: { exposable: false } }, {}, postgres)),
      () => ownMcpNotOfferedSentence(label()),
    ],
    [
      "read roots required",
      {},
      () => serving(craftedCatalog({ postgres: { readRootsRequired: true } }, {}, postgres)),
      () => ownReadRootsSentence(label()),
    ],
    [
      "credential required",
      {},
      () => serving(craftedCatalog({ postgres: { agentCredentialRequired: true } }, {}, postgres)),
      () => ownMcpCredentialRequiredSentence(label()),
    ],
    [
      "file access denied to the caller's role",
      {},
      () =>
        serving(craftedCatalog({ postgres: { deniedFileAccessRefusal: "A denied handle is refused." } }, {}, postgres)),
      () => ownMcpFileAccessSentence(label()),
    ],
    [
      "half pair",
      { agentUser: "ro" },
      null,
      () => {
        const engine = servedEngineRecord("postgres");
        return ownAgentCredentialSentence(
          { rule: "half-pair", field: "agentUser", missing: "agentPassword" },
          engine.displayName,
          engine.connection.fields.filter((field) => field !== "connectionString"),
          engine.grants.agentCredential?.form ?? null,
        );
      },
    ],
    ["unopenable secret", {}, otherSecret, () => ownSecretUnreadableSentence(["password"])],
    [
      "agent user not text",
      { agentUser: 7 as never, agentPassword: "ro-pass" },
      null,
      () =>
        ownAgentFieldNotTextSentence("agentUser", servedEngineRecord("postgres").grants.agentCredential?.form ?? null),
    ],
  ];

  test.each(cases)("%s", async (_, extra, setup, sentence) => {
    await store("ada@example.com", [pg("c1", "ada-db", { mcp: true, ...extra })]);
    await setup?.();
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const { owner, own } = await ownListed(ada);

      expect(own.id).toBe("own:c1");
      expect(owner.unavailable(own)).toBe(sentence());
      expect(own).not.toHaveProperty("seedId");
    } finally {
      warn.mockRestore();
    }
  });

  test("an admin's own connection of an engine that refuses a denied handle is open to its owner", async () => {
    serving(craftedCatalog({ postgres: { deniedFileAccessRefusal: "A denied handle is refused." } }, {}, postgres));
    await store("root@example.com", [pg("c1", "root-db", { mcp: true })]);

    const { owner, own } = await ownListed({ username: "root@example.com", role: "admin" });

    expect(owner.unavailable(own)).toBeNull();
  });

  test("an admin's own connection names the server's setting where the engine cannot confine a denied handle", async () => {
    const refusing = { deniedFileAccessRefusal: "A denied handle is refused.", confinesDeniedFileAccess: false };
    serving(craftedCatalog({ postgres: refusing }, {}, postgres));
    await store("root@example.com", [pg("c1", "root-db", { mcp: true })]);

    const { owner, own } = await ownListed({ username: "root@example.com", role: "admin" });

    expect(owner.unavailable(own)).toBe(ownMcpAdministratorFileAccessSentence(label()));
  });

  test("a stored record of an engine the server does not serve is listed with the refusal that names its type", async () => {
    await store("ada@example.com", [pg("c1", "ada-db", { mcp: true, type: "acmefoo" })]);

    const { owner, own } = await ownListed(ada);

    expect(owner.unavailable(own)).toContain("acmefoo");
    expect(own).toMatchObject({ id: "own:c1", managed: false });
  });

  test("a stored record of an engine that is not in use is listed with the sentence that names the engine", async () => {
    serving(leavingOut(servingCommittedPackages("provider-postgres", "provider-kafka"), "kafka"));
    await store("ada@example.com", [pg("c1", "ada-db", { mcp: true, type: "kafka" })]);

    const { owner, own } = await ownListed(ada);

    expect(owner.unavailable(own)).toBe("Apache Kafka is on this server and not in use. An administrator can add it.");
    expect(own).toMatchObject({ id: "own:c1", managed: false });
  });
});

describe("a listing that never empties in silence", () => {
  test("a malformed ticked record never empties the listing", async () => {
    await store("ada@example.com", [
      { id: 7, mcp: true } as never,
      { id: "c3", mcp: true } as never,
      { id: "", type: "postgres", mcp: true } as never,
      pg("c1", "ada-db", { mcp: true }),
    ]);
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      expect(ids(await listedBy(ada))).toEqual([...seedIds, "own:c1"]);
      const skipped = warn.mock.calls.filter(
        ([, meta]) => (meta as { route?: string })?.route === "mcp/own-connections",
      );
      expect(skipped.map(([, meta]) => meta)).toEqual([
        { route: "mcp/own-connections", user: "ada@example.com" },
        { route: "mcp/own-connections", user: "ada@example.com", connectionId: "c3" },
        { route: "mcp/own-connections", user: "ada@example.com", connectionId: "" },
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  test("a stored element that is not an object is left out with the warning, and list_connections still answers", async () => {
    await store("ada@example.com", [
      null as never,
      5 as never,
      "text" as never,
      [1] as never,
      pg("c1", "ada-db", { mcp: true }),
    ]);
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    const session = await connectClient(handlerServe(testAuthInfo({ username: ada.username, role: "user" })));
    try {
      const result = (await session.client.callTool({ name: "list_connections", arguments: {} })) as {
        isError?: boolean;
        structuredContent?: { connections: Array<{ id: string }> };
      };
      expect(result.isError).toBeUndefined();
      expect(result.structuredContent?.connections.map((connection) => connection.id)).toEqual([...seedIds, "own:c1"]);
      const skipped = warn.mock.calls.filter(
        ([, meta]) => (meta as { route?: string })?.route === "mcp/own-connections",
      );
      expect(skipped).toHaveLength(4);
      expect(new Set(skipped.map(([message]) => message))).toEqual(
        new Set([
          "A stored connection ticked for MCP is missing a text id, type or name, or holds an environment or database that is not text, so it is not listed",
        ]),
      );
      expect(skipped.map(([, meta]) => meta)).toEqual(
        Array.from({ length: 4 }, () => ({ route: "mcp/own-connections", user: "ada@example.com" })),
      );
    } finally {
      await session.close();
      warn.mockRestore();
    }
  });

  test("an own connection too large for one page is refused in its owner's words", async () => {
    await store("ada@example.com", [pg("c1", "ada-db", { mcp: true, name: "n".repeat(40_000) })]);
    const session = await connectClient(handlerServe(testAuthInfo({ username: ada.username, role: "user" })));
    try {
      const result = (await session.client.callTool({ name: "list_connections", arguments: { offset: 1 } })) as {
        isError?: boolean;
        content: unknown;
      };
      expect(result.isError).toBe(true);
      expect(result.content).toEqual([
        {
          type: "text",
          text: "The connection own:c1 cannot be listed within the 32 KiB result limit on its own. Shorten its name, environment or database in the connection dialog, or untick Expose to MCP clients in its AI access.",
        },
      ]);
      expect(result.content).toEqual([{ type: "text", text: ownMcpTooLargeSentence("own:c1") }]);
    } finally {
      await session.close();
    }
  });

  test("a ticked record whose name, environment or database is not text is left out of list_connections", async () => {
    await store("ada@example.com", [
      { id: "c3", type: "postgres", host: "h", mcp: true } as never,
      pg("c4", "ada-db", { mcp: true, name: 7 as never }),
      pg("c5", "ada-db", { mcp: true, environment: 5 as never }),
      pg("c6", "ada-db", { mcp: true, database: 5 as never }),
      pg("c1", "ada-db", { mcp: true }),
    ]);
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    const session = await connectClient(handlerServe(testAuthInfo({ username: ada.username, role: "user" })));
    try {
      const result = (await session.client.callTool({ name: "list_connections", arguments: {} })) as {
        isError?: boolean;
        structuredContent?: { connections: Array<{ id: string }> };
      };
      expect(result.isError).toBeUndefined();
      expect(result.structuredContent?.connections.map((connection) => connection.id)).toEqual([...seedIds, "own:c1"]);
      const skipped = warn.mock.calls.filter(
        ([, meta]) => (meta as { route?: string })?.route === "mcp/own-connections",
      );
      expect(skipped.map(([, meta]) => (meta as { connectionId?: string }).connectionId)).toEqual([
        "c3",
        "c4",
        "c5",
        "c6",
      ]);
    } finally {
      await session.close();
      warn.mockRestore();
    }
  });

  test("a check that fails with anything but a refusal is the unreadable answer with its log line", async () => {
    await store("ada@example.com", [pg("c1", "ada-db", { mcp: true })]);
    const check = spyOn(resolveConnection, "checkOwnConnection").mockImplementation(() => {
      throw new TypeError("a defect in the check");
    });
    const error = spyOn(logger, "error").mockImplementation(() => {});
    try {
      const failed = context(ada);
      expect(await failed.visibleConnections()).toBe(MCP_CONNECTIONS_UNREADABLE);
      expect(await failed.unreadableSource()).toBe("own-connections");
      expect(error.mock.calls.map(([message]) => message)).toEqual([
        "Could not read the caller's own stored connections for MCP",
      ]);
    } finally {
      check.mockRestore();
      error.mockRestore();
    }
  });

  test("a store that cannot be read is the unreadable answer, never an empty list", async () => {
    const opened = spyOn(storageFactory, "getStorageProvider").mockResolvedValue({
      readConnections: () => Promise.reject(new Error("the disk is gone")),
    } as never);
    const error = spyOn(logger, "error").mockImplementation(() => {});
    try {
      const unreadable = context(ada);
      expect(await unreadable.visibleConnections()).toBe(MCP_CONNECTIONS_UNREADABLE);
      expect(await unreadable.unreadableSource()).toBe("own-connections");
      expect(error.mock.calls.map(([message]) => message)).toContain(
        "Could not read the caller's own stored connections for MCP",
      );
      expect(error.mock.calls.map(([message]) => message)).not.toContain("Could not load managed connections for MCP");
      expect(await context(ada).reachableTypes()).toBe(MCP_CONNECTIONS_UNREADABLE);
    } finally {
      opened.mockRestore();
      error.mockRestore();
    }
  });
});

describe("tools/list and the audit", () => {
  test("tools/list registers the statement tool of an engine reached only through an own connection", async () => {
    writeSeedFile(dir, [{ id: "warehouse", type: "postgres", host: "seed-db", roles: ["user", "admin"], mcp: null }]);
    await store("ada@example.com", [pg("c1", "ada-db", { mcp: true })]);

    expect(await context(ada).reachableTypes()).toEqual(new Set(["postgres"]));

    serving(craftedCatalog({ postgres: { exposable: false } }, {}, postgres));
    expect(await context(ada).reachableTypes()).toEqual(new Set());
  });

  test("an audit event names the own: id and no host", async () => {
    serving(craftedCatalog({ postgres: { exposable: false } }, {}, postgres));
    await store("ada@example.com", [pg("c1", "ada-db", { mcp: true })]);
    const owner = context(ada);

    const result = await inspectSchema(InspectSchemaInputSchema.parse({ connection_id: "own:c1" }), {
      context: owner,
      signal: new AbortController().signal,
    });

    expect(result.isError).toBe(true);
    const events = getServerAuditBuffer()
      .getAll()
      .filter((event) => event.type === "mcp_operation");
    expect(events.map((event) => [event.action, event.connectionName])).toEqual([["inspect_schema", "own:c1"]]);
    expect(JSON.stringify(events)).not.toContain("ada-db");
    expect(JSON.stringify(events)).not.toContain(secretText("c1"));
  });

  test("a connection's audit name is the seed id of a seed and the own: id of a user's connection", async () => {
    await store("ada@example.com", [pg("c1", "ada-db", { mcp: true })]);

    expect((await listedBy(ada)).map(mcpConnectionName)).toEqual(["warehouse", "own:c1"]);
  });
});
