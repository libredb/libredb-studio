import { useState } from "react";
import { AdminLink } from "@/components/admin/AdminLink";
import { Time } from "@/components/admin/providers/screen-parts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { AskedFrom, GoingBack } from "@/hooks/use-going-back";
import type { HistoryLine, SettingsAnswer } from "@/lib/settings/answer";
import { versionSentence } from "@/lib/settings/screen-sentences";
import {
  doneText,
  goBackId,
  HISTORY_HEADING,
  HISTORY_UNREAD,
  isLineInForce,
  labelsOf,
  listedText,
} from "./history-texts";
import type { SettingTexts } from "./setting-texts";
import { LoadAgain } from "./SettingsNotices";

/** How many names a line shows before it is asked for the others. */
const NAMES_SHOWN = 3;

const QUIET_BUTTON = "border-hairline-strong dark:border-hairline-strong text-fg-secondary aria-disabled:opacity-50";

/**
 * Says that a version was gone back to, where that was asked, for as long as the newest version is the one of then and in
 * force. The element is there before the sentence, so that a screen reader reads it out.
 */
export function GoingBackNotice({
  answer,
  goingBack: { wentBack },
  from,
}: {
  answer: SettingsAnswer;
  goingBack: GoingBack;
  from: AskedFrom;
}) {
  const { state, version } = answer.record;
  const isShown = wentBack?.from === from && wentBack.version === version && state === "applied";
  return (
    <p aria-live="polite" className="text-sm text-success empty:absolute">
      {isShown && wentBack.sentence}
    </p>
  );
}

/**
 * The newest versions of the stored settings: who changed what and when, and the way back to each. It holds names of
 * settings and no value: those are in the preview a button opens.
 */
export function HistoryCard({
  answer,
  goingBack,
  isBusy,
  onReadAgain,
}: {
  answer: SettingsAnswer;
  goingBack: GoingBack;
  isBusy: boolean;
  onReadAgain: () => void;
}) {
  const { history, record, settings } = answer;
  const labels = labelsOf(settings);
  return (
    <section
      aria-labelledby={HISTORY_HEADING}
      className="divide-y divide-hairline rounded-xl border border-hairline bg-panel"
    >
      <div className="space-y-1 p-4">
        <h3 id={HISTORY_HEADING} tabIndex={-1} className="scroll-mt-4 text-sm font-semibold text-fg outline-none">
          History
        </h3>
        <p className="text-xs text-fg-secondary">
          Who changed the settings saved on this page, newest first. Go back shows what would change before anything is
          saved.
        </p>
        <GoingBackNotice answer={answer} goingBack={goingBack} from="history" />
      </div>
      {history === null && (
        <div className="space-y-2 p-4">
          <p className="text-sm text-fg-secondary">{HISTORY_UNREAD}</p>
          <LoadAgain isBusy={isBusy} onClick={onReadAgain} />
        </div>
      )}
      {history?.length === 0 && <p className="p-4 text-sm text-fg-secondary">Nothing was saved here yet.</p>}
      {history !== null && history.length > 0 && (
        <>
          <ol className="divide-y divide-hairline">
            {history.map((line) => (
              <VersionLine
                key={line.version}
                line={line}
                labels={labels}
                isInForce={isLineInForce(line, record)}
                isBusy={isBusy}
                onGoBack={() => goingBack.open(line.version, "history")}
              />
            ))}
          </ol>
          <p className="p-4 text-xs text-fg-tertiary">
            {[listedText(history), "A version never holds a key. Refused attempts are under "]
              .filter(Boolean)
              .join(" ")}
            <AdminLink to="audit" className="text-brand underline underline-offset-4 hover:text-brand-bright">
              Audit
            </AdminLink>
            .
          </p>
        </>
      )}
    </section>
  );
}

function VersionLine({
  line,
  labels,
  isInForce,
  isBusy,
  onGoBack,
}: {
  line: HistoryLine;
  labels: SettingTexts;
  isInForce: boolean;
  isBusy: boolean;
  onGoBack: () => void;
}) {
  const { version, state, by, at } = line;
  if (state !== "genuine") {
    return <li className="p-4 text-sm break-words text-fg-secondary">{versionSentence(state, version)}</li>;
  }
  return (
    <li className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start">
      <div className="flex shrink-0 items-center gap-2 sm:w-40">
        <span className="text-sm font-medium text-fg">{`Version ${version}`}</span>
        {isInForce && (
          <Badge variant="outline" className="border-hairline-strong text-xs text-fg-tertiary">
            In force
          </Badge>
        )}
      </div>
      <div className="min-w-0 flex-1 space-y-2">
        <p className="text-sm break-words text-fg-secondary">
          {`${doneText(line)} `}
          <bdi className="font-medium text-fg">{by}</bdi>
          {" on "}
          {at !== null && <Time iso={at} />}
        </p>
        <ChangedNames line={line} labels={labels} />
      </div>
      {!isInForce && (
        <Button
          id={goBackId("history", version)}
          type="button"
          variant="outline"
          size="sm"
          aria-label={`Go back to version ${version}`}
          aria-disabled={isBusy}
          className={`${QUIET_BUTTON} self-start`}
          onClick={() => !isBusy && onGoBack()}
        >
          Go back
        </Button>
      )}
    </li>
  );
}

function ChangedNames({ line: { version, changed }, labels }: { line: HistoryLine; labels: SettingTexts }) {
  const [isOpen, setIsOpen] = useState(false);
  if (changed.length === 0) return <p className="text-xs text-fg-tertiary">No value changed.</p>;
  const more = changed.length - NAMES_SHOWN;
  return (
    <div className="space-y-1">
      {(isOpen ? changed : changed.slice(0, NAMES_SHOWN)).map((name) => (
        <p key={name} className="flex flex-wrap items-baseline gap-x-2 text-xs">
          {Object.hasOwn(labels, name) && <span className="text-fg">{labels[name]}</span>}
          <code className="font-mono break-all text-fg-tertiary">{name}</code>
        </p>
      ))}
      {more > 0 && (
        <button
          type="button"
          aria-expanded={isOpen}
          aria-label={
            isOpen ? `Show fewer settings of version ${version}` : `Show ${more} more settings of version ${version}`
          }
          className="rounded-sm text-xs text-brand hover:underline focus-visible:ring-2 focus-visible:ring-brand/60 focus-visible:outline-none"
          onClick={() => setIsOpen(!isOpen)}
        >
          {isOpen ? "Show fewer" : `Show ${more} more`}
        </button>
      )}
    </div>
  );
}
