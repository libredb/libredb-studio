/**
 * The container discovery function of Redis and its compatible servers, for the function table's slot
 * `/discovery/connection`: Studio calls it on its server for a container its manifest's discovery recognised as KeyDB,
 * Redis, Valkey or Dragonfly, handing it the keys `REDIS_PASSWORD`, `VALKEY_EXTRA_FLAGS`, `KEYDB_PASSWORD` and
 * `DFLY_requirepass` that hold a value, and the variable a `--requirepass $NAME` command line names where it is one of
 * them, and connects the fields it answers on the discovered host and port 6379, the manifest's default, on database 0.
 *
 * It ports Studio's legacy detection and mapping of these services (`detectEngine`, `redisPasswordOf` and
 * `valkeyPasswordOf` in src/lib/seed/discovery-fingerprint.ts at 460ba88b4). Each server takes its password from
 * another place, and a server started with none takes no password:
 * - Redis: the variable its command line names; the official image ignores `REDIS_PASSWORD` itself, so an image
 *   CapRover built holding that key is Redis only where a command line names the variable, and is answered not matched
 *   otherwise.
 * - Valkey: the token after `--requirepass` in `VALKEY_EXTRA_FLAGS` (`valkeyPasswordOf`).
 * - KeyDB: `KEYDB_PASSWORD`. Dragonfly: `DFLY_requirepass`, the one spelling its image reads.
 */
import type { DiscoveredConnection, DiscoveredContainer } from "@libredb/provider-sdk/calls";

/**
 * The password in Valkey's VALKEY_EXTRA_FLAGS: the token after --requirepass, up to the next blank, as written. The
 * official image expands the variable unquoted (`exec "$@" $VALKEY_EXTRA_FLAGS`), so the shell splits it on blanks and
 * removes no quotes: a quote is part of the password valkey-server enforces (measured on valkey/valkey:8.0.1-alpine),
 * and a value with a blank in it cannot be set at all.
 */
export function valkeyPasswordOf(flags: string): string | undefined {
  const match = /(?:^|\s)--requirepass\s+(\S+)/.exec(flags);
  return match === null ? undefined : match[1];
}

/** The password the container's server was started with, by its variant, or none. */
function passwordOf({ variant, env, commandPasswordVariable }: DiscoveredContainer): string | undefined {
  switch (variant) {
    case "Valkey": {
      const flags = env.VALKEY_EXTRA_FLAGS;
      return flags === undefined ? undefined : valkeyPasswordOf(flags);
    }
    case "KeyDB":
      return env.KEYDB_PASSWORD;
    case "Dragonfly":
      return env.DFLY_requirepass;
    default:
      // Redis: the variable the command line names, never a value parsed out of the command itself.
      return commandPasswordVariable === null ? undefined : env[commandPasswordVariable];
  }
}

/** The connection of a discovered Redis-family container, or that a built image is none of them. */
export function discoveredConnection(container: DiscoveredContainer): DiscoveredConnection {
  if (container.variant === "Redis" && container.matchedBy === "env" && container.commandPasswordVariable === null) {
    return { kind: "not-matched" };
  }
  const password = passwordOf(container);
  return { kind: "connection", fields: password === undefined ? { database: "0" } : { password, database: "0" } };
}
