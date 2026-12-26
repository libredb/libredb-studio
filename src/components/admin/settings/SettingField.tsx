import { formatBytes } from "@libredb/provider-sdk/values";
import { type ReactNode, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { NumberControl, SettingControl, SettingRow } from "@/lib/settings/answer";
import { cn } from "@/lib/utils";
import { savedText, type SettingTexts } from "./setting-texts";
import { sourceText } from "./SettingsTable";

export const settingFieldId = (name: string) => `setting-${name}`;

/** A setting the page edits. */
export type EditedRow = SettingRow & { readonly control: SettingControl };

/** What a card says and changes about one of its fields. */
export interface FieldExtras {
  /** What helps to fill the field in. */
  readonly hints?: readonly string[];
  /** What another field of the card changed about this one. It is read out when it appears. */
  readonly notes?: readonly string[];
  readonly warning?: string | null;
  /**
   * Why a variable that is not the setting's own closes the field, where the card knows more than the field; null where
   * it says so itself.
   */
  readonly lock?: string | null;
  /** What else goes when the value saved behind a variable is removed. */
  readonly goesWithIt?: string;
  /** Whether another field says already that a save clears this one. */
  readonly isClearingTold?: boolean;
  /** Whether a save removes the saved secret, so that replacing it is not offered beside it. */
  readonly isSecretGoing?: boolean;
  /** Closes the field although the page can be changed. */
  readonly isClosed?: boolean;
  /** The words for the values of a choice that do not explain themselves. */
  readonly valueLabels?: Readonly<Record<string, string>>;
  /** What the card saves in a field nobody typed in. The field shows it as no text of its own. */
  readonly suggestion?: string;
  /** Draws what sets the value in place of a field. `save` saves the card with the texts given to it. */
  readonly control?: (shared: SharedProps, save: (given: SettingTexts, names?: readonly string[]) => void) => ReactNode;
}

const QUIET_BUTTON = "border-hairline-strong dark:border-hairline-strong text-fg-tertiary aria-disabled:opacity-50";
const CONTROL = "border-hairline-strong bg-panel dark:bg-panel";

/** `count` with its unit, such as "1 minute" or "5 minutes". */
const counted = (count: number, unit: string) => `${count} ${unit}${count === 1 ? "" : "s"}`;

/** A time counted in seconds or in milliseconds, in hours, minutes and seconds. */
function inTime(count: number, perSecond: 1 | 1000): string {
  return [
    { count: Math.floor(count / (3600 * perSecond)), unit: "hour" },
    { count: Math.floor(count / (60 * perSecond)) % 60, unit: "minute" },
    { count: (count % (60 * perSecond)) / perSecond, unit: "second" },
  ]
    .filter((part) => part.count > 0)
    .map((part) => counted(part.count, part.unit))
    .join(" ");
}

/** What a text means in words, or null where it is no number, or one too large to say exactly. */
function numberInWords({ zero, unit }: NumberControl, text: string): string | null {
  const typed = text.trim();
  if (!/^\d+$/.test(typed)) return null;
  const number = Number(typed);
  if (!Number.isSafeInteger(number)) return null;
  if (number === 0) return zero === null ? null : `0: ${zero}`;
  switch (unit) {
    case "requests":
      return counted(number, "request");
    case "attempts":
      return counted(number, "attempt");
    case "days":
      return counted(number, "day");
    case "s": {
      const seconds = counted(number, "second");
      return number < 60 ? seconds : `${seconds}, ${inTime(number, 1)}`;
    }
    case "ms": {
      const milliseconds = counted(number, "millisecond");
      return number < 1000 ? milliseconds : `${milliseconds}, ${inTime(number, 1000)}`;
    }
    case "tokens":
      return counted(number, "token");
    case "bytes":
      return number < 1024 ? `${number} bytes` : `${typed} bytes, ${formatBytes(number)}`;
  }
}

export const meaning = (control: SettingControl, text: string): string | null =>
  control.kind === "number" ? numberInWords(control, text) : null;

/** The texts a switch is stored as, and what they say. */
export const SWITCH: Readonly<Record<string, string>> = { true: "On", false: "Off" };

/** The values a field offers to choose from, or null for one that is typed into. */
function choicesOf(control: SettingControl): readonly string[] | null {
  if (control.kind === "switch") return Object.keys(SWITCH);
  return control.kind === "choice" ? control.values : null;
}

/** Why a variable closes the field, where it is not the variable of the setting itself. */
const OTHER_LOCKS: Readonly<Record<string, string>> = {
  DB_HTTP_BLOCK_PRIVATE_HOSTS:
    "DB_HTTP_BLOCK_PRIVATE_HOSTS is on, so the address can only be set in the environment, as LLM_API_URL.",
};

function lockText({ name, lockedBy, problem }: SettingRow, byCard: string | null | undefined): string | null {
  if (lockedBy === null) return null;
  const itsOwn = `Set by ${lockedBy} in the environment.`;
  if (lockedBy === name) return itsOwn;
  if (byCard === null || problem?.includes(lockedBy)) return null;
  return byCard ?? OTHER_LOCKS[lockedBy] ?? itsOwn;
}

function sourceOf(setting: SettingRow): string | null {
  if (setting.source !== "unknown") return sourceText(setting);
  return setting.secret && setting.stored !== null ? "Not used" : "Not known";
}

export interface SettingFieldProps {
  readonly setting: EditedRow;
  readonly extras?: FieldExtras;
  /** What was typed and is not saved, or undefined. */
  readonly draft: string | undefined;
  /** Why what was typed was refused, or undefined. */
  readonly refused: string | undefined;
  /** Whether nothing on the page can be changed now. */
  readonly isOff: boolean;
  /** Whether a request runs. */
  readonly isBusy: boolean;
  readonly onType: (text: string | null) => void;
  /** Empties the field, which clears the stored value with the next save. */
  readonly onUseDefault: () => void;
  /** Removes at once a stored value the field does not show. */
  readonly onRemove: () => void;
  /** Saves the settings of the card, or those in `names`, with `given` in place of what was typed. */
  readonly onSave: (given: SettingTexts, names?: readonly string[]) => void;
}

/** One setting of a card: its field, where its value comes from, what that value means, and what is wrong with it. */
export function SettingField(props: SettingFieldProps) {
  const { setting, extras = {}, draft, refused, isBusy, onType, onUseDefault, onRemove, onSave } = props;
  const { hints = [], notes = [], warning = null, isClosed = false, goesWithIt, control: ownControl } = extras;
  const { name, label, help, control, lockedBy, stored, problem, secret } = setting;
  const id = settingFieldId(name);
  const choices = choicesOf(control);
  const valueLabels = control.kind === "switch" ? SWITCH : (extras.valueLabels ?? {});
  const isLocked = lockedBy !== null;
  const isOff = props.isOff || isClosed;
  const saved = savedText(setting);
  // A choice on its default says so behind a variable too.
  const isOnDefault = choices !== null && !setting.isSet;
  const text = isLocked ? (isOnDefault ? "" : (setting.value ?? "")) : (draft ?? saved);
  const source = sourceOf(setting);
  // The problem of a variable says what is used instead of its text, whose words would tell of a number not in force.
  const inWords = isLocked && problem !== null ? null : meaning(control, text);
  const inLabel = (value: string) => valueLabels[value] ?? value;
  const byDefault = setting.default === null ? null : (meaning(control, setting.default) ?? inLabel(setting.default));

  /** What Studio holds while a variable is what counts. The card names it, since a key can be typed for it. */
  function savedBehind(): string {
    if (setting.copy?.stored === "same") return "Studio holds the same value.";
    return saved === "" ? "Another value is saved here." : `"${inLabel(saved)}" is saved here.`;
  }

  const isPicked = choices !== null && ownControl === undefined;
  const isReplaced = !isLocked && draft !== undefined && saved !== "";
  // A choice that stands on its default names it itself.
  const namesDefault = byDefault !== null && !(isPicked && text === "");
  const isUnsaved = !isLocked && draft !== undefined && !extras.isClearingTold && !(secret && draft.trim() === "");
  // A choice has its default among its values, and a secret has none.
  const canUseDefault = stored !== null && !isLocked && !secret && !isPicked && draft !== "";

  // Each line under the field with the words after its id, in the order a person reads them.
  const lines = [
    { part: "refused", tone: "text-danger", line: refused },
    { part: "unsaved", tone: "text-warning", line: isUnsaved ? "Not saved yet." : null },
    { part: "meaning", tone: "text-fg-secondary", line: inWords },
    {
      part: "saved",
      tone: "text-fg-secondary",
      line: isReplaced ? `Saved now: ${meaning(control, saved) ?? inLabel(saved)}` : null,
    },
    { part: "default", tone: "text-fg-tertiary", line: namesDefault ? `Default: ${byDefault}` : null },
    ...hints.map((line, index) => ({ part: `hint-${index}`, tone: "text-fg-tertiary", line })),
    { part: "problem", tone: "text-warning", line: problem },
    { part: "warning", tone: "text-warning", line: warning },
    { part: "lock", tone: "text-fg-tertiary", line: lockText(setting, extras.lock) },
    {
      part: "hidden",
      tone: "text-fg-tertiary",
      line:
        isLocked && setting.isSet && !secret && setting.value === null && problem === null
          ? "Not shown, because it may hold a password or a key."
          : null,
    },
  ].filter(({ line }) => line !== null && line !== undefined);
  const isKeySaved = secret && !isLocked && stored !== null;
  const parts = [
    "help",
    ...lines.map(({ part }) => part),
    ...notes.map((_note, index) => `note-${index}`),
    ...(isKeySaved ? ["key"] : []),
  ];

  const shared = {
    id,
    disabled: isOff || isLocked,
    "aria-invalid": !isLocked && refused !== undefined,
    "aria-describedby": parts.map((part) => `${id}-${part}`).join(" "),
  };

  return (
    // Beside another field its four parts share the rows of the line, so that both inputs stand at one height.
    <div className="space-y-2 p-4 @3xl:row-span-4 @3xl:grid @3xl:grid-rows-subgrid @3xl:items-start">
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
        {ownControl?.(shared, onSave)}
        {choices !== null && isPicked && (
          <ChoiceControl
            shared={shared}
            values={choices}
            text={text}
            valueLabel={inLabel}
            defaultLabel={byDefault === null ? "Not set" : `Default: ${byDefault}`}
            onType={onType}
          />
        )}
        {secret && <SecretControl shared={shared} label={label} text={text} onType={onType} />}
        {choices === null && !secret && (
          <Input
            {...shared}
            inputMode={control.kind === "number" ? "numeric" : undefined}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            value={text}
            placeholder={extras.suggestion ?? setting.default ?? undefined}
            onChange={(event) => onType(event.target.value)}
            className={cn(CONTROL, "font-mono", control.kind === "number" ? "sm:w-72" : "sm:w-96")}
          />
        )}
        {canUseDefault && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={byDefault === null ? `Clear ${label}` : `Use default for ${label}`}
            disabled={isOff}
            className={QUIET_BUTTON}
            onClick={onUseDefault}
          >
            {byDefault === null ? "Clear" : "Use default"}
          </Button>
        )}
      </div>
      <div className="space-y-2">
        {lines.map(({ part, tone, line }) => (
          <p key={part} id={`${id}-${part}`} className={cn("text-xs break-words", tone)}>
            {line}
          </p>
        ))}
        {/* There before its first sentence, because a screen reader reads out only what appears in a region it knows. */}
        {extras.notes !== undefined && (
          <div aria-live="polite" className="space-y-2 empty:absolute">
            {notes.map((note, index) => (
              <p key={note} id={`${id}-note-${index}`} className="text-xs break-words text-warning">
                {note}
              </p>
            ))}
          </div>
        )}
        {isKeySaved && (
          <TextWithButton
            id={`${id}-key`}
            sentence={`A key is saved. It is never shown.${extras.isSecretGoing ? "" : " Type another one to replace it."}`}
            action="Remove it"
            actionLabel={`Remove it: the saved ${label}`}
            isOff={isOff}
            isBusy={isBusy}
            onAction={onRemove}
          />
        )}
        {stored !== null && stored.usedOnce !== null && (
          <TextWithButton
            sentence={`${savedBehind()} It is used once ${stored.usedOnce}.${goesWithIt === undefined ? "" : ` ${goesWithIt}`}`}
            action="Remove it"
            actionLabel={`Remove it: the saved value of ${label}`}
            isOff={isOff}
            isBusy={isBusy}
            onAction={onRemove}
          />
        )}
        {isLocked && draft !== undefined && (
          <TextWithButton
            sentence={
              secret ? "You typed a key. It was not saved." : `You typed "${inLabel(draft)}". It was not saved.`
            }
            action="Remove it"
            actionLabel={`Remove it: what you typed for ${label}`}
            isOff={false}
            isBusy={false}
            onAction={() => onType(null)}
          />
        )}
      </div>
    </div>
  );
}

export interface SharedProps {
  readonly id: string;
  readonly disabled: boolean;
  readonly "aria-invalid": boolean;
  readonly "aria-describedby": string;
}

/** Stands for the default in the list, whose items cannot have an empty value. */
const BY_DEFAULT = "(default)";

function ChoiceControl(props: {
  readonly shared: SharedProps;
  readonly values: readonly string[];
  readonly text: string;
  readonly valueLabel: (value: string) => string;
  readonly defaultLabel: string;
  readonly onType: (text: string) => void;
}) {
  const { shared, values, text, valueLabel, defaultLabel, onType } = props;
  const named = text.toLowerCase();
  const chosen = text.trim() === "" ? BY_DEFAULT : (values.find((value) => value === named) ?? "");
  return (
    <Select
      value={chosen}
      disabled={shared.disabled}
      // The control answers an empty value itself while a text matches none of its items.
      onValueChange={(value) => value !== "" && onType(value === BY_DEFAULT ? "" : value)}
    >
      <SelectTrigger {...shared} className={cn(CONTROL, "w-full sm:w-96")}>
        <SelectValue placeholder={text} />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={BY_DEFAULT}>{defaultLabel}</SelectItem>
        {values.map((value) => (
          <SelectItem key={value} value={value}>
            {valueLabel(value)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** The field of a secret. It holds only what is typed now, which can be looked at before it is saved. */
function SecretControl(props: {
  readonly shared: SharedProps;
  readonly label: string;
  readonly text: string;
  readonly onType: (text: string) => void;
}) {
  const { shared, label, text, onType } = props;
  const [isShown, setIsShown] = useState(false);
  const isTyped = text.trim() !== "";
  // Showing is asked for one text: the next one starts hidden, whatever became of this one.
  if (isShown && !isTyped) setIsShown(false);
  const isVisible = isShown && isTyped;
  return (
    <>
      <Input
        {...shared}
        type={isVisible ? "text" : "password"}
        // Keeps the browser from filling in the password of the person's own account.
        autoComplete="new-password"
        autoCapitalize="none"
        spellCheck={false}
        value={text}
        onChange={(event) => onType(event.target.value)}
        className={cn(CONTROL, "font-mono sm:w-96")}
      />
      {isTyped && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={`${isVisible ? "Hide" : "Show"} the typed ${label}`}
          className={QUIET_BUTTON}
          onClick={() => setIsShown(!isVisible)}
        >
          {isVisible ? "Hide" : "Show"}
        </Button>
      )}
    </>
  );
}

/** A sentence about a value the field does not show, with the button that lets go of it. */
function TextWithButton(props: {
  readonly id?: string;
  readonly sentence: string;
  readonly action: string;
  readonly actionLabel: string;
  readonly isOff: boolean;
  readonly isBusy: boolean;
  readonly onAction: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-fg-secondary">
      <p id={props.id} className="min-w-0 break-words">
        {props.sentence}
      </p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-label={props.actionLabel}
        disabled={props.isOff}
        aria-disabled={props.isBusy}
        className={QUIET_BUTTON}
        onClick={props.onAction}
      >
        {props.action}
      </Button>
    </div>
  );
}
