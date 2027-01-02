import { LoadAgain, BOX } from "@/components/admin/settings/SettingsNotices";
import { Time } from "@/components/admin/providers/screen-parts";
import type { EnginesNotice } from "@/hooks/use-engines";
import type { EnginesAnswer } from "@/lib/provider-install/engines-answer-types";
import { readOnlySentence } from "@/lib/provider-install/engines-sentences";
import { cn } from "@/lib/utils";
import { unreadLists } from "./engines-model";
import { headingText, missingTexts, neutralTexts, type TonedText, variableTexts, waitingTexts } from "./engines-texts";

const WARNING = "border-warning-tint/25 bg-warning-tint/10 text-warning";
const DANGER = "border-danger-tint/20 bg-danger-tint/10 text-danger";
const NEUTRAL = "border-hairline-strong bg-panel text-fg-secondary";

const TONES: Readonly<Record<TonedText["tone"], string>> = { warning: WARNING, danger: DANGER };

function Box({ className, label, lines }: { className: string; label: string; lines: readonly string[] }) {
  return (
    <section aria-label={label} className={cn(BOX, className)}>
      {/* By place: two lines can have the same words. */}
      {lines.map((line, index) => (
        <p key={index}>{line}</p>
      ))}
    </section>
  );
}

/** The line under the heading: how many engines are in use, or why nothing can be chosen here; none while a notice says it. */
export function EnginesIntro({ answer }: { answer: EnginesAnswer }) {
  const { access } = answer;
  if (waitingTexts(answer).length > 0) return null;
  // The danger line of an empty list says it all.
  if (variableTexts(answer).some(({ tone }) => tone === "danger")) return null;
  const isUnreadable = !access.writable && access.reason === "choice-unreadable";
  const text = access.writable || isUnreadable ? headingText(answer) : readOnlySentence(access, answer);
  return <p className="text-sm break-words text-fg-secondary">{text}</p>;
}

/** What holds for the engines in use now: what is wrong, what waits for a restart, and what is worth knowing. */
export function EnginesNotices({ answer }: { answer: EnginesAnswer }) {
  const { access } = answer;
  const waiting = waitingTexts(answer);
  const neutral = neutralTexts(answer);
  // With a proposal it is said beside that.
  const isProposing = access.writable && answer.saved === null;
  const unread = isProposing && !answer.rows.some(({ proposed }) => proposed) ? missingTexts(unreadLists(answer)) : [];
  return (
    <>
      {!access.writable && access.reason === "choice-unreadable" && (
        <Box className={DANGER} label="The saved choice" lines={[readOnlySentence(access, answer)]} />
      )}
      {variableTexts(answer).map(({ tone, text }) => (
        <Box key={text} className={TONES[tone]} label="LIBREDB_ENABLED_PROVIDERS" lines={[text]} />
      ))}
      {unread.length > 0 && <Box className={WARNING} label="Connections that could not be read" lines={unread} />}
      {waiting.length > 0 && <Box className={WARNING} label="Waits for a restart" lines={waiting} />}
      {neutral.length > 0 && <Box className={NEUTRAL} label="Worth knowing" lines={neutral} />}
    </>
  );
}

/**
 * What became of a request, beside what made it. The element is there before the sentence, so that a screen reader reads
 * it out. While it is empty it takes no room, but it is not hidden, which would take it from the screen reader too.
 */
export function EnginesOutcome({
  notice,
  isBusy,
  onReadAgain,
}: {
  notice: EnginesNotice | null;
  isBusy: boolean;
  onReadAgain: () => void;
}) {
  const again = <LoadAgain isBusy={isBusy} onClick={() => !isBusy && onReadAgain()} />;
  return (
    <div aria-live="polite" className="space-y-2 text-sm break-words empty:absolute">
      {notice?.kind === "saved" && <p className="text-success">{notice.sentence}</p>}
      {notice?.kind === "failed" && <p className="text-danger">{`Not saved: ${notice.sentence}`}</p>}
      {notice?.kind === "unknown" && (
        <>
          <p className="text-danger">{`Studio cannot tell whether the choice was saved: ${notice.sentence}`}</p>
          {again}
        </>
      )}
      {notice?.kind === "unread" && (
        <>
          <p className="text-danger">{`The engines could not be read again: ${notice.sentence}`}</p>
          {again}
        </>
      )}
      {notice?.kind === "moved" && (
        <>
          <p className="text-warning">
            {notice.newest.author === null || notice.newest.createdAt === null ? (
              `Not saved. Version ${notice.newest.version} was saved after this page was read.`
            ) : (
              <>
                {"Not saved. "}
                <bdi>{notice.newest.author}</bdi>
                {` saved version ${notice.newest.version} at `}
                <Time iso={notice.newest.createdAt} />
                {", after this page was read."}
              </>
            )}
            {" Load it, then make your change again."}
          </p>
          {again}
        </>
      )}
    </div>
  );
}
