/**
 * Reading a plan run's deliverable out of its closing prose: the statement it drafted,
 * the refusal it wrote instead, or neither.
 *
 * Split out of `plan-statement.ts` on 2026-08-15 for a reason CSP measured (#396). The
 * rail has to reach this reader — the browser deciding for itself whether a run refused
 * is what let the two disagree about the same run — but `plan-statement.ts` also holds
 * the validation half, which imports the shared statement guard, which imports **zod
 * v4**. Zod v4 probes `new Function("")` at module load to decide whether it may JIT,
 * and a browser under a strict `script-src` fires `securitypolicyviolation` even though
 * the throw is caught. Importing the module for its reader therefore put an eval probe
 * on every page that renders an agent run.
 *
 * The lesson is narrower than "don't import server code", and it is the one worth
 * keeping: a module's direct imports were checked and called pure, and the TRANSITIVE
 * cost is what the policy actually measures. This file is the boundary — it may import
 * nothing but types and the fence-tag predicate, and `plan-draft-boundary.test.ts`
 * pins that, because the next dependency added here would be invisible until an end-to-
 * end run in a real browser caught it again.
 */

import { resolveSqlGrammar } from "@/lib/sql/grammar";
import { splitStatements } from "@/lib/sql/statement-splitter";
import { type FenceTags, fenceTagEngine, isQueryFenceTag } from "@/lib/sql/fence-tags";
import type { DatabaseType } from "@/lib/types";

/**
 * The convention that makes a toolless mode's two legitimate endings mechanically
 * distinguishable: a statement, or a refusal that says what is missing.
 *
 * Exported because three places have to agree on the same characters — the rules the
 * model is given, this reader, and the goal verifier that stops accepting a lecture —
 * and a marker written out three times is a marker that drifts twice.
 */
export const PLAN_NO_STATEMENT_MARKER = "NO STATEMENT:";

/**
 * A fence line: three backticks, and whatever the model called the block.
 *
 * The info string may hold no backtick, and that restriction is load-bearing rather
 * than spec-following: CommonMark forbids it so that a whole fence written on ONE
 * line — ```` ```sql SELECT 1``` ```` — is not read as an opener. Without the rule
 * that single line opens a block nothing closes, and every line after it is read as
 * part of the statement. `src/components/rich-text.tsx` carries the identical
 * pattern for the identical reason (#389), and the two MUST agree: this module
 * decides what the ledger records and that one decides what the rail renders, so a
 * disagreement is a user shown a block the run does not know it wrote.
 *
 * Duplicated rather than imported because that module is client code — it returns
 * React nodes — and the server layer does not import the browser layer. The OTHER
 * dimension of that agreement is not duplicated at all: which block counts as a
 * statement is `isQueryFenceTag`, shared by both readers, because that one was left
 * to a comment and the two promptly disagreed (see `readPlanStatement`).
 */
const FENCE_LINE = /^\s*```([^`]*)$/;

/**
 * The refusal, as a line of its own. Case-insensitive: the rules ask for the marker
 * in capitals, and a run that answered correctly in every other respect should not
 * lose its refusal to a lower-case `s`.
 */
const REFUSAL_LINE = /^\s*NO STATEMENT:\s*(.*)$/i;

/**
 * A line that plainly OPENS a statement, for a run that wrote one without a fence.
 *
 * Measured on two local models asked for the same plan. One wrote the engine tag
 * on its own line and the statement under it, backticks and all left out:
 *
 *     sqlite
 *     SELECT table_name FROM information_schema.tables WHERE table_schema = 'public';
 *
 * and lost the cell to `no-statement` — the plan-mode bar — for a formatting slip around
 * a real statement. The other wrote prose in XML-ish tags on the same objective, and
 * that one must keep failing: `plan-statement-drafted` is recorded whenever this reader
 * returns a statement, with the validation riding along rather than gating it, so a reader
 * that accepted a sentence would score the run answered while the user reads prose. The
 * whole value of relaxing the fence rule is that it stays closed to that.
 *
 * A leading query verb is the narrowest signal that separates them, and it is checked
 * against the START of the candidate rather than searched for anywhere in it — a sentence
 * ABOUT a select is not a select. The list is the read-shaped openers a plan-mode
 * deliverable can have; anything a guard would reject as a write is deliberately absent,
 * because a plan run's statement is a read by contract and this reader should not be the
 * place a write first becomes plausible.
 */
const STATEMENT_OPENER = /^\s*(SELECT|WITH|EXPLAIN|SHOW|PRAGMA|DESCRIBE|DESC)\b/i;

/**
 * What a plan run's closing prose turned out to hold.
 *
 * Three outcomes and not two: "no statement" and "an explicit refusal" are different
 * facts about a run, and collapsing them is what let a four-paragraph lecture score
 * as a success for as long as it did.
 */
export type PlanStatementDraft =
  | {
      readonly kind: "statement";
      /** The block's text as the model typed it, with surrounding blank lines removed. */
      readonly sql: string;
      /** The fence's info string, lower-cased; absent when the fence carried none. */
      readonly tag: string | undefined;
    }
  | {
      readonly kind: "refusal";
      /**
       * What the run said was missing: the rest of the marker line, never empty.
       *
       * A bare marker is read as `absent` rather than as a refusal with nothing in it
       * (#396 review) — the convention exists so the run says what it lacks, and a
       * token that says nothing is not the ending the mode is for.
       */
      readonly detail: string;
    }
  | { readonly kind: "absent" };

type FencedBlock = { readonly tag: string | undefined; readonly sql: string };

/**
 * The connection a plan run drafted for, as the draft reader reads it: `engine`, the id a fence tag naming another
 * engine contradicts, and `dialect`, whose grammar ends an unfenced statement (undefined for an engine whose record
 * offers no legacy provider, which reads under the compatibility grammar).
 */
export interface PlanDraftConnection {
  readonly engine: string;
  readonly dialect: DatabaseType | undefined;
}

/**
 * A collected fence as a block, or `null` when it is not this run's deliverable.
 *
 * Two ways to be neither, and they are different facts about the same text: a fence
 * with nothing in it is not a statement, for the same reason `renderProse` renders no
 * empty block — recording one would say the run drafted something — and a fence the
 * model tagged as something other than a query language is a block it told us is not
 * SQL, which the rail believes and so does this. Both questions are asked of `fenceTags`,
 * the fence tags of the catalog the run's engine is served from, and the engine a tag
 * names is checked against `engine`, the id of the connection's engine.
 */
function fencedBlock(
  tag: string | undefined,
  lines: readonly string[],
  fenceTags: FenceTags,
  engine: string | undefined,
): FencedBlock | null {
  const sql = lines.join("\n").trim();
  if (sql.length === 0 || !isQueryFenceTag(tag, fenceTags)) return null;
  // A block the model tagged for ANOTHER engine is not this run's deliverable (#396
  // review). `isQueryFenceTag` answers "is this a query", which is yes for `mysql` on
  // a PostgreSQL connection — and the recorder stamps the event with the CONNECTION's
  // dialect, so taking it would file the model's MySQL as PostgreSQL and report the
  // run as answered. An untagged fence and a bare `sql` name no engine and so cannot
  // contradict one; only an explicit engine can.
  const named = fenceTagEngine(tag, fenceTags);
  return named !== null && engine !== undefined && named !== engine ? null : { tag, sql };
}

/**
 * The statement, the refusal, or neither.
 *
 * Precedence is refusal first, and that is a decision about honesty rather than an
 * ordering convenience: a run that refused and then pasted an illustrative block has
 * not produced a deliverable, and recording that block would offer the user a
 * statement its own author declined to stand behind.
 *
 * The first fenced block whose TAG names a query language wins among several. Two
 * halves to that, and both were paid for:
 *
 *  - the first, because the contract asks for one statement and nothing here can tell
 *    which of two the user meant. The rest are not lost — #389's per-block control
 *    still offers every block in the rail by hand — they are simply not the run's
 *    recorded deliverable.
 *  - the tag, because `renderProse` offers the editor only a block `isQueryFenceTag`
 *    accepts, and this reader used to take any block at all. A run that opened with a
 *    ```text illustration and wrote its SQL below had the illustration recorded as its
 *    deliverable, shown in the statement card, and — the guard reading prose as
 *    `NO_STATEMENT` — marked there as SQL that may change data. Asking the shared
 *    predicate is what makes the agreement this module claims a fact.
 *
 * Which tags hold a query, and which engine each names, is read from `fenceTags`: the
 * fence tags of the catalog the run's engine is served from (`clientFenceTags`), the
 * composition the rail reads too, so a provider package's id and aliases name its engine
 * here as they do there. A block whose tag names an engine other than `connection.engine`
 * is not this run's deliverable; with no `connection` no tag contradicts the draft, and an
 * unfenced statement ends under `connection.dialect`'s grammar, the compatibility grammar
 * when there is none.
 *
 * Fail-closed on an unrecognised tag, exactly as the rail is: a run whose only block is
 * a `bash` script drafted no statement, and the verdict reads that as the shortfall it
 * is rather than recording a shell command as this run's SQL.
 *
 * A fence the model never closed still yields what it holds, matching `renderProse`
 * line for line: a run cut off at its turn ceiling or its deadline ends mid-block,
 * and the half it had written is the half the user came for.
 */
export function readPlanStatement(
  text: string,
  fenceTags: FenceTags,
  connection?: PlanDraftConnection,
): PlanStatementDraft {
  const { refusal, fences, plain } = closingProse(text);
  if (refusal !== null) return { kind: "refusal", detail: refusal };
  for (const fence of fences) {
    const block = fencedBlock(fence.tag, fence.lines, fenceTags, connection?.engine);
    if (block !== null) return { kind: "statement", sql: block.sql, tag: block.tag };
  }

  // No fence anywhere, so the last chance is a statement the model wrote plainly. Read
  // only AFTER the fenced and refusal paths, which keeps every existing precedence
  // untouched: a fenced block still wins among several, and a refusal still wins over an
  // illustration the run declined to stand behind.
  const unfenced = unfencedStatement(plain, connection?.dialect);
  return unfenced === null ? { kind: "absent" } : { kind: "statement", sql: unfenced, tag: undefined };
}

/**
 * Whether a plan run's closing prose is a refusal: exactly when `readPlanStatement` answers `refusal` for it, since
 * both read the same scan (`closingProse`).
 *
 * A refusal is read only from the lines outside every fence and wins before any block, so it needs no connection
 * and no fence tag: the readers that ask only whether a run refused (the timeline, the goal verifier) ask this.
 */
export function isPlanRefusal(text: string): boolean {
  return closingProse(text).refusal !== null;
}

/** A fence the scan collected: its tag, lower-cased and absent when the fence carried none, and the lines it holds. */
type CollectedFence = { readonly tag: string | undefined; readonly lines: readonly string[] };

/**
 * One pass over a plan run's closing prose: the refusal it states, every fence it opened in order (one the model
 * never closed last, holding every line after its opener), and the lines that were never inside a fence.
 */
function closingProse(text: string): {
  readonly refusal: string | null;
  readonly fences: readonly CollectedFence[];
  readonly plain: readonly string[];
} {
  let open: { readonly tag: string | undefined; readonly lines: string[] } | null = null;
  const fences: CollectedFence[] = [];
  let refusal: string | null = null;
  /*
    Set when a refusal marker was read whose OWN line carried nothing after it, so the
    reason may still arrive on a later line.

    Measured on four losing runs across three models, all
    ending the same way: the marker, a line break, then the explanation and the question.
    Every one of those runs did what plan mode asks and every one was scored as having said
    nothing, because this reader only ever looked at the remainder of the marker's own line.

    The #396 rule is unchanged — a marker with nothing after it ANYWHERE is still `absent`,
    since the convention exists so the run says what it lacks. Only where "after it" may be
    has moved. A fence does not answer for it either: prose is what is being waited for, and
    a run that followed its marker with a code block has still not said what is missing.
  */
  let awaitingReason = false;
  /*
    The lines that were never inside a fence, kept for the unfenced reading below.

    Collected here rather than re-scanned afterwards, and that is what makes the relaxed
    reading safe: a fence the model tagged for ANOTHER engine is rejected on purpose
    (`fencedBlock`), and a reader that went back over the whole text would find the SELECT
    inside that rejected fence and take it anyway — filing the model's MySQL as this
    connection's dialect, which is the exact mislabelling the rejection exists to prevent.
    Caught by the eval that pins it.
  */
  const plain: string[] = [];

  for (const line of text.split("\n")) {
    const marker = FENCE_LINE.exec(line);
    if (open !== null) {
      // Inside a fence NOTHING is prose — including a line that begins with the
      // refusal marker — so this branch comes before every other reading of the line.
      if (marker === null) open.lines.push(line);
      else {
        fences.push(open);
        open = null;
      }
      continue;
    }
    if (marker !== null) {
      const tag = marker[1].trim().toLowerCase();
      open = { tag: tag.length === 0 ? undefined : tag, lines: [] };
      continue;
    }
    if (refusal === null) {
      // Only the first: a run that states its refusal twice refused once.
      //
      // The marker ALONE is not a refusal (#396 review). The whole point of the
      // convention is that the run says what is missing and asks for it, and a bare
      // token says neither — accepting it would let the emptiest possible output pass
      // the very check that exists to stop a run being scored as answered when it
      // answered nothing. The bar is substantive text and deliberately not a question
      // mark: "Tell me which column records the rental price." is a proper request and
      // carries none.
      const refused = REFUSAL_LINE.exec(line);
      if (refused !== null) {
        const said = refused[1].trim();
        if (said.length > 0) refusal = said;
        else awaitingReason = true;
      } else if (awaitingReason && line.trim().length > 0) {
        refusal = line.trim();
        awaitingReason = false;
      }
    }
    plain.push(line);
  }
  if (open !== null) fences.push(open);
  return { refusal, fences, plain };
}

/**
 * The statement in text that never opened a fence: from the first line that opens one to
 * where the SQL ends.
 *
 * TWO CUTS, and the second was missing. The blank line comes first, because that is where
 * these models put the explanation they were also asked for. Then the SQL SPLITTER, because
 * a model that explains itself on the very next line leaves no blank line at all — and that
 * shape walked straight through: `STATEMENT_OPENER` guards the START (a sentence about a
 * select is not a select) and nothing guarded the END, so `SELECT 1;` followed by "This query
 * returns one row." came back as one statement with the prose inside it.
 *
 * That is not a formatting nicety. `plan-statement-drafted` is recorded whenever this reader
 * returns a statement, with the validation riding along rather than gating it, and the goal
 * verifier reads that event as the run having ANSWERED. Prose carried into the SQL therefore
 * scores a run answered while the user is handed something no engine will run.
 *
 * The splitter rather than another line rule because it knows where a statement ends: it
 * tracks string literals, comments and dollar-quoting, so `SELECT 'a;b' AS pair;` is one
 * statement and not two. Whitespace knows none of that.
 *
 * Under THIS CONNECTION'S dialect, which this reader already holds and used to pass only
 * to `fencedBlock`. Where a statement ends is exactly the question `grammar.ts` answers
 * per engine, and the answers differ on shipped ones: `//` is a line comment in CQL and
 * ClickHouse and an operator name or a syntax error everywhere else, so a draft whose
 * comment carried a `;` was cut at that `;` and the run recorded HALF its statement -
 * scored as a shortfall against a model that wrote a good one. The grammar record is a
 * pure lookup over a frozen table, so it costs this file's browser boundary nothing;
 * `plan-draft-boundary.test.ts` checks that rather than trusting it.
 *
 * With NO terminator the splitter has nothing to cut on and returns the whole candidate, so
 * the blank line remains the only signal — a model that omits the semicolon and explains
 * itself on the next line still gets its prose through. Narrower, undemonstrated on a real
 * run, and pinned in the tests as it behaves rather than guessed at.
 *
 * No tag is returned: the model named no fence, so there is nothing it told us about the
 * engine, and the recorder stamps the connection's own dialect the way it does for an
 * untagged fence.
 */
function unfencedStatement(lines: readonly string[], dialect: DatabaseType | undefined): string | null {
  const start = lines.findIndex((line) => STATEMENT_OPENER.test(line));
  if (start === -1) return null;
  const body: string[] = [];
  for (const line of lines.slice(start)) {
    if (line.trim().length === 0) break;
    body.push(line);
  }
  const candidate = body.join("\n").trim();
  if (candidate.length === 0) return null;
  /*
    Cut at the LINE the second statement starts on rather than taking the splitter's first `sql`,
    so the statement is handed back in the model's own bytes. The splitter strips the terminator,
    and returning `SELECT 1` where the fenced path returns `SELECT 1;` would change every unfenced
    draft to fix one — a wider change than the defect.

    A second statement on the SAME line has no line to cut at, so the splitter's text is the only
    answer left there; it costs that rare draft its semicolon and nothing else.
  */
  const [first, second] = splitStatements(candidate, resolveSqlGrammar(dialect));
  const sql =
    second === undefined
      ? candidate
      : second.startLine > 0
        ? candidate.split("\n").slice(0, second.startLine).join("\n").trim()
        : (first?.sql ?? candidate).trim();
  return sql.length === 0 ? null : sql;
}
