import { LockKeyhole } from "lucide-react";
import { type ClientCatalog, servedEngine } from "@/lib/catalog/client-catalog";
import type { DatabaseConnection } from "@/lib/types";

/**
 * Whether a connection carries the marker: its `readOnly` is true, or the write reach Studio grants its engine, read
 * from the engine's entry in the page's engine catalog (`grants.writeReach`), is `none`, where Studio has no write path
 * at all. The connection form does not write `readOnly` on such an engine, so the record answers for it, and no engine
 * is named here.
 *
 * The engine's entry is read first, through `servedEngine`, so a type the catalog does not serve is refused by name
 * whatever the record's `readOnly` says, never read as an engine with a write path.
 *
 * @throws {UnknownProviderError} When the type is absent, not text, or names no engine the catalog knows.
 * @throws {ProviderUnavailableError} When the type names an engine only refused packages name.
 * @throws {EngineNotInUseError} When the type names an engine on this server that is not in use.
 */
export function showsReadOnlyMarker(
  catalog: ClientCatalog,
  connection: Pick<DatabaseConnection, "type" | "readOnly">,
): boolean {
  const reach = servedEngine(catalog, connection.type).grants.writeReach;
  return connection.readOnly === true || reach === "none";
}

/**
 * The "Read-only" marker beside a connection's name (#1089): in the sidebar beside the managed lock,
 * and in both editor headers. Its callers decide through `showsReadOnlyMarker`; only an engine whose
 * provider enforces the mode can carry it, because the seed schema and the factory refuse the field
 * everywhere else.
 */
export function ReadOnlyMarker({ compact = false }: { compact?: boolean }) {
  return (
    <span
      title="Writes, value edits and maintenance are refused on this connection"
      className={
        compact
          ? "shrink-0 text-fg-muted"
          : "text-[0.625rem] font-medium px-1.5 py-0.5 rounded-sm shrink-0 bg-fill text-fg-muted"
      }
    >
      {compact ? (
        <>
          <LockKeyhole aria-hidden="true" strokeWidth={1.5} className="w-3 h-3" />
          <span className="sr-only">Read-only</span>
        </>
      ) : (
        "Read-only"
      )}
    </span>
  );
}
