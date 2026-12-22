"use client";

import { useState } from "react";
import { Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { StorageHold } from "@/hooks/use-storage-sync";
import { holdText } from "@/lib/storage/hold-sentences";

const ROW = "flex items-start gap-2 border-b border-hairline px-3 py-1.5 text-xs";

/**
 * Why the editor works on this browser's copy alone (`useStorageSync`'s `hold`), with a way to ask again, and the one
 * line for an earlier key that went to another account. Each is a live region, so a screen reader hears it arrive.
 */
export function StorageOwnerNotice({
  hold,
  refusedKeys,
  onCheck,
}: {
  hold: StorageHold | null;
  refusedKeys: readonly string[];
  onCheck: () => Promise<void>;
}) {
  const [checking, setChecking] = useState(false);
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);
  const [dismissed, setDismissed] = useState(false);

  async function check() {
    setChecking(true);
    await onCheck();
    setCheckedAt(new Date());
    setChecking(false);
  }

  if (hold !== null) {
    const { title, text } = holdText(hold);
    return (
      <div data-testid="storage-owner-hold" className={`${ROW} bg-warning-tint/10 text-fg-secondary`}>
        <Info strokeWidth={1.5} aria-hidden="true" className="w-3.5 h-3.5 mt-0.5 shrink-0 text-warning" />
        <output className="min-w-0 flex-1 break-words">
          <span className="font-medium text-warning">{title}</span> {text}
          {checkedAt === null ? null : ` Last checked at ${checkedAt.toLocaleTimeString()}.`}
        </output>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-6 shrink-0 border-hairline-strong dark:border-hairline-strong px-2 text-xs"
          disabled={checking}
          onClick={() => void check()}
        >
          {hold.reason === "moved" || hold.reason === "ready" || hold.reason === "failed" ? "Reload" : "Check again"}
        </Button>
      </div>
    );
  }

  if (refusedKeys.length === 0 || dismissed) return null;
  return (
    <div data-testid="storage-owner-refused" className={`${ROW} bg-sunken text-fg-secondary`}>
      <Info strokeWidth={1.5} aria-hidden="true" className="w-3.5 h-3.5 mt-0.5 shrink-0 text-fg-muted" />
      <output className="min-w-0 flex-1 break-words">
        {`Saved work filed under ${refusedKeys.join(", ")} belongs to another account.`}
      </output>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-6 shrink-0 px-2 text-xs"
        onClick={() => setDismissed(true)}
      >
        Dismiss
      </Button>
    </div>
  );
}
