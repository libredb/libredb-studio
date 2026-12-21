/**
 * The warning a removal plan carries (docs/PROVIDER_HOST.md, "Installing from the admin screen"): which connections
 * stop opening once the package's engines are gone. Pure.
 *
 * - `stored`: the stored connections whose type is one of the engines (`listConnectionEngines`, which reads each row
 *   without opening a sealed field), grouped by owner in owner order, each by its id and name only.
 * - `unreadable`: every owner whose stored connection list could not be read, since it may hold such a connection.
 * - `seeded`: the operator's seeded connections of those engines, by id and name.
 *
 * No other field of a connection is answered; the admin already administers the accounts named.
 */
import type { StoredConnectionEngines, UnreadableConnections } from "@/lib/storage/types";

/** A seeded connection's id, name and type. */
export interface SeededConnection {
  readonly id: string;
  readonly name: string;
  readonly type: string;
}

export interface RemovalWarning {
  readonly engines: readonly string[];
  readonly stored: readonly {
    readonly owner: string;
    readonly connections: readonly { readonly id: string | null; readonly name: string | null }[];
  }[];
  readonly unreadable: readonly UnreadableConnections[];
  readonly seeded: readonly { readonly id: string; readonly name: string }[];
}

/** The warning of removing `engines`; see the module's docblock. */
export function removalWarning(
  engines: readonly string[],
  stored: StoredConnectionEngines,
  seeded: readonly SeededConnection[],
): RemovalWarning {
  const owners = new Map<string, { id: string | null; name: string | null }[]>();
  for (const { owner, id, name, type } of stored.connections) {
    if (type === null || !engines.includes(type)) continue;
    owners.set(owner, [...(owners.get(owner) ?? []), { id, name }]);
  }
  return {
    engines,
    stored: [...owners.keys()].sort().map((owner) => ({ owner, connections: owners.get(owner) ?? [] })),
    unreadable: stored.unreadable,
    seeded: seeded.filter(({ type }) => engines.includes(type)).map(({ id, name }) => ({ id, name })),
  };
}
