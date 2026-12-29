"use client";

import { useId } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { OwnerKeyClaimant, OwnerKeyEntry } from "@/lib/storage/owner-decisions";
import { CLAIM_STATES, collectionsText, EVIDENCE, KEY_STATES, timeText } from "./owner-texts";

/** A decision the administrator asked for, before it is confirmed. */
export type AskedDecision =
  | {
      action: "approve" | "approve-without-unreadable" | "reject";
      legacyKey: string;
      claimant: OwnerKeyClaimant;
    }
  | { action: "delete"; entry: OwnerKeyEntry }
  | { action: "approve-uncontested"; entries: OwnerKeyEntry[] };

const OUTLINE = "border-hairline-strong dark:border-hairline-strong text-fg-tertiary hover:text-fg";
const DANGER_OUTLINE =
  "border-danger-tint/20 dark:border-danger-tint/20 text-danger hover:bg-danger-tint/10 dark:hover:bg-danger-tint/10 hover:text-danger-bright";

function decidedText({ state, decidedAt, decidedBy }: OwnerKeyClaimant): string | null {
  if (decidedAt === null || (state !== "moved" && state !== "refused")) return null;
  return `${CLAIM_STATES[state].label} ${decidedBy === null ? "at sign-in" : `by ${decidedBy}`}, ${timeText(decidedAt)}`;
}

function Claimant({
  legacyKey,
  claimant,
  onAsk,
}: {
  legacyKey: string;
  claimant: OwnerKeyClaimant;
  onAsk: (decision: AskedDecision) => void;
}) {
  const { displayName, subject, issuer, state } = claimant;
  // Two users can share a name, so a button names the subject too.
  const person = `${displayName} (${subject})`;
  const evidence = EVIDENCE[claimant.evidence];
  const decided = decidedText(claimant);
  const open = state === "pending" || state === "blocked";
  return (
    <li data-testid="storage-owner-claimant" className="space-y-2 border-t border-hairline pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium text-fg break-all">{displayName}</span>
        <Badge className={CLAIM_STATES[state].className}>{CLAIM_STATES[state].label}</Badge>
        <Badge className={evidence.className}>{evidence.label}</Badge>
      </div>
      <p data-testid="storage-owner-evidence" className="text-xs text-fg-secondary">
        {evidence.text}
      </p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        <dt className="text-fg-muted">Subject</dt>
        <dd className="font-mono text-fg-secondary break-all">{subject}</dd>
        <dt className="text-fg-muted">Issuer</dt>
        <dd className="font-mono text-fg-secondary break-all">{issuer}</dd>
        <dt className="text-fg-muted">Last sign-in with this key</dt>
        <dd className="text-fg-secondary">{timeText(claimant.offeredAt)}</dd>
      </dl>
      {claimant.blockedReason === null ? null : (
        <p className="text-xs text-danger break-words">{`What stopped it: ${claimant.blockedReason}`}</p>
      )}
      {decided === null ? null : <p className="text-xs text-fg-muted">{decided}</p>}
      {open ? (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className={OUTLINE}
            aria-label={`Approve ${person} for ${legacyKey}`}
            onClick={() => onAsk({ action: "approve", legacyKey, claimant })}
          >
            Approve
          </Button>
          {state === "blocked" ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={OUTLINE}
              aria-label={`Approve without the unreadable values: ${person} for ${legacyKey}`}
              onClick={() => onAsk({ action: "approve-without-unreadable", legacyKey, claimant })}
            >
              Approve without the unreadable values
            </Button>
          ) : null}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className={DANGER_OUTLINE}
            aria-label={`Reject ${person} for ${legacyKey}`}
            onClick={() => onAsk({ action: "reject", legacyKey, claimant })}
          >
            Reject
          </Button>
        </div>
      ) : null}
    </li>
  );
}

/** One earlier key: what is saved under it, its state, who signed in with it, and the decisions its state allows. */
export function OwnerKeyCard({ entry, onAsk }: { entry: OwnerKeyEntry; onAsk: (decision: AskedDecision) => void }) {
  const headingId = useId();
  const { legacyKey, state, collections, updatedAt, claimants } = entry;
  const { label, className, text } = KEY_STATES[state];
  return (
    <section
      data-testid="storage-owner-key"
      aria-labelledby={headingId}
      className="rounded-xl border border-hairline bg-panel p-5 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={headingId} className="font-mono text-sm font-bold text-fg break-all">
          {legacyKey}
        </h3>
        <Badge data-testid="storage-owner-state" className={className}>
          {label}
        </Badge>
      </div>
      <p className="text-xs text-fg-secondary">{text}</p>
      {updatedAt === null ? null : (
        <p className="text-xs text-fg-muted">
          {`Saved work: ${collectionsText(collections)}. Last change: ${timeText(updatedAt)}`}
        </p>
      )}
      {updatedAt === null && state !== "moved" ? (
        <p className="text-xs text-fg-muted">No saved work is left under this key.</p>
      ) : null}
      {claimants.length === 0 ? null : (
        <ul className="space-y-3">
          {claimants.map((claimant) => (
            <Claimant key={claimant.subject} legacyKey={legacyKey} claimant={claimant} onAsk={onAsk} />
          ))}
        </ul>
      )}
      {state === "unclaimed" || state === "reappeared" ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={DANGER_OUTLINE}
          aria-label={`Delete the saved work under ${legacyKey}`}
          onClick={() => onAsk({ action: "delete", entry })}
        >
          Delete
        </Button>
      ) : null}
    </section>
  );
}
