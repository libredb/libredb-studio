import { Time } from "@/components/admin/providers/screen-parts";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { AskedVersion, GoingBack } from "@/hooks/use-going-back";
import type { RevertChange, RevertPreview, SettingRow, SettingsAnswer } from "@/lib/settings/answer";
import { goBackId } from "./history-texts";
import { meaning, SWITCH } from "./SettingField";
import { LoadAgain, SignInElsewhere } from "./SettingsNotices";
import { SignInAgain } from "./SignInAgain";
import { isFocusLost } from "./use-kept-focus";

/**
 * What going back to a version would change, and the button that does it. While that runs the dialog stays, so that what
 * became of it is said here.
 */
export function RevertDialog({
  asked,
  answer,
  goingBack,
  hasDrafts,
  focusAfter,
}: {
  asked: AskedVersion;
  answer: SettingsAnswer;
  goingBack: GoingBack;
  hasDrafts: boolean;
  /** The ids that get the keyboard afterwards where the button that opened the dialog is gone. */
  focusAfter: readonly string[];
}) {
  const { version, from, preview, running, said, next } = asked;
  const isRefused = answer.record.state === "refused";
  // Over a record that is not in force the same values are a decision too: they are in force afterwards.
  const canGoBack =
    preview !== null && Object.keys(preview.problems).length === 0 && (preview.changes.length > 0 || isRefused);
  const needsSignIn = canGoBack && preview.needsRecentSignIn && !answer.signedInRecently;
  const isSignedOut = next === "sign-in";
  const isSending = running === "send";

  function giveFocusBack(event: Event) {
    event.preventDefault();
    for (const id of [goBackId(from, version), ...focusAfter]) {
      if (!isFocusLost()) return;
      document.getElementById(id)?.focus();
    }
  }

  return (
    <AlertDialog open onOpenChange={(open) => !open && !isSending && goingBack.close()}>
      <AlertDialogContent
        className="max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] border-hairline-strong bg-surface sm:max-w-2xl"
        onCloseAutoFocus={giveFocusBack}
      >
        <AlertDialogHeader className="text-left">
          <AlertDialogTitle className="text-fg">{`Go back to version ${version}?`}</AlertDialogTitle>
          <AlertDialogDescription className="break-words text-fg-tertiary">
            {preview !== null && (
              <>
                {`Version ${version} was saved by ${preview.by} on `}
                <Time iso={preview.at} />
                {". "}
              </>
            )}
            Going back saves its values as a new version. Every version stays in the history.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <section
          aria-label="What changes"
          aria-busy={running === "look"}
          // The keyboard scrolls it, which not every browser gives a box that scrolls.
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
          tabIndex={0}
          className="min-h-0 space-y-4 overflow-y-auto rounded-sm text-sm text-fg-secondary outline-none focus-visible:ring-2 focus-visible:ring-brand/60"
        >
          <div aria-live="polite" className="space-y-2 empty:absolute">
            {running === "look" && preview === null && <p>Reading what would change</p>}
            {said !== null && <p className="break-words text-warning">{said}</p>}
          </div>
          {next === "look-again" && <LoadAgain isBusy={running !== null} onClick={goingBack.lookAgain} />}
          {isSignedOut && <SignInElsewhere onBack={goingBack.lookAgain} />}
          {canGoBack && hasDrafts && (
            <p>What you typed and did not save stays on the cards, as a change to the new version.</p>
          )}
          {needsSignIn && !isSignedOut && (
            <SignInAgain onSignedOut={goingBack.signedOut} onBack={goingBack.lookAgain} />
          )}
          {/* Last, since its list can be longer than the screen. */}
          {preview !== null && <Preview preview={preview} answer={answer} />}
        </section>
        <AlertDialogFooter>
          <AlertDialogCancel
            type="button"
            aria-disabled={isSending}
            className="border-hairline-strong dark:border-hairline-strong text-fg-tertiary aria-disabled:opacity-50"
          >
            {preview !== null && !canGoBack ? "Close" : "Cancel"}
          </AlertDialogCancel>
          {canGoBack && (
            <Button
              type="button"
              disabled={needsSignIn || isSignedOut}
              aria-disabled={running !== null}
              className="bg-brand-solid text-white hover:bg-brand-solid-hover aria-disabled:opacity-50"
              onClick={() => void goingBack.goBack()}
            >
              {isSending && <Spinner aria-hidden />}
              {`Go back to version ${version}`}
            </Button>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function Preview({ preview, answer }: { preview: RevertPreview; answer: SettingsAnswer }) {
  const { version, nowKnown, changes, problems } = preview;
  const isRefused = answer.record.state === "refused";
  const rowOf = (name: string) => answer.settings.find((row) => row.name === name);
  const refused = Object.entries(problems);
  const ofKey = keyText(preview, answer);

  if (changes.length === 0 && refused.length === 0 && !isRefused) return <p>This version holds what is stored now.</p>;
  return (
    <>
      {refused.length > 0 && (
        <div className="space-y-1 break-words text-danger">
          <p>
            {`Version ${version} cannot be put in force as it is. ${
              isRefused
                ? "Go back to another version, or decide otherwise about the stored settings."
                : "Set the values you want on the cards."
            }`}
          </p>
          <ul className="list-disc space-y-1 pl-5">
            {refused.map(([name, problem]) => (
              <li key={name}>{`${rowOf(name)?.label ?? name}: ${problem}`}</li>
            ))}
          </ul>
        </div>
      )}
      {refused.length === 0 && ofKey !== null && <p className="break-words">{ofKey}</p>}
      {!nowKnown && changes.length > 0 && (
        <p>{`Studio cannot read what is stored now, so these are the values of version ${version} alone.`}</p>
      )}
      {changes.length === 0 && (
        <p>
          {nowKnown
            ? "No value changes. A new version puts these values in force."
            : `Version ${version} holds no values: only the environment and the defaults apply then.`}
        </p>
      )}
      {changes.length > 0 && (
        <ul
          aria-label="Changed settings"
          className="divide-y divide-hairline rounded-lg border border-hairline bg-panel"
        >
          {changes.map((change) => (
            <Change key={change.name} change={change} row={rowOf(change.name)} version={version} nowKnown={nowKnown} />
          ))}
        </ul>
      )}
    </>
  );
}

/** What the AI model has for a key afterwards, or null where that is no question of this version. */
function keyText({ key, version, changes }: RevertPreview, { record, settings }: SettingsAnswer): string | null {
  if (key === "stays") return "The saved key of the AI model stays.";
  if (key === "removed") {
    const why =
      record.state === "refused"
        ? `Studio cannot tell that it was typed for the provider and address of version ${version}`
        : "it was typed for another provider or address";
    return `Going back removes the saved key of the AI model: ${why}. Type it again afterwards.`;
  }
  const ofModel = settings.filter(({ group }) => group === "ai");
  const isAboutModel = ofModel.some(({ name }) => changes.some((change) => change.name === name));
  const lacksKey = ofModel.some(({ secret, isSet }) => secret && !isSet);
  if (!isAboutModel || !lacksKey) return null;
  return "No key of the AI model is saved, and no version holds one. Type it afterwards if the model needs one.";
}

function Change({
  change,
  row,
  version,
  nowKnown,
}: {
  change: RevertChange;
  row: SettingRow | undefined;
  version: number;
  nowKnown: boolean;
}) {
  const { name, label, now, then, shown, lockedBy } = change;
  const hidden =
    label === null
      ? "This Studio does not know the setting, so its value is not shown."
      : "Its value is not shown, because it may hold a password or a key.";
  return (
    <li className="space-y-2 p-3">
      <div className="flex flex-wrap items-baseline gap-x-2">
        {label !== null && <span className="font-medium break-words text-fg">{label}</span>}
        <code className="font-mono text-xs break-all text-fg-tertiary">{name}</code>
      </div>
      {shown ? (
        <dl className="grid gap-2 sm:grid-cols-2">
          {nowKnown && <Side title="Now" text={now} row={row} />}
          <Side title={`Version ${version}`} text={then} row={row} />
        </dl>
      ) : (
        <p className="text-xs">{hidden}</p>
      )}
      {lockedBy !== null && (
        <p className="text-xs">{`Stays out of force while ${lockedBy} is in the environment of the server.`}</p>
      )}
    </li>
  );
}

function Side({ title, text, row }: { title: string; text: string | null; row: SettingRow | undefined }) {
  const control = row?.control ?? null;
  // As the field of the setting shows it.
  const inWords = (value: string) => {
    if (control?.kind === "switch") return SWITCH[value] ?? value;
    return (control === null ? null : meaning(control, value)) ?? value;
  };
  // A default that depends on the provider can be another one after going back.
  const byDefault = row === undefined || row.defaultsByProvider !== null ? null : row.default;
  return (
    <div className="min-w-0">
      <dt className="text-xs text-fg-tertiary">{title}</dt>
      <dd className="break-words text-fg">
        {text !== null ? (
          <span className="font-mono text-xs break-all">{inWords(text)}</span>
        ) : (
          <span className="text-xs">{byDefault === null ? "Default" : `Default: ${inWords(byDefault)}`}</span>
        )}
      </dd>
    </div>
  );
}
