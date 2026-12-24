import { useLayoutEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { type AdminSettings, isRespelled } from "@/hooks/use-admin-settings";
import type { SettingRow } from "@/lib/settings/answer";
import { fieldControl, SettingField, settingFieldId } from "./SettingField";
import { RequestNotice } from "./SettingsNotices";
import { RECORD_HEADING } from "./SettingsRecordPanel";
import { cardLines } from "./setting-groups";
import { isFocusLost, useKeptFocus } from "./use-kept-focus";

/**
 * The settings of one group that the page edits, saved together: only those whose text was changed, or is shown in
 * another spelling than the stored one, are sent. Its heading has `id`, which the rows of the table link to.
 */
export function SettingsCard({
  id,
  label,
  settings,
  edit,
  isOff,
  intro,
}: {
  id: string;
  label: string;
  settings: readonly SettingRow[];
  edit: AdminSettings;
  /** Whether nothing on the page can be changed now. */
  isOff: boolean;
  /** A sentence under the heading. */
  intro?: string;
}) {
  const keepFocus = useKeptFocus(edit.saving);
  const names = settings.map(({ name }) => name);
  const changed = settings.filter(
    (setting) => isRespelled(setting) || (setting.lockedBy === null && edit.drafts[setting.name] !== undefined),
  );
  const canSave = changed.length > 0 && !edit.saving && !isOff;

  /** What had the keyboard when the save that runs was sent. */
  const savedFrom = useRef<Element | null>(null);
  // As part of the drawing, for the reason `useKeptFocus` has.
  useLayoutEffect(() => {
    if (edit.saving || savedFrom.current === null) return;
    const isStillThere = document.activeElement === savedFrom.current || isFocusLost();
    savedFrom.current = null;
    // The field that was refused, so that its reason is read out; not under the hands of a person who types elsewhere.
    const refused = settings.find(({ name }) => edit.problems[name] !== undefined);
    if (refused !== undefined && isStillThere) document.getElementById(settingFieldId(refused.name))?.focus();
  });

  function save(event: React.FormEvent) {
    event.preventDefault();
    if (!canSave) return;
    savedFrom.current = document.activeElement;
    keepFocus(RECORD_HEADING);
    void edit.save(changed.map(({ name }) => name));
  }

  function clear(name: string) {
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
      <h3 id={id} tabIndex={-1} className="scroll-mt-4 p-4 text-sm font-semibold text-fg outline-none">
        {label}
      </h3>
      {intro !== undefined && <p className="p-4 text-xs text-fg-secondary">{intro}</p>}
      {cardLines(settings).map((line) => (
        <div key={line[0].name} className={line.length > 1 ? "grid @3xl:grid-cols-2" : undefined}>
          {line.map((setting) => {
            const control = fieldControl(setting);
            return (
              control !== null && (
                <SettingField
                  key={setting.name}
                  setting={setting}
                  control={control}
                  draft={edit.drafts[setting.name]}
                  refused={edit.problems[setting.name]}
                  isOff={isOff}
                  isBusy={edit.saving}
                  onType={(text) => edit.setDraft(setting.name, text)}
                  onClear={() => clear(setting.name)}
                />
              )
            );
          })}
        </div>
      ))}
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
          edit={edit}
          isHere={(notice) => notice.names.some((name) => names.includes(name))}
          onReadAgain={readAgain}
        />
      </div>
    </form>
  );
}
