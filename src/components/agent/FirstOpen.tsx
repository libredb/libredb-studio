import { Button } from "@/components/ui/button";
import type { AgentPermission } from "@/lib/agent/types";
import { boxPlaceholder, dataNotice, FIRST_OPEN, SUGGESTIONS } from "./copy";
import type { ModelWindowView } from "./use-model-window";
import { unreadWindow, windowOf } from "./WindowNotice";

/** What stands where the conversation will be: what to ask, and what leaves for the model when somebody does. */
export function FirstOpen({
  connection,
  table,
  permission,
  hasActivity,
  model,
  window,
  sendsColumnValues,
  onAsk,
}: {
  readonly connection: string;
  /** One of the database's tables, null where none is known. */
  readonly table: string | null;
  readonly permission: AgentPermission;
  /** Whether the server's activity can be read here. */
  readonly hasActivity: boolean;
  readonly model: string;
  readonly window: ModelWindowView;
  /** Whether a question that may read data sends the values of columns here. */
  readonly sendsColumnValues: boolean;
  /** Sends the suggestion. Left out while nothing can be sent. */
  readonly onAsk?: (question: string) => void;
}) {
  const suggestions = [
    ...(permission === "server-activity" ? [] : [SUGGESTIONS.contents]),
    ...(permission === "server-activity" || table === null ? [] : [SUGGESTIONS.newest(table)]),
    ...(hasActivity && permission !== "suggest-only" ? [SUGGESTIONS.health] : []),
  ];
  const unread = permission === "read-data" ? unreadWindow(window) : null;
  return (
    <div className="space-y-3" data-testid="agent-first-open">
      <div>
        <h3 className="break-words text-sm font-medium text-fg">{boxPlaceholder(connection, false)}</h3>
        <p className="text-sm text-fg-secondary">{FIRST_OPEN}</p>
      </div>
      {onAsk !== undefined && (
        <ul className="space-y-1.5">
          {suggestions.map((suggestion) => (
            <li key={suggestion}>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-auto w-full justify-start whitespace-normal break-words px-2.5 py-1.5 text-left font-normal"
                onClick={() => onAsk(suggestion)}
              >
                {suggestion}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {window.answer !== null && (
        <p className="break-words text-xs text-fg-secondary">
          {[dataNotice(model, permission, windowOf(window), sendsColumnValues), unread]
            .filter((sentence) => sentence !== null)
            .join(" ")}
        </p>
      )}
    </div>
  );
}
