import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { AdminSettings } from "@/hooks/use-admin-settings";
import type { SettingRow } from "@/lib/settings/answer";
import { SettingField, settingFieldId } from "./SettingField";
import { RequestNotice } from "./SettingsNotices";
import { useKeptFocus } from "./use-kept-focus";

/**
 * The settings of one group that the page edits, saved together: only those whose text was changed are sent. Its
 * heading has `id`, which the rows of the table link to.
 */
export function SettingsCard({
  id,
  label,
  settings,
  edit,
  isOff,
}: {
  id: string;
  label: string;
  settings: readonly SettingRow[];
  edit: AdminSettings;
  /** Whether nothing on the page can be changed now. */
  isOff: boolean;
}) {
  const keepFocus = useKeptFocus(edit.saving);
  const names = settings.map(({ name }) => name);
  const changed = settings.filter(({ name, lockedBy }) => lockedBy === null && edit.drafts[name] !== undefined);
  const canSave = changed.length > 0 && !edit.saving && !isOff;

  function save(event: React.FormEvent) {
    event.preventDefault();
    if (canSave) void edit.save(changed.map(({ name }) => name));
  }

  function clear(name: string) {
    keepFocus(settingFieldId(name), id);
    void edit.clear(name);
  }

  function readAgain() {
    keepFocus(...names.filter((name) => edit.notice?.names.includes(name)).map(settingFieldId), id);
    void edit.readAgain();
  }

  return (
    <form
      aria-labelledby={id}
      onSubmit={save}
      className="divide-y divide-hairline rounded-xl border border-hairline bg-panel"
    >
      <h3 id={id} tabIndex={-1} className="scroll-mt-4 p-4 text-sm font-semibold text-fg outline-none">
        {label}
      </h3>
      {settings.map(
        (setting) =>
          setting.control !== null && (
            <SettingField
              key={setting.name}
              setting={setting}
              control={setting.control}
              draft={edit.drafts[setting.name]}
              refused={edit.problems[setting.name]}
              isOff={isOff}
              isBusy={edit.saving}
              onType={(text) => edit.setDraft(setting.name, text)}
              onClear={() => clear(setting.name)}
            />
          ),
      )}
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
