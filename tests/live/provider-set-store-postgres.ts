/**
 * Opt-in live run of the provider set storage contract against a real PostgreSQL.
 *
 * WHY THIS EXISTS, AND WHY IT CANNOT BE A UNIT TEST. Two admins applying a plan or saving a choice at once rest on
 * PostgreSQL semantics a mocked `pg` cannot show: the plan row lock taken by `SELECT ... FOR UPDATE`, the EXCLUSIVE lock
 * on `provider_set_versions` that makes a second apply or save wait and then read the version the first wrote, and the
 * primary key behind it. tests/unit/lib/storage/providers/postgres.test.ts pins only the driver mechanics; this script runs
 * every case of `PROVIDER_SET_STORE_CONTRACT`, the same list
 * tests/unit/lib/storage/providers/sqlite-provider-set.test.ts runs on SQLite, against a server, where the case of eight
 * applies at once runs on eight pools truly at once.
 *
 * As the superuser in the URL, the script creates a throwaway database, runs each case on it with the three provider
 * set tables and every `connections` row emptied first, prints one line per case, exits non-zero on the first failure,
 * and drops the database again either way. It is NOT in `bun run test`: the runner excludes `tests/live/` by name
 * (`EXCLUDED` in `tests/runner/discover.ts`). CI runs it in the "Functional Smoke (PostgreSQL)" job of
 * .github/workflows/ci.yml, against a throwaway postgres:17.
 *
 *   LIBREDB_LIVE_POSTGRES_URL='postgresql://postgres:pk@127.0.0.1:55432/postgres?sslmode=disable' \
 *     bun tests/live/provider-set-store-postgres.ts
 *
 * Point it at a DISPOSABLE server, as a superuser: it creates and drops a database.
 */
import { randomBytes } from "node:crypto";
import { Client } from "pg";
import { PostgresStorageProvider } from "../../src/lib/storage/providers/postgres";
import type { ServerStorageProvider } from "../../src/lib/storage/types";
import { PROVIDER_SET_STORE_CONTRACT, type ProviderSetContractStore } from "../helpers/provider-set-store-contract";

function superuserUrl(): string {
  const raw = process.env.LIBREDB_LIVE_POSTGRES_URL;
  if (!raw) {
    throw new Error(
      "Set LIBREDB_LIVE_POSTGRES_URL to a disposable PostgreSQL superuser URL, such as " +
        "postgresql://postgres:pk@127.0.0.1:55432/postgres?sslmode=disable. " +
        "The script creates and drops a database on that server.",
    );
  }
  return raw;
}

/** The same server and options as `base`, on `database`. */
function urlFor(base: string, database: string): string {
  const url = new URL(base);
  url.pathname = `/${database}`;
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

async function main(): Promise<void> {
  // The store's schema is the database's default one here: STORAGE_POSTGRES_SCHEMA is cleared, and a checkout's .env,
  // which bun loads in script runs, may set it.
  delete process.env.STORAGE_POSTGRES_SCHEMA;
  const admin = superuserUrl();
  const database = `provider_set_${randomBytes(4).toString("hex")}`;
  const url = urlFor(admin, database);
  await withClient(admin, (client) => client.query(`CREATE DATABASE ${database}`));
  try {
    const open = async (): Promise<ProviderSetContractStore> => {
      const opened: ServerStorageProvider[] = [];
      const connect = async (): Promise<ServerStorageProvider> => {
        const provider = new PostgresStorageProvider(url);
        opened.push(provider);
        await provider.initialize();
        return provider;
      };
      const provider = await connect();
      await withClient(url, async (client) => {
        await client.query("TRUNCATE provider_set_versions, provider_set_plans, provider_replicas");
        await client.query("DELETE FROM user_storage");
      });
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

    for (const [index, contractCase] of PROVIDER_SET_STORE_CONTRACT.entries()) {
      const label = `${index + 1}/${PROVIDER_SET_STORE_CONTRACT.length} ${contractCase.name}`;
      try {
        // oxlint-disable-next-line no-await-in-loop -- sequential on purpose: one case per line, stop at the first failure.
        await contractCase.run(open);
      } catch (error) {
        console.error(`FAIL ${label}`);
        console.error(error);
        process.exitCode = 1;
        break;
      }
      console.log(`ok   ${label}`);
    }
  } finally {
    await withClient(admin, (client) => client.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`));
  }
  if (process.exitCode !== 1) {
    console.log(`All ${PROVIDER_SET_STORE_CONTRACT.length} provider set store contract cases passed on PostgreSQL.`);
  }
}

await main();
