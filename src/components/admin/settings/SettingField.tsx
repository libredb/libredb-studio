import { formatBytes } from "@libredb/provider-sdk/values";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { savedText } from "@/hooks/use-admin-settings";
import type { NumberControl, SettingRow } from "@/lib/settings/answer";
import { sourceText } from "./SettingsTable";

export const settingFieldId = (name: string) => `setting-${name}`;

/** The control of a setting this field can edit, or null. */
export const fieldControl = ({ control }: SettingRow): NumberControl | null =>
  control?.kind === "number" ? control : null;

/** What a text means in words, or null where the text says it all or is no number. */
function meaning({ zero, unit }: NumberControl, text: string): string | null {
  const typed = text.trim();
  if (!/^\d+$/.test(typed)) return null;
  const number = Number(typed);
  if (number === 0) return zero === null ? null : `0: ${zero}`;
  return unit !== "bytes" || number < 1024 ? `${number} ${unit}` : `${typed} ${unit}, ${formatBytes(number)}`;
}

export interface SettingFieldProps {
  readonly setting: SettingRow;
  readonly control: NumberControl;
  /** What was typed and is not saved, or undefined. */
  readonly draft: string | undefined;
  /** Why what was typed was refused, or undefined. */
  readonly refused: string | undefined;
  /** Whether nothing on the page can be changed now. */
  readonly isOff: boolean;
  /** Whether a request runs. */
  readonly isBusy: boolean;
  readonly onType: (text: string | null) => void;
  readonly onClear: () => void;
}

/** One setting of a card: its field, where its value comes from, what that value means, and what is wrong with it. */
export function SettingField(props: SettingFieldProps) {
  const { setting, control, draft, refused, isOff, isBusy, onType, onClear } = props;
  const { name, label, help, lockedBy, stored, problem } = setting;
  const id = settingFieldId(name);
  const isLocked = lockedBy !== null;
  const saved = savedText(setting);
  const text = isLocked ? (setting.value ?? "") : (draft ?? saved);
  const source = setting.source === "unknown" ? "Not known" : sourceText(setting);
  const inWords = meaning(control, text);
  const byDefault = setting.default === null ? null : (meaning(control, setting.default) ?? setting.default);

  const isReplaced = !isLocked && draft !== undefined && saved !== "";

  // Each line under the field with the words after its id, in the order a person reads them.
  const lines = [
    { part: "refused", tone: "text-danger", line: isLocked ? undefined : refused },
    { part: "unsaved", tone: "text-warning", line: !isLocked && draft !== undefined ? "Not saved yet." : null },
    { part: "meaning", tone: "text-fg-secondary", line: inWords },
    {
      part: "saved",
      tone: "text-fg-secondary",
      line: isReplaced ? `Saved now: ${meaning(control, saved) ?? saved}` : null,
    },
    { part: "default", tone: "text-fg-tertiary", line: byDefault === null ? null : `Default: ${byDefault}` },
    { part: "problem", tone: "text-warning", line: problem },
    { part: "lock", tone: "text-fg-tertiary", line: isLocked ? `Set by ${lockedBy} in the environment.` : null },
    {
      part: "hidden",
      tone: "text-fg-tertiary",
      line:
        isLocked && setting.value === null && problem === null
          ? "Not shown, because it may hold a password or a key."
          : null,
    },
  ].filter(({ line }) => line !== null && line !== undefined);

  return (
    <div className="space-y-2 p-4">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Label htmlFor={id} className="text-fg">
          {label}
        </Label>
        <code className="font-mono text-xs break-all text-fg-tertiary">{name}</code>
        {source !== null && (
          <Badge variant="outline" className="border-hairline-strong text-xs text-fg-tertiary">
            {source}
          </Badge>
        )}
      </div>
      <p id={`${id}-help`} className="text-xs text-fg-tertiary">
        {help}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          id={id}
          inputMode="numeric"
          autoComplete="off"
          spellCheck={false}
          value={text}
          placeholder={setting.default ?? undefined}
          disabled={isOff || isLocked}
          aria-invalid={!isLocked && refused !== undefined}
          aria-describedby={["help", ...lines.map(({ part }) => part)].map((part) => `${id}-${part}`).join(" ")}
          onChange={(event) => onType(event.target.value)}
          className="border-hairline-strong bg-panel font-mono dark:bg-panel sm:w-72"
        />
        {stored !== null && !isLocked && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={`Use default for ${label}`}
            disabled={isOff}
            aria-disabled={isBusy}
            className="border-hairline-strong dark:border-hairline-strong text-fg-tertiary aria-disabled:opacity-50"
            onClick={onClear}
          >
            Use default
          </Button>
        )}
      </div>
      {lines.map(({ part, tone, line }) => (
        <p key={part} id={`${id}-${part}`} className={`text-xs break-words ${tone}`}>
          {line}
        </p>
      ))}
      {isLocked && stored !== null && (
        <LockedText
          sentence={`Another value is saved here. It is used once ${lockedBy} is gone from the environment.`}
          action="Remove it"
          actionLabel={`Remove it: the saved value of ${label}`}
          isOff={isOff}
          isBusy={isBusy}
          onAction={onClear}
        />
      )}
      {isLocked && draft !== undefined && (
        <LockedText
          sentence={`You typed "${draft}". It was not saved.`}
          action="Remove it"
          actionLabel={`Remove it: what you typed for ${label}`}
          isOff={false}
          isBusy={false}
          onAction={() => onType(null)}
        />
      )}
    </div>
  );
}

/** A text the environment keeps out of the field, with the button that lets go of it. */
function LockedText(props: {
  readonly sentence: string;
  readonly action: string;
  readonly actionLabel: string;
  readonly isOff: boolean;
  readonly isBusy: boolean;
  readonly onAction: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-fg-secondary">
      <p className="min-w-0 break-words">{props.sentence}</p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-label={props.actionLabel}
        disabled={props.isOff}
        aria-disabled={props.isBusy}
        className="border-hairline-strong dark:border-hairline-strong text-fg-tertiary aria-disabled:opacity-50"
        onClick={props.onAction}
      >
        {props.action}
      </Button>
    </div>
  );
}
