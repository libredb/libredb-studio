/**
 * The form the embedded workspace holds a host's statement verdict to (`onStatementVerdict` of `StudioWorkspaceProps`),
 * before it refuses a statement, opens the safety dialog with a typed ask, or runs it unasked.
 *
 * The verdict comes from the host, so the workspace reads it as data from outside: `heldStatementVerdict` answers a
 * frozen copy holding only the form's own members, or throws `UNREADABLE_VERDICT_ANSWER`, a sentence that quotes
 * nothing the host sent. So only a held answer whose `decision` is exactly `"run"` runs a statement unasked, and no
 * answer of another form opens a dialog or runs anything. The bounds are the SDK's for a confirmation reader's answer,
 * the ones a package's reading is held to on the server, so a verdict answered by `readStatementVerdict` of
 * `@libredb/studio/providers` always passes.
 *
 * Browser code: no React, no `node:` import.
 */
import {
  CONFIRMATION_REFUSAL_MAX_CHARACTERS,
  CONFIRMATION_TARGET_MAX_CHARACTERS,
  CONFIRMATION_TARGETS_MAX,
  CONFIRMATION_TYPED_TEXT_MAX_CHARACTERS,
} from "@libredb/provider-sdk/calls";
import type { StatementVerdict, TypedConfirmation } from "@/lib/editor/statement-analysis";

/** The sentence an answer of no verdict form is refused in. */
export const UNREADABLE_VERDICT_ANSWER = "This host answered no verdict this workspace can read.";

/** The sentence a verdict that failed with no sentence of its own (a rejection with no `Error` message) is drawn in. */
export const VERDICT_READER_FAILED = "This host's verdict reader failed without a sentence.";

/**
 * Why a run whose verdict landed ran nothing: the connection the verdict was asked for is no longer the open one,
 * because the host's list closed or replaced it while the verdict was awaited.
 */
export const VERDICT_ELSEWHERE_SENTENCE =
  "This statement was not run: the connection it was sent for is no longer the open one. Open the connection it is meant for and run it again.";

/** A text of 1 to `max` UTF-16 code units, as `String.length` counts them. */
function boundedText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max;
}

/** A record whose members can be read, or `undefined` for any other value, a list included. */
function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * The typed ask held to its form: `null`; a `text` ask whose `expected` is a text of 1 to
 * `CONFIRMATION_TYPED_TEXT_MAX_CHARACTERS`; or a `connection-name` ask whose `expected` is not empty (the dialog compares
 * exactly, so an empty one would match an empty field) and whose `targets` is a list of at most
 * `CONFIRMATION_TARGETS_MAX` texts of at most `CONFIRMATION_TARGET_MAX_CHARACTERS`, empty allowed. `undefined` for any
 * other value.
 */
function heldTypedConfirmation(value: unknown): TypedConfirmation | null | undefined {
  if (value === null) return null;
  const ask = recordOf(value);
  if (ask === undefined) return undefined;
  if (ask.type === "text") {
    if (!boundedText(ask.expected, CONFIRMATION_TYPED_TEXT_MAX_CHARACTERS)) return undefined;
    return Object.freeze({ type: "text", expected: ask.expected });
  }
  if (ask.type === "connection-name") {
    const { expected, targets } = ask;
    if (typeof expected !== "string" || expected === "") return undefined;
    if (!Array.isArray(targets) || targets.length > CONFIRMATION_TARGETS_MAX) return undefined;
    const held: string[] = [];
    for (const target of targets) {
      if (typeof target !== "string" || target.length > CONFIRMATION_TARGET_MAX_CHARACTERS) return undefined;
      held.push(target);
    }
    // `TypedConfirmation` types its targets as a mutable list; the copy is frozen all the same.
    return Object.freeze({ type: "connection-name", expected, targets: Object.freeze(held) as string[] });
  }
  return undefined;
}

/**
 * `answer` held to the verdict's form, as a frozen copy of the form's own members alone:
 *
 * - `{ decision: "run" }`;
 * - `{ decision: "refuse", refusal }`, the refusal a text of 1 to `CONFIRMATION_REFUSAL_MAX_CHARACTERS`;
 * - `{ decision: "confirm", unreadable, typedConfirmation }`, `unreadable` a boolean and the typed ask held as
 *   `heldTypedConfirmation` holds it.
 *
 * Any other value throws an `Error` of `UNREADABLE_VERDICT_ANSWER`.
 */
export function heldStatementVerdict(answer: unknown): StatementVerdict {
  const verdict = recordOf(answer);
  if (verdict?.decision === "run") return Object.freeze({ decision: "run" });
  if (verdict?.decision === "refuse" && boundedText(verdict.refusal, CONFIRMATION_REFUSAL_MAX_CHARACTERS)) {
    return Object.freeze({ decision: "refuse", refusal: verdict.refusal });
  }
  if (verdict?.decision === "confirm" && typeof verdict.unreadable === "boolean") {
    const typedConfirmation = heldTypedConfirmation(verdict.typedConfirmation);
    if (typedConfirmation !== undefined) {
      return Object.freeze({ decision: "confirm", unreadable: verdict.unreadable, typedConfirmation });
    }
  }
  throw new Error(UNREADABLE_VERDICT_ANSWER);
}
