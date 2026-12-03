import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMockRequest, parseResponseJSON } from "../../helpers/mock-next";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { forgetStorageLocation } from "@/lib/data-dir";
import { resetCache as resetSeedCache } from "@/lib/seed";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { NO_FILE_AFTER_SCHEME, PATH_NOT_CHECKED, RESERVED_STORAGE_PATH } from "@/lib/db/provider-files";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { fakeLegacyModule, LEGACY_STAND_IN } from "../../helpers/fake-legacy-provider";
import {
  admittedFor,
  admittedManifest,
  craftedCatalog,
  hostPathGrants,
  packageRow,
  PLANTED_HOST_PATH_FIELDS,
  withCatalog,
  withHostPathFields,
} from "../../helpers/package-catalog";

/**
 * The button a user presses: a connection that names Studio's own storage database, sent inline to the real routes.
 *
 * Studio's provider factory refuses such a connection when it builds the provider (FND-2 slice 3, docs/SECURITY.md
 * control 3.45), so Test Connection answers with the reserved sentence as it did when the provider refused at connect,
 * and provider-meta, which builds a provider without connecting, now answers the same refusal instead of the provider's
 * capabilities. `@/lib/db` is not mocked: the routes reach the real factory. Only the session is: an administrator,
 * whom the engine's file-access posture lets open a file, unless a test names the user role, whose posture the engine's
 * record refuses: the factory answers that role the record's refusal before it reads the path the connection names, so
 * the answer is the same for every path.
 *
 * The engine that opens a local file is the legacy stand-in (tests/helpers/fake-legacy-provider.ts): its provider module
 * is mounted with the fake legacy provider, and its record is crafted (`POSTURED`) to open a local file, read the
 * file-access posture and refuse a denied one with a sentence generated at run time, installed with `withCatalog`
 * around each case that reads it. The fake opens no file, so nothing a case reads comes from a file a provider created.
 */
mock.module(LEGACY_STAND_IN.module, fakeLegacyModule);

let role: "admin" | "user" = "admin";
const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mock(async () => ({ role, username: role })),
  readSession: mock(async () => ({ kind: "authenticated", session: { role, username: role } })),
}));

const { POST: testConnectionPost } = await import("@/app/api/db/test-connection/route");
const { POST: providerMetaPost } = await import("@/app/api/db/provider-meta/route");
const { POST: queryPost } = await import("@/app/api/db/query/route");

const workDir = mkdtempSync(join(tmpdir(), "libredb-reserved-routes-"));
const storageFile = join(workDir, "libredb-storage.db");
const previousStoragePath = process.env.STORAGE_SQLITE_PATH;
process.env.STORAGE_SQLITE_PATH = storageFile;
forgetStorageLocation();

/** The sentence the crafted record refuses a denied file-access posture with, generated for the run. */
const DENIED = `The stand-in refuses a denied file-access posture ${randomUUID()}`;

/** Studio's catalog with the stand-in's record crafted to open a local file and refuse a denied posture with `DENIED`. */
const POSTURED = craftedCatalog({
  [LEGACY_STAND_IN.type]: { opensLocalFile: true, readsFileAccessPosture: true, deniedFileAccessRefusal: DENIED },
});

const reservedFile = { id: "inline-reserved", name: "Reserved", type: LEGACY_STAND_IN.type, database: storageFile };

/**
 * A planted package engine that declares the planted host path fields, composed into Studio's catalog with a row that
 * grants them and reads no file-access posture: a seed shared with every role is decided from its audience, so a row
 * reading the posture would answer the posture's refusal before the path is read.
 */
const HOSTING_ENGINE = "acmereservedhost";
const hosting = admittedFor("acme-reserved-host", admittedManifest(HOSTING_ENGINE, withHostPathFields()));
const HOSTING = composeServerCatalog(
  [hosting],
  [],
  STUDIO_GRANT_REGISTER.withPackageRows([
    packageRow(hosting, HOSTING_ENGINE, {
      ...hostPathGrants(),
      readsFileAccessPosture: false,
      deniedFileAccessRefusal: null,
    }),
  ]),
);
const [CERTIFICATE_FIELD, KEY_FIELD] = PLANTED_HOST_PATH_FIELDS;

// An operator's seed file whose connection of that engine names the storage database in its second host path field:
// the one place such a path can come from, since a connection a browser or a client supplies inline cannot set it.
const seedConfigFile = join(workDir, "seed-connections.json");
writeFileSync(
  seedConfigFile,
  JSON.stringify({
    version: "1",
    connections: [
      {
        id: "acme-reserved-key",
        name: "Acme",
        type: HOSTING_ENGINE,
        host: "acme.example.test",
        [CERTIFICATE_FIELD]: join(workDir, "client.pem"),
        [KEY_FIELD]: storageFile,
        roles: ["*"],
      },
    ],
  }),
);
const previousSeedConfigPath = process.env.SEED_CONFIG_PATH;
process.env.SEED_CONFIG_PATH = seedConfigFile;
resetSeedCache();

beforeEach(() => {
  role = "admin";
  clearRateLimitState();
});

afterAll(() => {
  if (previousSeedConfigPath === undefined) delete process.env.SEED_CONFIG_PATH;
  else process.env.SEED_CONFIG_PATH = previousSeedConfigPath;
  resetSeedCache();
  if (previousStoragePath === undefined) delete process.env.STORAGE_SQLITE_PATH;
  else process.env.STORAGE_SQLITE_PATH = previousStoragePath;
  forgetStorageLocation();
  rmSync(workDir, { recursive: true, force: true });
});

describe("the routes answer a connection to Studio's own storage database with the reserved sentence (FND-2 slice 3)", () => {
  test("Test Connection answers a connection of an engine that opens a local file to the storage database with the reserved sentence and creates nothing", async () => {
    const response = await withCatalog(POSTURED, () =>
      testConnectionPost(
        createMockRequest("/api/db/test-connection", { method: "POST", body: { connection: reservedFile } }) as never,
      ),
    );
    expect(response.status).toBe(400);
    expect(await parseResponseJSON<Record<string, unknown>>(response)).toEqual({
      error: RESERVED_STORAGE_PATH,
      code: "CONFIG_ERROR",
      statusCode: 400,
      kind: "config",
      outcome: "not-sent",
    });
    expect(existsSync(storageFile)).toBe(false);
  });

  test("Test Connection answers a seed whose host path field names the storage database with the reserved sentence after the field", async () => {
    // The seed names a package engine, so it is read with that engine's catalog installed.
    const response = await withCatalog(HOSTING, async () => {
      resetSeedCache();
      try {
        return await testConnectionPost(
          createMockRequest("/api/db/test-connection", {
            method: "POST",
            body: { connectionId: "seed:acme-reserved-key" },
          }) as never,
        );
      } finally {
        resetSeedCache();
      }
    });
    expect(response.status).toBe(400);
    expect(await parseResponseJSON<Record<string, unknown>>(response)).toEqual({
      error: `${KEY_FIELD}: ${RESERVED_STORAGE_PATH}`,
      code: "CONFIG_ERROR",
      statusCode: 400,
      kind: "config",
      outcome: "not-sent",
    });
  });

  test("provider-meta answers the same connection with the reserved sentence", async () => {
    const response = await withCatalog(POSTURED, () =>
      providerMetaPost(
        createMockRequest("/api/db/provider-meta", { method: "POST", body: { connection: reservedFile } }) as never,
      ),
    );
    expect(response.status).toBe(400);
    expect(await parseResponseJSON<Record<string, unknown>>(response)).toEqual({
      error: RESERVED_STORAGE_PATH,
      code: "CONFIG_ERROR",
      statusCode: 400,
      kind: "config",
      outcome: "not-sent",
    });
    expect(existsSync(storageFile)).toBe(false);
  });
});

describe("the routes answer a connection whose file Studio cannot check or that names no file by name (FND-2 slice 3)", () => {
  // POSIX reports a path through a regular file as ENOTDIR; Windows reports it as absent (ENOENT), so the factory admits
  // it there (measured in samples.test.ts, "a target through a regular file is refused as target-unreadable on POSIX
  // and admitted on Windows").
  test.skipIf(process.platform === "win32")(
    "Test Connection and provider-meta answer a path through a regular file with a client error naming the filesystem's reason (POSIX)",
    async () => {
      const plain = join(workDir, "plain-file");
      writeFileSync(plain, "");
      const throughFile = {
        id: "inline-enotdir",
        name: "Through a file",
        type: LEGACY_STAND_IN.type,
        database: join(plain, "x.db"),
      };
      for (const [route, post] of [
        ["/api/db/test-connection", testConnectionPost],
        ["/api/db/provider-meta", providerMetaPost],
      ] as const) {
        // oxlint-disable-next-line no-await-in-loop -- one request at a time, so each answer is read on its own.
        const response = await withCatalog(POSTURED, () =>
          post(createMockRequest(route, { method: "POST", body: { connection: throughFile } }) as never),
        );
        // oxlint-disable-next-line no-await-in-loop -- as above.
        const body = await parseResponseJSON<Record<string, unknown>>(response);
        expect([route, response.status, body.code]).toEqual([route, 400, "CONFIG_ERROR"]);
        expect(String(body.error).startsWith(`${PATH_NOT_CHECKED}: ENOTDIR: `)).toBe(true);
      }
    },
  );

  test("Test Connection answers a connection string that names no file after file: with that sentence", async () => {
    const bareScheme = {
      id: "inline-bare-scheme",
      name: "Bare scheme",
      type: LEGACY_STAND_IN.type,
      connectionString: "file:",
    };
    const response = await withCatalog(POSTURED, () =>
      testConnectionPost(
        createMockRequest("/api/db/test-connection", { method: "POST", body: { connection: bareScheme } }) as never,
      ),
    );
    expect(response.status).toBe(400);
    expect(await parseResponseJSON<Record<string, unknown>>(response)).toEqual({
      error: NO_FILE_AFTER_SCHEME,
      code: "CONFIG_ERROR",
      statusCode: 400,
      kind: "config",
      outcome: "not-sent",
    });
  });
});

/** The filesystem reads the reserved check makes, each spied on to see which paths Studio read. */
const FILESYSTEM_READS = ["realpathSync", "lstatSync", "statSync", "readlinkSync"] as const;

describe("a role whose file-access posture the engine's record refuses is answered with that refusal before Studio reads the path it names (FND-2 slice 3)", () => {
  test("Test Connection, provider-meta and a query naming a database answer the user role the administrator refusal for Studio's storage file, a path under a regular file, an unreadable directory and a self-referencing link, and read none of them", async () => {
    role = "user";
    const plain = join(workDir, "plain-for-user");
    writeFileSync(plain, "");
    const locked = join(workDir, "locked-for-user");
    mkdirSync(locked);
    chmodSync(locked, 0o000);
    const selfLink = join(workDir, "self-link");
    symlinkSync(selfLink, selfLink);
    const paths = [storageFile, join(plain, "x.db"), join(locked, "x.db"), selfLink];
    // The query route reads the connection's declarations before it opens one when the body names a database (a key's
    // database), so it builds a provider there too.
    const routes = [
      ["/api/db/test-connection", testConnectionPost, {}],
      ["/api/db/provider-meta", providerMetaPost, {}],
      ["/api/db/query", queryPost, { sql: "SELECT 1", database: 0 }],
    ] as const;
    const spies = FILESYSTEM_READS.map((name) => spyOn(fs, name));
    try {
      const answers: unknown[] = [];
      for (const database of paths) {
        for (const [route, post, fields] of routes) {
          const connection = { id: "inline-user-file", name: "User file", type: LEGACY_STAND_IN.type, database };
          const body = { connection, ...fields };
          // oxlint-disable-next-line no-await-in-loop -- one request at a time, so each answer is read on its own.
          const response = await withCatalog(POSTURED, () =>
            post(createMockRequest(route, { method: "POST", body }) as never),
          );
          // oxlint-disable-next-line no-await-in-loop -- as above.
          answers.push([route, database, response.status, await parseResponseJSON(response)]);
        }
      }
      const refusal = {
        error: DENIED,
        code: "CONFIG_ERROR",
        statusCode: 400,
        kind: "config",
        outcome: "not-sent",
      };
      expect(answers).toEqual(paths.flatMap((database) => routes.map(([route]) => [route, database, 400, refusal])));
      const read = spies.flatMap((spy) =>
        spy.mock.calls.map((call) => String(call[0])).filter((file) => paths.some((named) => file.startsWith(named))),
      );
      expect(read).toEqual([]);
    } finally {
      for (const spy of spies) spy.mockRestore();
      chmodSync(locked, 0o700);
    }
    expect(existsSync(storageFile)).toBe(false);
  });
});
