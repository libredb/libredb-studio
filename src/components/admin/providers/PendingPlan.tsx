"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

/**
 * The wait for a plan's trial: the plans request waits for the installer's trial, and for a catalog read first when the
 * replica's is older than five minutes, each bounded at 120 s (docs/API_DOCS.md). Cancel aborts the request, and the
 * server, which aborts a request's signal when its client disconnects, kills the trial's child and stores nothing.
 * The live status says what is tried and how long a trial takes, so a screen reader announces it once and again only
 * when the plan changes; the seconds waited are counted beside it, outside the live region, so no tick is announced.
 */
export function PendingPlan({
  subject,
  startedAt,
  onCancel,
}: {
  subject: string;
  /** When the request was made, in epoch milliseconds. */
  startedAt: number;
  onCancel: () => void;
}) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-hairline bg-panel p-4 text-sm sm:flex-row sm:items-center sm:justify-between">
      <div className="flex items-start gap-3">
        <Spinner aria-hidden className="mt-0.5" />
        <div className="space-y-1">
          <output aria-live="polite" className="block space-y-1">
            <span className="block text-fg">{`Trying ${subject} in the installer.`}</span>
            <span className="block text-fg-muted">
              {" "}
              A trial takes about 4 to 8 seconds for ten packages and up to 33 seconds for 38; when the catalog is read
              first, the server waits up to four minutes.
            </span>
          </output>
          <span data-testid="provider-plan-elapsed" className="block text-xs text-fg-subtle tabular-nums">
            {`${seconds} s waited`}
          </span>
        </div>
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="border-hairline-strong dark:border-hairline-strong"
        onClick={onCancel}
      >
        Cancel the trial
      </Button>
    </div>
  );
}
