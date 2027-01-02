import { Search } from "lucide-react";
import { useState } from "react";
import { BOX, LoadAgain } from "@/components/admin/settings/SettingsNotices";
import { useKeptFocus } from "@/components/admin/settings/use-kept-focus";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import type { Engines } from "@/hooks/use-engines";
import type { EnginesAnswer } from "@/lib/provider-install/engines-answer-types";
import { EngineRows } from "./EngineRows";
import { EnginesConfirm } from "./EnginesConfirm";
import { EnginesIntro, EnginesNotices, EnginesOutcome } from "./EnginesNotices";
import { countTicks, searchRows, stoppedConnections } from "./engines-model";
import { barText, shownText } from "./engines-texts";

export const ENGINES_HEADING = "engines-heading";
const SAVE_BUTTON = "engines-save";

/**
 * The choice of engines: which are in use, which are ticked, and the one button that saves the ticks as a new version.
 * It applies when Studio restarts, and the page says so until every running copy has done that.
 */
export function EnginesCard({ engines }: { engines: Engines }) {
  const { view, running, readAgain } = engines;
  const keepFocus = useKeptFocus(running !== null);
  return (
    <section aria-labelledby={ENGINES_HEADING} className="space-y-4">
      <div className="space-y-1">
        <h2 id={ENGINES_HEADING} tabIndex={-1} className="text-lg font-semibold text-fg outline-none">
          Engines
        </h2>
        {view.kind === "ready" && <EnginesIntro answer={view.answer} />}
      </div>
      {view.kind === "loading" && (
        <p aria-busy="true" className="rounded-xl border border-hairline bg-panel p-4 text-sm text-fg-secondary">
          Reading the engines...
        </p>
      )}
      {view.kind === "failed" && (
        <div role="alert" className={`${BOX} border-danger-tint/20 bg-danger-tint/10 text-danger`}>
          <p>{`The engines could not be read: ${view.sentence}`}</p>
          <LoadAgain
            isBusy={running !== null}
            onClick={() => {
              keepFocus(ENGINES_HEADING);
              void readAgain("card");
            }}
          />
        </div>
      )}
      {view.kind === "ready" && (
        <>
          <EnginesNotices answer={view.answer} />
          <Choice engines={engines} answer={view.answer} keepFocus={keepFocus} />
        </>
      )}
    </section>
  );
}

function Choice({
  engines,
  answer,
  keepFocus,
}: {
  engines: Engines;
  answer: EnginesAnswer;
  keepFocus: (...ids: readonly string[]) => void;
}) {
  const [query, setQuery] = useState("");
  const [isAsking, setIsAsking] = useState(false);
  const { ticks, tick, running } = engines;
  const isSearch = query.trim() !== "";
  const found = searchRows(answer.rows, query);
  const hits = answer.rows.filter((row) => found.has(row.package));

  return (
    <div className="rounded-xl border border-hairline bg-panel">
      <div className="flex flex-col gap-2 border-b border-hairline p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative w-full sm:max-w-md">
          <Search aria-hidden className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-fg-muted" />
          <Input
            type="search"
            value={query}
            aria-label="Search engines or compatible products"
            placeholder="Search engines or compatible products"
            className="h-11 pl-9 sm:h-9"
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <p aria-live="polite" className="shrink-0 text-xs text-fg-secondary">
          {shownText(answer.rows, hits, isSearch)}
        </p>
      </div>
      <div className="divide-y divide-hairline">
        <EngineRows answer={answer} ticks={ticks} found={found} onTick={tick} />
      </div>
      {hits.length === 0 && (
        <p className="p-4 text-sm break-words text-fg-secondary">
          {`No engine or compatible product matches "${query.trim()}".`}
        </p>
      )}
      {answer.access.writable ? (
        <SaveBar
          engines={engines}
          answer={answer}
          keepFocus={keepFocus}
          onAsk={() => setIsAsking(true)}
          isSaving={running === "card"}
        />
      ) : (
        engines.notice?.at === "card" && (
          <div className="border-t border-hairline p-4">
            <EnginesOutcome
              notice={engines.notice}
              isBusy={running !== null}
              onReadAgain={() => void engines.readAgain("card")}
            />
          </div>
        )
      )}
      {isAsking && (
        <EnginesConfirm
          answer={answer}
          goes={countTicks(answer, ticks).change.goes}
          action="Save"
          onCancel={() => setIsAsking(false)}
          onConfirm={() => {
            setIsAsking(false);
            engines.save();
          }}
        />
      )}
    </div>
  );
}

/** What the ticks would change, and the button that saves them, in sight wherever the page is scrolled. */
function SaveBar({
  engines,
  answer,
  keepFocus,
  onAsk,
  isSaving,
}: {
  engines: Engines;
  answer: EnginesAnswer;
  keepFocus: (...ids: readonly string[]) => void;
  /** Asks first, where the save stops a connection that opens today. */
  onAsk: () => void;
  isSaving: boolean;
}) {
  const { ticks, running } = engines;
  const notice = engines.notice?.at === "card" ? engines.notice : null;
  const counts = countTicks(answer, ticks);
  const { comes, goes } = counts.change;
  const isFirst = answer.saved === null;
  const isChange = isFirst || comes.length + goes.length > 0;
  // Over somebody else's choice and over one nobody can tell of the page is read first.
  const isOpen = notice?.kind === "moved" || notice?.kind === "unknown";
  const canSave = counts.hasUsable && isChange && running === null && !isOpen;

  function save() {
    if (!canSave) return;
    if (stoppedConnections(answer, goes).length > 0) onAsk();
    else engines.save();
  }

  function readAgain() {
    keepFocus(SAVE_BUTTON);
    if (notice?.kind === "moved") engines.takeNewest();
    else void engines.readAgain("card");
  }

  return (
    <div className="sticky bottom-0 z-10 space-y-2 rounded-b-xl border-t border-hairline bg-surface p-4">
      <EnginesOutcome notice={notice} isBusy={running !== null} onReadAgain={readAgain} />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p id={`${SAVE_BUTTON}-change`} className="min-w-0 text-sm break-words text-fg-secondary">
          {barText(counts, isFirst)}
        </p>
        {/* Not `disabled`, so that the keyboard stays on it after a save. */}
        <Button
          id={SAVE_BUTTON}
          type="button"
          aria-describedby={`${SAVE_BUTTON}-change`}
          aria-disabled={!canSave}
          className="h-11 w-full shrink-0 bg-brand-solid text-white hover:bg-brand-solid-hover aria-disabled:cursor-default aria-disabled:opacity-50 sm:h-9 sm:w-auto"
          onClick={save}
        >
          {isSaving && <Spinner aria-hidden />}
          Save
        </Button>
      </div>
    </div>
  );
}
