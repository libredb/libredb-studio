/**
 * Opt-in live run of the settings storage contract against a real PostgreSQL.
 *
 * WHY THIS EXISTS, AND WHY IT CANNOT BE A UNIT TEST. Two admins saving at once rest on the EXCLUSIVE lock on
 * `settings_versions`, which makes a second save wait and then read the version the first wrote, and a mocked `pg`
 * cannot show that. Nor can it show what a server does with a read it holds up, or what it says about a role. This
 * script runs every case of `SETTINGS_STORE_CONTRACT`, the same list
 * tests/unit/lib/storage/providers/sqlite-settings.test.ts runs on SQLite, against a server, where the case of eight
 * saves at once runs on eight pools truly at once; then the cases only a server has; then the service over the store
 * (src/lib/settings/stored.ts) as replicas run it, in another process or with a pool of its own, with the real clocks
 * and the real waits.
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
import { randomBytes, randomUUID } from "node:crypto";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { spyOn } from "bun:test";
import { Client, Pool } from "pg";
import { sealModelKey } from "../../src/lib/settings/model-key";
import { createStoredSettings, type SettingsChange } from "../../src/lib/settings/stored";
import type { EditableSettingName } from "../../src/lib/settings/definitions";
import { closeStorageProvider, getStorageProvider } from "../../src/lib/storage/factory";
import { PostgresStorageProvider } from "../../src/lib/storage/providers/postgres";
import type { ServerStorageProvider, SettingsStore } from "../../src/lib/storage/types";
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

const LIMIT: EditableSettingName = "OBJECT_UPLOAD_MAX_BYTES";

function limitOf(base: number, text: string): SettingsChange {
  const [by, action, changed] = ["ada@example.com", "save", [LIMIT]] as const;
  return { base, by, action, changed, values: { [LIMIT]: text }, secrets: {}, seal: {}, remove: [] };
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The stored settings over the database at `url` as two replicas hold them. */
function serviceCases(url: string): LiveCase[] {
  const replicas = (run: (here: Replica, there: Replica) => Promise<void>) => (): Promise<void> =>
    withClient(url, (client) => client.query("TRUNCATE settings_versions, settings_secrets")).then(() =>
      withProvider(url, (one) => withProvider(url, (two) => run(replicaOver(one), replicaOver(two)))),
    );
  const sql = (text: string): Promise<unknown> => withClient(url, (client) => client.query(text));
  return [
    {
      name: "a save of another process is in force there at once, and here 5 seconds after the last check",
      run: replicas(async (here) => {
        await here.upToDate();
        const checked = performance.now();
        assert.deepEqual(await savedByAnotherProcess(url, limitOf(0, "5")), {
          outcome: { kind: "saved", version: 1, inForce: true },
          reading: { from: "store", text: "5" },
        });
        await here.upToDate();
        const took = performance.now() - checked;
        assert.ok(took < 5000, `the other process took ${Math.round(took)} ms, so this case shows nothing`);
        assert.deepEqual(here.read(LIMIT), { from: "default" });
        await pause(5050 - took);
        await here.upToDate();
        assert.deepEqual(here.read(LIMIT), { from: "store", text: "5" });
      }),
    },
    {
      name: "of two replicas that save on one base at once, one saves and the other is told the version",
      run: replicas(async (here, there) => {
        const outcomes = await Promise.all([here.write(limitOf(0, "5")), there.write(limitOf(0, "7"))]);
        assert.deepEqual(outcomes.map(({ kind }) => kind).sort(), ["conflict", "saved"]);
        for (const outcome of outcomes) assert.equal("version" in outcome && outcome.version, 1);
        await Promise.all([here.readNow(), there.readNow()]);
        assert.deepEqual(here.read(LIMIT), there.read(LIMIT));
      }),
    },
    {
      name: "a document changed with UPDATE is refused by the replica that runs, and by one that starts",
      run: replicas(async (here, there) => {
        await here.write(limitOf(0, "5"));
        await sql(`UPDATE settings_versions SET document = replace(document, '"5"', '"6"')`);
        await Promise.all([here.readNow(), there.readNow()]);
        assert.equal(here.snapshot().refused?.reason, "changed");
        assert.deepEqual(here.read(LIMIT), { from: "store", text: "5" });
        assert.equal(there.snapshot().held, null);
        assert.deepEqual(there.read(LIMIT), { from: "unknown", reason: "refused" });
        await sql(`UPDATE settings_versions SET document = replace(document, '"6"', '"5"')`);
        await Promise.all([here.readNow(), there.readNow()]);
        assert.deepEqual([here.snapshot().refused, there.snapshot().refused], [null, null]);
      }),
    },
    {
      name: "a key saved by one replica opens in the other, and its row replaced with UPDATE is gone in both",
      run: replicas(async (here, there) => {
        const key = randomUUID();
        const values = { LLM_PROVIDER: "openai", LLM_MODEL: "gpt-4o" };
        const [{ sealed, digest }, older] = [sealModelKey(key, values), sealModelKey(randomUUID(), values)];
        const secrets = { LLM_API_KEY: digest };
        await here.write({ ...limitOf(0, "5"), values, secrets, seal: { LLM_API_KEY: sealed } });
        await there.readNow();
        for (const replica of [here, there]) {
          assert.deepEqual(replica.read("LLM_API_KEY"), { from: "store", text: key });
          assert.deepEqual(replica.read("LLM_MODEL"), { from: "store", text: "gpt-4o" });
        }
        await sql(`UPDATE settings_secrets SET sealed = '${older.sealed}' WHERE name = 'LLM_API_KEY'`);
        await Promise.all([here.readNow(), there.readNow()]);
        for (const replica of [here, there]) {
          assert.deepEqual(replica.read("LLM_API_KEY"), { from: "unknown", reason: "key-gone" });
          assert.equal(replica.snapshot().refused, null);
        }
      }),
    },
    {
      name: "the newest version deleted with DELETE is noticed by the replica that runs, and both take the next save",
      run: replicas(async (here, there) => {
        await here.write(limitOf(0, "5"));
        await here.write(limitOf(1, "7"));
        await sql("DELETE FROM settings_versions WHERE version = 2");
        await Promise.all([here.readNow(), there.readNow()]);
        assert.equal(here.snapshot().refused?.reason, "deleted");
        assert.deepEqual(here.read(LIMIT), { from: "store", text: "7" });
        assert.deepEqual(there.read(LIMIT), { from: "store", text: "5" });
        assert.deepEqual(await there.write(limitOf(1, "9")), { kind: "saved", version: 2, inForce: true });
        await here.readNow();
        assert.deepEqual([here.snapshot().refused, here.read(LIMIT)], [null, { from: "store", text: "9" }]);
      }),
    },
    {
      name: "another replica reads each earlier version by itself, and answers null after 2 seconds of a locked table",
      run: replicas(async (here, there) => {
        await here.write(limitOf(0, "5"));
        await here.write(limitOf(1, "7"));
        await here.write({ ...limitOf(2, "5"), action: "revert", wentBackTo: 1 });
        await sql(`UPDATE settings_versions SET document = replace(document, '"7"', '"8"') WHERE version = 2`);
        const versions = await there.versions(20);
        assert.deepEqual(
          versions?.map((each) => [each.version, each.kind, each.kind === "genuine" ? each.document.wentBackTo : null]),
          [
            [3, "genuine", 1],
            [2, "changed", null],
            [1, "genuine", undefined],
          ],
        );
        assert.deepEqual([await there.version(3), await there.version(4)], [versions?.[0], "absent"]);
        await withClient(url, async (holder) => {
          await holder.query("BEGIN");
          await holder.query("LOCK TABLE settings_versions IN ACCESS EXCLUSIVE MODE");
          const started = performance.now();
          assert.deepEqual(await Promise.all([there.versions(20), there.version(1)]), [null, null]);
          const took = performance.now() - started;
          assert.ok(took > 1800 && took < 2500, `the reads ended after ${Math.round(took)} ms`);
          await holder.query("ROLLBACK");
        });
        assert.deepEqual(await there.versions(20), versions);
      }),
    },
    {
      name: "the newest 20 of 10,000 versions, and one of them, are found by the primary key",
      run: replicas(async (here) => {
        await sql(
          "INSERT INTO settings_versions SELECT n, repeat('x', 1600), repeat('s', 43) FROM generate_series(1, 10000) n",
        );
        await sql("ANALYZE settings_versions");
        const query = spyOn(Pool.prototype, "query");
        const took: number[] = [];
        let texts: string[];
        try {
          for (let time = 0; time < 20; time += 1) {
            const started = performance.now();
            // oxlint-disable-next-line no-await-in-loop -- one list at a time is what is measured.
            assert.equal((await here.versions(20))?.[19].version, 9981);
            took.push(performance.now() - started);
          }
          await here.version(5000);
          texts = (query.mock.calls as unknown as [{ text: string }][]).map(([{ text }]) => text);
        } finally {
          query.mockRestore();
        }
        const median = took.toSorted((a, b) => a - b)[10];
        console.log(`     the list of 20 took ${median.toFixed(2)} ms, the median of ${took.length}`);
        for (const text of [texts[0], texts[20]]) {
          const [limit, select] = text.split("; ");
          assert.match(limit, /^SET LOCAL statement_timeout/);
          // oxlint-disable-next-line no-await-in-loop -- one plan after the other.
          const { rows } = (await sql(`EXPLAIN ${select}`)) as { rows: { "QUERY PLAN": string }[] };
          const plan = rows.map((row) => row["QUERY PLAN"]).join("\n");
          assert.match(plan, /Index Scan/);
          assert.doesNotMatch(plan, /Seq Scan/);
        }
      }),
    },
    {
      name: "saves that wait for a held lock end after 2 seconds with nothing written, and the next one is saved",
      run: replicas(async (here) => {
        await withClient(url, async (holder) => {
          await holder.query("BEGIN");
          await holder.query("LOCK TABLE settings_versions IN EXCLUSIVE MODE");
          const started = performance.now();
          // As many as the pool has connections: each has to be free again afterwards.
          const outcomes = await Promise.all(["1", "2", "3", "4", "5"].map((text) => here.write(limitOf(0, text))));
          const took = performance.now() - started;
          assert.deepEqual(new Set(outcomes.map(({ kind }) => kind)), new Set(["unconfirmed"]));
          assert.ok(took > 1800 && took < 4000, `the saves ended after ${Math.round(took)} ms`);
          // This lock lets reads pass, so one that is not answered found no free connection.
          assert.equal(await here.readNow(), true);
          assert.equal(here.snapshot().storeVersion, 0);
          await holder.query("ROLLBACK");
        });
        assert.deepEqual(await here.write(limitOf(0, "7")), { kind: "saved", version: 1, inForce: true });
      }),
    },
    {
      name: "a locked table holds one request for 2 seconds and no other, and the next good check restores the state",
      run: replicas(async (here) => {
        await here.write(limitOf(0, "5"));
        await withClient(url, async (holder) => {
          await holder.query("BEGIN");
          await holder.query("LOCK TABLE settings_versions IN ACCESS EXCLUSIVE MODE");
          await pause(5050);
          const took = async (): Promise<number> => {
            const started = performance.now();
            await here.upToDate();
            return performance.now() - started;
          };
          const first = await took();
          assert.ok(first > 1800 && first < 2500, `the first request waited ${Math.round(first)} ms`);
          const next = await took();
          assert.ok(next < 100, `the next request waited ${Math.round(next)} ms`);
          assert.equal(here.snapshot().failing, true);
          assert.deepEqual(here.read(LIMIT), { from: "store", text: "5" });
          await holder.query("ROLLBACK");
        });
        await pause(5050);
        await here.upToDate();
        for (let tries = 0; here.snapshot().failing && tries < 50; tries += 1) {
          // oxlint-disable-next-line no-await-in-loop -- nobody waits for a store that failed, so its answer is polled for.
          await pause(20);
        }
        assert.equal(here.snapshot().failing, false);
      }),
    },
  ];
}

/**
 * A server that accepts the first connection of a Studio and never answers it, and serves every later one: a proxy in
 * front of the database at `url`. Giving up takes the pool's 30 seconds, so the Studio starts before the first case and
 * `run` is the last one.
 */
async function silentAtFirst(url: string): Promise<LiveCase & { close(): Promise<void> }> {
  const { hostname, port } = new URL(url);
  const sockets: Socket[] = [];
  let accepted = 0;
  const proxy = createServer((client) => {
    accepted += 1;
    sockets.push(client);
    client.on("error", () => {});
    if (accepted === 1) return;
    const server = connect(Number(port || 5432), hostname);
    sockets.push(server);
    server.on("error", () => client.destroy());
    client.pipe(server).pipe(client);
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  const proxied = new URL(url);
  proxied.hostname = "127.0.0.1";
  proxied.port = String((proxy.address() as AddressInfo).port);
  process.env.STORAGE_PROVIDER = "postgres";
  process.env.STORAGE_POSTGRES_URL = proxied.toString();
  const service = createStoredSettings({ open: async () => (await getStorageProvider()) as SettingsStore });
  const began = performance.now();
  const firstCheck = service.upToDate();
  return {
    name: "a connection that is accepted and never answered is given up, and the same service then reads the store",
    async run() {
      await firstCheck;
      assert.equal(accepted, 1);
      assert.deepEqual([service.snapshot().failing, service.snapshot().held], [true, null]);
      await withClient(url, (client) => client.query("TRUNCATE settings_versions, settings_secrets"));
      await withProvider(url, async (provider) => {
        await replicaOver(provider).write(limitOf(0, "5"));
      });
      let answered = false;
      while (!answered && performance.now() - began < 45_000) {
        // oxlint-disable-next-line no-await-in-loop -- each try ends after 2 seconds while the first check is stuck.
        answered = await service.readNow();
      }
      assert.ok(answered, "the store was not read within 45 seconds");
      assert.deepEqual(service.read(LIMIT), { from: "store", text: "5" });
    },
    async close() {
      // Where the case failed, the first connection still waits, and a pool ends only once its connections have.
      sockets[0]?.destroy();
      await service.readNow();
      await closeStorageProvider();
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => proxy.close(resolve));
    },
  };
}

type Replica = ReturnType<typeof createStoredSettings>;

function replicaOver(provider: PostgresStorageProvider): Replica {
  return createStoredSettings({ open: async () => provider });
}

/** The argument that makes this script the other process: it saves the change in `CHANGE`, prints what came out and ends. */
const SAVE = "save";

async function savedByAnotherProcess(url: string, change: SettingsChange): Promise<unknown> {
  const child = Bun.spawn([process.execPath, import.meta.path, SAVE], {
    env: { ...process.env, LIBREDB_LIVE_POSTGRES_URL: url, CHANGE: JSON.stringify(change), LOG_LEVEL: "error" },
    stdout: "pipe",
    stderr: "inherit",
  });
  const said = await new Response(child.stdout).text();
  assert.equal(await child.exited, 0);
  return JSON.parse(said);
}

async function saveAndPrint(): Promise<void> {
  await withProvider(superuserUrl(), async (provider) => {
    const service = replicaOver(provider);
    const outcome = await service.write(JSON.parse(process.env.CHANGE as string) as SettingsChange);
    console.log(JSON.stringify({ outcome, reading: service.read(LIMIT) }));
  });
}

async function main(): Promise<void> {
  // The store's schema is the database's default one here: STORAGE_POSTGRES_SCHEMA is cleared, and a checkout's .env,
  // which bun loads in script runs, may set it. The two that decide where the model's key goes are cleared as well.
  for (const name of ["STORAGE_POSTGRES_SCHEMA", "LLM_PROVIDER", "LLM_API_URL"]) delete process.env[name];
  process.env.STORAGE_ENCRYPTION_KEY = randomBytes(24).toString("hex");
  const admin = superuserUrl();
  const database = `settings_store_${randomBytes(4).toString("hex")}`;
  const role = { name: database, password: randomBytes(16).toString("hex") };
  const url = urlFor(admin, database);
  await withClient(admin, async (client) => {
    await client.query(`CREATE DATABASE ${database}`);
    await client.query(`CREATE ROLE ${role.name} LOGIN PASSWORD '${role.password}'`);
  });
  let silent: Awaited<ReturnType<typeof silentAtFirst>> | null = null;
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
        sealedFrame: '{ "A" : "" }',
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
    silent = await silentAtFirst(url);
    const cases: LiveCase[] = [
      ...SETTINGS_STORE_CONTRACT.map(({ name, run }) => ({ name, run: () => run(open) })),
      ...serverCases(url, urlFor(admin, database, role)),
      ...serviceCases(url),
      silent,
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
    await silent?.close();
    await withClient(admin, async (client) => {
      await client.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
      await client.query(`DROP ROLE IF EXISTS ${role.name}`);
    });
  }
}

if (process.argv[2] === SAVE) await saveAndPrint();
else await main();
