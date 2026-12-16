"use client";

import Link from "next/link";
import { ArrowRight, FolderKey } from "lucide-react";
import { adminSectionPath } from "@/lib/admin-sections";
import { useStorageOwners } from "./use-storage-owners";

/**
 * How many earlier storage keys wait for a decision, on the Overview page, with the way to the tab that decides them.
 * Renders nothing where none waits or no earlier key is decided.
 */
export function StorageOwnersCard() {
  const { view } = useStorageOwners();
  if (view.kind === "loading" || view.kind === "absent") return null;
  if (view.kind === "ready" && view.list.waiting === 0) return null;
  return (
    <section
      data-testid="storage-owners-card"
      aria-labelledby="storage-owners-card-heading"
      className="rounded-xl border border-hairline bg-panel p-5 space-y-3"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 id="storage-owners-card-heading" className="text-sm font-bold text-fg-secondary flex items-center gap-2">
          <FolderKey className="h-4 w-4 text-brand" aria-hidden="true" />
          Storage owners
        </h3>
        <Link
          href={adminSectionPath("storage-owners")}
          className="inline-flex items-center gap-1 text-xs text-fg-subtle hover:text-fg-tertiary transition-colors"
        >
          Storage owners
          <ArrowRight className="h-3 w-3" aria-hidden="true" />
        </Link>
      </div>
      {view.kind === "failed" ? (
        <p className="text-sm text-danger">{`The storage owners could not be read (${view.message}).`}</p>
      ) : (
        <p className="text-sm text-fg-secondary">
          {`${view.list.waiting === 1 ? "1 earlier key waits" : `${view.list.waiting} earlier keys wait`} for your decision. Until then, the users who wait have no server storage.`}
        </p>
      )}
    </section>
  );
}
