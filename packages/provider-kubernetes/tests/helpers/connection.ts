/**
 * A Kubernetes connection as the legacy tests wrote one, and the open's context the package reads it from.
 *
 * `kubernetesConnection` answers the connection's fields with its SSL / TLS settings under `ssl`, as Studio's
 * connection holds them: api.example:6443 with a token and verify-full against a CA; `overrides` replaces fields.
 * `openInput` answers what `readClusterEndpoint` reads from an open's context: the fields (`ctx.connection`), the
 * settings (`ctx.tls`, absent for no `ssl`), the tunnel's far end (`ctx.tunnelFarEnd`), the declared environment
 * (`ctx.env`), the statement timeout and the version of Studio.
 *
 * The token is shaped like a ServiceAccount JWT and generated once per test process, so no commit carries a
 * JWT-shaped literal and a test can prove that a sentence never repeats it.
 */
import { randomUUID } from "node:crypto";
import {
  type ConnectionFieldValues,
  type EnvReader,
  envReader,
  type TlsSettings,
  type TunnelFarEnd,
} from "@libredb/provider-sdk/calls";
import manifest from "../../libredb-provider.json" with { type: "json" };
import type { ClusterEndpointInput } from "../../src/connection-options";

/** A test CA in PEM form; its bytes are never parsed by these tests, only handed on. */
const TEST_CA_PEM = "-----BEGIN CERTIFICATE-----\nMIIBtest\n-----END CERTIFICATE-----\n";

const base64url = (text: string) => Buffer.from(text, "utf8").toString("base64url");

/** A token shaped like a ServiceAccount JWT: a header, claims with a generated marker, and a generated signature. */
export const jwt = [
  base64url('{"alg":"RS256"}'),
  base64url(JSON.stringify({ sub: `marker-${randomUUID()}` })),
  base64url(randomUUID()),
].join(".");

/** A connection's fields, with its SSL / TLS settings under `ssl` as Studio's connection holds them. */
export type TestConnection = Readonly<Record<string, unknown>>;

/** A connection to api.example:6443 with a token and verify-full against a CA; `overrides` replaces fields. */
export function kubernetesConnection(overrides: TestConnection = {}): TestConnection {
  return {
    host: "api.example",
    port: 6443,
    password: jwt,
    ssl: { mode: "verify-full", caCert: TEST_CA_PEM },
    ...overrides,
  };
}

/**
 * The declared environment an open is handed, over the manifest's `runtime.env`, with `values` as the process's
 * environment: a name the manifest does not declare is refused by the SDK's reader, as Studio's host refuses it.
 */
export function declaredEnv(values: Readonly<Record<string, string | undefined>> = {}): EnvReader {
  return envReader(manifest.runtime.env, (name) => values[name]);
}

/** What an open hands besides the connection. */
export interface OpenFacts {
  readonly tunnelFarEnd?: TunnelFarEnd;
  readonly env?: EnvReader;
  readonly statementTimeoutMs?: number;
  readonly studioVersion?: string;
}

/** The open's context `readClusterEndpoint` reads, from a connection as `kubernetesConnection` writes one. */
export function openInput(connection: TestConnection, facts: OpenFacts = {}): ClusterEndpointInput {
  const { ssl, ...fields } = connection;
  return {
    connection: fields as ConnectionFieldValues,
    ...(ssl === undefined || ssl === null ? {} : { tls: ssl as TlsSettings }),
    ...(facts.tunnelFarEnd === undefined ? {} : { tunnelFarEnd: facts.tunnelFarEnd }),
    env: facts.env ?? declaredEnv(),
    ...(facts.statementTimeoutMs === undefined ? {} : { statementTimeoutMs: facts.statementTimeoutMs }),
    ...(facts.studioVersion === undefined ? {} : { studioVersion: facts.studioVersion }),
  };
}
