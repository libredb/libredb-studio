/**
 * The statement a plan run drafted: read out of its closing prose, and checked
 * before anything offers it (the plan-mode SQL-generator design of 2026-08-15,
 * work item 5).
 *
 * Plan mode is toolless by construction, so its deliverable cannot arrive as a tool
 * call the way an agent run's `statement-drafted` does — the model's entire output is
 * prose, and the statement is a fenced block inside it. Until this module the block
 * was therefore never a FACT about the run: `src/components/rich-text.tsx` read SQL
 * out of a fence in the BROWSER (#389), which works when the model fences its SQL and
 * silently offers nothing when it does not, and leaves the ledger — the only record
 * that outlives the drive — with no statement in it at all.
 *
 * Two halves, and they are separate MODULES on purpose. Reading a block out of
 * markdown is a decision about TEXT and lives in `plan-draft.ts`; deciding whether that
 * block names tables this database has is a decision about a DATABASE and lives here.
 * Keeping them apart is what lets the verdict (work item 6) ask "did this run produce a
 * statement or an explicit refusal" without an inventory in its hands. A draft in a language
 * this half cannot read is handed to the engine's own request check where the engine states
 * one (#3379); which check that is lives in `plan-draft-request-check.ts`, not here.
 *
 * They became two files rather than two functions when the panel had to reach the reader
 * (#396). This half imports the shared statement guard, which imports zod v4, which
 * probes `new Function("")` at module load — so a browser that imported this module for
 * its reader took a CSP `script-src` violation on every page showing an agent run. The
 * boundary is `plan-draft.ts` and it is pinned by a test, because a direct-import check
 * is what said this was safe in the first place.
 *
 * What this module deliberately does NOT claim, in code or in the event it feeds:
 *
 *  - **that a validated statement will run.** The inventory records what EXISTS, not
 *    what the user's role may select from, and a least-privilege role can be denied
 *    every table in it. The design says this in item 6 and the model is told it in
 *    its own rules; the field names here (`unknownTables`, not `valid`) say it too.
 *  - **that a read-only classification is a safety claim.** The classification is the
 *    shared guard in `src/lib/db/operations/statement-guard.ts`, whose own docblock
 *    states that a `null` violation means only that THAT layer found nothing. It is
 *    reused rather than reimplemented because two wordings of one rule is precisely
 *    how #350 happened.
 *
 * Nothing here blocks anything. A write is marked, an unknown table is recorded, and
 * the statement still reaches the ledger and the user — the owner ruled on that, and
 * it is consistent with the mode's actual promise: plan mode runs no statement of the
 * user's, and hands every statement it drafts to the user to run themselves.
 */

import { type AgentStatementViolation, inspectAgentStatement } from "@/lib/db/operations/statement-guard";
import { addressKeys } from "@/lib/db/object-address";
import type { ProviderCapabilities } from "@/lib/db/types";
import { addressSegments } from "./inventory-address";
import { addressableObjects } from "./inventory-objects";
import { outsideNames } from "./statement-containers";
import { readStatementNames } from "./statement-tables";
import type { AgentChosenContainers, AgentInventory } from "./types";

// ============================================================================
// Validation
// ============================================================================

/**
 * What was checked against the captured inventory, and what was not.
 *
 * `no-inventory` is a variant rather than an empty list, because an empty list of
 * unknown tables is a claim: it says every table this statement names exists. A run
 * on an engine this server cannot ground, or one whose catalog read failed, checked
 * nothing and has to say so.
 *
 * `not-applicable` is a THIRD absence and arrived with #414, when plan mode started
 * being grounded on engines that speak no SQL. `readStatementTables` is a SQL reader:
 * asked for the tables in `db.orders.aggregate([...])` it answers `[]`, which the
 * `checked` variant would render as "every table it names is in the inventory" — a
 * vacuous affirmative about a draft whose collection names were never looked at. The
 * inventory may well be present on this path; what is missing is a reader that can
 * find a name in this engine's language. Purely additive, so no ledger written before
 * #414 can carry it.
 */
export type PlanStatementIdentifiers =
  | {
      readonly kind: "checked";
      readonly unknownTables: readonly string[];
      /**
       * Those the statement names in a schema or database the question did not cover. They are in no inventory of it and
       * are not in `unknownTables`. Absent where there is none.
       */
      readonly outside?: readonly string[];
    }
  | { readonly kind: "no-inventory" }
  | { readonly kind: "not-applicable" };

/**
 * Which request check read a plan draft (#3379): the check this engine's editor runs before it sends a statement
 * (`editor`), or the request rules its provider package states for agent mode (`agent`). Which one reads a draft is
 * `planDraftRequestReader`'s decision (`./plan-draft-request-check.ts`).
 */
export type PlanDraftRequestRules = "editor" | "agent";

/**
 * What the engine's request check said of a plan draft: refused, in the check's own sentence, or not refused.
 *
 * Not refused is all `accepted` establishes. It says nothing of what the draft does, that it only reads, or that the
 * engine will answer it: the check reads how a request is written, before it is sent.
 */
export type PlanDraftRequestCheck =
  | { readonly rules: PlanDraftRequestRules; readonly verdict: "accepted" }
  | {
      readonly rules: PlanDraftRequestRules;
      readonly verdict: "refused";
      /** The check's own sentence, scrubbed of the connection's secrets before it is recorded. */
      readonly sentence: string;
      /** The declared refusal's code, where the rules are the agent's; the editor's reader states none. */
      readonly code?: string;
    };

/** Reads one plan draft, as written, with the engine's request check. */
export type PlanDraftRequestReader = (text: string) => PlanDraftRequestCheck;

export interface PlanStatementValidation {
  /**
   * Whether the shared agent statement guard had no objection to this text.
   *
   * NOT a safety claim and not a promise about what the statement does — that guard's
   * own docblock says `null` means only that that layer found nothing — and not
   * limited to writes either: two statements, or text no single dialect reading
   * settles, are objections too, which is why the reason travels beside the flag.
   *
   * `false` when `guardApplicable` is `false`, and that pairing is deliberate: the
   * only two honest answers on an engine the guard cannot read are "false" and a
   * separate field saying why, because `true` would be the guard vouching for text it
   * never examined. It stays a REQUIRED boolean rather than becoming optional, because
   * every ledger under `.workflow-data` already carries it and the store reads those
   * back verbatim.
   */
  readonly readOnly: boolean;
  /**
   * Whether the statement guard could read this draft's language at all (#414).
   *
   * Written on every validation from now on and absent only in ledgers recorded before
   * #414, where it reads as `true` — which is what those runs meant, since plan mode
   * was grounded on two SQL engines alone and every draft it recorded was SQL.
   * Consumers therefore test `=== false`.
   *
   * It exists because `inspectAgentStatement` reads every string as SQL and has no
   * verdict for "this is not SQL". `db.orders.aggregate([...])` leads with the word
   * `DB`, `INFO memory` with `INFO`, `SCAN 0 MATCH ...` with `SCAN`; none is in the
   * guard's read allowlist, so all three come back `NON_READ_STATEMENT` and every
   * correct document and key-value draft would have been marked as not classified as a
   * read. That is the guard's reach and not a property of the draft, and the three
   * surfaces that render it say so in those terms.
   */
  readonly guardApplicable: boolean;
  /** The guard's own reason, present exactly when `readOnly` is false AND the guard applied. */
  readonly guardViolation?: AgentStatementViolation;
  readonly identifiers: PlanStatementIdentifiers;
  /**
   * What the engine's request check said of a draft the guard cannot read (#3379), present exactly when the run handed
   * a request reader and the guard did not apply. Absent means no request check read the draft: a SQL draft, an engine
   * that states no check, or a ledger written before #3379. No reader may default it to anything else.
   */
  readonly requestCheck?: PlanDraftRequestCheck;
}

/**
 * The tables this statement names that the captured inventory does not hold AS SOMETHING A
 * STATEMENT CAN NAME.
 *
 * The second half of that sentence arrived with the object model (#789). The inventory a
 * run reasons over is no longer a list of tables: a composed capture carries the
 * schema's views, sequences and functions beside them, each under the kind the engine
 * declared, so the set a name is checked against is `addressableObjects` and not every
 * entry. A bare `FROM film_summary` matching a FUNCTION called `film_summary` would tell
 * the run the object it named exists - and the engine resolves no such relation, which is
 * the #414 class stated in an affirmative. A function CALL never reaches here:
 * `readStatementNames` drops a name followed by an open parenthesis in a table position.
 *
 * Matching is on the whole name OR on its last part, a part in quotes keeping its dots, and the leniency is deliberate
 * and bounded: the engines qualify their inventories differently - one records
 * `public.film` and another records `film` - so a strict comparison would report every
 * statement's tables on the second as unknown, which is a false alarm on every run of one of
 * the two engines this milestone grounds. What it costs is the other direction: a
 * name that matches a same-named table in a schema the statement did not mean is
 * accepted. That is the right trade for what this list is FOR — catching a table the
 * model invented, not adjudicating schema resolution, which only the engine can do.
 */
function unknownTables(sql: string, inventory: AgentInventory): readonly string[] {
  const addresses = addressableObjects(inventory).map((table) =>
    addressSegments(table).map((segment) => segment.toLowerCase()),
  );
  const whole = new Set(addresses.map((address) => address.join(".")));
  // Every suffix of an address and not its last segment alone: some engines take `shop.film` in one pair of quotes, and
  // an entry without a path does not say whether a dot in its name separates two.
  const suffixes = new Set(addresses.flatMap((address) => addressKeys(address)));
  const deepest = addresses.reduce((depth, address) => Math.max(depth, address.join(".").split(".").length), 1);
  const isHeld = (parts: readonly string[]): boolean => {
    const name = parts.map((part) => part.toLowerCase());
    if (suffixes.has(name[name.length - 1])) return true;
    // The same quotes may also hold more than the inventory lists, as the project before `shop.film`.
    return addressKeys(name.join(".").split(".").slice(-deepest)).some((key) => whole.has(key));
  };
  return readStatementNames(sql)
    .filter((parts) => !isHeld(parts))
    .map((parts) => parts.join("."));
}

/** What a question was limited to, on an engine with `depth` levels of containers. */
export interface PlanCovered {
  readonly chosen: AgentChosenContainers;
  readonly depth: number;
}

/** `identifiers` with the names a limited question does not cover taken out of the unknown ones and told apart. */
function withOutside(
  identifiers: PlanStatementIdentifiers,
  namesOf: (unknown: readonly string[]) => readonly (readonly string[])[],
  covered: PlanCovered | undefined,
): PlanStatementIdentifiers {
  if (identifiers.kind !== "checked" || covered === undefined) return identifiers;
  const { unknownTables: unknown } = identifiers;
  const outside = outsideNames(namesOf(unknown), covered.chosen, covered.depth).map((name) => name.join("."));
  return outside.length === 0
    ? identifiers
    : { kind: "checked", unknownTables: unknown.filter((name) => !outside.includes(name)), outside };
}

/**
 * Everything the server can say about a drafted statement without running it.
 *
 * Which is less than it sounds, and the type says so: an unknown table is recorded,
 * a statement the guard objects to is marked with the objection, and a run with no
 * inventory reports that it checked nothing. None of it is permission to run — the
 * inventory records what EXISTS, not what the user's role may select from — and none
 * of it blocks anything: the owner ruled that a write is marked rather than dropped,
 * because the user is the one who runs it.
 *
 * `language` is the connection's own `queryLanguage`, and it decides whether either
 * half runs at all. Both of them are SQL readers, and until #414 that was invisible
 * because plan mode was grounded on two SQL engines alone; grounding the mode on
 * a document and a key-value engine made both halves wrong at once on a correct draft - the guard
 * marking it as not classified as a read, and the identifier check affirming that
 * every table it names exists. Declining to judge is the answer rather than teaching
 * this module a second language: what an unexamined draft costs is one honest sentence
 * on three surfaces, and what a half-taught reader costs is a wrong verdict on the one
 * statement a user is most likely to run.
 *
 * `requestReader` is the engine's own request check, where it states one (#3379). This
 * module still reads no second language: on the two paths where the guard does not apply
 * it hands the draft, as written, to the check the engine's provider package states, once,
 * and records its answer as `requestCheck`. A SQL draft is never handed to it, and with no
 * reader the validation is what it was.
 *
 * `covered` is what the question was limited to, where it was: a name outside it is told as that and not as unknown.
 */
export function validatePlanStatement(
  sql: string,
  inventory: AgentInventory | null,
  language: ProviderCapabilities["queryLanguage"],
  draftIdentifiers?: (text: string, inventory: AgentInventory | null) => PlanStatementIdentifiers,
  requestReader?: PlanDraftRequestReader,
  covered?: PlanCovered,
): PlanStatementValidation {
  if (draftIdentifiers !== undefined) {
    // The run's statement language reads its own drafts' names (`planDraftIdentifiers` in `languages/pack.ts`).
    // The guard still reads only SQL, so it stays unapplied.
    return {
      readOnly: false,
      guardApplicable: false,
      identifiers: withOutside(draftIdentifiers(sql, inventory), (unknown) => unknown.map((name) => [name]), covered),
      ...(requestReader === undefined ? {} : { requestCheck: requestReader(sql) }),
    };
  }
  if (language !== "sql") {
    // No `guardViolation`: there was no objection, only a reader that does not speak
    // this language, and recording one of the guard's own reason codes here would
    // attribute a finding to a check that never ran.
    return {
      readOnly: false,
      guardApplicable: false,
      identifiers: { kind: "not-applicable" },
      ...(requestReader === undefined ? {} : { requestCheck: requestReader(sql) }),
    };
  }
  const violation = inspectAgentStatement(sql);
  return {
    readOnly: violation === null,
    guardApplicable: true,
    ...(violation === null ? {} : { guardViolation: violation }),
    identifiers:
      inventory === null
        ? { kind: "no-inventory" }
        : withOutside(
            { kind: "checked", unknownTables: unknownTables(sql, inventory) },
            () => readStatementNames(sql),
            covered,
          ),
  };
}
