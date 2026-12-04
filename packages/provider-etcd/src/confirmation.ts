/**
 * etcdctl's confirmation reader, for the function table's slot `/statementLanguageData/confirmation/function`: Studio
 * calls it on its server with the statement alone, for a text of up to the SDK's `CONFIRMATION_TEXT_MAX_BYTES` (the
 * language bounds no text, as etcd's legacy row of Studio's confirmation vocabulary did not), and its answer is the
 * gate's whole answer (`decidesAlone`).
 *
 * It reads the text once with the parser the console runs, through guard.ts (`assessEtcdText`), so what asks and what
 * runs are one parse of one text:
 * - a text the parser refuses is refused before anything is sent, with the parser's sentence;
 * - otherwise the reader names the declared operations the command runs (put, del and lease revoke, in the order the
 *   assessment names them, once each), and the typed ask guard.ts states for it: a single range delete asks its key
 *   as it is typed, a lease revoke its lease id, and several ranges or the whole key space the connection's name with
 *   each target listed, the whole key space as "every key".
 * It never answers that it cannot tell, since it reads every text it is handed.
 *
 * Two rules keep an answer within what the SDK's answer check admits (`checkFunctionAnswer`), so a refused command
 * stays refused and a typed ask stays typed, never turning into the one click Studio asks for an answer it refuses:
 * - where the parser's sentence quotes a word that holds a character no confirmation sentence may show, the reader
 *   answers the same refusal with the word named by its line and column instead (the refusal's `echo.placed`). Those
 *   characters are the SDK's own two sentence rules (packages/provider-sdk/src/calls/functions.ts,
 *   `SENTENCE_CONTROL_CHARACTER` and `REQUEST_FORMAT_CHARACTER`, which it does not export): a control character, a
 *   format character, or a line or paragraph separator;
 * - a typed ask the SDK's bounds cannot carry as written is asked as the connection's name: a typed key longer than
 *   `CONFIRMATION_TYPED_TEXT_MAX_CHARACTERS` becomes the one target "a key written in N characters, too long to list",
 *   a target longer than `CONFIRMATION_TARGET_MAX_CHARACTERS` is named by its kind and length the same way, and past
 *   `CONFIRMATION_TARGETS_MAX` targets the first ones are listed and the last names the count of the rest. No target is
 *   cut, so nothing listed reads as a key it is not.
 */
import {
  CONFIRMATION_TARGET_MAX_CHARACTERS,
  CONFIRMATION_TARGETS_MAX,
  CONFIRMATION_TYPED_TEXT_MAX_CHARACTERS,
  type ConfirmationReading,
  type ConfirmationTypedAsk,
} from "@libredb/provider-sdk/calls";
import { assessEtcdText, ETCD_DESTRUCTIVE_OPERATIONS, type EtcdTypedConfirmation } from "./guard";

/**
 * etcdctl's confirmation facts, as its statement language data states them: the operations the gate asks about, the
 * reader deciding alone, no statement posted for an AI analysis (a put's value is part of the statement), and no text
 * bound of the language's own.
 */
export const ETCD_CONFIRMATION = Object.freeze({
  operations: Object.freeze([...ETCD_DESTRUCTIVE_OPERATIONS]),
  decidesAlone: true,
  safetyAnalysis: false,
  maxTextBytes: null,
});

/** A character the SDK refuses in a confirmation sentence: C0 and C1 controls, DEL, format characters, U+2028, U+2029. */
const UNSHOWABLE = /[\u0000-\u001f\u007f-\u009f\p{Cf}\u2028\u2029]/u;

/** How guard.ts lists a target of a typed name, by the kind its suffix states, and how a target too long is named. */
const TARGET_KINDS: readonly (readonly [suffix: string, kind: string])[] = [
  [" (prefix)", "a prefix"],
  [" (from key)", "a from-key range"],
  [" (range)", "a key range"],
];

/** `kind` named by the length of the text written for it, where the text is too long to list. */
const tooLong = (kind: string, length: number): string => `${kind} written in ${length} characters, too long to list`;

/**
 * A target as the dialog lists it: as written where it fits the SDK's bound, else named by its kind and length.
 *
 * @throws {Error} When a target too long to list ends with none of guard.ts's kinds: guard.ts writes no other.
 */
function listedTarget(target: string): string {
  if (target.length <= CONFIRMATION_TARGET_MAX_CHARACTERS) return target;
  const kind = TARGET_KINDS.find(([suffix]) => target.endsWith(suffix));
  if (kind === undefined) throw new Error("A typed name's target ends with no kind guard.ts writes.");
  return tooLong(kind[1], target.length - kind[0].length);
}

/** guard.ts's typed ask, within the SDK's bounds, asked as it states it wherever it fits them. */
function boundedAsk(typed: EtcdTypedConfirmation): ConfirmationTypedAsk {
  if (typed.type === "text") {
    if (typed.text.length <= CONFIRMATION_TYPED_TEXT_MAX_CHARACTERS) return { type: "text", text: typed.text };
    return { type: "connection-name", targets: [tooLong("a key", typed.text.length)] };
  }
  const targets = typed.targets.map(listedTarget);
  if (targets.length <= CONFIRMATION_TARGETS_MAX) return { type: "connection-name", targets };
  const listed = CONFIRMATION_TARGETS_MAX - 1;
  return {
    type: "connection-name",
    targets: [...targets.slice(0, listed), `and ${targets.length - listed} more targets`],
  };
}

/** The confirmation gate's reading of one etcdctl command. */
export function etcdConfirmation(text: string): ConfirmationReading {
  const read = assessEtcdText(text);
  if (!read.ok) {
    const { echo, message } = read.refusal;
    return { kind: "refusal", sentence: echo !== undefined && UNSHOWABLE.test(echo.word) ? echo.placed : message };
  }
  const { operations, typedConfirmation } = read.assessment;
  const declared = [...new Set(operations.filter((name) => ETCD_DESTRUCTIVE_OPERATIONS.has(name)))];
  return typedConfirmation === undefined
    ? { kind: "operations", operations: declared }
    : { kind: "operations", operations: declared, typed: boundedAsk(typedConfirmation) };
}
