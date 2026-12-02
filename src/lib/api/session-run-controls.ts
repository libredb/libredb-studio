/**
 * The run controls of a connection's open editor session, as `POST /api/db/provider-meta` answers them for a provider
 * package's engine: the route's reader of an opened session's run controls. The published library's cached
 * session-backed provider (`getCapabilities` in src/lib/provider-host/session-backed-provider.ts) and the VS Code
 * extension's backend (`declarationsOf` in vscode-extension/src/backend/handlers.ts) read them through the same
 * `sessionRunControls`.
 */
import { sessionRunControls } from "@/lib/db/client-capabilities";
import { editorCacheKey, findCachedEditorEntry } from "@/lib/db/factory";
import type { EngineConnection } from "@/lib/db/server-catalog";
import type { EditorExecutionContext, ProviderCapabilities } from "@/lib/db/types";
import { entryConsoleTarget } from "./session-target";

/**
 * `sessionRunControls` of the editor session the provider factory's editor cache holds for `connection` under the
 * key `execution` frames (`editorCacheKey`), the caller's own, or null where it holds none: before the first open,
 * after the idle sweep or a disconnect removed it, and for a connection with no id, which no open admits, so nothing
 * of it is cached.
 *
 * It opens nothing, waits for no open in flight and leaves the entry's idle clock alone (`findCachedEditorEntry`), so
 * asking never keeps a session alive; the session is read through `entryConsoleTarget`, which calls nothing on it.
 * The answer holds the two members `sessionRunControls` answers and nothing else of the session.
 */
export async function cachedSessionRunControls(
  connection: EngineConnection,
  execution: EditorExecutionContext,
): Promise<Pick<ProviderCapabilities, "supportsQueryCancel" | "blocksServerWhileRunning"> | null> {
  if (!connection.id) return null;
  const entry = findCachedEditorEntry(connection.id, await editorCacheKey(connection, execution));
  if (entry === null) return null;
  return sessionRunControls(entryConsoleTarget(entry, connection).session);
}
