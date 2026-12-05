/**
 * The open's context as the package's session tests build it: an editor's policy and a connection a test shapes. No
 * egress service is handed: node-oracledb resolves and dials the host itself, so the session reads none.
 */
import { envReader, type OpenContext, type OpenPolicy } from "@libredb/provider-sdk/calls";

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
    env: envReader([], () => undefined),
    engine: "oracle",
    connectionId: "oracle-unit",
    connection,
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy: EDITOR,
    ...overrides,
  };
}
