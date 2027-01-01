import { Info } from "lucide-react";
import type { RefusedConnection } from "@/lib/storage/types";

/**
 * The connections the server did not store from the list it was sent last (`useStorageSync`'s `refusedConnections`),
 * each with why. It stays until a save refuses none of them, so it has nothing to dismiss it. Of several, the live
 * region holds the count, which a screen reader hears arrive and which stays in sight while the list under it scrolls.
 */
export function RefusedConnectionsNotice({ refused }: { refused: readonly RefusedConnection[] }) {
  if (refused.length === 0) return null;
  return (
    <div
      data-testid="storage-refused-connections"
      className="flex items-start gap-2 border-b border-hairline px-3 py-1.5 text-xs bg-warning-tint/10 text-fg-secondary"
    >
      <Info strokeWidth={1.5} aria-hidden="true" className="w-3.5 h-3.5 mt-0.5 shrink-0 text-warning" />
      {refused.length === 1 ? (
        <output className="min-w-0 flex-1 break-words">{refused[0].message}</output>
      ) : (
        <div className="min-w-0 flex-1 break-words">
          <output className="block">{`${refused.length} connections were not saved to the server.`}</output>
          <section
            aria-label="Connections not saved to the server"
            // The keyboard scrolls it, which not every browser gives a box that scrolls.
            // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
            tabIndex={0}
            className="max-h-24 overflow-y-auto rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-brand/60"
          >
            <ul className="list-disc pl-4">
              {refused.map(({ id, message }) => (
                <li key={id}>{message}</li>
              ))}
            </ul>
          </section>
        </div>
      )}
    </div>
  );
}
