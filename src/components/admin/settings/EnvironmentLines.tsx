import type { ReactNode } from "react";
import { CopyButton } from "@/components/copy-button";
import { Button } from "@/components/ui/button";
import type { SettingRow, SettingsAnswer } from "@/lib/settings/answer";
import { canBeCopied, type CopyRow, copyRows, isPlace, KEY, placesBehindTheKey } from "./copy-choices";

/** The id of the heading, which gets the keyboard after a copy. */
export const ENVIRONMENT_HEADING = "settings-environment";
const COPY_ALL = "settings-copy-all";

const inWords = (rows: readonly SettingRow[]) => rows.map(({ name }) => name).join(" and ");
const linesOf = (rows: readonly SettingRow[]) => `the ${rows.length > 1 ? "lines" : "line"} of ${inWords(rows)}`;
const are = (rows: readonly SettingRow[]) => (rows.length > 1 ? "are" : "is");
const savedValues = (rows: readonly SettingRow[]) => `the saved ${rows.length > 1 ? "values" : "value"}`;

/** Whether nothing but another text in the environment helps: Studio does not take the one that is there as it is. */
const isToCorrect = ({ problem, control, copy }: CopyRow): boolean =>
  copy.problem !== null && (problem !== null || control?.kind === "switch");

/** What is wrong with a line that has to be corrected, and what to do about it. */
function correction(row: CopyRow, isKeyThere: boolean): string {
  const { problem, control, copy, stored } = row;
  // Of a number the problem says what is used in its place, and the one of the copy what to write.
  const what = control?.kind === "number" ? [problem, copy.problem] : [problem ?? copy.problem];
  // Without its line the key would go to the default place.
  const how =
    isPlace(row) && isKeyThere
      ? "Correct the line in the environment."
      : `Correct the line in the environment, or delete it: ${stored === null ? "the default" : "the value saved in Studio"} applies then.`;
  return [...what, how].join(" ");
}

/** Opens the choice of what is copied, for the settings of one card or for every one. */
export function CopyToStudio({ of, id, onClick }: { of?: string; id: string; onClick: () => void }) {
  return (
    <Button
      id={id}
      type="button"
      variant="outline"
      size="sm"
      aria-label={of === undefined ? undefined : `Copy to Studio: ${of}`}
      className="border-hairline-strong text-fg-secondary dark:border-hairline-strong"
      onClick={onClick}
    >
      {of === undefined ? "Copy all to Studio" : "Copy to Studio"}
    </Button>
  );
}

/**
 * How the settings get from the environment of the server into Studio, one step after the other, and what each line of
 * the environment that Studio reads is still there for. It names variables and shows none of their values.
 */
export function EnvironmentLines({
  answer,
  copied,
  onCopy,
}: {
  answer: SettingsAnswer;
  /** The version the last copy made, or null. */
  copied: number | null;
  onCopy: (opener: string) => void;
}) {
  const { settings, record, warnings } = answer;
  const rows = copyRows(settings);
  if (rows.length === 0) return null;

  const removable = rows.filter(({ copy }) => copy.removable);
  // The key's line first, so that whoever deletes from the top and stops has nothing left that sends it elsewhere.
  const canGo = [...removable.filter(({ name }) => name === KEY), ...removable.filter(({ name }) => name !== KEY)];
  const places = canGo.filter(isPlace);
  const toCopy = rows.filter(canBeCopied);
  const hasSteps = toCopy.length > 0 || canGo.length > 0;
  const left = rows.filter((row) => !row.copy.removable && !canBeCopied(row));
  const toCorrect = left.filter(isToCorrect);
  const staying = left.filter((row) => !isToCorrect(row));
  const isKeyThere = rows.some(({ name }) => name === KEY);
  const behind = placesBehindTheKey(settings);
  const alone = settings.filter(
    ({ source, control, fixedAtBuild }) => source === "environment" && control === null && !fixedAtBuild,
  );
  const mayNotLast = warnings.find(({ id }) => id === "not-persistent");

  return (
    <section
      aria-labelledby={ENVIRONMENT_HEADING}
      className="space-y-4 rounded-xl border border-hairline bg-panel p-4 text-sm break-words text-fg-secondary"
    >
      <div className="space-y-2">
        <h3 id={ENVIRONMENT_HEADING} tabIndex={-1} className="scroll-mt-4 text-sm font-semibold text-fg outline-none">
          From the environment into Studio
        </h3>
        {/* There before its sentence, because a screen reader reads out only what appears in a region it knows. */}
        <p aria-live="polite" className="text-success empty:absolute">
          {copied !== null &&
            copied === record.version &&
            `Version ${copied} holds what you copied. Nothing changed by it${canGo.length > 0 ? ": go on with the lines that can go" : ""}.`}
        </p>
        {hasSteps && (
          <p>Studio can keep these settings itself, so that their lines in the environment are no longer needed.</p>
        )}
      </div>
      <LeftBehind settings={settings} />
      {hasSteps && <Steps mayNotLast={mayNotLast?.sentence} />}
      {toCopy.length > 0 && <CopyToStudio id={COPY_ALL} onClick={() => onCopy(COPY_ALL)} />}

      {canGo.length > 0 && (
        <div className="space-y-2">
          <Title>Lines that can go</Title>
          <p>Studio holds the same values. Delete all of these lines, then restart once.</p>
          {canGo[0].name === KEY && places.length > 0 && (
            <p className="text-warning">
              {`Delete ${KEY} first, or together with ${inWords(places)}. If ${linesOf(places)} ${are(places)} gone while the line of ${KEY} is still there, Studio does not use ${savedValues(places)}. It could send the key to another server.`}
            </p>
          )}
          <div className="flex items-start justify-between gap-2 rounded-lg border border-hairline bg-surface p-3">
            <pre className="min-w-0 font-mono text-xs break-all whitespace-pre-wrap text-fg">
              {canGo.map(({ name }) => name).join("\n")}
            </pre>
            <CopyButton
              text={canGo.map(({ name }) => name).join("\n")}
              testId="copy-environment-names"
              label="Copy the names"
              className="shrink-0 text-xs"
            />
          </div>
        </div>
      )}
      {toCopy.length > 0 && (
        <Lines
          title="Lines to copy first"
          rows={toCopy}
          why={({ name, copy }) => {
            if (name === KEY && behind.length > 0) {
              return `Read the warning above first. A copy of the key removes the saved ${inWords(behind)}.`;
            }
            return copy.stored === "none" ? "Not in Studio yet." : "Studio holds another one.";
          }}
        />
      )}
      {toCorrect.length > 0 && (
        <Lines title="Lines to correct" rows={toCorrect} why={(row) => correction(row, isKeyThere)} />
      )}
      {staying.length > 0 && (
        <Lines
          title="Lines that stay"
          rows={staying}
          why={({ copy }) => copy.problem ?? `Copied. Its line stays until ${KEY} is copied too.`}
        />
      )}
      <div className="space-y-2 text-xs text-fg-tertiary">
        {alone.length > 0 && (
          <p>{`Studio reads these from the environment alone, also where the system sets them: ${alone.map(({ name }) => name).join(", ")}.`}</p>
        )}
        <p>
          Keep every other line too. These lists are about the server that answered this page. Another server can have
          other lines, and then it has other lists.
        </p>
      </div>
    </section>
  );
}

function Title({ children }: { children: string }) {
  return <h4 className="text-sm font-medium text-fg">{children}</h4>;
}

function Lines({ title, rows, why }: { title: string; rows: readonly CopyRow[]; why: (row: CopyRow) => ReactNode }) {
  return (
    <div className="space-y-2">
      <Title>{title}</Title>
      <ul aria-label={title} className="space-y-2">
        {rows.map((row) => (
          <li key={row.name}>
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className="text-fg">{row.label}</span>
              <code className="font-mono text-xs break-all text-fg-tertiary">{row.name}</code>
            </div>
            <p className="text-xs">{why(row)}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Says how to go on where the lines of the provider and the address were deleted and the one of the key was not. */
function LeftBehind({ settings }: { settings: readonly SettingRow[] }) {
  const places = placesBehindTheKey(settings);
  const key = settings.find(({ name }) => name === KEY);
  if (places.length === 0 || key?.copy == null) return null;
  const saved = savedValues(places);
  const isOne = places.length === 1;
  return (
    <p className="rounded-lg border border-warning-tint/25 bg-warning-tint/10 p-3 text-warning">
      {`${inWords(places)} ${are(places)} saved in Studio, and ${isOne ? "its line is" : "their lines are"} gone from the environment. While the line of ${KEY} is there, Studio uses that key without ${saved}. `}
      {key.stored === null
        ? `To use ${saved} with this key, put ${linesOf(places)} back and restart Studio. `
        : `If you copied the key too, delete the line of ${KEY}. Otherwise put ${linesOf(places)} back. Then restart Studio. `}
      {`A copy of the key now removes ${saved}.`}
    </p>
  );
}

/** The way from the environment into the store, for a page that has a line to copy or to delete. */
function Steps({ mayNotLast }: { mayNotLast: string | undefined }) {
  return (
    <>
      {mayNotLast !== undefined && <p className="text-warning">{mayNotLast}</p>}
      <ol aria-label="Steps" className="list-decimal space-y-2 pl-5">
        <li>
          Copy the values to Studio. Nothing changes by it, because a line in the environment wins over Studio's store.
        </li>
        <li>
          Delete the lines named under Lines that can go, and only those. They stand where the server gets its
          environment, such as the .env file, the compose file or the service. A line deleted before its value was
          copied leaves the default in force.
        </li>
        <li>Restart Studio once. The same values are in force then, and their fields can be changed here.</li>
      </ol>
      <p>
        Several Studio servers can share one store. A server without these lines uses the copied values at once. Delete
        the lines of every server and restart them all.
      </p>
      <p>
        In a container the lines change only with a new container. Studio's data directory has to be on a volume that
        lasts, or the copied values go with the old one. Keep the key somewhere until the model answers.
      </p>
      <p>
        You can stop after each step and go on another day. Until a line is gone and Studio has restarted, the
        environment goes on winning and its field stays locked.
      </p>
    </>
  );
}
