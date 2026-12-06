/**
 * How the overview names the server it reached: Redis or one of the Redis-wire relatives Studio serves under the same
 * provider. Ported from Studio's legacy provider (src/lib/db/providers/keyvalue/redis.ts at ee6a8a52f,
 * `VENDOR_VERSION_FIELDS` and `labelServerVersion`).
 */

/**
 * The `INFO` fields a Redis-wire relative names itself in, beside the `redis_version` it reports as its compatibility
 * level. Three of the four relatives (Valkey, DragonflyDB, Garnet) name themselves in a field of their own; KeyDB does
 * not, so its `redis_version` (`6.3.4`) already is its real version and needs no relabeling. All four measured live
 * 2026-09-04: `valkey_version:9.1.1`, `dragonfly_version:df-v1.40.1`, `garnet_version:2.1.5` (Valkey and Garnet also
 * publish a matching `server_name`, which this does not need to key on).
 */
const VENDOR_VERSION_FIELDS: ReadonlyArray<{ readonly field: string; readonly vendor: string }> = Object.freeze([
  { field: "valkey_version", vendor: "Valkey" },
  { field: "dragonfly_version", vendor: "Dragonfly" },
  { field: "garnet_version", vendor: "Garnet" },
]);

/**
 * How the overview names the server: `<vendor> <version> (Redis <compat level>)` when the `INFO` reply names itself,
 * the bare compatibility level when it does not (KeyDB), and "unknown" when it states neither. The self-naming field
 * wins over the compatibility level, the rule a relative's own version follows wherever Studio shows it.
 */
export function labelServerVersion(parsed: Readonly<Record<string, string>>): string {
  for (const { field, vendor } of VENDOR_VERSION_FIELDS) {
    const version = parsed[field];
    if (version) return `${vendor} ${version} (Redis ${parsed.redis_version || "unknown"})`;
  }
  return parsed.redis_version || "unknown";
}
