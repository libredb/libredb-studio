/**
 * The open's context as the package's tests build it: an editor's policy unless a test asks for the agent's, a
 * connection a test shapes, no trust material unless a test hands some, and no egress service, which db2-node never
 * reads (src/connection.ts).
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

/** The open's context over `connection`, with `overrides` beside it and `policy` over the editor's. */
export function openContext(
  connection: OpenContext["connection"],
  overrides: Partial<Omit<OpenContext, "connection" | "policy">> = {},
  policy: Partial<OpenPolicy> = {},
): OpenContext {
  return {
    deadline: Date.now() + 60_000,
    signal: AbortSignal.timeout(60_000),
    env: envReader([], () => undefined),
    engine: "db2",
    connectionId: "db2-unit",
    connection,
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy: { ...EDITOR, ...policy },
    ...overrides,
  };
}
