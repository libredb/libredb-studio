import { useId } from "react";
import { CopyButton } from "@/components/copy-button";
import { renderProse } from "@/components/rich-text";
import { Button } from "@/components/ui/button";
import { BUTTONS, changeBody, OPEN_NAMES, QUERY_HEADINGS, REFUSED_BY_ENGINE_CHECK } from "./copy";
import { FactLines, Quoted } from "./Notice";
import { type ReplaceAction, ReplaceButton } from "./ReplaceButton";
import type { AgentQueryEffect, AgentTurnQuery } from "./turn-types";

/** A query's text exactly as it is, wider lines scrolling inside their own box. */
export function QueryText({ statement }: { readonly statement: string }) {
  return (
    <pre className="max-h-64 overflow-auto whitespace-pre rounded bg-sunken p-2 font-mono text-xs text-fg-secondary">
      {statement}
    </pre>
  );
}

/** What can be done with a query: it goes into a tab of its own, where a person runs it, or onto the clipboard. */
export function QueryButtons({
  statement,
  effect,
  replace,
  onOpenInTab,
}: {
  readonly statement: string;
  readonly effect: AgentQueryEffect;
  readonly replace?: ReplaceAction;
  readonly onOpenInTab?: (statement: string) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {replace !== undefined && <ReplaceButton {...replace} />}
      {onOpenInTab !== undefined && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 px-2.5 text-xs"
          aria-label={OPEN_NAMES[effect]}
          onClick={() => onOpenInTab(statement)}
        >
          {BUTTONS.openInNewTab}
        </Button>
      )}
      <CopyButton text={statement} testId="agent-query-copy" label={BUTTONS.copy} className="h-7 text-xs" />
    </div>
  );
}

/** A query the model wrote and nobody ran, headed by what the server's classifier says it does. */
export function QueryCard({
  query,
  connection,
  replace,
  onOpenInTab,
}: {
  readonly query: AgentTurnQuery;
  readonly connection: string;
  /** Present while the query can take the place of what the question carried from the editor. */
  readonly replace?: ReplaceAction;
  readonly onOpenInTab?: (statement: string) => void;
}) {
  const heading = useId();
  const { statement, effect, reason, refusal, opens, facts } = query;
  return (
    <div className="space-y-1.5" data-testid="agent-query-card">
      <fieldset aria-labelledby={heading} className="min-w-0 space-y-2 rounded-md border border-hairline-strong p-2.5">
        <p
          id={heading}
          className={effect === "read" ? "text-xs text-fg-secondary" : "text-xs font-medium text-warning-bright"}
        >
          {QUERY_HEADINGS[effect]}
        </p>
        {reason !== null && <div className="space-y-1 break-words">{renderProse(reason, { size: "reading" })}</div>}
        <QueryText statement={statement} />
        {refusal !== null && (
          <div className="text-xs text-fg-secondary">
            {REFUSED_BY_ENGINE_CHECK}
            <Quoted>{refusal}</Quoted>
          </div>
        )}
        {effect === "change" && opens && onOpenInTab !== undefined && (
          <p className="text-xs text-fg-secondary">{changeBody(connection)}</p>
        )}
        <QueryButtons
          statement={statement}
          effect={effect}
          replace={replace}
          onOpenInTab={opens ? onOpenInTab : undefined}
        />
      </fieldset>
      <FactLines facts={facts} />
    </div>
  );
}
