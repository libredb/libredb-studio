/**
 * A LibreDB store in a directory of its own, for the storage contracts (./owner-claim-store-contract.ts,
 * ./passkey-store-contract.ts, ./provider-set-store-contract.ts, ./settings-store-contract.ts) and the tests beside
 * them.
 *
 * What a contract writes past the provider goes through the store's tables (src/lib/storage/document-tables.ts) over the
 * same open file, since a second process cannot open it: the rules an SQL store keeps in its schema are kept there.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Transaction } from "@libredb/libredb";
import {
  ACCOUNTS,
  type DocumentTable,
  OWNER_CLAIMS,
  sorted,
  STORAGE_META,
  STORE_TABLES,
  USER_STORAGE,
} from "@/lib/storage/document-tables";
import { acquireStore } from "@/lib/storage/open-store";
import { LibreDBStorageProvider } from "@/lib/storage/providers/libredb";
import type { ServerStorageProvider } from "@/lib/storage/types";

type AnyRow = Record<string, unknown>;

/** What the owner claim contract asks of a store in SQL, each statement as the same change to the documents. */
const STATEMENTS: Readonly<Record<string, (tx: Transaction) => AnyRow[] | void>> = {
  "SELECT user_id, collection, data, updated_at FROM user_storage ORDER BY user_id, collection": (tx) =>
    sorted(USER_STORAGE.rows(tx), "user_id, collection"),
  "DELETE FROM storage_meta": (tx) => void STORAGE_META.deleteWhere(tx, () => true),
  "DELETE FROM user_storage": (tx) => void USER_STORAGE.deleteWhere(tx, () => true),
  "DELETE FROM user_storage WHERE user_id = 'pastry'": (tx) =>
    void USER_STORAGE.deleteWhere(tx, (row) => row.user_id === "pastry"),
  "UPDATE user_storage SET data = '[]'": (tx) => {
    for (const row of USER_STORAGE.rows(tx)) USER_STORAGE.put(tx, { ...row, data: "[]" });
  },
  "UPDATE storage_owner_claims SET evidence = 'email', state = 'parked'": (tx) => {
    for (const row of OWNER_CLAIMS.rows(tx)) OWNER_CLAIMS.put(tx, { ...row, evidence: "email", state: "parked" });
  },
};

/** Runs `run` in one transaction on the store file, beside whoever has it open in this process. */
export function insideStore<T>(file: string, run: (tx: Transaction) => T): T {
  const store = acquireStore(file);
  try {
    let result: T;
    store.transact((tx) => {
      result = run(tx);
    });
    return result!;
  } finally {
    store.release();
  }
}

/** Opens a new store, whose providers are those `wrap` makes of the LibreDB one. */
export async function openLibreDbStore<P extends ServerStorageProvider>(wrap: (provider: LibreDBStorageProvider) => P) {
  const dir = mkdtempSync(join(tmpdir(), "libredb-storage-"));
  const file = join(dir, "store.libredb");
  const opened: P[] = [];
  async function open(): Promise<P> {
    const provider = wrap(new LibreDBStorageProvider(file));
    await provider.initialize();
    opened.push(provider);
    return provider;
  }
  return {
    file,
    provider: await open(),
    peer: open,
    sealedFrame: '{"A":""}',
    async insertRaw(table: string, row: AnyRow): Promise<void> {
      const named = STORE_TABLES.find((each) => each.name === table) as unknown as DocumentTable<AnyRow>;
      insideStore(file, (tx) => named.insert(tx, row));
    },
    async sql(statement: string): Promise<AnyRow[]> {
      const change = STATEMENTS[statement];
      if (change === undefined) throw new Error(`No change to the documents is written down for: ${statement}`);
      return insideStore(file, change) ?? [];
    },
    async orphanAccount(email: string): Promise<void> {
      insideStore(file, (tx) => ACCOUNTS.delete(tx, email));
    },
    async close(): Promise<void> {
      for (const each of opened) {
        // oxlint-disable-next-line no-await-in-loop -- each provider gives the file up before it is removed.
        await each.close();
      }
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
