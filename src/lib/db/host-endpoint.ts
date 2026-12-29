/**
 * The one place core reads a package engine's host that its declaration states is an endpoint URL: the record's
 * `connection.hostEndpoint` (the manifest's `connection.hostEndpoint`), read with the SDK's `readHostEndpoint`
 * (@libredb/provider-sdk/net), so the open check's host step (./open-check), the tunnel decision's far end
 * (./tunnel-decision) and the tunnel's local rewrite (`tunnelledConnection` in ./factory) read one host and one port
 * from one text, and the package can read it with the same reader. A record that states none answers null here, and its
 * callers read its host as a bare host name, as before.
 *
 * Every refusal is a `DatabaseConfigError` with the SDK's sentence and no provider, the form `validateHost` of
 * ./http/endpoint raises, and never repeats the value.
 */
import { type HostEndpoint, hostEndpointAt, readHostEndpoint } from "@libredb/provider-sdk/net";
import { DatabaseConfigError } from "./errors";
import type { EngineRecord } from "./server-catalog";

/** A refusal of the SDK's reader as core raises it. */
const configRefusal = (message: string): Error => new DatabaseConfigError(message);

/**
 * The endpoint URL `host` holds, for a record whose host is one; null for a record that states no host endpoint, whose
 * host its caller reads as a bare host name.
 *
 * @throws {DatabaseConfigError} For a record that states one, where `host` is no endpoint URL of a scheme it lists, or
 *   the URL's host or port breaks the host or port rule.
 */
export function hostEndpointOf(engine: EngineRecord, host: unknown): HostEndpoint | null {
  const stated = engine.connection.hostEndpoint;
  return stated === null ? null : readHostEndpoint(host, stated.schemes, configRefusal);
}

/**
 * The host a tunnelled copy of a connection holds at the tunnel's local end: `local.host` for a record that states no
 * host endpoint; for one that does, the endpoint URL `host` holds rewritten to `local.host` and `local.port`, its scheme
 * and path kept, so the package reads its host the same way tunnelled or not.
 *
 * @throws {DatabaseConfigError} As `hostEndpointOf` does, or where the local end breaks the host or port rule.
 */
export function hostAtLocalEnd(
  engine: EngineRecord,
  host: unknown,
  local: { readonly host: string; readonly port: number },
): string {
  const endpoint = hostEndpointOf(engine, host);
  return endpoint === null ? local.host : hostEndpointAt(endpoint, local.host, local.port, configRefusal);
}
