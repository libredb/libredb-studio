import type { ProviderSetStore, StoredReplica } from "@/lib/storage/types";

/** The rows of `store` once this process's report, which the start does not wait for, has written one. */
export async function reportedReplicas(store: Pick<ProviderSetStore, "listReplicas">): Promise<StoredReplica[]> {
  for (let tries = 0; tries < 1000; tries += 1) {
    // oxlint-disable-next-line no-await-in-loop -- asked again until the report behind the start is written.
    const rows = await store.listReplicas();
    if (rows.length > 0) return rows;
    // oxlint-disable-next-line no-await-in-loop -- as above.
    await new Promise((go) => setTimeout(go, 2));
  }
  throw new Error("The replica's report was not written");
}
