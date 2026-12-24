import { type ReactNode, useLayoutEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { type AdminSettings, changesOf } from "@/hooks/use-admin-settings";
import { type EditedRow, type FieldExtras, SettingField, settingFieldId } from "./SettingField";
import { RequestNotice } from "./SettingsNotices";
import { RECORD_HEADING } from "./SettingsRecordPanel";
import { cardLines } from "./setting-groups";
import { giveFocus, isFocusLost, useKeptFocus } from "./use-kept-focus";

/**
 * The settings of one group that the page edits, saved together: only those whose text was changed, or is shown in
 * another spelling than the stored one, are sent. Its heading has `id`, which the rows of the table link to. A card whose
 * fields hang together hands in what it adds to them.
 */
export function SettingsCard({
  id,
  label,
  settings,
  edit,
  isOff,
  intro,
  action,
  extras = {},
  onType = edit.setDraft,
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
  /** A sentence under the heading. */
  intro?: string;
  /** A button beside the heading. */
  action?: ReactNode;
  extras?: Readonly<Record<string, FieldExtras>>;
  onType?: (name: string, text: string | null) => void;
  beforeFields?: ReactNode;
  beforeSave?: ReactNode;
  /** What a person should know once a change is in force. */
  afterSave?: ReactNode;
}) {
  const keepFocus = useKeptFocus(edit.saving);
  const names = settings.map(({ name }) => name);
  const { set, unset } = changesOf(edit.drafts, settings);
  const canSave = Object.keys(set).length + unset.length > 0 && !edit.saving && !isOff;
  const noticeId = `${id}-notice`;

  /** What had the keyboard when the save that runs was sent. */
  const savedFrom = useRef<Element | null>(null);
  // As part of the drawing, for the reason `useKeptFocus` has.
  useLayoutEffect(() => {
    if (edit.saving || savedFrom.current === null) return;
    const isStillThere = document.activeElement === savedFrom.current || isFocusLost();
    savedFrom.current = null;
    // The field that was refused, so that its reason is read out; not under the hands of a person who types elsewhere.
    const refused = settings.filter(({ name }) => edit.problems[name] !== undefined);
    if (refused.length === 0 || !isStillThere) return;
    const fields = refused.map(({ name }) => document.getElementById(settingFieldId(name)));
    // The notice, where every refused field is closed.
    giveFocus(
      fields.find((field) => field !== null && !field.matches(":disabled")) ?? document.getElementById(noticeId),
    );
  });

  function save(event: React.FormEvent) {
    event.preventDefault();
    if (!canSave) return;
    savedFrom.current = document.activeElement;
    keepFocus(RECORD_HEADING);
    void edit.save(names);
  }

  /** The button goes away with the text, so the field takes the keyboard. */
  function emptyField(name: string) {
    onType(name, "");
    document.getElementById(settingFieldId(name))?.focus();
  }

  function remove(name: string) {
    keepFocus(RECORD_HEADING, settingFieldId(name), id);
    void edit.clear(name);
  }

  function readAgain() {
    keepFocus(RECORD_HEADING, ...names.filter((name) => edit.notice?.names.includes(name)).map(settingFieldId), id);
    void edit.readAgain();
  }

  return (
    <form
      aria-labelledby={id}
      onSubmit={save}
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
      {cardLines(settings).map((line) => (
        <div key={line[0].name} className={line.length > 1 ? "grid @3xl:grid-cols-2" : undefined}>
          {line.map((setting) => (
            <SettingField
              key={setting.name}
              setting={setting}
              extras={extras[setting.name]}
              draft={edit.drafts[setting.name]}
              refused={edit.problems[setting.name]}
              isOff={isOff}
              isBusy={edit.saving}
              onType={(text) => onType(setting.name, text)}
              onUseDefault={() => emptyField(setting.name)}
              onRemove={() => remove(setting.name)}
            />
          ))}
        </div>
      ))}
      {beforeSave}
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
