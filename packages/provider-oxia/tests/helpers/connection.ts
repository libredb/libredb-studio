/**
 * An Oxia open's connection input, as `buildOxiaConnectionOptions` reads it from the call's context: localhost:6648,
 * namespace default, no token, no TLS, no tunnel, no read-only mode, and a socket egress service that admits every
 * host through the runtime's resolver.
 *
 * `overrides` is written as a connection is: the connection's fields by name (`host`, `port`, `password`, `database`,
 * `dataServers`, `allowInsecureAuth`), `ssl` for the SSL / TLS panel (`ctx.tls`), `tunnelFarEnd` for the far end of a
 * tunnel Studio opened, `readOnly` for the connection's own read-only mode (`ctx.policy.refuseWrites`), `seedId`, and
 * `socketEgress`; a member set to undefined is left out. `context.executionReadOnly` is the execution profile's
 * read-only boundary (`ctx.policy.readOnly`).
 */
import type { SocketEgress, TlsSettings, TunnelFarEnd } from "@libredb/provider-sdk/calls";
import type { OxiaConnectionInput } from "../../src/connection-options";
import { passThroughEgress } from "./egress";

export type OxiaOverrides = Readonly<Record<string, unknown>>;

const CONTEXT_MEMBERS = new Set(["ssl", "tunnelFarEnd", "readOnly", "seedId", "socketEgress"]);

/** The input of an open with `overrides`; nothing is validated here, so a test can hand the builder any value. */
export function oxiaInput(
  overrides: OxiaOverrides = {},
  context: { readonly executionReadOnly?: boolean } = {},
): OxiaConnectionInput {
  const connection: Record<string, unknown> = { host: "localhost", port: 6648 };
  for (const [field, value] of Object.entries(overrides)) {
    if (CONTEXT_MEMBERS.has(field)) continue;
    if (value === undefined) delete connection[field];
    else connection[field] = value;
  }
  const member = <T>(name: string): T | undefined => overrides[name] as T | undefined;
  const tls = member<TlsSettings>("ssl");
  const tunnelFarEnd = member<TunnelFarEnd>("tunnelFarEnd");
  const seedId = member<string>("seedId");
  return {
    connection: connection as OxiaConnectionInput["connection"],
    ...(tls === undefined ? {} : { tls }),
    ...(tunnelFarEnd === undefined ? {} : { tunnelFarEnd }),
    ...(seedId === undefined ? {} : { seedId }),
    refuseWrites: member<boolean>("readOnly") === true,
    executionReadOnly: context.executionReadOnly === true,
    socketEgress: "socketEgress" in overrides ? member<SocketEgress>("socketEgress") : passThroughEgress(),
  };
}
