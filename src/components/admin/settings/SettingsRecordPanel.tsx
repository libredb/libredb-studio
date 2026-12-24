import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { AdminSettings } from "@/hooks/use-admin-settings";
import type { SettingRow, SettingsAnswer, StoredValue } from "@/lib/settings/answer";
import { isAboutPage, RequestNotice } from "./SettingsNotices";
import { SignInAgain } from "./SignInAgain";
import { inFieldWords } from "./value-words";

/** The id of the panel's heading, which gets the keyboard where a request finds that there is a decision to make. */
export const RECORD_HEADING = "settings-record-heading";

/** One side of a stored setting: its text, and why a save cannot take that over. Both are null where there is none. */
interface Side {
  readonly text: string | null;
  readonly leftOut: string | null;
}

const NOTHING: Side = { text: null, leftOut: null };
const inStoreOf = (stored: StoredValue | null): Side =>
  stored === null ? NOTHING : { text: stored.value, leftOut: stored.valueLeftOut };
const inForceOf = (stored: StoredValue | null): Side =>
  stored === null ? NOTHING : { text: stored.held, leftOut: stored.heldLeftOut };

/** What a decision for one side saves, and why it has to leave out each of the others. */
function takeOver(settings: readonly SettingRow[], sideOf: (stored: StoredValue | null) => Side) {
  const sides = settings.map(({ name, label, stored }) => ({ name, label, ...sideOf(stored) }));
  return {
    isThere: sides.some(({ text, leftOut }) => text !== null || leftOut !== null),
    set: Object.fromEntries(
      sides.flatMap(({ name, text, leftOut }) => (text === null || leftOut !== null ? [] : [[name, text]])),
    ),
    leftOut: sides.flatMap(({ label, leftOut }) => (leftOut === null ? [] : [`${label}: ${leftOut}`])),
  };
}

const hasAny = (set: Readonly<Record<string, string>>): boolean => Object.keys(set).length > 0;

/** What this Studio does until the decision, by the version it holds. */
function meanwhile(held: number | null): string {
  if (held === null) return "Until you decide, a feature whose settings are not in the environment may be off.";
  const before = held === 0 ? "without stored settings, as before" : `with the values of version ${held}`;
  return `Until you decide or restart it, this Studio goes on ${before}.`;
}

function Text({ row, side: { text, leftOut } }: { row: SettingRow; side: Side }) {
  if (row.secret) return <span className="text-fg-tertiary">Not shown</span>;
  if (text === null) return leftOut === null ? null : <span className="text-fg-tertiary">None to show</span>;
  return <code className="font-mono text-xs break-all text-fg">{inFieldWords(row, text)}</code>;
}

const KEY_MAY_STAY =
  "The saved key stays only where Studio can tell that it was typed for the provider and the address that are put in force. Otherwise it is removed: type it again afterwards under AI model.";
const KEY_GOES =
  "The saved key is removed with each of these, because Studio cannot tell that it belongs to these settings. Type it again afterwards under AI model.";

/**
 * Stored settings that are not in force, with what they hold and the ways out. Each way saves a new version that
 * replaces the record as a whole, by the values handed to `onDecide`. A saved key is in none of them: the server keeps it
 * where it can, and the panel says so before the decision.
 */
export function SettingsRecordPanel({
  answer,
  edit,
  onDecide,
  onReadAgain,
}: {
  answer: SettingsAnswer;
  edit: AdminSettings;
  onDecide: (set: Readonly<Record<string, string>>, unset: readonly string[]) => void;
  onReadAgain: () => void;
}) {
  const { record, settings, signedInRecently } = answer;
  const rows = settings.filter(({ stored }) => stored !== null);
  const inStore = takeOver(rows, inStoreOf);
  const inForce = takeOver(rows, inForceOf);
  const hasStoreValues = inStore.isThere;
  // Version 0 is an empty store, whose values are none: keeping them is what "Discard them" does.
  const holdsRecord = record.heldVersion !== null && record.heldVersion > 0;

  const key = rows.find(({ secret }) => secret);
  const canKeep = holdsRecord && (hasAny(inForce.set) || key !== undefined);

  const hasDrafts = Object.keys(edit.drafts).length > 0;
  // The notice leads to the sign-in then.
  const isSignedOut = edit.notice?.next === "sign-in" && isAboutPage(edit.notice);

  const ways = [
    {
      label: "Keep the values in force",
      what: [
        `Saves the values of version ${record.heldVersion}, which this Studio still holds, as a new version.`,
        ...inForce.leftOut.map((why) => `Leaves out ${why}`),
      ].join(" "),
      set: inForce.set,
      unset: [],
      isOffered: canKeep,
    },
    {
      label: "Put the values in the store in force",
      what: [
        "Saves the values in the store, as shown here, as a new version.",
        ...inStore.leftOut.map((why) => `Leaves out ${why}`),
      ].join(" "),
      set: inStore.set,
      unset: [],
      isOffered: hasAny(inStore.set),
    },
    {
      label: "Discard them",
      what: `Removes every saved value${key === undefined ? "" : " and the saved key"}: only the environment and the defaults apply then.`,
      set: {},
      unset: key === undefined ? [] : [key.name],
      isOffered: true,
    },
  ].filter(({ isOffered }) => isOffered);
  // Where discarding is the only way, it says itself that the key goes.
  const keySentence = key === undefined || ways.length === 1 ? null : holdsRecord ? KEY_MAY_STAY : KEY_GOES;
  // Why a way that seems to be there is not offered.
  const closed = [
    { sentence: "Nothing of the store can be put in force.", isOffered: hasAny(inStore.set), ...inStore },
    { sentence: "Nothing in force can be saved again.", isOffered: canKeep, ...inForce },
  ].filter(({ isOffered, leftOut }) => !isOffered && leftOut.length > 0);

  return (
    <section
      aria-labelledby={RECORD_HEADING}
      className="space-y-4 rounded-xl border border-warning-tint/25 bg-warning-tint/10 p-4"
    >
      <h3 id={RECORD_HEADING} tabIndex={-1} className="scroll-mt-4 text-sm font-semibold text-fg outline-none">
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
                {holdsRecord && <TableHead scope="col">In force now</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.name}>
                  <TableHead scope="row" className="h-auto space-y-1 p-2 align-top font-normal whitespace-normal">
                    <div className="text-fg">{row.label}</div>
                    <code className="block font-mono text-xs break-all text-fg-tertiary">{row.name}</code>
                    {edit.problems[row.name] !== undefined && (
                      <p className="text-xs text-danger">{edit.problems[row.name]}</p>
                    )}
                  </TableHead>
                  {hasStoreValues && (
                    <TableCell className="align-top whitespace-normal">
                      <Text row={row} side={inStoreOf(row.stored)} />
                    </TableCell>
                  )}
                  {holdsRecord && (
                    <TableCell className="align-top whitespace-normal">
                      <Text row={row} side={inForceOf(row.stored)} />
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
          These settings are dropped too: <span className="font-mono text-xs">{record.unknownNames.join(", ")}</span>
        </p>
      )}
      {keySentence !== null && <p className="text-sm break-words text-fg-secondary">{keySentence}</p>}
      {!signedInRecently && !isSignedOut && (
        <SignInAgain onSignedOut={hasDrafts ? edit.signedOut : undefined} onBack={onReadAgain} />
      )}
      {closed.map(({ sentence, leftOut }) => (
        <p key={sentence} className="text-sm break-words text-fg-secondary">
          {[sentence, ...leftOut].join(" ")}
        </p>
      ))}
      <ul className="space-y-3">
        {ways.map(({ label, what, set, unset }, index) => (
          <li key={label} className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!signedInRecently}
              aria-disabled={edit.saving}
              aria-describedby={`settings-record-way-${index}`}
              className="self-start border-hairline-strong bg-panel text-fg aria-disabled:opacity-50 dark:border-hairline-strong dark:bg-panel sm:w-64"
              onClick={() => onDecide(set, unset)}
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
