"use client";

import type { ScreenFailure } from "./screen-answer";

/** The parts the provider install screen's sections share. */

/** How many characters of a digest or an integrity a table shows; the whole one is its title. */
const SHOWN_HASH_LENGTH = 12;

/** A digest shortened to its first characters, the whole one in its title. */
export function ShortHash({ value }: { value: string }) {
  return (
    <span title={value} className="font-mono">
      {value.length > SHOWN_HASH_LENGTH ? `${value.slice(0, SHOWN_HASH_LENGTH)}…` : value}
    </span>
  );
}

/** A time as the reader's locale writes it, the ISO text in its title. */
export function Time({ iso }: { iso: string }) {
  return (
    <time dateTime={iso} title={iso}>
      {new Date(iso).toLocaleString()}
    </time>
  );
}

/**
 * A request that did not succeed, shown where it was made: Studio's sentence, its reason code, each refusal with its
 * rule, and what the reader can do next.
 */
export function FailureNotice({ failure, action }: { failure: ScreenFailure; action?: React.ReactNode }) {
  const lines = [
    ...failure.refusals.map(({ rule, subject, sentence }) =>
      subject === undefined ? `${rule}: ${sentence}` : `${rule}: ${subject}: ${sentence}`,
    ),
    ...failure.reasons.map(({ rule, sentence }) => `${rule}: ${sentence}`),
  ];
  return (
    <div
      role="alert"
      className="space-y-2 rounded-lg border border-danger-tint/20 bg-danger-tint/10 p-3 text-sm text-danger"
    >
      <p>
        {failure.sentence}
        {failure.reason !== null && <code className="ml-2 font-mono text-xs">{failure.reason}</code>}
      </p>
      {lines.length > 0 && (
        <ul className="space-y-1 font-mono text-xs">
          {lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      {failure.installerOutput.length > 0 && (
        <section aria-label="The installer's last lines" className="space-y-1">
          <p className="text-xs font-medium">The installer&apos;s last lines</p>
          <pre className="max-h-64 overflow-auto rounded-md border border-danger-tint/20 bg-canvas p-2 font-mono text-xs whitespace-pre-wrap text-fg">
            {failure.installerOutput.join("\n")}
          </pre>
        </section>
      )}
      {action}
    </div>
  );
}
