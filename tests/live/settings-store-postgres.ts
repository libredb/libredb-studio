/**
 * Opt-in live run of the settings storage contract against a real PostgreSQL.
 *
 * WHY THIS EXISTS, AND WHY IT CANNOT BE A UNIT TEST. Two admins saving at once rest on the EXCLUSIVE lock on
 * `settings_versions`, which makes a second save wait and then read the version the first wrote, and a mocked `pg`
 * cannot show that. Nor can it show what a server does with a read it holds up, or what it says about a role. This
 * script runs every case of `SETTINGS_STORE_CONTRACT`, the same list
 * tests/unit/lib/storage/providers/sqlite-settings.test.ts runs on SQLite, against a server, where the case of eight
 * saves at once runs on eight pools truly at once; then the cases only a server has.
 *
 * As the superuser in the URL, the script creates a throwaway database and a role, runs each case with both settings
 * tables emptied first, prints one line per case, exits non-zero on the first failure, and drops both again either way.
 * It is NOT in `bun run test`: the runner excludes `tests/live/` by name (`EXCLUDED` in `tests/runner/discover.ts`). CI
 * runs it in the "Functional Smoke (PostgreSQL)" job of .github/workflows/ci.yml, against a throwaway postgres:17.
 *
 *   LIBREDB_LIVE_POSTGRES_URL='postgresql://postgres:pk@127.0.0.1:55432/postgres?sslmode=disable' \
 *     bun tests/live/settings-store-postgres.ts
 *
 * Point it at a DISPOSABLE server, as a superuser: it creates and drops a database and a role.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spyOn } from "bun:test";
import { Client, Pool } from "pg";
import { PostgresStorageProvider } from "../../src/lib/storage/providers/postgres";
import type { ServerStorageProvider } from "../../src/lib/storage/types";
import { SETTINGS_STORE_CONTRACT, type SettingsContractStore } from "../helpers/settings-store-contract";
import { STORE_2_6_0 } from "../helpers/store-schema-2-6-0";

function superuserUrl(): string {
  const raw = process.env.LIBREDB_LIVE_POSTGRES_URL;
  if (!raw) {
    throw new Error(
      "Set LIBREDB_LIVE_POSTGRES_URL to a disposable PostgreSQL superuser URL, such as " +
        "postgresql://postgres:pk@127.0.0.1:55432/postgres?sslmode=disable. " +
        "The script creates and drops a database and a role on that server.",
    );
  }
  return raw;
}

/** The same server and options as `base`, on `database`, as `role` when one is given. */
function urlFor(base: string, database: string, role?: { name: string; password: string }): string {
  const url = new URL(base);
  url.pathname = `/${database}`;
  if (role) {
    url.username = role.name;
    url.password = role.password;
  }
  return url.toString();
}

async function withClient<T>(url: string, run: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

async function withProvider(url: string, run: (provider: PostgresStorageProvider) => Promise<void>): Promise<void> {
  const provider = new PostgresStorageProvider(url);
  try {
    await provider.initialize();
    await run(provider);
  } finally {
    await provider.close();
  }
}

interface LiveCase {
  name: string;
  run(): Promise<void>;
}

/** What only a server can show, on the database at `url`; `roleUrl` signs in there as a role that is no superuser. */
function serverCases(url: string, roleUrl: string): LiveCase[] {
  return [
    {
      name: "a store that existed before gains both tables, empty, and an earlier Studio's start leaves them as they are",
      run: () =>
        withClient(url, async (client) => {
          await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
          await client.query(STORE_2_6_0.postgres);
          await client.query(
            "INSERT INTO user_storage (user_id, collection, data) VALUES ('ada', 'saved_queries', '[]')",
          );
          const settings = { base: 0, document: "d", signature: "s", seal: { A_NAME: "sealed" }, remove: [] };
          await withProvider(url, async (provider) => {
            assert.deepEqual(await provider.readNewestSettings(), { newest: null, sealed: {} });
            assert.deepEqual(await provider.getCollection("ada", "saved_queries"), []);
            await provider.saveSettings(settings);
          });
          await client.query(STORE_2_6_0.postgres);
          await withProvider(url, async (provider) => {
            assert.deepEqual(await provider.readNewestSettings(), {
              newest: { version: 1, document: "d", signature: "s" },
              sealed: { A_NAME: "sealed" },
            });
          });
        }),
    },
    {
      name: "the newest settings are one row, however many sealed rows there are",
      run: () =>
        withProvider(url, async (provider) => {
          const { newest } = await provider.readNewestSettings();
          const seal = { B_NAME: "two", C_NAME: "three" };
          await provider.saveSettings({
            base: newest?.version ?? 0,
            document: "d",
            signature: "s",
            seal,
            remove: [],
          });
          const query = spyOn(Pool.prototype, "query");
          try {
            assert.deepEqual((await provider.readNewestSettings()).sealed, { A_NAME: "sealed", ...seal });
            assert.equal(query.mock.results.length, 1);
            const [, read] = (await query.mock.results[0].value) as unknown as { rows: unknown[] }[];
            assert.equal(read.rows.length, 1);
          } finally {
            query.mockRestore();
          }
        }),
    },
    {
      name: "a superuser is reported as one, also while it acts as another role, and a role that is no superuser is reported as none",
      run: async () => {
        await withProvider(url, async (provider) => assert.equal(await provider.storeRoleIsSuperuser(), true));
        // As ALTER ROLE ... SET role would make it at each sign-in: RESET ROLE gives such a session its rights back.
        const acting = new URL(url);
        acting.searchParams.set("options", `-c role=${new URL(roleUrl).username}`);
        await withProvider(acting.toString(), async (provider) =>
          assert.equal(await provider.storeRoleIsSuperuser(), true),
        );
        await withProvider(roleUrl, async (provider) => assert.equal(await provider.storeRoleIsSuperuser(), false));
      },
    },
    {
      name: "every read held by a table lock ends after 2 seconds, on the server too, and the next one answers",
      run: () =>
        withProvider(url, async (provider) => {
          const before = await provider.readNewestSettings();
          assert.notEqual(before.newest, null);
          await withClient(url, async (holder) => {
            await holder.query("BEGIN");
            await holder.query("LOCK TABLE settings_versions IN ACCESS EXCLUSIVE MODE");
            const started = performance.now();
            const reads = await Promise.allSettled([
              provider.readNewestSettings(),
              provider.listSettingsVersions(20),
              provider.readSettingsVersion(1),
            ]);
            for (const read of reads) {
              assert.ok(read.status === "rejected" && /timeout/.test(String(read.reason)), JSON.stringify(read));
            }
            const took = performance.now() - started;
            assert.ok(took > 1800 && took < 4000, `the reads ended after ${Math.round(took)} ms`);
            // A backend that went on waiting would hold one of the server's connections for each read until the lock ends.
            await new Promise((resolve) => setTimeout(resolve, 500));
            const { rows } = await holder.query(
              "SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
            );
            assert.equal((rows as { waiting: number }[])[0].waiting, 0);
            await holder.query("ROLLBACK");
          });
          assert.deepEqual(await provider.readNewestSettings(), before);
        }),
    },
  ];
}

async function main(): Promise<void> {
  // The store's schema is the database's default one here: STORAGE_POSTGRES_SCHEMA is cleared, and a checkout's .env,
  // which bun loads in script runs, may set it.
  delete process.env.STORAGE_POSTGRES_SCHEMA;
  const admin = superuserUrl();
  const database = `settings_store_${randomBytes(4).toString("hex")}`;
  const role = { name: database, password: randomBytes(16).toString("hex") };
  const url = urlFor(admin, database);
  await withClient(admin, async (client) => {
    await client.query(`CREATE DATABASE ${database}`);
    await client.query(`CREATE ROLE ${role.name} LOGIN PASSWORD '${role.password}'`);
  });
  try {
    const open = async (): Promise<SettingsContractStore> => {
      const opened: ServerStorageProvider[] = [];
      const connect = async (): Promise<ServerStorageProvider> => {
        const provider = new PostgresStorageProvider(url);
        opened.push(provider);
        await provider.initialize();
        return provider;
      };
      const provider = await connect();
      await withClient(url, (client) => client.query("TRUNCATE settings_versions, settings_secrets"));
      return {
        provider,
        peer: connect,
        insertRaw: (table, row) =>
          withClient(url, async (client) => {
            const columns = Object.keys(row);
            await client.query(
              `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map((_, index) => `$${index + 1}`).join(", ")})`,
              Object.values(row),
            );
          }),
        async close() {
          await Promise.all(opened.map((each) => each.close()));
        },
      };
    };

    // The role owns a schema named after it, which its search_path finds first, so its store is its own.
    await withClient(url, (client) => client.query(`CREATE SCHEMA ${role.name} AUTHORIZATION ${role.name}`));
    const cases: LiveCase[] = [
      ...SETTINGS_STORE_CONTRACT.map(({ name, run }) => ({ name, run: () => run(open) })),
      ...serverCases(url, urlFor(admin, database, role)),
    ];
    for (const [index, liveCase] of cases.entries()) {
      const label = `${index + 1}/${cases.length} ${liveCase.name}`;
      try {
        // oxlint-disable-next-line no-await-in-loop -- sequential on purpose: one case per line, stop at the first failure.
        await liveCase.run();
      } catch (error) {
        console.error(`FAIL ${label}`);
        console.error(error);
        process.exitCode = 1;
        break;
      }
      console.log(`ok   ${label}`);
    }
    if (process.exitCode !== 1) console.log(`All ${cases.length} settings store cases passed on PostgreSQL.`);
  } finally {
    await withClient(admin, async (client) => {
      await client.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
      await client.query(`DROP ROLE IF EXISTS ${role.name}`);
    });
  }
}

await main();
