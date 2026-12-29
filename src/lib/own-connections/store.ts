import { ownConnectionsAvailability } from "@/lib/own-connections/availability";
import type { OwnConnectionsUnmet } from "@/lib/own-connections/vocabulary";
import { getStorageProvider } from "@/lib/storage/factory";
import type { SealedStorageProvider } from "@/lib/storage/types";

/**
 * The store a user's own connections are read from for Agent, Plan and MCP (#3632), or every condition that keeps them
 * off. Availability is read first, so the store is never opened while any condition is unmet; a store that is absent is
 * storage kept only in the browser, the condition availability names for it.
 */
export async function ownConnectionsStore(): Promise<
  { readonly store: SealedStorageProvider } | { readonly unmet: readonly OwnConnectionsUnmet[] }
> {
  const { available, unmet } = ownConnectionsAvailability();
  if (!available) return { unmet };
  const store = await getStorageProvider();
  return store === null ? { unmet: ["STORAGE_LOCAL"] } : { store };
}
