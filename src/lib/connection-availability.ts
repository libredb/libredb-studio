/**
 * Whether a connection or a saved query can be opened, as the Studio's lists and pickers answer it (FND-1).
 *
 * A record read from storage may carry a `type` or a `connectionType` that names no provider this Studio has: one saved
 * by a newer Studio that shares the same storage, a hand-edited record, one with no type, or one whose type is not
 * text. Availability is derived here from that field on every read and never written into the record, so a record is
 * kept as stored. A connection is available when its type names an engine the page's engine catalog serves,
 * and the sentences that say why one is not come from `engineRefusal` in `@/lib/catalog/client-catalog`;
 * this module only names the record they refuse.
 */
import { type ClientCatalog, type EngineRefusal, engineRefusal } from "@/lib/catalog/client-catalog";
import type { DatabaseConnection } from "@/lib/types";

/** A notice's title and the line under it, as `useToast` and sonner take them. */
export interface UnavailableNotice {
  readonly title: string;
  readonly description: string;
}

/** The title of a notice, and of a page, that refuses a connection or a saved query of an engine not in use. */
export const ENGINE_NOT_IN_USE_TITLE = "Engine not in use";

/** Why a record is refused, as a notice reads it: the catalog's refusal, or the connection dialog's of a field's value. */
interface RecordRefusal {
  readonly reason: EngineRefusal["reason"] | "declared-value-not-text";
  readonly sentence: string;
}

/** The title of the notice of `refusal`, `otherwise` unless the engine is on the server and not in use. */
function noticeTitle(refusal: RecordRefusal, otherwise: string): string {
  return refusal.reason === "not-in-use" ? ENGINE_NOT_IN_USE_TITLE : otherwise;
}

function noticeName(name: unknown, fallback: string): string {
  return typeof name === "string" && name !== "" ? name : fallback;
}

/**
 * The connection a picker shows by itself, before or without a pick: the one `savedId` names while it is listed and
 * its type names an engine `catalog` serves, otherwise the first listed one whose type does, otherwise null. A picker
 * never opens on a connection whose type names no served engine; it lists that connection as unavailable.
 */
export function defaultConnection(
  catalog: ClientCatalog,
  list: readonly DatabaseConnection[],
  savedId: string | null,
): DatabaseConnection | null {
  const available = list.filter((connection) => engineRefusal(catalog, connection.type) === null);
  return available.find((connection) => connection.id === savedId) ?? available[0] ?? null;
}

/**
 * The connection a picker shows without a pick: the one it already shows, `shownId`, while it is listed, whatever its
 * type, otherwise `defaultConnection`. A picker records the id of what this returns, so a later list that names no
 * provider for that connection's type draws it as unavailable instead of moving the page to another database; only a
 * connection that leaves the list is replaced.
 */
export function shownConnection(
  catalog: ClientCatalog,
  list: readonly DatabaseConnection[],
  shownId: string | null,
  savedId: string | null,
): DatabaseConnection | null {
  return list.find((connection) => connection.id === shownId) ?? defaultConnection(catalog, list, savedId);
}

/**
 * The notice a picker raises when it opens on a list in which `savedId` names a connection whose type names no engine
 * `catalog` serves, so the saved active connection is not replaced in silence; null when `savedId` names no listed
 * connection or one of a served engine.
 */
export function savedConnectionNotice(
  catalog: ClientCatalog,
  list: readonly DatabaseConnection[],
  savedId: string | null,
): UnavailableNotice | null {
  const saved = list.find((connection) => connection.id === savedId);
  const refusal = saved === undefined ? null : engineRefusal(catalog, saved.type);
  return saved === undefined || refusal === null ? null : unavailableConnectionNotice(saved, refusal);
}

/**
 * The notice that refuses a pick of a connection whose type names no provider: its name, or "This connection" for a
 * record whose name is missing, empty or not text, and the sentence of `refusal`, under a title of its own for an
 * engine not in use. The editor's connection hook and the pickers outside the editor raise the same notice.
 */
export function unavailableConnectionNotice(
  connection: { readonly name?: unknown },
  refusal: RecordRefusal,
): UnavailableNotice {
  return {
    title: noticeTitle(refusal, "Connection unavailable"),
    description: `${noticeName(connection.name, "This connection")}: ${refusal.sentence}`,
  };
}

/**
 * The line that says why a saved query is refused: its name, or "This saved query" for a record whose name is missing,
 * empty or not text, and `sentence`.
 */
export function savedQueryRefusalLine(query: { readonly name?: unknown }, sentence: string): string {
  return `${noticeName(query.name, "This saved query")}: ${sentence}`;
}

/**
 * The notice that refuses a pick of a saved query whose `connectionType` names no provider: `savedQueryRefusalLine`
 * with the sentence of `refusal`, under a title of its own for an engine not in use.
 */
export function unavailableSavedQueryNotice(
  query: { readonly name?: unknown },
  refusal: RecordRefusal,
): UnavailableNotice {
  return {
    title: noticeTitle(refusal, "Saved query unavailable"),
    description: savedQueryRefusalLine(query, refusal.sentence),
  };
}
