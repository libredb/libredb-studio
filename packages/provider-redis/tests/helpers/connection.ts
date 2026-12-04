/**
 * A Redis open's connection input, as `buildRedisConnectionOptions` reads it from the call's context: localhost:6379,
 * no user, no password, no database, no TLS, no tunnel, not the agent read-only profile, and ten seconds left on a
 * clock fixed at zero.
 *
 * `overrides` is written as a connection is: the connection's fields by name (`host`, `port`, `user`, `password`,
 * `database`), `ssl` for the SSL / TLS panel (`ctx.tls`), `tunnelFarEnd` for the far end of a tunnel Studio opened,
 * `readOnlyProfile` for the agent read-only profile that sends statements, and `deadline` for the call's deadline on
 * that clock; a member set to undefined is left out. Nothing is validated here, so a test can hand the builder any
 * value.
 */
import type { TlsSettings, TunnelFarEnd } from "@libredb/provider-sdk/calls";
import type { RedisConnectionInput } from "../../src/connection-options";

export type RedisOverrides = Readonly<Record<string, unknown>>;

const CONTEXT_MEMBERS = new Set(["ssl", "tunnelFarEnd", "readOnlyProfile", "deadline"]);

/** The deadline every input carries unless it names one: ten seconds after the fixed clock's zero. */
export const TEN_SECONDS = 10_000;

/** The input of an open with `overrides`, on a clock that always reads 0. */
export function redisInput(overrides: RedisOverrides = {}): RedisConnectionInput {
  const connection: Record<string, unknown> = { host: "localhost", port: 6379 };
  for (const [field, value] of Object.entries(overrides)) {
    if (CONTEXT_MEMBERS.has(field)) continue;
    if (value === undefined) delete connection[field];
    else connection[field] = value;
  }
  const tls = overrides.ssl as TlsSettings | undefined;
  const tunnelFarEnd = overrides.tunnelFarEnd as TunnelFarEnd | undefined;
  return {
    connection: connection as RedisConnectionInput["connection"],
    ...(tls === undefined ? {} : { tls }),
    ...(tunnelFarEnd === undefined ? {} : { tunnelFarEnd }),
    readOnlyProfile: overrides.readOnlyProfile === true,
    deadline: (overrides.deadline as number | undefined) ?? TEN_SECONDS,
    now: () => 0,
  };
}
