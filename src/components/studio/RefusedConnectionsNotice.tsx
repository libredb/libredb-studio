import { Info } from "lucide-react";
import type { RefusedConnection } from "@/lib/storage/types";

/**
 * The connections the server did not store from the list it was sent last (`useStorageSync`'s `refusedConnections`),
 * each with why on a line of its own. It stays until a save refuses none of them, so it has nothing to dismiss it. A
 * live region, so a screen reader hears it arrive.
 */
export function RefusedConnectionsNotice({ refused }: { refused: readonly RefusedConnection[] }) {
  if (refused.length === 0) return null;
  return (
    <div
      data-testid="storage-refused-connections"
      className="flex items-start gap-2 border-b border-hairline px-3 py-1.5 text-xs bg-warning-tint/10 text-fg-secondary"
    >
      <Info strokeWidth={1.5} aria-hidden="true" className="w-3.5 h-3.5 mt-0.5 shrink-0 text-warning" />
      <output className="min-w-0 flex-1 max-h-24 overflow-y-auto break-words">
        {refused.map(({ id, message }) => (
          <span key={id} className="block">
            {message}
          </span>
        ))}
      </output>
    </div>
  );
}
