"use client";

import { useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { OwnerDecisionDialog } from "@/components/admin/storage-owners/OwnerDecisionDialog";
import { type AskedDecision, OwnerKeyCard } from "@/components/admin/storage-owners/OwnerKeyCard";
import { byAttention, collectionsText, EVIDENCE } from "@/components/admin/storage-owners/owner-texts";
import { type DecisionResult, useStorageOwners } from "@/components/admin/storage-owners/use-storage-owners";
import { TypedConfirmDialog } from "@/components/typed-confirm";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { OwnerBulkResult } from "@/lib/storage/owner-decisions";
import { OWNER_CONFLICT_SENTENCES } from "@/lib/storage/owner-sentences";

/** What a decision left to say after its dialog closed; it stays until the next decision. */
interface Report {
  title: string;
  lines: string[];
}

function outcomeLine(result: OwnerBulkResult): string {
  switch (result.outcome) {
    case "moved":
      return `${result.legacyKey}: moved.`;
    case "blocked":
      return `${result.legacyKey}: blocked. Nothing moved, and the key shows what stopped it.`;
    case "conflict":
      return `${result.legacyKey}: not approved. ${OWNER_CONFLICT_SENTENCES[result.reason]}`;
  }
}

function bulkReport(results: readonly OwnerBulkResult[]): Report {
  if (results.length === 0) return { title: "No key was approved. Each one left needs a decision by name.", lines: [] };
  return { title: "What was done with each key:", lines: results.map(outcomeLine) };
}

/**
 * The earlier storage keys (GET and POST /api/admin/storage-owners): saved work that Studio 2.3.0 and earlier filed
 * under an OIDC user's email or username, who signed in with each key, what that proves, and the decision whose it is.
 * Each decision is confirmed first, since none can be taken back, and a refused one stays in its dialog.
 */
export function StorageOwnersTab() {
  const { view, refresh, decide } = useStorageOwners();
  const [asked, setAsked] = useState<AskedDecision | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const openerRef = useRef<Element | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const close = () => setAsked(null);

  function ask(decision: AskedDecision) {
    openerRef.current = document.activeElement;
    setAsked(decision);
  }

  // The dialog hands focus back to the button that opened it. A decision takes that button out of the list, before or
  // after the dialog closes, and focus would fall to the page: the heading takes it instead.
  useEffect(() => {
    if (asked !== null || openerRef.current === null || openerRef.current.isConnected) return;
    openerRef.current = null;
    if (document.activeElement === document.body) headingRef.current?.focus();
  }, [asked, view]);

  /** Sends a decision; `done` says what was made of it, and a refusal is handed back to the dialog. */
  async function settle(
    decision: Parameters<typeof decide>[0],
    done: (result: DecisionResult) => void,
  ): Promise<string | null> {
    setReport(null);
    const result = await decide(decision);
    if (result.error === null) done(result);
    return result.error;
  }

  function dialog(decision: AskedDecision) {
    if (decision.action === "delete") {
      const { legacyKey, collections } = decision.entry;
      return (
        <TypedConfirmDialog
          open
          onOpenChange={close}
          title="Delete this saved work?"
          description={`Everything saved under ${legacyKey} is removed: ${collectionsText(collections)}. Only a backup of the store can bring it back.`}
          expected={legacyKey}
          match="exact"
          confirmLabel="Delete saved work"
          destructive
          onConfirm={() =>
            settle({ action: "delete", legacyKey }, () =>
              toast.success(`The saved work under ${legacyKey} was deleted`),
            )
          }
        />
      );
    }
    if (decision.action === "approve-uncontested") {
      return (
        <OwnerDecisionDialog
          title="Approve all uncontested?"
          description="Each key below goes to the one user who signed in with it, saved credentials included. A user who waits for more than one key is left out. This cannot be undone."
          confirmLabel="Approve all"
          destructive={false}
          onConfirm={() => settle({ action: "approve-uncontested" }, ({ results }) => setReport(bulkReport(results)))}
          onClose={close}
        >
          <ul className="max-h-60 list-disc space-y-1 overflow-y-auto pl-5 text-sm text-fg break-words">
            {decision.entries.map(({ legacyKey, claimants: [{ displayName, evidence }] }) => (
              <li key={legacyKey}>{`${legacyKey} to ${displayName}: ${EVIDENCE[evidence].label}`}</li>
            ))}
          </ul>
        </OwnerDecisionDialog>
      );
    }
    const { action, legacyKey, claimant } = decision;
    const { displayName, subject } = claimant;
    // Two users can share a name, so the confirmation names the subject it is about.
    const subjectLine = (
      <p className="text-sm text-fg-secondary">
        Subject: <span className="font-mono break-all">{subject}</span>
      </p>
    );
    if (action === "reject") {
      return (
        <OwnerDecisionDialog
          title="Reject this user?"
          description={`${displayName} does not receive the saved work under ${legacyKey}, and starts with nothing unless another key of theirs still waits. The saved work stays here. This cannot be undone.`}
          confirmLabel="Reject"
          destructive
          onConfirm={() =>
            settle({ action, legacyKey, subject }, () =>
              toast.success(`${displayName} does not receive the saved work under ${legacyKey}`),
            )
          }
          onClose={close}
        >
          {subjectLine}
        </OwnerDecisionDialog>
      );
    }
    const without = action === "approve-without-unreadable";
    return (
      <OwnerDecisionDialog
        title={without ? "Approve without the unreadable values?" : "Approve this user?"}
        description={
          without
            ? `${displayName} receives the saved work under ${legacyKey} without the values that do not open, and has to enter them again. To keep them, restore the earlier encryption key and approve instead. This cannot be undone.`
            : `${displayName} receives everything saved under ${legacyKey}, saved credentials included, and every other user's claim on it is refused. This cannot be undone.`
        }
        confirmLabel={without ? "Approve without them" : "Approve"}
        destructive={false}
        onConfirm={() =>
          settle({ action, legacyKey, subject }, ({ omitted }) => {
            toast.success(`The saved work under ${legacyKey} now belongs to ${displayName}`);
            if (omitted.length > 0) {
              setReport({
                title: `Left out of the saved work of ${displayName}, who has to enter them again:`,
                lines: omitted,
              });
            }
          })
        }
        onClose={close}
      >
        {subjectLine}
        <p className="text-sm text-fg-secondary">{EVIDENCE[claimant.evidence].text}</p>
      </OwnerDecisionDialog>
    );
  }

  if (view.kind === "loading") {
    return (
      <div aria-busy="true" className="space-y-3">
        <span className="sr-only">Loading the storage owners</span>
        <Skeleton className="h-6 w-48 bg-fill-strong" />
        <Skeleton className="h-24 w-full bg-fill-strong" />
      </div>
    );
  }
  if (view.kind === "absent") {
    return (
      <p data-testid="storage-owners-absent" className="text-sm text-fg-muted">
        Earlier keys are decided only with OIDC sign-in, a server store and no governance.
      </p>
    );
  }

  const keys = view.kind === "ready" ? byAttention(view.list.keys) : [];
  const uncontested = keys.filter(({ state }) => state === "pending");
  return (
    <section aria-labelledby="storage-owners-heading" className="space-y-5">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1">
          <h2
            id="storage-owners-heading"
            ref={headingRef}
            tabIndex={-1}
            className="text-lg font-semibold tracking-tight text-fg outline-none"
          >
            Storage owners
          </h2>
          <p className="text-sm text-fg-muted">
            Earlier versions filed saved work under an email or a username. Decide whose it is.
          </p>
          <p className="text-sm text-fg-muted">
            Ask the person before you approve. The evidence says what their sign-in named, not who saved the work.
          </p>
        </div>
        {view.kind === "ready" ? (
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="border-hairline-strong dark:border-hairline-strong"
              onClick={refresh}
            >
              <RefreshCw />
              Refresh
            </Button>
            {uncontested.length > 0 ? (
              <Button
                type="button"
                size="sm"
                className="bg-brand-solid text-white hover:bg-brand-solid-hover"
                onClick={() => ask({ action: "approve-uncontested", entries: uncontested })}
              >
                Approve all uncontested
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      {/* Always mounted, so a screen reader hears the report arrive. */}
      <output data-testid="storage-owners-report" className="block empty:hidden text-sm text-fg-secondary">
        {report === null ? null : (
          <>
            <span className="font-medium">{report.title}</span>
            <ul className="list-disc pl-5 break-words">
              {report.lines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </>
        )}
      </output>
      {view.kind === "failed" ? (
        <div data-testid="storage-owners-error" className="space-y-3">
          <p role="alert" className="text-sm text-danger">
            {`The storage owners could not be read (${view.message}).`}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="border-hairline-strong dark:border-hairline-strong"
            onClick={refresh}
          >
            Try again
          </Button>
        </div>
      ) : (
        <>
          <p data-testid="storage-owners-summary" className="text-xs text-fg-muted">
            {`${view.list.waiting === 1 ? "1 key waits" : `${view.list.waiting} keys wait`} for your decision.`}
          </p>
          {keys.length === 0 ? (
            <p data-testid="storage-owners-empty" className="text-sm text-fg-muted">
              No saved work is filed under an earlier key.
            </p>
          ) : (
            keys.map((entry) => <OwnerKeyCard key={entry.legacyKey} entry={entry} onAsk={ask} />)
          )}
        </>
      )}
      {asked === null ? null : dialog(asked)}
    </section>
  );
}
