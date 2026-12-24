import { useId } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import type { EnvironmentCopying, OpenCopy } from "@/hooks/use-environment-copy";
import type { SettingsAnswer } from "@/lib/settings/answer";
import { type CopyLine, type CopyRow, copyLines, isPlace, KEY, placesBehindTheKey } from "./copy-choices";
import { meaning } from "./SettingField";
import { LoadAgain, SignInElsewhere } from "./SettingsNotices";
import { SignInAgain } from "./SignInAgain";
import { isFocusLost } from "./use-kept-focus";

const inWords = ({ control }: CopyRow, text: string) => (control === null ? null : meaning(control, text)) ?? text;

function valueText(row: CopyRow): string {
  if (row.secret) return "Set";
  return row.value === null ? "Not shown, because it may hold a password or a key." : inWords(row, row.value);
}

/** What the copy replaces, or null where it replaces nothing. */
function replacedText(row: CopyRow): string | null {
  if (row.copy.stored !== "other") return null;
  if (row.secret) return "Replaces the saved key.";
  const held = row.stored?.held ?? null;
  return held === null ? "Replaces another saved value." : `Replaces the saved value: ${inWords(row, held)}.`;
}

/** What a line says beside its value; a warning where it stays or something is lost. */
interface Note {
  readonly text: string;
  readonly isWarning?: boolean;
}

function notesOf(line: CopyLine, lines: readonly CopyLine[], settings: SettingsAnswer["settings"]): Note[] {
  const { row, isChosen } = line;
  if (row.copy.stored === "same") return [{ text: "Studio holds the same value." }];
  if (row.copy.problem !== null) return [{ text: row.copy.problem, isWarning: true }];
  if (line.needsSignIn) return [{ text: "Needs a recent sign-in." }];
  const key = lines.find((other) => other.row.name === KEY);
  const replaced = replacedText(row);
  const notes: Note[] = replaced === null ? [] : [{ text: replaced }];
  if (line.goesWithTheKey) notes.push({ text: `Goes with ${KEY}.` });
  if (isPlace(row) && key !== undefined && !key.isChosen && key.row.copy.stored !== "same") {
    notes.push({ text: `Its line has to stay for as long as ${KEY} is not copied.` });
  }
  if (row.name === KEY) {
    for (const { name } of placesBehindTheKey(settings)) {
      const text = isChosen
        ? `The saved ${name} is removed, because the key in the environment is used without it.`
        : `Left out, because a copy of it removes the saved ${name}.`;
      notes.push({ text, isWarning: isChosen });
    }
  }
  return notes;
}

/**
 * The choice of what is copied from the environment into Studio, and the button that does it. While that runs the
 * dialog stays, so that what became of it is said here.
 */
export function CopyDialog({
  open,
  answer,
  copying,
  isBusy,
  hasDrafts,
}: {
  open: OpenCopy;
  answer: SettingsAnswer;
  copying: EnvironmentCopying;
  /** Whether a request of the page runs. */
  isBusy: boolean;
  hasDrafts: boolean;
}) {
  const { rows, takenOut, running, said, next } = open;
  const { settings, signedInRecently } = answer;
  const lines = copyLines(rows, takenOut, signedInRecently);
  const chosen = lines.filter(({ isChosen }) => isChosen).map(({ row }) => row);
  const isSignedOut = next === "sign-in";
  const isSending = running === "send";
  const canCopy = chosen.length > 0 && !isBusy && !isSignedOut;
  const closed = lines.filter(({ needsSignIn }) => needsSignIn).map(({ row }) => row.label);
  const isKeyKept = settings.some(({ name, stored }) => name === KEY && stored !== null);
  const mayLoseKey = isKeyKept && chosen.some(isPlace) && !chosen.some(({ name }) => name === KEY);

  function giveFocusBack(event: Event) {
    event.preventDefault();
    for (const id of copying.focusAfter()) {
      if (!isFocusLost()) return;
      document.getElementById(id)?.focus();
    }
  }

  return (
    <Dialog open onOpenChange={(isOpen) => !isOpen && !isSending && copying.close()}>
      <DialogContent
        showCloseButton={false}
        className="max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] border-hairline-strong bg-surface sm:max-w-2xl"
        onCloseAutoFocus={giveFocusBack}
      >
        <DialogHeader className="text-left">
          <DialogTitle className="text-fg">Copy to Studio</DialogTitle>
          <DialogDescription className="break-words text-fg-tertiary">
            A line in the environment wins over Studio's store, so nothing changes on this server until you delete the
            lines and restart Studio. The copied values are used then.
          </DialogDescription>
        </DialogHeader>
        <section
          aria-label="What is copied"
          aria-busy={running === "look"}
          // The keyboard scrolls it, which not every browser gives a box that scrolls.
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
          tabIndex={0}
          className="min-h-0 space-y-4 overflow-y-auto rounded-sm text-sm text-fg-secondary outline-none focus-visible:ring-2 focus-visible:ring-brand/60"
        >
          <div aria-live="polite" className="empty:absolute">
            {said !== null && <p className="break-words text-warning">{said}</p>}
          </div>
          {next === "look-again" && <LoadAgain isBusy={running !== null} onClick={() => void copying.lookAgain()} />}
          {isSignedOut && <SignInElsewhere onBack={() => void copying.lookAgain()} />}
          {hasDrafts && <p>What you typed and did not save is not part of this, and stays on the cards.</p>}
          {closed.length > 0 && !isSignedOut && (
            <SignInAgain
              sentence={`Copying these needs a sign-in from the last 10 minutes: ${closed.join(", ")}.`}
              onSignedOut={copying.signedOut}
              onBack={() => void copying.lookAgain()}
            />
          )}
          {mayLoseKey && (
            <p className="text-warning">
              The saved key is removed if it was typed for another provider or address than the ones in the environment.
            </p>
          )}
          {rows.length === 0 ? (
            <p>None of these variables is in the environment any more.</p>
          ) : (
            <ul className="divide-y divide-hairline rounded-lg border border-hairline bg-panel">
              {lines.map((line) => (
                <Line
                  key={line.row.name}
                  line={line}
                  notes={notesOf(line, lines, settings)}
                  onToggle={() => copying.toggle(line.row.name)}
                />
              ))}
            </ul>
          )}
        </section>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            aria-disabled={isSending}
            className="border-hairline-strong text-fg-tertiary aria-disabled:opacity-50 dark:border-hairline-strong"
            onClick={() => !isSending && copying.close()}
          >
            Cancel
          </Button>
          <Button
            type="button"
            aria-disabled={!canCopy}
            className="bg-brand-solid text-white hover:bg-brand-solid-hover aria-disabled:cursor-default aria-disabled:opacity-50"
            onClick={() => canCopy && copying.copy(chosen.map(({ name }) => name))}
          >
            {isSending && <Spinner aria-hidden />}
            Copy to Studio
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Line({ line, notes, onToggle }: { line: CopyLine; notes: readonly Note[]; onToggle: () => void }) {
  const { row, isChosen, isOpen } = line;
  const id = useId();
  return (
    <li className="flex items-start gap-3 p-3">
      <Checkbox
        id={id}
        checked={isChosen}
        disabled={!isOpen}
        aria-describedby={`${id}-about`}
        className="mt-0.5 border-hairline-strong"
        onCheckedChange={onToggle}
      />
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <label htmlFor={id} className="font-medium break-words text-fg">
            {row.label}
          </label>
          <code className="font-mono text-xs break-all text-fg-tertiary">{row.name}</code>
        </div>
        <div id={`${id}-about`} className="space-y-1 text-xs">
          <p className="break-words">{valueText(row)}</p>
          {notes.map(({ text, isWarning = false }) => (
            <p key={text} className={isWarning ? "break-words text-warning" : "break-words"}>
              {text}
            </p>
          ))}
        </div>
      </div>
    </li>
  );
}
