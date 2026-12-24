import type { ReactNode } from "react";
import { CopyButton } from "@/components/copy-button";
import { Button } from "@/components/ui/button";
import type { SettingRow, SettingsAnswer } from "@/lib/settings/answer";
import { canBeCopied, type CopyRow, copyRows, isPlace, KEY, placesBehindTheKey } from "./copy-choices";

/** The id of the heading, which gets the keyboard after a copy. */
export const ENVIRONMENT_HEADING = "settings-environment";
const COPY_ALL = "settings-copy-all";

const inWords = (rows: readonly SettingRow[]) => rows.map(({ name }) => name).join(" and ");
const them = (rows: readonly SettingRow[]) => (rows.length > 1 ? "them" : "it");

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
  const staying = rows.filter((row) => !row.copy.removable && !canBeCopied(row));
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
        <p>Studio can keep these settings itself, so that their lines in the environment are no longer needed.</p>
      </div>
      <LeftBehind settings={settings} />
      {mayNotLast !== undefined && <p className="text-warning">{mayNotLast.sentence}</p>}
      <ol aria-label="Steps" className="list-decimal space-y-2 pl-5">
        <li>
          Copy the values to Studio. Nothing changes by it, because a line in the environment wins over Studio's store.
          A replica without these lines uses the copied values at once.
        </li>
        <li>
          Delete the lines named under Lines that can go, and only those. They stand where the server gets its
          environment, such as the .env file, the compose file or the service. A line deleted before its value was
          copied leaves the default in force.
        </li>
        <li>
          Restart Studio once. The same values are in force then, and their fields can be changed here. Where several
          replicas run, delete the lines of each one and restart them all.
        </li>
      </ol>
      <p>
        In a container the lines change only with a new container. Studio's data directory has to be on a volume that
        lasts, or the copied values go with the old one. Keep the key somewhere until the model answers.
      </p>
      <p>
        You can stop after each step and go on another day. Until a line is gone and Studio has restarted, the
        environment goes on winning and its field stays locked.
      </p>
      {toCopy.length > 0 && <CopyToStudio id={COPY_ALL} onClick={() => onCopy(COPY_ALL)} />}

      {canGo.length > 0 && (
        <div className="space-y-2">
          <Title>Lines that can go</Title>
          <p>Studio holds the same values. Delete all of these lines, then restart once.</p>
          {canGo[0].name === KEY && places.length > 0 && (
            <p className="text-warning">
              {`Delete ${KEY} first, or together with ${inWords(places)}. While its line is there, Studio takes ${them(places)} from the environment alone, and without ${them(places)} the key could go to another server.`}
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
              return `See the note above first: copying it removes the saved ${inWords(behind)}.`;
            }
            return copy.stored === "none" ? "Not in Studio yet." : "Studio holds another one.";
          }}
        />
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
          Keep every other line too. All of this is about the server that answered: a replica with other lines has a
          list of its own.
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
  const names = inWords(places);
  const it = them(places);
  const theirs = places.length > 1 ? "theirs" : "its line";
  return (
    <p className="rounded-lg border border-warning-tint/25 bg-warning-tint/10 p-3 text-warning">
      {`Studio holds ${names} and does not use ${it} while ${KEY} is in the environment: the key there is used without ${it}. `}
      {key.stored === null
        ? `To use ${it} with this key, put ${theirs} back into the environment and restart Studio. `
        : `If you copied the key with ${it}, delete the line of ${KEY} too, or put ${theirs} back, and restart Studio. `}
      {`Copying the key now removes ${it}.`}
    </p>
  );
}
