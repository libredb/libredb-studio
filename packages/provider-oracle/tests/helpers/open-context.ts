/**
 * The open's context as the package's session tests build it: an editor's policy, the environment the manifest declares
 * with none of it set, and a connection a test shapes. No
 * egress service is handed: node-oracledb resolves and dials the host itself, so the session reads none.
 */
import { envReader, type OpenContext, type OpenPolicy } from "@libredb/provider-sdk/calls";
import type { EnvDeclaration } from "@libredb/provider-sdk/manifest";
import manifest from "../../libredb-provider.json" with { type: "json" };

const EDITOR: OpenPolicy = {
  readOnly: false,
  sendsStatements: true,
  allowExternalFileAccess: false,
  refuseWrites: false,
  managed: false,
  literalSeedFile: false,
};

/** The open's context over `connection`, with `overrides` beside it. */
export function openContext(
  connection: OpenContext["connection"],
  overrides: Partial<Omit<OpenContext, "connection">> = {},
): OpenContext {
  return {
    deadline: Date.now() + 60_000,
    signal: AbortSignal.timeout(60_000),
    // The environment the manifest declares, none of it set: Thin mode.
    env: envReader(manifest.runtime.env as readonly EnvDeclaration[], () => undefined),
    engine: "oracle",
    connectionId: "oracle-unit",
    connection,
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy: EDITOR,
    ...overrides,
  };
}
