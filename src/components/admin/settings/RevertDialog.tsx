import type { ReactNode } from "react";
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
import { goingBackEndsMcpTokens, type McpTokensEnd } from "./mcp-change";
import { savedTextsMoveTypedKey } from "./model-drafts";
import { meaning, SWITCH } from "./SettingField";
import type { SettingTexts } from "./setting-texts";
import { LoadAgain, SignInElsewhere } from "./SettingsNotices";
import { SignInAgain } from "./SignInAgain";
import { isFocusLost } from "./use-kept-focus";

const TOKENS_END: Readonly<Record<McpTokensEnd, string>> = {
  renewed: "Studio makes a new MCP token label, so every MCP token made so far stops working.",
  ended: "Every MCP token made so far stops working.",
  uncertain: "MCP tokens made so far may stop working.",
};

/**
 * What going back to a version would change, and the button that does it. While that runs the dialog stays, so that what
 * became of it is said here.
 */
export function RevertDialog({
  asked,
  answer,
  goingBack,
  isPageBusy,
  drafts,
  focusAfter,
}: {
  asked: AskedVersion;
  answer: SettingsAnswer;
  goingBack: GoingBack;
  /** Whether a request of the page runs, which this one would have to wait for. */
  isPageBusy: boolean;
  /** What is typed on the cards and not saved. */
  drafts: SettingTexts;
  /** The ids that get the keyboard once Studio went back, and where the button that opened the dialog is gone. */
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
  const isClosed = running !== null || isPageBusy || needsSignIn || isSignedOut;

  function giveFocusBack(event: Event) {
    event.preventDefault();
    for (const id of goingBack.isDone() ? focusAfter : [goBackId(from, version), ...focusAfter]) {
      if (!isFocusLost()) return;
      document.getElementById(id)?.focus();
    }
  }

  return (
    <AlertDialog open onOpenChange={(open) => !open && !isSending && goingBack.close()}>
      <AlertDialogContent
        className="max-h-[calc(100dvh-2rem)] grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)_auto] border-hairline-strong bg-surface sm:max-w-2xl"
        onCloseAutoFocus={giveFocusBack}
      >
        <AlertDialogHeader className="text-left">
          <AlertDialogTitle className="text-fg">{`Go back to version ${version}?`}</AlertDialogTitle>
          <AlertDialogDescription className="break-words text-fg-tertiary">
            {preview !== null && (
              <>
                {`Version ${version} was saved by `}
                <bdi>{preview.by}</bdi>
                {" on "}
                <Time iso={preview.at} />
                {". "}
              </>
            )}
            Going back saves its values as a new version. Every version stays in the store.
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
            {running === null && preview !== null && <p className="sr-only">What would change is shown now.</p>}
          </div>
          {next === "look-again" && <LoadAgain isBusy={running !== null} onClick={goingBack.lookAgain} />}
          {isSignedOut && <SignInElsewhere onBack={goingBack.lookAgain} />}
          {canGoBack && Object.keys(drafts).length > 0 && <p>{draftsText(preview, answer, drafts)}</p>}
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
              // Not `disabled`, which would take the keyboard from it, and out of the dialog.
              aria-disabled={isClosed}
              className="bg-brand-solid text-white hover:bg-brand-solid-hover aria-disabled:opacity-50"
              onClick={() => !isClosed && void goingBack.goBack()}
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
  const { version, nowKnown, changes, problems, mcpLabel } = preview;
  const isRefused = answer.record.state === "refused";
  const rowOf = (name: string) => answer.settings.find((row) => row.name === name);
  const refused = Object.entries(problems);
  // What the preview compares with is then what the store holds.
  const isNoneInForce = isRefused && answer.record.heldVersion === null;
  const ofKey = keyText(preview, answer);
  const tokensEnd = goingBackEndsMcpTokens(answer.settings, changes);

  if (changes.length === 0 && refused.length === 0 && !isRefused) {
    const but = mcpLabel === "kept" ? " but for the MCP token label, which stays as it is" : "";
    return <p>{`This version holds what is stored now${but}.`}</p>;
  }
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
      {refused.length === 0 && mcpLabel === "kept" && (
        <p>The MCP token label stays as it is now, because an earlier one would let its old tokens work again.</p>
      )}
      {refused.length === 0 && tokensEnd !== null && <p>{TOKENS_END[tokensEnd]}</p>}
      {!nowKnown && changes.length > 0 && (
        <p>{`Studio cannot read what is stored now, so these are the values of version ${version} alone.`}</p>
      )}
      {isNoneInForce && refused.length === 0 && nowKnown && changes.length > 0 && (
        <p>{`Nothing in the store is in force yet: going back puts every value of version ${version} in force, also those that are the same there.`}</p>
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
            <Change
              key={change.name}
              change={change}
              row={rowOf(change.name)}
              version={version}
              before={nowKnown ? titleBefore(change, isNoneInForce) : null}
            />
          ))}
        </ul>
      )}
    </>
  );
}

/** What becomes of the texts on the cards: a typed key stays only for the provider and the address it was typed for. */
function draftsText({ changes }: RevertPreview, { settings }: SettingsAnswer, drafts: SettingTexts): string {
  const saved = Object.fromEntries(changes.map(({ name, after }) => [name, after ?? ""]));
  if (!savedTextsMoveTypedKey(drafts, settings, saved)) return "What you typed and did not save stays on the cards.";
  const others = Object.keys(drafts).length > 1 ? " Everything else you typed stays on the cards." : "";
  return `The key you typed is taken out, because the provider or the address changes.${others}`;
}

/** What the value before is called one in force is that of now, which one behind a variable is not. */
function titleBefore({ lockedBy }: RevertChange, isNoneInForce: boolean): string {
  if (isNoneInForce) return "In the store";
  return lockedBy === null ? "Now" : "Stored now";
}

/** What the AI model has for a key afterwards, or null where that is no question of this version. */
function keyText({ key, version, changes }: RevertPreview, { record, settings }: SettingsAnswer): string | null {
  const ofModel = settings.filter(({ group }) => group === "ai");
  if (key === "stays") return "The saved key of the AI model stays.";
  if (key === "removed") {
    const isElsewhere = "it was typed for another provider or address";
    const why =
      record.state !== "refused"
        ? isElsewhere
        : record.heldVersion === null
          ? `it is not the one version ${version} was saved with, or ${isElsewhere}`
          : `Studio cannot tell that it was typed for the provider and address of version ${version}`;
    const isLocked = ofModel.some(({ secret, lockedBy }) => secret && lockedBy !== null);
    return `Going back removes the saved key of the AI model: ${why}.${isLocked ? "" : " Type it again afterwards."}`;
  }
  const isAboutModel = ofModel.some(({ name }) => changes.some((change) => change.name === name));
  const lacksKey = ofModel.some(({ secret, isSet }) => secret && !isSet);
  if (!isAboutModel || !lacksKey) return null;
  return "No key of the AI model is saved, and no version holds one. Type it afterwards if the model needs one.";
}

function Change({
  change,
  row,
  version,
  before,
}: {
  change: RevertChange;
  row: SettingRow | undefined;
  version: number;
  /** What the value before is called, or null where nobody can read it. */
  before: string | null;
}) {
  const { name, label, now, after, shown, lockedBy, renewed = false } = change;
  const hidden =
    label === null
      ? "This Studio does not know the setting, so its value is not shown."
      : "One of the two values cannot be used, so neither is shown.";
  return (
    <li className="space-y-2 p-3">
      <div className="flex flex-wrap items-baseline gap-x-2">
        {label !== null && <span className="font-medium break-words text-fg">{label}</span>}
        <code className="font-mono text-xs break-all text-fg-tertiary">{name}</code>
      </div>
      {shown ? (
        <dl className="grid gap-2 sm:grid-cols-2">
          {before !== null && <Side title={before}>{valueText(now, row)}</Side>}
          {renewed ? (
            <Side title="After going back">A new label</Side>
          ) : (
            <Side title={`Version ${version}`}>{valueText(after, row)}</Side>
          )}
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

function Side({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-fg-tertiary">{title}</dt>
      <dd className="text-xs break-words text-fg">{children}</dd>
    </div>
  );
}

/** A value as the field of its setting shows it, null as the default. */
function valueText(text: string | null, row: SettingRow | undefined): ReactNode {
  const control = row?.control ?? null;
  const inWords = (value: string) => {
    if (control?.kind === "switch") return SWITCH[value] ?? value;
    return (control === null ? null : meaning(control, value)) ?? value;
  };
  if (text !== null) return <span className="font-mono break-all">{inWords(text)}</span>;
  // A default that depends on the provider can be another one after going back.
  const byDefault = row === undefined || row.defaultsByProvider !== null ? null : row.default;
  return byDefault === null ? "Default" : `Default: ${inWords(byDefault)}`;
}
