/**
 * The read roots core hands a provider package's open (`OpenContext.agentReadRoots`): the connection's own
 * `agentReadRoots`, which only the operator's seed file sets, the node ids or paths beneath which agent mode and MCP
 * read an engine whose grant states `readRootsRequired`.
 *
 * Core checks their form only (`readRootsShapeRefusal`): a list of 1 to `READ_ROOTS_MAX` texts, each of 1 to
 * `READ_ROOT_MAX_CHARACTERS` code units and not only white space, the bounds the SDK states. What a root names, and
 * which reads it bounds, is the package's. Whether an open is handed them is one rule (`handedReadRoots`), which
 * `packageOpenContext` in src/lib/provider-host/open-context.ts runs at every open, and the provider factory runs again
 * before a read-only session's cache read (`openPackageEntry` in ./factory), so a refused connection reads no cache and
 * dials no tunnel. The package seed chain holds a seed's roots to the same form at load (`packageSeedSchema` in
 * src/lib/seed/types.ts).
 */
import { READ_ROOT_MAX_CHARACTERS, READ_ROOTS_MAX } from "@libredb/provider-sdk/calls";
import type { EngineGrants } from "./claim-grants";
import { READ_ROOTS_REQUIRED_SENTENCE } from "./compatibility";
import { DatabaseConfigError, markNotSent, StudioProfileRefusal } from "./errors";
import type { ProviderExecutionContext } from "./types";

/** The form rule of a read roots list, as each refusal states it. */
const READ_ROOTS_RULE = `read roots are a list of 1 to ${READ_ROOTS_MAX} texts, each of 1 to ${READ_ROOT_MAX_CHARACTERS} characters and not only white space`;

/** What the form rule finds wrong with `value`, never naming an item's text, or null where it finds nothing. */
function readRootsFault(value: unknown): string | null {
  if (!Array.isArray(value)) return "it is not a list";
  if (value.length === 0) return "it is an empty list";
  if (value.length > READ_ROOTS_MAX) return `it lists ${value.length} items`;
  for (let index = 0; index < value.length; index += 1) {
    const root: unknown = value[index];
    if (typeof root !== "string") return `its item ${index + 1} is not a text`;
    if (root.trim() === "") return `its item ${index + 1} is empty or only white space`;
    if (root.length > READ_ROOT_MAX_CHARACTERS) return `its item ${index + 1} holds ${root.length} characters`;
  }
  return null;
}

/**
 * The refusal of `value` as a read roots list, one sentence that names the `agentReadRoots` field and the rule and
 * never an item's text, since a seed's value written into the wrong field can be anything; null for a well-formed list.
 * Pure: it reads `value` and throws nothing.
 */
export function readRootsShapeRefusal(value: unknown): string | null {
  const fault = readRootsFault(value);
  return fault === null ? null : `agentReadRoots is refused: ${READ_ROOTS_RULE}, and ${fault}.`;
}

/**
 * The read roots an open of `engine` for `connection` under `execution` is handed, in this order:
 * 1. where the engine's grant does not state `readRootsRequired`, none, and the connection's member is never read;
 * 2. where the session is not read-only (`execution.readOnly` is not true: the editor's session, Test Connection, the
 *    listing of a typed connection's names, an embedder's plain open), none, and the member is never read;
 * 3. where the connection's member is undefined, none for a session that is sent no statement (the read-only metadata
 *    session), and a refusal for one that is sent statements (`execution.sendsStatements`), since nothing would bound
 *    what it reads;
 * 4. any other value, `null` included, held to the form rule (`readRootsShapeRefusal`), and a frozen copy of the list
 *    where it passes, so the package never shares the connection's own array.
 *
 * @throws {StudioProfileRefusal} Not-sent, `READ_ROOTS_REQUIRED` in `READ_ROOTS_REQUIRED_SENTENCE`, for a read-only
 * session that is sent statements of a connection that declares no read roots.
 * @throws {DatabaseConfigError} Not-sent, naming the field, for read roots that are not a well-formed list.
 */
export function handedReadRoots(
  engine: { readonly grants: Pick<EngineGrants, "readRootsRequired"> },
  connection: { readonly agentReadRoots?: unknown },
  execution: Pick<ProviderExecutionContext, "readOnly" | "sendsStatements">,
): readonly string[] | undefined {
  if (!engine.grants.readRootsRequired) return undefined;
  if (execution.readOnly !== true) return undefined;
  const roots = connection.agentReadRoots;
  if (roots === undefined) {
    if (execution.sendsStatements !== true) return undefined;
    const refusal = new StudioProfileRefusal(READ_ROOTS_REQUIRED_SENTENCE, "READ_ROOTS_REQUIRED");
    markNotSent(refusal);
    throw refusal;
  }
  const refused = readRootsShapeRefusal(roots);
  if (refused !== null) {
    const error = new DatabaseConfigError(`The connection's ${refused}`);
    markNotSent(error);
    throw error;
  }
  return Object.freeze([...(roots as readonly string[])]);
}
