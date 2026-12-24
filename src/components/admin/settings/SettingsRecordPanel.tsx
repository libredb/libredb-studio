import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { AdminSettings } from "@/hooks/use-admin-settings";
import type { SettingRow, SettingsAnswer, StoredValue } from "@/lib/settings/answer";
import { isAboutPage, RequestNotice } from "./SettingsNotices";
import { SignInAgain } from "./SignInAgain";

/** The text each setting has on one side of the stored settings, without those that have none to show. */
function textsOf(settings: readonly SettingRow[], side: keyof Pick<StoredValue, "value" | "held">) {
  return Object.fromEntries(
    settings.flatMap(({ name, stored }) => {
      const text = stored?.[side] ?? null;
      return text === null ? [] : [[name, text]];
    }),
  );
}

/** What this Studio does until the decision, by the version it holds. */
function meanwhile(held: number | null): string {
  if (held === null) return "Until you decide, a feature whose settings are not in the environment may be off.";
  const before = held === 0 ? "without stored settings, as before" : `with the values of version ${held}`;
  return `Until you decide or restart it, this Studio goes on ${before}.`;
}

function Text({ text }: { text: string | null }) {
  if (text === null) return <span className="text-fg-muted">None to show</span>;
  return <code className="font-mono text-xs break-all text-fg">{text}</code>;
}

/**
 * Stored settings that are not in force, with what they hold and the ways out. Each way saves a new version that
 * replaces the record as a whole, by the values handed to `onDecide`.
 */
export function SettingsRecordPanel({
  answer,
  edit,
  onDecide,
  onReadAgain,
}: {
  answer: SettingsAnswer;
  edit: AdminSettings;
  onDecide: (set: Readonly<Record<string, string>>) => void;
  onReadAgain: () => void;
}) {
  const { record, settings, signedInRecently } = answer;
  const rows = settings.filter(({ stored }) => stored !== null);
  const inStore = textsOf(rows, "value");
  const held = textsOf(rows, "held");
  const hasStoreValues = Object.keys(inStore).length > 0;
  // Version 0 is an empty store, whose values are none: keeping them is what "Discard them" does.
  const holdsRecord = record.heldVersion !== null && record.heldVersion > 0;

  const ways = [
    {
      label: "Keep the values in force",
      what: `Saves the values of version ${record.heldVersion}, which this Studio still holds, as a new version.`,
      set: held,
      isOffered: holdsRecord,
    },
    {
      label: "Put these values in force",
      what: "Saves the values in the store, as shown here, as a new version.",
      set: inStore,
      isOffered: hasStoreValues,
    },
    {
      label: "Discard them",
      what: "Saves an empty version: only the environment and the defaults apply then.",
      set: {},
      isOffered: true,
    },
  ].filter(({ isOffered }) => isOffered);

  return (
    <section
      aria-labelledby="settings-record-heading"
      className="space-y-4 rounded-xl border border-warning-tint/25 bg-warning-tint/10 p-4"
    >
      <h3 id="settings-record-heading" className="text-sm font-semibold text-fg">
        The stored settings need your decision
      </h3>
      <div className="space-y-1 text-sm break-words text-fg-secondary">
        <p>{record.sentence}</p>
        {record.reason !== "newer" && <p>They are not in force.</p>}
        {hasStoreValues && <p>Check the values below: Studio cannot tell who changed them.</p>}
        <p>{meanwhile(record.heldVersion)}</p>
      </div>
      {rows.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-hairline bg-panel">
          <Table aria-label="Values of the stored settings">
            <TableHeader>
              <TableRow>
                <TableHead scope="col">Setting</TableHead>
                {hasStoreValues && <TableHead scope="col">In the store</TableHead>}
                {holdsRecord && <TableHead scope="col">Held by this Studio</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(({ name, label, stored }) => (
                <TableRow key={name}>
                  <TableHead scope="row" className="h-auto space-y-1 p-2 align-top font-normal whitespace-normal">
                    <div className="text-fg">{label}</div>
                    <code className="block font-mono text-xs break-all text-fg-tertiary">{name}</code>
                    {edit.problems[name] !== undefined && <p className="text-xs text-danger">{edit.problems[name]}</p>}
                  </TableHead>
                  {hasStoreValues && (
                    <TableCell className="align-top whitespace-normal">
                      <Text text={stored?.value ?? null} />
                    </TableCell>
                  )}
                  {holdsRecord && (
                    <TableCell className="align-top whitespace-normal">
                      <Text text={stored?.held ?? null} />
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {record.unknownNames.length > 0 && (
        <p className="text-sm break-words text-fg-secondary">
          These settings are dropped, because this version does not know them:{" "}
          <span className="font-mono text-xs">{record.unknownNames.join(", ")}</span>
        </p>
      )}
      {!signedInRecently && <SignInAgain />}
      <ul className="space-y-3">
        {ways.map(({ label, what, set }, index) => (
          <li key={label} className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!signedInRecently}
              aria-disabled={edit.saving}
              aria-describedby={`settings-record-way-${index}`}
              className="self-start border-hairline-strong bg-panel text-fg aria-disabled:opacity-50 dark:border-hairline-strong dark:bg-panel sm:w-52"
              onClick={() => onDecide(set)}
            >
              {label}
            </Button>
            <p id={`settings-record-way-${index}`} className="text-xs text-fg-secondary">
              {what}
            </p>
          </li>
        ))}
      </ul>
      <RequestNotice edit={edit} isHere={isAboutPage} onReadAgain={onReadAgain} />
    </section>
  );
}
