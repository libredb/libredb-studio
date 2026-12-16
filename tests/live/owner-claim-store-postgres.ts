/**
 * Opt-in live run of the owner claim storage contract against a real PostgreSQL.
 *
 * WHY THIS EXISTS, AND WHY IT CANNOT BE A UNIT TEST. Two moves of one earlier key at once rest on PostgreSQL semantics a
 * mocked `pg` cannot show: the EXCLUSIVE lock on `storage_owner_claims` that makes the second move wait and then read
 * the claim the first one settled, the row locks on the key's `user_storage` rows, and the partial unique indexes behind
 * them. tests/unit/lib/storage/providers/postgres.test.ts pins only the driver mechanics; this script runs every case of
 * `OWNER_CLAIM_STORE_CONTRACT`, the same list tests/unit/lib/storage/providers/sqlite-owner-claims.test.ts runs on
 * SQLite, against a server, where the cases of eight moves at once run on eight pools truly at once.
 *
 * As the superuser in the URL, the script creates a throwaway database, runs each case on it with every `user_storage`
 * and `storage_owner_claims` row removed first, prints one line per case, exits non-zero on the first failure, and
 * drops the database again either way. It is NOT in `bun run test`: the runner excludes `tests/live/` by name
 * (`EXCLUDED` in `tests/runner/discover.ts`). CI runs it in the "Functional Smoke (PostgreSQL)" job of
 * .github/workflows/ci.yml, against a throwaway postgres:17.
 *
 *   LIBREDB_LIVE_POSTGRES_URL='postgresql://postgres:pk@127.0.0.1:55432/postgres?sslmode=disable' \
 *     bun tests/live/owner-claim-store-postgres.ts
 *
 * Point it at a DISPOSABLE server, as a superuser: it creates and drops a database.
 */
import { randomBytes } from "node:crypto";
import { Client } from "pg";
import { withCredentialEncryption } from "../../src/lib/storage/encrypting-provider";
import { resetStorageEncryptionKey } from "../../src/lib/storage/encryption";
import { PostgresStorageProvider } from "../../src/lib/storage/providers/postgres";
import {
  CREDENTIAL_ENVELOPE_KEY,
  RETIRED_ENVELOPE_MARKER,
  type SealedStorageProvider,
} from "../../src/lib/storage/types";
import { OWNER_CLAIM_STORE_CONTRACT, type OwnerClaimContractStore } from "../helpers/owner-claim-store-contract";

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
  // The envelope settings are cleared for the same reason.
  delete process.env.STORAGE_POSTGRES_SCHEMA;
  delete process.env.STORAGE_ENCRYPTION_REQUIRE_V2;
  delete process.env.STORAGE_ENCRYPTION_RESEAL;
  process.env.STORAGE_ENCRYPTION_KEY = randomBytes(32).toString("base64url");
  resetStorageEncryptionKey();
  const admin = superuserUrl();
  const database = `owner_claims_${randomBytes(4).toString("hex")}`;
  const url = urlFor(admin, database);
  await withClient(admin, (client) => client.query(`CREATE DATABASE ${database}`));
  try {
    const open = async (): Promise<OwnerClaimContractStore> => {
      const opened: SealedStorageProvider[] = [];
      const connect = async (): Promise<SealedStorageProvider> => {
        const provider = withCredentialEncryption(new PostgresStorageProvider(url));
        opened.push(provider);
        await provider.initialize();
        return provider;
      };
      // The first provider creates the tables; a case may have removed the marker of the one before it, so the store's
      // envelope state is recorded again before the provider the case uses reads it.
      await (await connect()).close();
      await withClient(url, async (client) => {
        await client.query("TRUNCATE storage_owner_claims, user_storage");
        await client.query("INSERT INTO storage_meta (key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING", [
          CREDENTIAL_ENVELOPE_KEY,
          RETIRED_ENVELOPE_MARKER,
        ]);
      });
      opened.length = 0;
      const provider = await connect();
      return {
        provider,
        peer: connect,
        sql: (statement) =>
          withClient(url, async (client) => (await client.query(statement)).rows as Record<string, unknown>[]),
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

    for (const [index, contractCase] of OWNER_CLAIM_STORE_CONTRACT.entries()) {
      const label = `${index + 1}/${OWNER_CLAIM_STORE_CONTRACT.length} ${contractCase.name}`;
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
    console.log(`All ${OWNER_CLAIM_STORE_CONTRACT.length} owner claim store contract cases passed on PostgreSQL.`);
  }
}

await main();
