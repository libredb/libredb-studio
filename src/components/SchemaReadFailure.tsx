"use client";

import { TriangleAlert } from "lucide-react";
import { BoundedMessage } from "@/components/BoundedMessage";

/**
 * Says that the open connection's schema could not be read, with the read's own message, where a surface would
 * otherwise draw an empty schema (#3749). It draws no box of its own: the caller lays the icon and the text out in a
 * flex row and names it for its tests.
 */
export function SchemaReadFailure({ message }: { message: string }) {
  return (
    <>
      <TriangleAlert strokeWidth={1.5} className="w-3.5 h-3.5 mt-0.5 shrink-0" />
      <span className="min-w-0 text-xs break-words">
        <span className="font-medium">The schema could not be read</span>
        <span className="text-fg-muted">
          <BoundedMessage message={message} />
        </span>
      </span>
    </>
  );
}
