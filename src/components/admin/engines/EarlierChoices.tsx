import { useState } from "react";
import { Time } from "@/components/admin/providers/screen-parts";
import { useKeptFocus } from "@/components/admin/settings/use-kept-focus";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { Engines } from "@/hooks/use-engines";
import { engineNames, engineTotal } from "@/lib/provider-install/engine-counts";
import { EnginesConfirm } from "./EnginesConfirm";
import { EnginesOutcome } from "./EnginesNotices";
import { canGoBackTo, changeOfGoingBack } from "./engines-model";
import { changeText, versionText } from "./engines-texts";

const HEADING = "earlier-choices-heading";

/** The choices saved so far, newest first, and the way back to each. Nothing is drawn before the first. */
export function EarlierChoices({ engines }: { engines: Engines }) {
  const { view, notice, running, readAgain, askToGoBack, goBack, hasTicks } = engines;
  const keepFocus = useKeptFocus(running !== null);
  const [asked, setAsked] = useState<number | null>(null);
  const [going, setGoing] = useState<number | null>(null);
  if (view.kind !== "ready" || view.answer.history.length === 0) return null;
  const { answer } = view;
  const { history, access, saved, rows } = answer;
  const isBusy = running !== null;

  function ask(version: number) {
    if (isBusy) return;
    setGoing(version);
    keepFocus(HEADING);
    askToGoBack(version, () => setAsked(version));
  }

  function lineOf(version: number) {
    return {
      isBusy,
      isGoing: running === "history" && going === version,
      onGoBack: canGoBackTo(answer, version) ? () => ask(version) : null,
    };
  }

  return (
    <section aria-labelledby={HEADING} className="divide-y divide-hairline rounded-xl border border-hairline bg-panel">
      <div className="space-y-1 p-4">
        <h2 id={HEADING} tabIndex={-1} className="text-sm font-semibold text-fg outline-none">
          Earlier choices
        </h2>
        {!access.writable && access.reason === "variable" && access.savesWithout && saved !== null && (
          <p className="text-sm break-words text-fg-secondary">
            {`Version ${saved.version} applies again when LIBREDB_ENABLED_PROVIDERS is removed.`}
          </p>
        )}
        <EnginesOutcome
          notice={notice?.at === "history" ? notice : null}
          isBusy={isBusy}
          onReadAgain={() => {
            keepFocus(HEADING);
            void readAgain("history");
          }}
        />
      </div>
      <ol className="divide-y divide-hairline">
        {history.map((line) =>
          "unreadable" in line ? (
            <li key={line.version} className="p-4 text-sm text-fg-secondary">
              {`Version ${line.version} cannot be read.`}
            </li>
          ) : (
            <Line
              key={line.version}
              title={`Version ${line.version}`}
              text={versionText(line, engineTotal(rows))}
              by={{ author: line.author, at: line.createdAt }}
              {...lineOf(line.version)}
            />
          ),
        )}
        <Line title="Before version 1" text="Every engine." by={null} {...lineOf(0)} />
      </ol>
      {asked !== null && (
        <EnginesConfirm
          answer={answer}
          goes={changeOfGoingBack(answer, asked).goes}
          action="Go back"
          title={asked === 0 ? "Go back to every engine?" : `Go back to version ${asked}?`}
          onCancel={() => setAsked(null)}
          onConfirm={() => {
            setAsked(null);
            keepFocus(HEADING);
            goBack(asked);
          }}
        >
          <p>
            {changeText(changeOfGoingBack(answer, asked), engineNames(rows)) || "The engines in use stay as they are."}
          </p>
          {hasTicks && <p>What you ticked and did not save is lost.</p>}
        </EnginesConfirm>
      )}
    </section>
  );
}

function Line({
  title,
  text,
  by,
  isBusy,
  isGoing,
  onGoBack,
}: {
  title: string;
  text: string;
  by: { readonly author: string; readonly at: string } | null;
  isBusy: boolean;
  isGoing: boolean;
  /** Null where there is no way back to it. */
  onGoBack: (() => void) | null;
}) {
  return (
    <li className="flex flex-col gap-2 p-4 sm:flex-row sm:items-start sm:gap-4">
      <span className="shrink-0 text-sm font-medium text-fg sm:w-36">{title}</span>
      <div className="min-w-0 flex-1 space-y-1">
        <p className="text-sm break-words text-fg-secondary">{text}</p>
        {by !== null && (
          <p className="text-xs break-words text-fg-tertiary">
            <bdi>{by.author}</bdi>
            {", "}
            <Time iso={by.at} />
          </p>
        )}
      </div>
      {onGoBack !== null && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={`Go back to ${title.charAt(0).toLowerCase()}${title.slice(1)}`}
          aria-disabled={isBusy}
          className="h-11 w-full shrink-0 border-hairline-strong dark:border-hairline-strong text-fg-secondary aria-disabled:opacity-50 sm:h-8 sm:w-auto"
          onClick={onGoBack}
        >
          {isGoing && <Spinner aria-hidden />}
          Go back
        </Button>
      )}
    </li>
  );
}
