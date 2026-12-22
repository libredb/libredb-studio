"use client";

import { TriangleAlert } from "lucide-react";

/**
 * Says that the open connection's schema could not be read, with the read's own message, where a surface would
 * otherwise draw an empty schema (#3749). It draws no box of its own: the caller lays the icon and the text out in a
 * flex row and names it for its tests.
 *
 * The message is whatever the host or the engine answered, a whole error page included, so three lines of it are drawn
 * and the rest is in the `title` (#3765). The clamp sets the span's `display`, so no `block` beside it.
 */
export function SchemaReadFailure({ message }: { message: string }) {
  return (
    <>
      <TriangleAlert strokeWidth={1.5} className="w-3.5 h-3.5 mt-0.5 shrink-0" />
      <span className="min-w-0 text-xs break-words">
        <span className="font-medium">The schema could not be read</span>
        <span title={message} className="line-clamp-3 text-fg-muted">
          {message}
        </span>
      </span>
    </>
  );
}
