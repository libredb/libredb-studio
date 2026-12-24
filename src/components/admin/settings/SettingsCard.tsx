import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { type AdminSettings, type CardChange, changesOf } from "@/hooks/use-admin-settings";
import { type EditedRow, type FieldExtras, SettingField, settingFieldId } from "./SettingField";
import type { SettingTexts } from "./setting-texts";
import { RequestNotice } from "./SettingsNotices";
import { RECORD_HEADING } from "./SettingsRecordPanel";
import { SignInAgain } from "./SignInAgain";
import { cardLines } from "./setting-groups";
import { giveFocus, isFocusLost, useKeptFocus } from "./use-kept-focus";

const NOTHING_GIVEN: SettingTexts = {};
const nameOf = (element: Element) => element.getAttribute("aria-label");

/** The sign-in that a change of some settings of a card needs. */
export interface CardSignIn {
  /** Names those settings, and says how recent it has to be. */
  readonly sentence: string;
  readonly isRecent: boolean;
  /** Reads the settings again, once the person may have signed in elsewhere. */
  readonly onBack: () => void;
}

/**
 * The settings of one group that the page edits, saved together: only those whose text was changed, or is shown in
 * another spelling than the stored one, are sent. Its heading has `id`, which the rows of the table link to. A card whose
 * fields hang together hands in what it adds to them, and one with fields that need a recent sign-in hands in `signIn`.
 */
export function SettingsCard({
  id,
  label,
  settings,
  edit,
  isOff,
  signIn,
  intro,
  action,
  extras = {},
  onType = edit.setDraft,
  given = NOTHING_GIVEN,
  beforeChange = (_change, go) => go(),
  beforeFields,
  beforeSave,
  afterSave,
}: {
  id: string;
  label: string;
  settings: readonly EditedRow[];
  edit: AdminSettings;
  /** Whether nothing on the page can be changed now. */
  isOff: boolean;
  signIn?: CardSignIn;
  /** A sentence under the heading. */
  intro?: string;
  /** A button beside the heading. */
  action?: ReactNode;
  extras?: Readonly<Record<string, FieldExtras>>;
  onType?: (name: string, text: string | null) => void;
  /** Texts Save sends beside what was typed. */
  given?: SettingTexts;
  /** Sees each change before it is sent, and calls `go` to have it sent. */
  beforeChange?: (change: CardChange, go: () => void) => void;
  beforeFields?: ReactNode;
  beforeSave?: ReactNode;
  /** What a person should know once a change is in force. */
  afterSave?: ReactNode;
}) {
  const keepFocus = useKeptFocus(edit.saving);
  const names = settings.map(({ name }) => name);
  const { set, unset } = changesOf({ ...edit.drafts, ...given }, settings);
  const canSave = Object.keys(set).length + unset.length > 0 && !edit.saving && !isOff;
  const noticeId = `${id}-notice`;

  const guarded = signIn === undefined ? [] : settings.filter(({ needsRecentSignIn }) => needsRecentSignIn);
  const isRecent = signIn === undefined || signIn.isRecent;
  // The fields are closed only for a sign-in that was too old before anybody typed. One that grows old meanwhile leaves
  // them open, also over a visit to another section: closing a field takes the text out of the person's hands.
  const [wasRecent, setWasRecent] = useState(isRecent || guarded.some(({ name }) => edit.drafts[name] !== undefined));
  if (isRecent && !wasRecent) setWasRecent(true);
  const isClosed = !isRecent && !wasRecent;
  const canChangeGuarded = guarded.some(({ lockedBy, stored }) => lockedBy === null || stored !== null);
  const signInAgain = signIn !== undefined &&
    !isRecent &&
    !isOff &&
    canChangeGuarded &&
    edit.notice?.next !== "sign-in" && (
      <div className="p-4">
        <SignInAgain
          sentence={signIn.sentence}
          onSignedOut={Object.keys(edit.drafts).length > 0 ? edit.signedOut : undefined}
          onBack={signIn.onBack}
        />
      </div>
    );
  const extrasOf = (setting: EditedRow): FieldExtras | undefined =>
    isClosed && guarded.includes(setting) ? { ...extras[setting.name], isClosed } : extras[setting.name];

  /** What had the keyboard when the save that runs was sent, and what it was called then. */
  const savedFrom = useRef<{ readonly element: Element; readonly name: string | null } | null>(null);
  // As part of the drawing, for the reason `useKeptFocus` has.
  useLayoutEffect(() => {
    if (edit.saving || savedFrom.current === null) return;
    const { element, name: nameThen } = savedFrom.current;
    const isStillThere = document.activeElement === element || isFocusLost();
    savedFrom.current = null;
    // The field that was refused, so that its reason is read out; not under the hands of a person who types elsewhere.
    const refused = settings.filter(({ name }) => edit.problems[name] !== undefined);
    // A button that does something else by now, after a change of somebody else, is not for the key that follows.
    const isOther = edit.notice?.kind !== "saved" && nameOf(element) !== nameThen;
    if ((refused.length === 0 && !isOther) || !isStillThere) return;
    const fields = refused.map(({ name }) => document.getElementById(settingFieldId(name)));
    // The notice, where there is no refused field or every one is closed.
    giveFocus(
      fields.find((field) => field !== null && !field.matches(":disabled")) ?? document.getElementById(noticeId),
    );
  });

  function save(texts: SettingTexts, only: readonly string[] = names) {
    if (edit.saving) return;
    const { activeElement } = document;
    const from = activeElement && { element: activeElement, name: nameOf(activeElement) };
    const rows = settings.filter(({ name }) => only.includes(name));
    beforeChange(changesOf({ ...edit.drafts, ...texts }, rows), () => {
      savedFrom.current = from;
      keepFocus(RECORD_HEADING);
      void edit.save(only, texts);
    });
  }

  /** The button goes away with the text, so the field takes the keyboard. */
  function emptyField(name: string) {
    onType(name, "");
    document.getElementById(settingFieldId(name))?.focus();
  }

  function remove(name: string) {
    beforeChange({ set: {}, unset: [name] }, () => {
      keepFocus(RECORD_HEADING, settingFieldId(name), id);
      void edit.clear(name);
    });
  }

  function readAgain() {
    keepFocus(RECORD_HEADING, ...names.filter((name) => edit.notice?.names.includes(name)).map(settingFieldId), id);
    void edit.readAgain();
  }

  return (
    <form
      aria-labelledby={id}
      onSubmit={(event) => {
        event.preventDefault();
        if (canSave) save(given);
      }}
      className="@container divide-y divide-hairline rounded-xl border border-hairline bg-panel"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 p-4">
        <h3 id={id} tabIndex={-1} className="scroll-mt-4 text-sm font-semibold text-fg outline-none">
          {label}
        </h3>
        {action}
      </div>
      {intro !== undefined && <p className="p-4 text-xs text-fg-secondary">{intro}</p>}
      {beforeFields}
      {!wasRecent && signInAgain}
      {cardLines(settings).map((line) => (
        <div key={line[0].name} className={line.length > 1 ? "grid @3xl:grid-cols-2" : undefined}>
          {line.map((setting) => (
            <SettingField
              key={setting.name}
              setting={setting}
              extras={extrasOf(setting)}
              draft={edit.drafts[setting.name]}
              refused={edit.problems[setting.name]}
              isOff={isOff}
              isBusy={edit.saving}
              onType={(text) => onType(setting.name, text)}
              onUseDefault={() => emptyField(setting.name)}
              onRemove={() => remove(setting.name)}
              onSave={save}
            />
          ))}
        </div>
      ))}
      {beforeSave}
      {wasRecent && signInAgain}
      <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
        {/* Not `disabled` for want of a change, so that the keyboard stays on it after a save. */}
        <Button
          type="submit"
          size="sm"
          aria-label={`Save ${label}`}
          disabled={isOff}
          aria-disabled={!canSave}
          className="self-start bg-brand-solid text-white hover:bg-brand-solid-hover aria-disabled:cursor-default aria-disabled:opacity-50 sm:self-center"
        >
          {edit.saving && <Spinner aria-hidden />}
          Save
        </Button>
        <RequestNotice
          id={noticeId}
          edit={edit}
          isHere={(notice) => notice.names.some((name) => names.includes(name))}
          onReadAgain={readAgain}
          afterSave={afterSave}
        />
      </div>
    </form>
  );
}
