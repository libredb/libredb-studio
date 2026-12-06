/**
 * The roles of the connection fields an engine declares for itself, composed once onto its record (the
 * `EngineConnectionTables` lists in ./server-catalog): the one function both record builders call, the package
 * composer (./server-catalog-compose) and the legacy records (src/lib/provider-host/legacy-adapter/records.ts), so a
 * package engine and a legacy engine that declare the same field compose the same lists.
 *
 * The class a role reads is always Studio's grant, never the declaration's request: a field Studio stores as secret,
 * an ungranted readable one included, is framed in the provider cache key whatever its declaration states, since it is
 * a credential, and in neither the server fingerprint nor the agent identity, since the fingerprint leaves the server
 * inside an edit plan and the identity is stored on every agent run.
 */
import type { EngineDeclaration } from "@libredb/provider-sdk/manifest";
import type { GrantedFieldClass } from "@/lib/db/claim-grants";

/** One field an engine declares for itself, as its declaration or manifest states it. */
type DeclaredField = EngineDeclaration["connection"]["declaredFields"][number];

/** The names each role of an engine's declared fields reads, each in declaration order and frozen. */
export interface DeclaredFieldRoles {
  /** Each field Studio stores as secret, and each whose declaration states `cacheKey: true`. */
  readonly cacheKeyFields: readonly string[];
  /** Each field whose declaration states `fingerprint: true` and that Studio does not store as secret. */
  readonly fingerprintFields: readonly string[];
  /** Each field whose declaration states `agentIdentity: true` and that Studio does not store as secret. */
  readonly agentIdentityFields: readonly string[];
  /** Each field whose declaration states `resolvable: true`, whatever its class, as Studio resolves its `password`. */
  readonly resolvableFields: readonly string[];
  /**
   * Each field whose declaration states no dialog (`dialog: null`), whatever its class and its other roles: a field only
   * the operator's seed file or an embedder's own code sets, which no connection dialog draws.
   */
  readonly operatorOnlyFields: readonly string[];
}

/**
 * The role lists of `declared`, the fields an engine declares for itself, under `granted`, Studio's grant of their
 * classes (`grants.connectionFieldClasses`, which lists every declared field, as secret where nothing grants it more).
 */
export function composeDeclaredFieldRoles(
  declared: readonly DeclaredField[],
  granted: readonly GrantedFieldClass[],
): DeclaredFieldRoles {
  const secret = new Set(granted.filter((entry) => entry.class === "secret").map(({ field }) => field));
  const names = (keep: (entry: DeclaredField) => boolean) =>
    Object.freeze(declared.filter((field) => keep(field)).map(({ name }) => name));
  return Object.freeze({
    cacheKeyFields: names(({ name, cacheKey }) => cacheKey || secret.has(name)),
    fingerprintFields: names(({ name, fingerprint }) => fingerprint && !secret.has(name)),
    agentIdentityFields: names(({ name, agentIdentity }) => agentIdentity && !secret.has(name)),
    resolvableFields: names(({ resolvable }) => resolvable),
    operatorOnlyFields: names(({ dialog }) => dialog === null),
  });
}
