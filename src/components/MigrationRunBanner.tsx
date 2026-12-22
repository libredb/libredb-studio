"use client";

import React from "react";
import { CheckCircle2, LoaderCircle, TriangleAlert } from "lucide-react";
import { BoundedMessage } from "@/components/BoundedMessage";
import { Button } from "@/components/ui/button";
import type { MigrationRun } from "@/hooks/use-studio-migration";
import type { MigrationPlace } from "@/lib/schema-diff/apply-migration";
import type { MigrationStatementError } from "@/lib/schema-diff/migration-execution-types";
import { cn } from "@/lib/utils";

/** "Database: shop, Schema: dbo": the containers a migration changes, as the confirmation and its end both say them. */
export function placesText(places: readonly MigrationPlace[]): string {
  return places.map(({ label, names }) => `${label}: ${names.join(", ")}`).join(", ");
}

const RUNNING = "bg-fill text-fg-secondary";
const DONE = "bg-hue-emerald-tint/10 text-hue-emerald";
const FAILED = "bg-warning-tint/10 text-warning";
const UNCERTAIN = "bg-hue-red-tint/10 text-danger";

/** What the banner leads with, and how it looks. */
function headlineOf({ outcome }: MigrationRun): { readonly text: string; readonly tone: string } {
  if (outcome === null) return { text: "Applying the migration...", tone: RUNNING };
  if (outcome.kind === "refused") return { text: "The migration was not applied: nothing was run.", tone: FAILED };
  if (outcome.kind === "unknown") {
    const text =
      "Studio does not know whether the migration was applied. Compare the refreshed schema before applying it again.";
    return { text, tone: UNCERTAIN };
  }
  const { message, status } = outcome.result;
  if (status === "applied") return { text: message, tone: DONE };
  const unresolved = status === "interrupted" || status === "rollback_failed";
  return { text: message, tone: unresolved ? UNCERTAIN : FAILED };
}

/** One statement of the migration on one line, without the comments the generator heads it with. The title is all of it. */
function StatementLine({ number, sql }: { number: number; sql: string }) {
  const statement = sql.replace(/^(?:\s*--[^\n]*\n)+/, "").replace(/\s+/g, " ");
  return (
    <span className="block truncate font-mono text-[0.6875rem] text-fg-secondary" title={sql}>
      {`${number}. ${statement}`}
    </span>
  );
}

/** A statement that failed, or whose end is not known, with what the database said about it. */
function StatementFailure({ index, sql, error }: MigrationStatementError) {
  return (
    <div data-testid="schema-diff-migration-failure">
      <StatementLine number={index + 1} sql={sql} />
      <BoundedMessage message={error} />
    </div>
  );
}

/**
 * How the last migration on the open connection went: while it runs, and then until it is dismissed. Its statements are
 * those of the plan that was confirmed, since the migration on screen is written again from the schema it left.
 */
export function MigrationRunBanner({ run, onDismiss }: { run: MigrationRun; onDismiss: () => void }) {
  const { plan, outcome } = run;
  const { text, tone } = headlineOf(run);
  const result = outcome?.kind === "result" ? outcome.result : null;
  const succeeded = result?.status === "applied";
  const Icon = outcome === null ? LoaderCircle : succeeded ? CheckCircle2 : TriangleAlert;
  const failures = result === null ? [] : [result.failedStatement ?? [], result.unansweredStatements].flat();
  // The COMMIT's, the BEGIN's and the ROLLBACK's own failures belong to no statement.
  const reasons = new Set(
    outcome?.kind === "refused" || outcome?.kind === "unknown"
      ? [outcome.message]
      : [failures.length === 0 ? result?.error : undefined, result?.rollback.error].filter((r) => r !== undefined),
  );
  const kept = succeeded || result === null ? [] : result.appliedStatements;

  return (
    <div
      data-testid="schema-diff-migration-result"
      className={cn("flex items-start gap-2 px-3 py-2 border-b border-hairline text-xs", tone)}
    >
      <Icon strokeWidth={1.5} className={cn("w-3.5 h-3.5 mt-0.5 shrink-0", outcome === null && "animate-spin")} />
      <div className="flex-1 min-w-0 space-y-1">
        <output className="block font-medium">{text}</output>
        {plan.places.length > 0 && <p className="text-fg-muted break-words">{placesText(plan.places)}</p>}
        {failures.map((failure) => (
          <StatementFailure key={failure.index} {...failure} />
        ))}
        {[...reasons].map((reason) => (
          <BoundedMessage key={reason} message={reason} />
        ))}
        {result?.status === "rollback_failed" && (
          <p>{"End the open transaction with ROLLBACK, above the editor, before you go on."}</p>
        )}
        {kept.length > 0 && (
          <div data-testid="schema-diff-migration-applied">
            <p>{`Applied before it stopped (${kept.length} of ${result?.statementCount}):`}</p>
            <div className="max-h-24 overflow-y-auto">
              {kept.map((index) => (
                <StatementLine key={index} number={index + 1} sql={plan.units[index]} />
              ))}
            </div>
          </div>
        )}
        {result !== null && <p className="font-mono text-fg-muted break-all">{`Ref: ${result.correlationId}`}</p>}
      </div>
      {outcome !== null && (
        <Button variant="ghost" size="sm" className="h-5 px-1.5 text-xs hover:text-fg-bright" onClick={onDismiss}>
          {"Dismiss"}
        </Button>
      )}
    </div>
  );
}
