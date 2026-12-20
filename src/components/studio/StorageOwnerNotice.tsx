"use client";

import { useState } from "react";
import { Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { StorageHold } from "@/hooks/use-storage-sync";

const ROW = "flex items-start gap-2 border-b border-hairline px-3 py-1.5 text-xs";

/** What each hold says: a title, why, and what happens to the changes made meanwhile. */
function holdText({ reason, legacyKeys }: StorageHold): { title: string; text: string } {
  switch (reason) {
    case "pending":
      return {
        title: "Your saved work waits for confirmation.",
        text: `Saved work from before the upgrade is filed under ${legacyKeys.join(", ") || "an earlier name"}. An administrator has to confirm it belongs to this account. Until then, changes you make stay in this browser only. They are replaced once the saved work is confirmed, and signing out removes them.`,
      };
    case "issuer":
      return {
        title: "This account has no server storage.",
        text: "It was signed in by another issuer than the one OIDC_ISSUER names. Ask your administrator to set OIDC_ISSUER to the issuer of your account. Until then, changes you make stay in this browser only. Saved work on the server may replace them later, and signing out removes them.",
      };
    case "unread":
      return {
        title: "Your saved work could not be read yet.",
        text: "The server did not say where it is filed, and is asked again by itself. Until it answers, changes you make stay in this browser only. They are saved to the server afterwards, unless saved work from before the upgrade came back to this account: that replaces them.",
      };
    case "moved":
      return {
        title: "Your saved work is ready.",
        text: "Saved work from before the upgrade came back to this account. Reload the page to use it. It replaces the changes you made in this browser, and signing out removes them.",
      };
  }
}

/** What the notice says of a hold, title and text, as one paragraph: what a flush on hold answers (`useStorageSync`). */
export function storageHoldSentence(hold: StorageHold): string {
  const { title, text } = holdText(hold);
  return `${title} ${text}`;
}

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
          className="h-6 shrink-0 border-hairline-strong px-2 text-xs"
          disabled={checking}
          onClick={() => void check()}
        >
          {hold.reason === "moved" ? "Reload" : "Check again"}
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
