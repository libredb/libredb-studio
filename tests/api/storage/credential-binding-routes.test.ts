import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { NextRequest } from "next/server";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { logger } from "@/lib/logger";
import { admittedFor, admittedManifest, packageRow, withDeclaredFields } from "../../helpers/package-catalog";
import { sealVersionOne } from "../../helpers/storage-envelope-v1";

/**
 * The storage routes over a real SQLite store (docs/STORAGE.md, "Where a sealed value opens"): every write seals each
 * credential for the session's owner key and the record as written, keeps a v2 value that already opens there, keeps
 * the credential of a sealed value the store already holds at that connection and field, and refuses any other sealed
 * value, so text a client sends that is no sealed value is stored and read back as that text. Only the session is
 * stood in for, as tests/api/storage/storage-routes.test.ts does; the factory, the encryption and the provider are the
 * real ones.
 */

let session: { username: string; role: string } = { username: "alice@example.com", role: "user" };

mock.module("@/lib/auth", () => ({
  getSession: async () => session,
  readSession: mock(async () => ({ kind: "authenticated", session })),
}));

const { GET } = await import("@/app/api/storage/route");
const { PUT } = await import("@/app/api/storage/[collection]/route");
const { closeStorageProvider } = await import("@/lib/storage/factory");
const { resetStorageEncryptionKey } = await import("@/lib/storage/encryption");
const { CREDENTIAL_ENVELOPE_KEY, STORED_CONNECTIONS_UNREADABLE_SENTENCE } = await import("@/lib/storage/types");

const KEYS = [
  "STORAGE_PROVIDER",
  "STORAGE_SQLITE_PATH",
  "STORAGE_LIBREDB_PATH",
  "JWT_SECRET",
  "STORAGE_ENCRYPTION_KEY",
] as const;
const saved: Record<string, string | undefined> = {};
const dir = mkdtempSync(join(tmpdir(), "libredb-binding-routes-"));
const path = join(dir, "store.db");

beforeAll(() => {
  for (const key of KEYS) saved[key] = process.env[key];
  process.env.STORAGE_PROVIDER = "sqlite";
  process.env.STORAGE_SQLITE_PATH = path;
  process.env.JWT_SECRET = randomBytes(32).toString("base64url");
  delete process.env.STORAGE_ENCRYPTION_KEY;
  resetStorageEncryptionKey();
});

afterAll(async () => {
  await closeStorageProvider();
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  resetStorageEncryptionKey();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  clearRateLimitState();
  session = { username: "alice@example.com", role: "user" };
});

function connection(password: string, overrides: Record<string, unknown> = {}) {
  return { id: "c1", name: "Orders", type: "postgres", host: "db.internal", user: "app", password, ...overrides };
}

async function put(data: unknown): Promise<number> {
  return (await putResponse(data)).status;
}

async function putResponse(data: unknown): Promise<Response> {
  return putBody(JSON.stringify({ data }));
}

/** PUT with `body` as the request's text, for a body JSON.stringify cannot write. */
async function putBody(body: string): Promise<Response> {
  const warn = spyOn(logger, "warn").mockImplementation(() => {});
  try {
    return await PUT(
      new NextRequest("http://localhost/api/storage/connections", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body,
      }),
      { params: Promise.resolve({ collection: "connections" }) },
    );
  } finally {
    warn.mockRestore();
  }
}

async function get(): Promise<{ connections?: Record<string, unknown>[] }> {
  const warn = spyOn(logger, "warn").mockImplementation(() => {});
  try {
    const response = await GET(new NextRequest("http://localhost/api/storage"));
    expect(response.status).toBe(200);
    return response.json();
  } finally {
    warn.mockRestore();
  }
}

/** The stored password of `owner`'s first connection, read with raw SQL. */
function storedPassword(owner: string): string {
  const db = new Database(path);
  try {
    const row = db
      .prepare("SELECT data FROM user_storage WHERE user_id = ? AND collection = 'connections'")
      .get(owner) as { data: string };
    return JSON.parse(row.data)[0].password;
  } finally {
    db.close();
  }
}

describe("the storage routes seal for the session's place", () => {
  test("a connection saved through PUT reads back through GET and is a v2 envelope at rest", async () => {
    const secret = randomUUID();

    expect(await put([connection(secret)])).toBe(200);

    expect(storedPassword("alice@example.com")).toStartWith("v2:");
    expect(storedPassword("alice@example.com")).not.toContain(secret);
    expect((await get()).connections?.[0].password).toBe(secret);
  });

  test("an edit of the host through PUT re-seals the password and GET opens it", async () => {
    const secret = randomUUID();
    await put([connection(secret)]);
    const before = storedPassword("alice@example.com");
    const [read] = (await get()).connections ?? [];

    expect(await put([{ ...read, host: "replica.internal" }])).toBe(200);

    expect(storedPassword("alice@example.com")).not.toBe(before);
    const [after] = (await get()).connections ?? [];
    expect([after.host, after.password]).toEqual(["replica.internal", secret]);
  });

  test("a v1 or v2 envelope the store does not hold there, sent as a password through PUT, is refused with a 422 naming the field, and is not stored", async () => {
    await put([connection(randomUUID(), { id: "elsewhere" })]);
    const foreignV2 = storedPassword("alice@example.com");
    // A version 1 envelope that opens under the store's key: the write must refuse it, never open it.
    const versionOne = sealVersionOne(randomUUID());

    for (const text of [foreignV2, versionOne]) {
      // oxlint-disable-next-line no-await-in-loop -- one write and one store read per value, in order.
      const response = await putResponse([connection(text)]);
      expect(response.status).toBe(422);
      // oxlint-disable-next-line no-await-in-loop -- the body of the response just answered.
      expect(((await response.json()) as { error: string }).error).toBe(
        '"Orders" was not stored on the server: its saved values cannot be used (password). Edit the connection and enter them again.',
      );
      // oxlint-disable-next-line no-await-in-loop -- the store after the write just answered.
      expect((await get()).connections).toEqual([]);
    }
  });

  test("a password copied in the store from one account's row into another's is omitted from that account's GET", async () => {
    await put([connection(randomUUID())]);
    session = { username: "bob@example.com", role: "user" };
    await put([connection(randomUUID())]);
    const db = new Database(path);
    try {
      db.prepare(
        "UPDATE user_storage SET data = (SELECT data FROM user_storage WHERE user_id = 'alice@example.com' AND collection = 'connections') WHERE user_id = 'bob@example.com' AND collection = 'connections'",
      ).run();
    } finally {
      db.close();
    }

    const [read] = (await get()).connections ?? [];

    expect(read.id).toBe("c1");
    expect("password" in read).toBe(false);
  });

  test("a connection that cannot be sealed for its place is refused through PUT, by its id when it has one of its own and with the whole list when it does not", async () => {
    const kept = randomUUID();
    await put([connection(kept)]);
    let before = storedPassword("alice@example.com");
    let deep: unknown = "db.internal";
    for (let level = 0; level < 100; level++) deep = { inner: deep };

    for (const [record, message, paths] of [
      [
        connection(randomUUID(), { sshTunnel: { password: [randomUUID()] } }),
        "connections[1] holds a value that is not text at sshTunnel.password",
        "sshTunnel.password",
      ],
      [connection(randomUUID(), { host: deep }), "connections[1] cannot be stored", "host"],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one request and one store read per case, in order.
      const whole = await putResponse([connection(kept), record]);
      expect(whole.status).toBe(400);
      // oxlint-disable-next-line no-await-in-loop -- the body of the response just answered.
      expect(((await whole.json()) as { error: string }).error).toContain(message);
      expect(storedPassword("alice@example.com")).toBe(before);

      // oxlint-disable-next-line no-await-in-loop -- the same list, the refused connection now with an id of its own.
      const partly = await putResponse([connection(kept, { name: `Orders ${paths}` }), { ...record, id: "c2" }]);
      expect(partly.status).toBe(422);
      // oxlint-disable-next-line no-await-in-loop -- the body of the response just answered.
      expect(((await partly.json()) as { error: string }).error).toContain(`cannot be used (${paths})`);
      // oxlint-disable-next-line no-await-in-loop -- the store after the write just answered.
      expect((await get()).connections?.map(({ name }) => name)).toEqual([`Orders ${paths}`]);
      // oxlint-disable-next-line no-await-in-loop -- back to the list the next case starts from.
      await put([connection(kept)]);
      before = storedPassword("alice@example.com");
    }
  });

  test("a connection nested deeper than JSON.stringify can write is refused through PUT, and the store keeps what it held of it", async () => {
    const kept = randomUUID();
    await put([connection(kept)]);
    const before = storedPassword("alice@example.com");
    const depth = 200_000;
    const record = JSON.stringify(connection(randomUUID(), { host: "HOST" })).replace(
      '"HOST"',
      `${"[".repeat(depth)}"db.internal"${"]".repeat(depth)}`,
    );

    const response = await putBody(`{"data":[${record}]}`);

    expect(response.status).toBe(422);
    expect(((await response.json()) as { error: string }).error).toStartWith('"Orders" was not changed on the server');
    expect(storedPassword("alice@example.com")).toBe(before);
  }, 60_000);
});

describe("a stored connections row whose text does not parse", () => {
  test("a save over it through PUT is refused with a 409 carrying the refusal's sentence, and the row is left as it is", async () => {
    session = { username: `torn-${randomUUID()}@example.com`, role: "user" };
    // The first request opens the store, so the row can be planted beside its tables.
    expect(await put([connection(randomUUID())])).toBe(200);
    const unparsed = `[{"id":"c1","password":"${randomUUID()}`;
    const raw = <T>(run: (db: Database.Database) => T): T => {
      const db = new Database(path);
      try {
        return run(db);
      } finally {
        db.close();
      }
    };
    raw((db) =>
      db
        .prepare("UPDATE user_storage SET data = ? WHERE user_id = ? AND collection = 'connections'")
        .run(unparsed, session.username),
    );
    const error = spyOn(logger, "error").mockImplementation(() => {});
    try {
      const response = await putResponse([connection(randomUUID())]);
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ error: STORED_CONNECTIONS_UNREADABLE_SENTENCE, statusCode: 409 });
      // One line for the operator, naming whose row it is, and no "Unhandled error" line.
      expect(error.mock.calls).toEqual([
        [
          STORED_CONNECTIONS_UNREADABLE_SENTENCE,
          undefined,
          { route: "PUT /api/storage/[collection]", userId: session.username },
        ],
      ]);
    } finally {
      error.mockRestore();
    }
    const stored = raw(
      (db) =>
        db
          .prepare("SELECT data FROM user_storage WHERE user_id = ? AND collection = 'connections'")
          .get(session.username) as { data: string },
    );
    expect(stored.data).toBe(unparsed);
  });
});

describe("a sealed value a client hands back through PUT", () => {
  const OWNER = "carol@example.com";
  /** Two planted package engines, never shipped ones: one whose package goes away, one that stays served. */
  const AWAY = "acmestaleaway";
  const STEADY = "acmestalesteady";

  /** Installs a catalog serving `engines`, in place of any installed one, each declaring a readable identity field core does not classify. */
  function serve(engines: readonly string[]): void {
    forgetServerCatalog();
    const packages = engines.map((engine) =>
      admittedFor(
        `acme-${engine}`,
        admittedManifest(engine, withDeclaredFields([{ name: "plannedRoute", class: "identity", cacheKey: false }])),
      ),
    );
    const register = STUDIO_GRANT_REGISTER.withPackageRows(
      packages.map((pkg, index) =>
        packageRow(pkg, engines[index] as string, {
          connectionFieldClasses: [{ field: "plannedRoute", class: "identity" }],
        }),
      ),
    );
    installServerCatalog(composeServerCatalog(packages, [], register));
  }

  /** A record as the release before envelope v2 stored it, every secret a version 1 envelope, with its secrets. */
  function versionOneRecord(id: string, type: string) {
    const secrets = { password: randomUUID(), tunnel: randomUUID() };
    const record = {
      id,
      name: id,
      type,
      host: `${id}.internal`,
      user: "app",
      createdAt: "2026-01-01T00:00:00.000Z",
      ...(type === "postgres" ? {} : { plannedRoute: `route-${randomUUID()}` }),
      password: sealVersionOne(secrets.password),
      sshTunnel: {
        enabled: true,
        host: "bastion.internal",
        username: "tunnel",
        authMethod: "password",
        password: sealVersionOne(secrets.tunnel),
      },
    };
    return { record, secrets };
  }

  /** Writes the owner's connections row with raw SQL, as the release before envelope v2 left it. */
  function putRow(list: unknown[]): void {
    const db = new Database(path);
    try {
      db.prepare(
        "INSERT OR REPLACE INTO user_storage (user_id, collection, data, updated_at) VALUES (?, 'connections', ?, 't')",
      ).run(OWNER, JSON.stringify(list));
    } finally {
      db.close();
    }
  }

  /** The owner's connections row, as the store holds it. */
  function storedRow(): string {
    const db = new Database(path);
    try {
      return (
        db.prepare("SELECT data FROM user_storage WHERE user_id = ? AND collection = 'connections'").get(OWNER) as {
          data: string;
        }
      ).data;
    } finally {
      db.close();
    }
  }

  const credentials = (list: Record<string, unknown>[] | undefined) =>
    (list ?? []).map((record) => [record.password, (record.sshTunnel as Record<string, unknown>).password]);

  // A store the release before envelope v2 wrote records no envelope state, and accepts version 1; a store this version
  // creates records version 1 as retired. So the store is opened once, its record deleted, and opened again.
  beforeAll(async () => {
    await get();
    await closeStorageProvider();
    const db = new Database(path);
    try {
      db.prepare("DELETE FROM storage_meta WHERE key = ?").run(CREDENTIAL_ENVELOPE_KEY);
    } finally {
      db.close();
    }
  });

  beforeEach(() => {
    session = { username: OWNER, role: "user" };
  });

  afterEach(() => forgetServerCatalog());

  test("a list read while an engine is away and saved once it is served keeps every credential, and the store holds no version 1 value", async () => {
    const core = versionOneRecord("core", "postgres");
    const away = versionOneRecord("away", AWAY);
    putRow([core.record, away.record]);
    forgetServerCatalog();

    const stale = (await get()).connections ?? [];
    expect(credentials(stale)[0]).toEqual([core.secrets.password, core.secrets.tunnel]);
    expect(stale[1]).toEqual(away.record);

    serve([AWAY]);
    expect(await put(stale)).toBe(200);

    expect(credentials((await get()).connections)).toEqual([
      [core.secrets.password, core.secrets.tunnel],
      [away.secrets.password, away.secrets.tunnel],
    ]);
    expect(storedRow()).not.toContain('"v1:');
  });

  test("a list read while one engine is away is saved with that record as stored, and once it is served keeps every credential", async () => {
    const away = versionOneRecord("away", AWAY);
    const steady = versionOneRecord("steady", STEADY);
    putRow([away.record, steady.record]);
    serve([STEADY]);

    const stale = (await get()).connections ?? [];
    expect(stale[0]).toEqual(away.record);
    expect(await put(stale)).toBe(200);
    expect((JSON.parse(storedRow()) as unknown[])[0]).toEqual(away.record);

    serve([AWAY, STEADY]);
    expect(await put(stale)).toBe(200);

    expect(credentials((await get()).connections)).toEqual([
      [away.secrets.password, away.secrets.tunnel],
      [steady.secrets.password, steady.secrets.tunnel],
    ]);
    expect(storedRow()).not.toContain('"v1:');
  });

  test("a list read while an engine is away, saved after another client moved the store on, is refused with a 422 naming the connection and its fields, and the store keeps its version", async () => {
    const core = versionOneRecord("core", "postgres");
    const away = versionOneRecord("away", AWAY);
    putRow([core.record, away.record]);
    forgetServerCatalog();
    const stale = (await get()).connections ?? [];
    serve([AWAY]);
    expect(await put((await get()).connections)).toBe(200);
    const before = JSON.parse(storedRow()) as unknown[];

    const response = await putResponse(stale);

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      refused: [
        {
          id: "away",
          reason: "sealed-value",
          stored: true,
          message:
            '"away" was not changed on the server: its saved values cannot be used (password, sshTunnel.password). The server keeps the version it has. Edit the connection and enter them again, or load the page again to take the server\'s version.',
        },
      ],
    });
    expect((JSON.parse(storedRow()) as unknown[])[1]).toEqual(before[1]);
  });
});

describe.each(["sqlite", "libredb"] as const)(
  "a list with a connection this server cannot store, over the %s store",
  (kind) => {
    const storeDir = join(dir, `partly-${kind}`);

    beforeAll(async () => {
      await closeStorageProvider();
      mkdirSync(storeDir);
      process.env.STORAGE_PROVIDER = kind;
      process.env.STORAGE_SQLITE_PATH = join(storeDir, "store.db");
      process.env.STORAGE_LIBREDB_PATH = join(storeDir, "store.libredb");
    });

    beforeEach(() => {
      session = { username: "dave@example.com", role: "user" };
    });

    /** Every byte the store wrote, its journals among them. */
    const storeText = () =>
      readdirSync(storeDir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => readFileSync(join(entry.parentPath, entry.name), "latin1"))
        .join("");

    test("the others are stored, the answer names it, and no typed value of it reaches the store", async () => {
      const secret = randomUUID();
      const typed = randomUUID();
      const region = `region-${randomUUID()}`;

      const response = await putResponse([
        connection(secret),
        connection(typed, { id: "s31", name: "Archive", type: "acmeaway", region }),
      ]);

      expect(response.status).toBe(422);
      const message =
        '"Archive" was not stored on the server: this server does not serve its engine acmeaway. It stays in this browser and is sent again each time Studio opens, so it is stored once the server serves that engine.';
      expect(await response.json()).toEqual({
        error: message,
        code: "CONNECTIONS_PARTLY_STORED",
        statusCode: 422,
        refused: [{ id: "s31", reason: "engine-unserved", stored: false, message }],
      });
      expect((await get()).connections).toEqual([connection(secret)]);
      for (const value of [secret, typed, region]) expect(storeText()).not.toContain(value);
    });

    test("a refused change keeps the stored record as it is while the rest of the list changes", async () => {
      // A record of an engine nothing here serves that holds no text only its engine could classify.
      const stored = { id: "s31", name: "Archive", type: "acmeaway", bucketCount: 3 };
      expect(await put([connection("first"), stored])).toBe(200);

      const response = await putResponse([
        { ...stored, name: "Renamed", password: randomUUID() },
        connection("second"),
      ]);

      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({ refused: [{ id: "s31", stored: true }] });
      expect((await get()).connections).toEqual([stored, connection("second")]);
    });
  },
);
