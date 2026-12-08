/**
 * Whether the info string on a markdown fence says the block holds a query.
 *
 * Extracted from `src/components/rich-text.tsx` on 2026-08-15, when a SECOND reader of
 * the same fences appeared: `src/lib/agent/plan-statement.ts` reads a plan run's
 * deliverable out of its closing prose on the server, and the rail renders the same
 * text in the browser. While the predicate lived in the browser layer only, the two
 * disagreed about which block is a statement — the reader took the FIRST fenced block
 * whatever its info string, so a run that opened with a ```text illustration recorded
 * the illustration as its deliverable while the rail offered the editor the SQL block
 * below it. One shared answer is what makes the agreement those two modules claim an
 * enforced fact rather than a comment.
 *
 * The fence PATTERN itself stays duplicated in both callers, and deliberately: it is
 * three characters of regex whose reason is recorded in both places, and the server
 * layer does not import the browser layer to get it.
 */

import type { GenericFenceTag } from "@libredb/provider-sdk/manifest";

/*
 * Every engine a catalog serves is a fence tag naming it, by its id, and its other tags are the aliases its declaration
 * states, `editor.fenceAliases` (docs/providers/CONTRACT.md, clause M-46). The readers below read the map a caller
 * composes from its engine catalog (`clientFenceTags`, src/lib/catalog/client-fence-tags.ts), never a module constant:
 * the browser composes it from the page's engine catalog and plan mode from the catalog the server serves the browser,
 * so an engine admitted to the catalog is a tag the moment it is served, on both sides. Why an engine has the aliases
 * it has, or none, is said in its provider document's `Execution UI` subsection, beside the fence tags that name it.
 */

/**
 * The fence tags that name an engine, each mapped to that engine's id: every served engine's id and each of its
 * declared aliases. An entry names the id a block's text runs on, which is not always the product the tag spells: an
 * alias names the id of the engine its product connects through. A tag missing from it costs the user a button and
 * never a wrong one: the copy control is offered on every block regardless.
 */
export type FenceTags = ReadonlyMap<string, string>;

/**
 * The fence tags of a query language several engines speak, keyed by the schema's `genericFenceTag` vocabulary, so a
 * tag the schema adds fails the typecheck here until Studio lists it: Studio's own record of the schema's generic tags.
 *
 * `sql` names no engine: mapping it to the connection's would turn a generic tag into a claim the model never made.
 * The other generic tag names none either, for the same reason, though one type-id alone runs it today; that is a
 * known defect rather than a design (backlog B86). No engine's id or alias is one of them (clause M-46).
 */
const GENERIC_FENCE_TAGS: Readonly<Record<GenericFenceTag, true>> = Object.freeze({ sql: true, cql: true });

/** Whether `tag` is a generic fence tag: one that holds a query and names no engine. */
export function isGenericFenceTag(tag: string): boolean {
  return Object.hasOwn(GENERIC_FENCE_TAGS, tag);
}

/**
 * The engine a tag NAMES in `tags`, or `null` when it names none (#396 review).
 *
 * The distinction this draws is the one `isQueryFenceTag` cannot: that predicate asks
 * whether a block holds a query at all, and answers yes for another engine's tag on this
 * connection. A reader that then records the block under the connection's own dialect
 * has relabelled the model's statement for that engine as this one's - it says the run drafted something
 * for this database that the run explicitly wrote for another one, which is the
 * false-self-description defect this repository keeps finding.
 *
 * `null` for an untagged fence and for `sql` is not a gap: neither says which engine,
 * so neither can contradict the connection. Only an explicit engine can.
 */
export const fenceTagEngine = (tag: string | undefined, tags: FenceTags): string | null =>
  tag === undefined ? null : (tags.get(tag) ?? null);

/**
 * Whether a fence holds something the editor should be offered, read against `tags`.
 *
 * Fail-closed on an unrecognised tag, the same posture the auto-execute gate takes about
 * a dialect it has no rule for: the tag is the model saying what the block is, and
 * offering to put a shell command into a SQL editor would be this surface claiming
 * something the model contradicted.
 *
 * An untagged fence counts. Models write one for SQL constantly, and in a document
 * whose entire subject is a database the bare fence is a query far more often than it
 * is anything else — while the cost of being wrong is one click that puts text in an
 * editor, which the user can see and undo.
 *
 * The tag is expected lower-cased; both callers lower-case it as they read the fence.
 */
export const isQueryFenceTag = (tag: string | undefined, tags: FenceTags): boolean =>
  tag === undefined || isGenericFenceTag(tag) || tags.has(tag);
