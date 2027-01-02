import { useId } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import type { EngineRow, EnginesAnswer } from "@/lib/provider-install/engines-answer-types";
import { cn } from "@/lib/utils";
import { connectionCounts, drawsTicks, groupRows, isTicked, type Ticks, unreadLists } from "./engines-model";
import { GROUP_TITLES, missingTexts, proposalText, rowTexts } from "./engines-texts";

/**
 * The engines in their two groups, each package one row with a tick. Which group a row is in comes from the answer alone,
 * so a tick moves nothing under the pointer. `found` holds the rows of a search, each with the product that found it.
 */
export function EngineRows({
  answer,
  ticks,
  found,
  onTick,
}: {
  answer: EnginesAnswer;
  ticks: Ticks;
  found: ReadonlyMap<string, string | null>;
  onTick: (row: EngineRow, isOn: boolean) => void;
}) {
  const id = useId();
  const counts = connectionCounts(answer);
  return groupRows(answer).map(({ kind, rows }) => {
    const shown = rows.filter((row) => found.has(row.package));
    if (shown.length === 0) return null;
    return (
      <section key={kind} aria-labelledby={`${id}-${kind}`} className="space-y-2 p-4">
        <h3 id={`${id}-${kind}`} className="text-sm font-semibold text-fg">
          {GROUP_TITLES[kind]}
        </h3>
        {kind === "proposed" && (
          <div className="space-y-1 text-xs break-words">
            <p className="text-fg-secondary">{proposalText(answer)}</p>
            {missingTexts(unreadLists(answer)).map((text) => (
              <p key={text} className="text-warning">
                {text}
              </p>
            ))}
          </div>
        )}
        <ul className="grid grid-cols-1 gap-x-4 sm:grid-cols-2 lg:grid-cols-3">
          {shown.map((row) => (
            <li key={row.package} className="min-w-0">
              <Row
                row={row}
                notes={[...rowTexts(answer, row, counts), found.get(row.package)].filter(isText)}
                isOn={drawsTicks(answer) ? isTicked(answer, ticks, row) : null}
                // What no save changes: a refused package, and everything where the choice is not made here.
                isOff={!answer.access.writable || row.state === "refused"}
                onTick={(isOn) => onTick(row, isOn)}
              />
            </li>
          ))}
        </ul>
      </section>
    );
  });
}

const isText = (text: string | null | undefined): text is string => typeof text === "string";

/** One package: its engines by name, what there is to know of them, and the tick both are the label of. */
function Row({
  row,
  notes,
  isOn,
  isOff,
  onTick,
}: {
  row: EngineRow;
  notes: readonly string[];
  /** Null where nobody can say whether it is chosen, and no tick is drawn. */
  isOn: boolean | null;
  isOff: boolean;
  onTick: (isOn: boolean) => void;
}) {
  const id = useId();
  const words = (
    <span className="min-w-0 flex-1 text-sm break-words text-fg">
      <span className="mr-1">{row.engines.map(({ name }) => name).join(", ")}</span>
      {notes.length > 0 && (
        <>
          {" "}
          <span className="inline-block text-xs text-fg-tertiary">{notes.join(", ")}</span>
        </>
      )}
    </span>
  );
  const line = "flex min-h-11 items-center gap-3 rounded-md px-2 py-2";
  if (isOn === null) return <p className={line}>{words}</p>;
  return (
    <label htmlFor={id} className={cn(line, isOff ? "cursor-default" : "cursor-pointer hover:bg-fill")}>
      <Checkbox
        id={id}
        checked={isOn}
        disabled={isOff}
        // Keeps it clear of the bar at the bottom when the keyboard comes to it.
        className="scroll-mb-32 border-fg-muted"
        onCheckedChange={(next) => onTick(next === true)}
      />
      {words}
    </label>
  );
}
