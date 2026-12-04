/**
 * What the host refuses of a call or of its answer (docs/providers/CONTRACT.md, clauses C-9, C-10, C-15, C-17, C-27,
 * C-57, C-62, C-67, C-71, C-78, C-112, C-115, C-117, C-120, M-62 and M-89), of a Test Connection check's answer, and of
 * an agent reading's request and answer.
 *
 * One vocabulary for every such refusal, each naming its rule and a JSON Pointer rooted at the thing it names, stated
 * beside each rule. No refusal and no sentence carries a value of a request, a refinement or a row: a sentence names
 * the rule, the quoted pointer, the field or key, and for a budget the limit and the measured size where it is known, which are counts. Mapping a refusal onto Studio's error classes is
 * the host core's.
 */

/** Every rule a call refusal can name. */
export const CALL_REFUSAL_RULES = Object.freeze([
  /** A request field the session's execute does not honour; the pointer is into the request, `name` the field. */
  "request-field-not-honoured",
  /** A `scope` sent to a session that does not offer `console.endScope`; the pointer is into the request. */
  "request-scope-not-offered",
  /** A statement sent inside a transaction to a session that does not offer `console.transaction`; into the request. */
  "request-transaction-not-offered",
  /** A `scope` on a statement sent inside a transaction, which runs on the transaction's session; into the request. */
  "request-scope-in-transaction",
  /** A read-only execute sent to a session not opened under the read-only policy to be sent statements; into the request. */
  "request-read-only-not-opened",
  /** An execute without `readOnly` sent to a session opened under the read-only policy to be sent statements; into the request. */
  "request-read-only-missing",
  /** A maintenance operation the session's maintenance does not list; the pointer is into the request. */
  "request-operation-not-offered",
  /** A maintenance request field that names something sent empty; the pointer is into the request, `name` the field. */
  "request-field-empty",
  /** A maintenance run on a placement its operation's spec in the session's maintenance does not offer; into the request. */
  "request-placement-not-offered",
  /** A maintenance preview of an operation whose spec declares no preview on a row; the pointer is into the request. */
  "request-preview-not-offered",
  /** A monitoring panel the session's engine does not offer, or a request naming no panel; into the request. */
  "request-panel-not-offered",
  /**
   * A slow queries or active sessions panel request whose `limit` is not a whole number from 1 to its list's
   * `ANSWER_LIST_MAX` bound, or is absent or an accessor; the pointer is into the request, `name` the field.
   */
  "request-limit-out-of-range",
  /**
   * A container path the session's object model does not state: a parent deeper than its container levels, or a
   * container no path shape of its levels admits; the pointer is into the request.
   */
  "request-level-not-stated",
  /** An object kind the session's object model does not state; the pointer is into the request. */
  "request-kind-not-stated",
  /** An object kind the session's object model states without source, in a source request; into the request. */
  "request-source-not-stated",
  /**
   * An object kind the session's object model does not state accepts source edits, in an edit request; the pointer is
   * into the request.
   */
  "request-edit-not-stated",
  /**
   * An object path deeper than the session's object model admits for its kind, in a source request: past the deepest
   * container path plus the object's name, plus its parent's for an attached kind; the pointer is into the request.
   */
  "request-path-not-admitted",
  /**
   * A key scan cursor that is not text in the spelling the session's engine's key scan shape states; the pointer is
   * into the request.
   */
  "request-cursor-unreadable",
  /**
   * A key scan request that asks for one level of the key space, as anything but `true` or of an engine whose key scan
   * shape does not state levels; the pointer is into the request.
   */
  "request-key-scan-level-not-stated",
  /**
   * A key scan request that names a numbered database, as anything but a non-negative safe integer or of an engine
   * whose key scan shape does not state `database`; the pointer is into the request.
   */
  "request-key-scan-database-not-stated",
  /**
   * An agent reading request that names a reading the session's engine's statement language does not state: not text,
   * or no stated reading's id; the pointer is into the request.
   */
  "request-reading-not-stated",
  /**
   * An agent reading request whose input has a key the reading states no field for; the pointer is into the request,
   * `name` the key.
   */
  "request-input-key-not-stated",
  /**
   * An agent reading request whose input is no plain record, or one of whose fields is missing where the reading
   * requires it, behind an accessor, or not a value of the field's kind within its bound; the pointer is into the
   * request.
   */
  "request-input-value-refused",
  /**
   * An agent reading request one of whose text fields holds a control character, a line or paragraph separator or a
   * bidi format character, which the reading's evidence event would store and the timeline's texts would show; the
   * pointer is into the request.
   */
  "request-input-character-refused",
  /**
   * An agent reading asked on a session not opened under the read-only policy to be sent statements, the one session
   * a reading runs on, since its input is the model's and reaches the engine; the pointer is into the request.
   */
  "request-reading-session-not-read-only",
  /** A facet the session's calls do not offer; the pointer is into the calls, `name` the facet's call name. */
  "facet-not-offered",
  /** A key a refinement cannot have; the pointer is into the refinement, `name` the key. */
  "refinement-key-unknown",
  /** A refinement value of the wrong type, an accessor or a repeated field; the pointer is into the refinement. */
  "refinement-unreadable",
  /** A refinement value that offers or honours more than the manifest declares; the pointer is into the refinement. */
  "refinement-widens",
  /** A batch that is not a plain record of exactly `rows` and `done`, both data; the pointer is into the batch. */
  "batch-malformed",
  /** A batch of more rows than it was asked for; the pointer is `/rows`, with the limit and the count. */
  "batch-over-rows",
  /**
   * A batch of more than one row and more bytes than it was asked for; the pointer is `/rows`, with the limit, and the
   * batch's size when every row was measured within the page's limit.
   */
  "batch-over-bytes",
  /** A row that is not an array of one cell per column; the pointer is the row's, into the batch. */
  "row-not-positional",
  /** A row larger than a whole page may hold; the pointer is the row's, with the page's bytes. */
  "row-over-page",
  /** A batch of no row that does not say the result is done; the pointer is the batch's own. */
  "batch-empty-not-done",
  /** A call whose deadline had passed when it was to start; the pointer is into the call's context. */
  "call-deadline-passed",
  /** A call whose signal had aborted when it was to start; the pointer is into the call's context. */
  "call-signal-aborted",
  /**
   * A session state a transaction call or a statement sent inside the transaction answered that the host cannot read:
   * missing, outside the vocabulary or an accessor, a `stateReported` that is no boolean or answers another action
   * than begin, a key a transaction answer cannot have (`name` the key), or no record at all; the pointer is into the
   * answer.
   */
  "transaction-answer-unreadable",
  /**
   * A member of an execute answer the host reads that is missing where the SDK requires it, an accessor, or not of the
   * SDK's type there: the result list, the first result's columns, a column's name (empty or repeated in its result
   * too), the first result's row count, the execution time, the warning list or one of its warnings, or a key a warning
   * cannot have (`name` the key); a list whose length is no count or that is longer than its `ANSWER_LIST_MAX` bound, a
   * list's first hole, or a value whose reading throws; the pointer is into the answer.
   */
  "execute-answer-unreadable",
  /**
   * A tree answer the host reads that is not its action's form: not a plain record, a member missing where the SDK
   * requires it or behind an accessor, a key the form cannot have, a list's key that is no index included (`name` the
   * key), a value not of the SDK's object tree types there, a list whose length is no count or that is longer than its
   * bound (its `ANSWER_LIST_MAX`, or a `describeMany` request's limit for its details), a list's first hole,
   * `needsConfiguration` where C-61 does not allow it, or a value whose reading throws; the pointer is into the answer.
   */
  "tree-answer-unreadable",
  /**
   * A source answer the host reads that is not the SDK's closed source document: not a plain record, a member missing
   * or behind an accessor, a key its form cannot have (`name` the key), a path or kind other than the request's, no
   * part or more than `SOURCE_PART_LIMIT`, a part of none of its three forms, an empty text or sentence, a sentence
   * past `SOURCE_CHARACTER_LIMIT`, a part id an earlier part holds, a list whose length is no count, a list's first
   * hole, or a value whose reading throws; the pointer is into the answer.
   */
  "source-answer-unreadable",
  /**
   * A monitoring panel answer the host reads that is not its request's panel's form: not a plain record of the
   * request's panel alone, a member missing where the SDK requires it or behind an accessor, a key the form cannot
   * have, a list's key that is no index included (`name` the key), a value not of the SDK's type there, a list whose
   * length is no count or that is longer than its bound (its `ANSWER_LIST_MAX`, or the request's `limit` for the slow
   * queries and the sessions), a list's first hole, or a value whose reading throws; the pointer is into the answer.
   */
  "panel-answer-unreadable",
  /**
   * A pool statistics answer the host reads that is not the SDK's `PoolStats`: a member missing, behind an accessor or
   * not a count, a key the form cannot have (`name` the key), or a reading that throws; the pointer is into the answer.
   */
  "pool-stats-answer-unreadable",
  /**
   * A health answer the host reads that is not the SDK's `HealthInfo`: a member missing where the SDK requires it or
   * behind an accessor, a key the form cannot have, a list's key that is no index included (`name` the key), a value
   * not of the SDK's type there, a list whose length is no count or past its `ANSWER_LIST_MAX`, a list's first hole, or
   * a value whose reading throws; the pointer is into the answer.
   */
  "health-answer-unreadable",
  /**
   * A maintenance run answer the host reads that is not the SDK's `MaintenanceRunAnswer`: a member missing where the
   * SDK requires it or behind an accessor, a key the form cannot have (`name` the key), a value not of the SDK's type
   * there, rows without fields, a row key outside its fields (`name` the key), a row value outside the value codec's
   * domain, a list whose length is no count or past its `ANSWER_LIST_MAX`, a list's first hole, or a value whose
   * reading throws; the pointer is into the answer.
   */
  "maintenance-run-answer-unreadable",
  /**
   * A maintenance preview answer the host reads that is not the SDK's `MaintenancePreview`: a member missing where the
   * SDK requires it or behind an accessor, a key the form cannot have (`name` the key), a value not of the SDK's type
   * there, a list whose length is no count or past its `ANSWER_LIST_MAX`, a list's first hole, or a value whose
   * reading throws; the pointer is into the answer.
   */
  "maintenance-preview-answer-unreadable",
  /**
   * A cancel answer the host reads that is not a plain record of one own data member, `cancelled`, a boolean: missing,
   * behind an accessor, not a boolean, or beside a key the answer cannot have (`name` the key), or a reading that
   * throws; the pointer is into the answer.
   */
  "cancel-answer-unreadable",
  /**
   * An end of scope answer the host reads that is not a plain record of one own data member, `openTransaction`, `none`
   * or `rolled-back`: missing, behind an accessor, outside that vocabulary, or beside a key the answer cannot have
   * (`name` the key), or a reading that throws; the pointer is into the answer.
   */
  "end-scope-answer-unreadable",
  /**
   * A read-only execute answer of a session whose engine's declaration states `safeguards.metadataOnly` (clause M-62)
   * that is not one stated operation's answer: no first result (the pointer `/results`), a first result whose column
   * names are not one stated operation's columns in order (`/results/0/columns`), or a page cell that is a hole, an
   * accessor, or neither null nor of its column's kind (`/rows/<row>/<column>`, `name` the declared column); the
   * pointer is into the answer, and the whole answer is withheld.
   */
  "metadata-only-answer-unreadable",
  /**
   * A key scan page the host reads that is not the SDK's `KeyScanAnswer` for its request and the engine's key scan
   * shape: not a plain record, a member missing or behind an accessor, a key the form cannot have (`name` the key), a
   * key repeated, empty, ill-formed, outside the request's pattern or past its count, a level page's key or folder
   * outside its level or repeated, its keys and folders together past its count, a cursor outside the shape's
   * spelling, a descriptor that is no short word of an answered key (pointed at `/types`, never at a key), a total
   * other than the shape's, a skipped count that is no positive count, an empty sentence, a list past its bound, the
   * page's text past `PAGE_MAX_BYTES` (pointed at the page), or a value whose reading throws; the pointer is into the
   * answer.
   */
  "key-scan-answer-unreadable",
  /**
   * An object edit answer the host reads that is not the SDK's form for its request's action: not a plain record, a
   * member missing or behind an accessor, a key its arm cannot have (`name` the key), a discriminant outside its closed
   * list, a value not of the SDK's type there, an empty sentence or one-line datum, or one holding a control, separator
   * or format character, a step whose segments do not render the request's text into the step's text, a unit past
   * `EDIT_PLAN_EXECUTABLE_LIMIT`, a preimage past `EDIT_CHARACTER_LIMIT` or cut, a current text past it, an empty
   * `lost`, a list whose length is no count or past its bound, a list's first hole, or a value whose reading throws; the
   * pointer is into the answer.
   */
  "edit-answer-unreadable",
  /**
   * An open answer's `cautions` the host reads that are not the cautions the engine's declaration states (clause C-120):
   * no own data list, or one longer than the declared cautions (the pointer `/cautions`); an item that is a hole, an
   * accessor or no plain record, a key other than `id` and `values` (`name` the key), an `id` that is missing, an
   * accessor, no text, no declared caution's or one an earlier item named; `values` where the caution declares none,
   * or missing or no plain record where it declares some, a key it does not declare (`name` the key), or a declared
   * value that is missing, an accessor or not an integer from 0 to 2^31 - 1; the pointer is into the open answer.
   */
  "open-answer-unreadable",
  /**
   * A Test Connection check answer the host reads that is not the SDK's `TestConnectionCheckAnswer` within its bounds:
   * not a plain record of exactly `cautions` (`name` a key it cannot have), `cautions` missing, behind an accessor or no
   * own data list, a list whose length is no count or past `CHECK_CAUTIONS_MAX`, a list's first hole, an item that is
   * behind an accessor or no plain record, a key a caution cannot have (`name` the key), a `text` that is missing,
   * behind an accessor, no text, empty, past `CHECK_CAUTION_TEXT_MAX` or holding an excluded character, an `id` that is
   * behind an accessor or not in a declared caution id's form, or a value whose reading throws; the pointer is into the
   * answer.
   */
  "test-connection-answer-unreadable",
  /**
   * An agent reading answer the host reads that is not one of the SDK's `AgentReadingAnswer` forms for the reading and
   * its request: no plain record, a `kind` that is missing, behind an accessor or none of the three, a key its form
   * cannot have (`name` the key), a `code` that is not one the reading's refusals state, columns that are no own data
   * list, a list longer than `AGENT_READING_COLUMNS_MAX`, a column whose name is missing, empty or an earlier column's,
   * rows that are no own data list, a row that is no list of one cell for each column, a cell outside the value
   * codec's domain, a list's first hole, or a value whose reading throws; the pointer is into the answer. Rows past the
   * request's `maxRows` are not refused: they read as `over-ceiling`.
   */
  "agent-reading-answer-unreadable",
] as const);

export type CallRefusalRule = (typeof CALL_REFUSAL_RULES)[number];

/** One way a call, or what it answered, is refused. */
export interface CallRefusal {
  readonly rule: CallRefusalRule;
  /** A JSON Pointer into the thing the rule names; the empty string is that thing itself. */
  readonly pointer: string;
  /**
   * The request field, for a field not honoured, sent empty or out of range, the facet's call name, for a facet not
   * offered, or the key, for a key a refinement, a transaction answer, an execute answer's warning, a tree answer, a
   * source answer, a monitoring panel, pool statistics, health, maintenance run, maintenance preview, cancel or end of
   * scope answer, a key scan page, an object edit answer, a Test Connection check answer, an agent reading answer, or a
   * maintenance run's row cannot have, or the input key, for an agent reading request's input key no field states, or
   * the declared column, for a metadata-only answer's cell.
   */
  readonly name?: string;
  /** For a budget, what was asked for: a count of rows or of bytes. */
  readonly limit?: number;
  /** For a budget, what was measured, in the same unit as `limit`. */
  readonly size?: number;
}

/**
 * Thrown with every refusal of one call, its message their sentences. A call refused because its signal aborted
 * carries the signal's reason as `options.cause`, never in a refusal or the message.
 */
export class CallRefusalError extends Error {
  readonly refusals: readonly CallRefusal[];

  constructor(refusals: readonly CallRefusal[], options?: ErrorOptions) {
    super(refusals.map(callRefusalSentence).join(" "), options);
    this.name = "CallRefusalError";
    this.refusals = Object.freeze([...refusals]);
  }
}

/** `value` of `unit`, or an unstated number of them. */
function count(value: number | undefined, unit: string): string {
  return value === undefined ? `an unstated number of ${unit}` : `${value} ${unit}`;
}

/**
 * A refusal in one sentence for people, naming where it is, quoted as a JSON string, and the field or key it names,
 * so the sentence stays one line; never a value of the request or the refinement.
 */
export function callRefusalSentence(refusal: CallRefusal): string {
  const at = refusal.pointer === "" ? "the top level" : JSON.stringify(refusal.pointer);
  const name = JSON.stringify(refusal.name ?? "");
  switch (refusal.rule) {
    case "request-field-not-honoured":
      return `The request carries the field ${name} at ${at}, which the session's execute does not honour, so the call was not made.`;
    case "request-scope-not-offered":
      return `The request carries a scope at ${at}, and the session does not offer console.endScope, so the call was not made.`;
    case "request-transaction-not-offered":
      return `The request is sent inside a transaction at ${at}, and the session does not offer console.transaction, so the call was not made.`;
    case "request-scope-in-transaction":
      return `The request carries a scope at ${at} on a statement sent inside a transaction, which runs on the transaction's own session, so the call was not made.`;
    case "request-read-only-not-opened":
      return `The request carries a read-only execute at ${at}, and the session was not opened under the read-only policy to be sent statements, so the call was not made.`;
    case "request-read-only-missing":
      return `The request carries no read-only execute at ${at}, and the session was opened under the read-only policy to be sent statements, which takes no other execute, so the call was not made.`;
    case "request-operation-not-offered":
      return `The request names at ${at} an operation the session's maintenance does not list, so the call was not made.`;
    case "request-field-empty":
      return `The request carries the field ${name} at ${at} empty, so it names nothing and the call was not made.`;
    case "request-placement-not-offered":
      return `The request asks at ${at} for a placement the operation's spec in the session's maintenance does not offer, so the call was not made.`;
    case "request-preview-not-offered":
      return `The request at ${at} names an operation whose spec in the session's maintenance declares no preview on a row, so the call was not made.`;
    case "request-panel-not-offered":
      return `The request names at ${at} a monitoring panel the session's engine does not offer, so the call was not made.`;
    case "request-limit-out-of-range":
      return `The request carries the field ${name} at ${at} that is not a whole number from 1 to the bound of the list it limits, so the call was not made.`;
    case "request-level-not-stated":
      return `The request names at ${at} a container path whose levels the engine's object model does not state, so the call was not made.`;
    case "request-kind-not-stated":
      return `The request names at ${at} an object kind the engine's object model does not state, so the call was not made.`;
    case "request-source-not-stated":
      return `The request names at ${at} an object kind whose source the engine's object model does not state, so the call was not made.`;
    case "request-edit-not-stated":
      return `The request names at ${at} an object kind the engine's object model does not state accepts source edits, so the call was not made.`;
    case "request-path-not-admitted":
      return `The request names at ${at} an object path deeper than the engine's object model admits for its kind, so the call was not made.`;
    case "request-cursor-unreadable":
      return `The request carries at ${at} a cursor that is not in the spelling the engine's key scan shape states, so the call was not made.`;
    case "request-key-scan-level-not-stated":
      return `The request asks at ${at} for one level of the key space, which the engine's key scan shape does not state, so the call was not made.`;
    case "request-key-scan-database-not-stated":
      return `The request names at ${at} a numbered database, which the engine's key scan shape does not state or which is not a non-negative whole number, so the call was not made.`;
    case "request-reading-not-stated":
      return `The request names at ${at} a curated reading the session's engine's statement language does not state, so the call was not made.`;
    case "request-input-key-not-stated":
      return `The request's input carries the key ${name} at ${at}, for which the reading states no field, so the call was not made.`;
    case "request-input-value-refused":
      return `The request's input at ${at} is missing where the reading requires it, an accessor, or not a value of the kind and the bound the reading states for it, so the call was not made.`;
    case "request-input-character-refused":
      return `The request's input at ${at} holds a control character, a line or paragraph separator or a bidi format character, which a reading's text field takes none of, so the call was not made.`;
    case "request-reading-session-not-read-only":
      return `The request at ${at} asks for an agent reading on a session not opened under the read-only policy to be sent statements, so the call was not made.`;
    case "facet-not-offered":
      return `The session does not offer the facet ${name} at ${at}, so the call was not made.`;
    case "refinement-key-unknown":
      return `The refinement open answered has the key ${name} at ${at}, which a refinement cannot have.`;
    case "refinement-unreadable":
      return `The refinement value at ${at} is an accessor, repeats an earlier item, or is not of the type the provider contract defines there.`;
    case "refinement-widens":
      return `The refinement value at ${at} offers or honours more than the manifest declares, and a refinement only narrows it.`;
    case "batch-malformed":
      return `The batch a result source answered is not a plain record of exactly rows, an array, and done, a boolean, each a data property, at ${at}.`;
    case "batch-over-rows":
      return `The batch a result source answered holds ${count(refusal.size, "rows")} at ${at}, over its limit of ${count(refusal.limit, "rows")}.`;
    case "batch-over-bytes":
      return `The batch a result source answered holds ${count(refusal.size, "bytes")} of rows at ${at}, in more than one row, over its limit of ${count(refusal.limit, "bytes")}.`;
    case "row-not-positional":
      return `The row at ${at} of a batch is not an array with one cell for each column of its result.`;
    case "row-over-page":
      return `The row at ${at} of a batch is ${count(refusal.size, "bytes")}, over a whole page's limit of ${count(refusal.limit, "bytes")}, so no page can hold it.`;
    case "batch-empty-not-done":
      return `The batch a result source answered at ${at} holds no row and does not say the result is done, so it is not pulled again.`;
    case "call-deadline-passed":
      return `The call's deadline at ${at} had passed when the call was to start, so the provider was not called.`;
    case "call-signal-aborted":
      return `The call's signal at ${at} had aborted when the call was to start, so the provider was not called.`;
    case "transaction-answer-unreadable":
      return refusal.name === undefined
        ? `The transaction answer value at ${at} is missing, an accessor, or not what the provider contract defines there for the call's action, so no session state was read from it.`
        : `The transaction answer has the key ${name} at ${at}, which a transaction answer cannot have, so no session state was read from it.`;
    case "execute-answer-unreadable":
      return refusal.name === undefined
        ? `The execute answer value at ${at} is missing, an accessor, or not of the type the provider contract defines there, so Studio did not read it.`
        : `The execute answer has the key ${name} at ${at}, which a warning cannot have, so Studio did not read it.`;
    case "tree-answer-unreadable":
      return refusal.name === undefined
        ? `The tree answer value at ${at} is missing, an accessor, or not what the provider contract allows there for the request, so Studio did not read it.`
        : `The tree answer has the key ${name} at ${at}, which the provider contract does not define there, so Studio did not read it.`;
    case "source-answer-unreadable":
      return refusal.name === undefined
        ? `The source answer value at ${at} is missing, an accessor, empty, longer than the SDK's bound, or not what the provider contract allows there for the request, so Studio did not read it.`
        : `The source answer has the key ${name} at ${at}, which the provider contract does not define there, so Studio did not read it.`;
    case "panel-answer-unreadable":
      return answerSentence(
        "monitoring panel answer",
        " for the request",
        at,
        refusal.name === undefined ? undefined : name,
      );
    case "pool-stats-answer-unreadable":
      return answerSentence("pool statistics answer", "", at, refusal.name === undefined ? undefined : name);
    case "health-answer-unreadable":
      return answerSentence("health answer", "", at, refusal.name === undefined ? undefined : name);
    case "maintenance-run-answer-unreadable":
      return answerSentence(
        "maintenance run answer",
        " for the request",
        at,
        refusal.name === undefined ? undefined : name,
      );
    case "maintenance-preview-answer-unreadable":
      return answerSentence(
        "maintenance preview answer",
        " for the request",
        at,
        refusal.name === undefined ? undefined : name,
      );
    case "cancel-answer-unreadable":
      return answerSentence("cancel answer", "", at, refusal.name === undefined ? undefined : name);
    case "end-scope-answer-unreadable":
      return answerSentence("end of scope answer", "", at, refusal.name === undefined ? undefined : name);
    case "metadata-only-answer-unreadable":
      return refusal.name === undefined
        ? `The metadata-only answer at ${at} does not hold the columns of one operation the engine's declaration states, in order, so Studio withheld the whole answer.`
        : `The metadata-only answer value at ${at} is not what the engine's declaration states for its column ${name}, so Studio withheld the whole answer.`;
    case "key-scan-answer-unreadable":
      return answerSentence(
        "key scan page",
        " for the request and the engine's key scan shape",
        at,
        refusal.name === undefined ? undefined : name,
      );
    case "edit-answer-unreadable":
      return answerSentence(
        "object edit answer",
        " for the request",
        at,
        refusal.name === undefined ? undefined : name,
      );
    case "open-answer-unreadable":
      return refusal.name === undefined
        ? `The open answer value at ${at} is missing, an accessor, or not a caution or a value the engine's declaration states there, so Test Connection shows that its checks did not finish.`
        : `The open answer has the key ${name} at ${at}, which the engine's declaration does not state there, so Test Connection shows that its checks did not finish.`;
    case "test-connection-answer-unreadable":
      return answerSentence("Test Connection check answer", "", at, refusal.name === undefined ? undefined : name);
    case "agent-reading-answer-unreadable":
      return answerSentence(
        "agent reading answer",
        " for the reading and its request",
        at,
        refusal.name === undefined ? undefined : name,
      );
  }
}

/**
 * The sentence of a refusal of `answer`, a monitoring, health, maintenance, cancel, end of scope, Test Connection check
 * or agent reading answer, at `at`: the key `name`, quoted,
 * which the provider contract does not define there, where one is given, and otherwise a value that is missing, an
 * accessor, or not what the contract allows there, `forRequest` naming the request where the call has one.
 */
function answerSentence(answer: string, forRequest: string, at: string, name: string | undefined): string {
  return name === undefined
    ? `The ${answer} value at ${at} is missing, an accessor, or not what the provider contract allows there${forRequest}, so Studio did not read it.`
    : `The ${answer} has the key ${name} at ${at}, which the provider contract does not define there, so Studio did not read it.`;
}
