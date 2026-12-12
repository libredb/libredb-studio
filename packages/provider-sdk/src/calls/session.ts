/**
 * A session's calls and the requests the host sends it.
 *
 * The manifest's `calls` declares what a package answers; `open` may answer a refinement that narrows it for one
 * session, which `checkRefinement` reads and `sessionCalls` applies. The refinement may also narrow the session's
 * maintenance to the placements its server accepts, which `sessionMaintenance` applies to the engine's declaration.
 * The host keeps the session's calls with the session, with no cache and no invalidation event, and holds every request
 * to them with `checkExecuteRequest` before the call, so a package is never sent a field it does not honour, every
 * execute to the session's read-only policy with `checkReadOnlyRequest`, so a read-only execute goes only to a session
 * opened to be sent read-only statements and such a session takes no other, and every
 * console facet call to it with `checkConsoleFacet`, every object facet call with `checkObjectsFacet`, every
 * maintenance facet call with `checkMaintenanceFacet`, every monitoring facet call with `checkMonitoringFacet`, every
 * Test Connection facet call with `checkTestConnectionFacet` and every agent facet call with `checkAgentFacet`, so a
 * package is never called on a facet the session does not offer. The Test Connection and the agent segments are the
 * manifest's alone: no refinement names them, so a session offers their facets exactly where the manifest does. It
 * holds every agent reading to a session opened under the read-only policy to be sent statements with
 * `checkAgentReadingSession`, since the reading's input is the model's and reaches the engine, and every agent reading
 * request to the readings the session's engine's statement language states with `checkAgentReadingRequest`, so a
 * package is never asked for a reading its engine does not state or handed an input outside the reading's fields. It
 * holds every maintenance run and preview request to
 * the session's maintenance with `checkMaintenanceRunRequest` and `checkMaintenancePreviewRequest`, so a package is
 * never sent an operation or a placement its session's maintenance does not offer, and every monitoring panel request
 * to the panels the session's engine offers with `checkMonitoringPanelRequest`, so a package is never asked for a panel
 * its engine does not offer or for a list under a limit outside its bound, every tree request to the session's object
 * model with `checkTreeRequest`, so a package is never asked for a level or a kind its engine's model does not state,
 * every source request to it with `checkSourceRequest`, so a package is never asked for the source of a kind its
 * model states without source, or at a path deeper than its model admits for the kind, and every key scan request to
 * the key scan shape its model states with `checkKeyScanRequest`, so a package is never asked for a page from a cursor
 * outside the shape's spelling, of more keys than its maxCount, under an empty pattern, or for a level its shape does
 * not state, and every object edit request to the model with `checkEditRequest`, so a package is never asked to plan,
 * read or apply an edit of a kind its model does not state accepts source edits, or at a path its model does not admit.
 */
import type {
  AgentCalls,
  AgentCuratedReading,
  AgentReadingField,
  Calls,
  EngineDeclaration,
  ExecuteRequestField,
  ExecuteSession,
  FacetOffer,
  TestConnectionCalls,
  KeyScanShape,
  MaintenanceOperation,
  MonitoringPanels,
} from "../manifest/manifest-types.generated";
import { absentReading } from "../manifest/absent-readings";
import type {
  ComposedCalls,
  ComposedMaintenanceSpec,
  ComposedObjectKind,
  ComposedObjectModel,
} from "../manifest/compose";
import { ANSWER_LIST_MAX, isKeyScanCursor } from "./answers";
import { isPlainRecord, pointerTo, readOwn, valueOf } from "./records";
import { type CallRefusal, CallRefusalError } from "./refusals";
import {
  type AgentFacet,
  type AgentReadingRequest,
  CONSOLE_FACETS,
  type ConsoleFacet,
  type EditRequest,
  type EngineMaintenance,
  EXECUTE_REQUEST_FIELDS,
  type ExecuteRequest,
  type KeyScanRequest,
  MAINTENANCE_FACETS,
  MAINTENANCE_OPERATIONS,
  type MaintenanceAccepted,
  type MaintenanceFacet,
  type MaintenancePreviewRequest,
  type MaintenanceRunRequest,
  MONITORING_FACETS,
  type MonitoringFacet,
  type MonitoringPanelRequest,
  OBJECTS_FACETS,
  type ObjectsFacet,
  type Refinement,
  type SourceRequest,
  type TestConnectionFacet,
  type TreeRequest,
} from "./types";

/**
 * Every way `request` sends what `calls` does not take, in request order: a `params` key, of any length, to a session
 * that does not honour `params`; a non-zero offset to one that does not honour `offset`; a `scope` key to one that does
 * not offer `console.endScope`, and one on a statement sent inside a transaction, which runs on the transaction's own
 * session and never in a scope; a `transaction` key to one that does not offer `console.transaction`; a `readOnly` key
 * to one that does not honour `readOnly`; a `plan` key to one that does not honour `plan`. A refusal names
 * the field and a pointer into the request, never a value of it.
 */
export function checkExecuteRequest(calls: ComposedCalls, request: ExecuteRequest): readonly CallRefusal[] {
  const honours: readonly ExecuteRequestField[] = calls.console.execute.honours;
  const refusals: CallRefusal[] = [];
  if (Object.hasOwn(request, "params") && !honours.includes("params")) {
    refusals.push({ rule: "request-field-not-honoured", pointer: "/params", name: "params" });
  }
  if ("offset" in request.page && request.page.offset !== 0 && !honours.includes("offset")) {
    refusals.push({ rule: "request-field-not-honoured", pointer: "/page/offset", name: "offset" });
  }
  if (Object.hasOwn(request, "scope") && calls.console.endScope !== "offered") {
    refusals.push({ rule: "request-scope-not-offered", pointer: "/scope" });
  }
  const inTransaction = Object.hasOwn(request, "transaction");
  if (inTransaction && Object.hasOwn(request, "scope")) {
    refusals.push({ rule: "request-scope-in-transaction", pointer: "/scope" });
  }
  if (inTransaction && calls.console.transaction !== "offered") {
    refusals.push({ rule: "request-transaction-not-offered", pointer: "/transaction" });
  }
  if (Object.hasOwn(request, "readOnly") && !honours.includes("readOnly")) {
    refusals.push({ rule: "request-field-not-honoured", pointer: "/readOnly", name: "readOnly" });
  }
  if (Object.hasOwn(request, "plan") && !honours.includes("plan")) {
    refusals.push({ rule: "request-field-not-honoured", pointer: "/plan", name: "plan" });
  }
  return refusals;
}

/**
 * The refusal of `request` by the read-only policy of the session it is sent to: `readOnlyStatements` is
 * true exactly when the session's open policy has both `readOnly` and `sendsStatements`. A read-only execute to a
 * session that is not one is refused `request-read-only-not-opened`, and a request without `readOnly` to one that is
 * `request-read-only-missing`, so such a session's plain path is never the fallback; both at `/readOnly`, never a value
 * of the request. Whether the session honours the field is `checkExecuteRequest`'s.
 */
export function checkReadOnlyRequest(readOnlyStatements: boolean, request: ExecuteRequest): readonly CallRefusal[] {
  const sent = Object.hasOwn(request, "readOnly");
  if (sent && !readOnlyStatements) return [{ rule: "request-read-only-not-opened", pointer: "/readOnly" }];
  if (!sent && readOnlyStatements) return [{ rule: "request-read-only-missing", pointer: "/readOnly" }];
  return [];
}

/**
 * The refusal of a call to the console facet `facet` when `calls`, the session's calls, do not offer it, a refinement's
 * narrowing included: one `facet-not-offered` at the facet's pointer into the calls, named by its call name; none when
 * the session offers it.
 */
export function checkConsoleFacet(calls: Calls, facet: ConsoleFacet): readonly CallRefusal[] {
  if (calls.console[facet] === "offered") return [];
  return [{ rule: "facet-not-offered", pointer: pointerTo("/console", facet), name: `console.${facet}` }];
}

/**
 * The refusal of a call to the object facet `facet` when `calls`, the session's calls, do not offer it, a refinement's
 * narrowing included: one `facet-not-offered` at the facet's pointer into the calls, named by its call name; none when
 * the session offers it. A facet the calls leave out, which only `keyScan` or `edit` can be, is not offered. The
 * request is the host's own typed object and is not read here.
 */
export function checkObjectsFacet(calls: Calls, facet: ObjectsFacet): readonly CallRefusal[] {
  if (calls.objects[facet] === "offered") return [];
  return [{ rule: "facet-not-offered", pointer: pointerTo("/objects", facet), name: `objects.${facet}` }];
}

/**
 * The refusal of a call to the maintenance facet `facet` when `calls`, the session's calls, do not offer it, a
 * refinement's narrowing included: one `facet-not-offered` at the facet's pointer into the calls, named by its call
 * name; none when the session offers it. The request is the host's own typed object and is not read here.
 */
export function checkMaintenanceFacet(calls: Calls, facet: MaintenanceFacet): readonly CallRefusal[] {
  if (calls.maintenance[facet] === "offered") return [];
  return [{ rule: "facet-not-offered", pointer: pointerTo("/maintenance", facet), name: `maintenance.${facet}` }];
}

/**
 * The refusal of a call to the monitoring facet `facet` when `calls`, the session's calls, do not offer it, a
 * refinement's narrowing included: one `facet-not-offered` at the facet's pointer into the calls, named by its call
 * name; none when the session offers it. The request is the host's own typed object and is not read here.
 */
export function checkMonitoringFacet(calls: Calls, facet: MonitoringFacet): readonly CallRefusal[] {
  if (calls.monitoring[facet] === "offered") return [];
  return [{ rule: "facet-not-offered", pointer: pointerTo("/monitoring", facet), name: `monitoring.${facet}` }];
}

/**
 * The refusal of a call to the Test Connection facet `facet` when `calls`, the session's calls, do not offer it: one
 * `facet-not-offered` at the facet's pointer into the calls, named by its call name; none when the session offers it. A
 * session whose manifest leaves the segment out offers no Test Connection facet.
 */
export function checkTestConnectionFacet(calls: Calls, facet: TestConnectionFacet): readonly CallRefusal[] {
  if (calls.testConnection?.[facet] === "offered") return [];
  return [{ rule: "facet-not-offered", pointer: pointerTo("/testConnection", facet), name: `testConnection.${facet}` }];
}

/**
 * The refusal of a call to the agent facet `facet` when `calls`, the session's calls, do not offer it: one
 * `facet-not-offered` at the facet's pointer into the calls, named by its call name; none when the session offers it.
 * A session whose manifest leaves the segment out offers no agent facet.
 */
export function checkAgentFacet(calls: Calls, facet: AgentFacet): readonly CallRefusal[] {
  if (calls.agent?.[facet] === "offered") return [];
  return [{ rule: "facet-not-offered", pointer: pointerTo("/agent", facet), name: `agent.${facet}` }];
}

/**
 * The refusal of an agent reading on a session `readOnlyStatements` says was not opened under the read-only policy to
 * be sent statements, `policy.readOnly` and `policy.sendsStatements` both true: one
 * `request-reading-session-not-read-only` at the top level of the request; none on such a session. A reading's input
 * is the model's and reaches the engine, so it runs only on the engine's read-only statement session.
 */
export function checkAgentReadingSession(readOnlyStatements: boolean): readonly CallRefusal[] {
  if (readOnlyStatements) return [];
  return [{ rule: "request-reading-session-not-read-only", pointer: "" }];
}

/**
 * The pattern of a DNS label (RFC 1123), the form of an input field of kind `dnsLabel`: 1 to 63 lower-case letters,
 * digits or hyphens, starting and ending with a letter or a digit. Exported as the source text so a host that composes
 * a model-facing schema for such a field states this one pattern rather than a copy of it.
 */
export const AGENT_DNS_LABEL_PATTERN = "^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$";

/** A DNS label (RFC 1123), read with `AGENT_DNS_LABEL_PATTERN`. */
const DNS_LABEL = new RegExp(AGENT_DNS_LABEL_PATTERN);

/**
 * The UTF-16 code unit ranges, both ends included, a value of a `text` field holds none of, a curated reading's input
 * field or a recommendation card's leaf: the control characters (C0, U+0000 to U+001F; delete, U+007F; C1, U+0080 to
 * U+009F), the line and paragraph separators (U+2028, U+2029) and the bidi format characters (U+061C, U+200E, U+200F,
 * U+202A to U+202E, U+2066 to U+2069). The value is stored in a run's event and filled into the timeline's texts, where
 * such a character breaks a line or reorders the text around it. Every one is a single code unit, so reading code units
 * finds each.
 */
const TEXT_FIELD_REFUSED_UNITS: readonly (readonly [number, number])[] = [
  [0x0000, 0x001f],
  [0x007f, 0x009f],
  [0x061c, 0x061c],
  [0x200e, 0x200f],
  [0x2028, 0x2029],
  [0x202a, 0x202e],
  [0x2066, 0x2069],
];

/** Whether `value` holds a code unit of `TEXT_FIELD_REFUSED_UNITS`. */
function holdsRefusedUnit(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (TEXT_FIELD_REFUSED_UNITS.some(([from, to]) => unit >= from && unit <= to)) return true;
  }
  return false;
}

/**
 * The most UTF-16 code units of a value of a `request` field: the most a statement language's request form may bound a
 * request to (the schema's `maxCharacters` maximum). The form's own bound, and the package's reader, are Studio's
 * admission of the request before the call; this is the call's own floor, which needs no form.
 */
const REQUEST_FIELD_MAX_CHARACTERS = 65_536;

/**
 * Why a value written for a field is no value of it: `not-text`, it is no string; `not-value`, a `dnsLabel` value that
 * is no DNS label, a `text` value that is blank or longer than the field's `maxLength`, or a `request` value that is
 * blank or longer than `REQUEST_FIELD_MAX_CHARACTERS`; `character`, a `text` value holding a code unit of
 * `TEXT_FIELD_REFUSED_UNITS`.
 */
export type FieldValueFault = "not-text" | "not-value" | "character";

/**
 * The one rule of a value the model writes for a field, a curated reading's input field or a recommendation card's
 * leaf, `field`, of `owner` (a phrase naming the reading or the card, read only by the defect's message): undefined
 * where `value` is a value of it, otherwise the first fault in this order: no text (`not-text`); for `dnsLabel` no DNS
 * label (`DNS_LABEL`), for `request` not 1 to `REQUEST_FIELD_MAX_CHARACTERS` UTF-16 code units or blank, and for
 * `text` not 1 to its `maxLength` UTF-16 code units, its length read first, or blank (`not-value`); then, for `text`, a
 * refused code unit (`character`). A request may span lines: it is the language's own request, which no text fills.
 *
 * @throws {Error} Where a `text` field states no `maxLength`: a host defect, since the manifest validator refuses such
 * a field (`agent-reading-field-length-unpaired`, `agent-card-field-length-unpaired`) before any value reaches it.
 */
export function fieldValueFault(
  owner: string,
  field: Pick<AgentReadingField, "name" | "kind" | "maxLength">,
  value: unknown,
): FieldValueFault | undefined {
  if (typeof value !== "string") return "not-text";
  if (field.kind === "dnsLabel") return DNS_LABEL.test(value) ? undefined : "not-value";
  if (field.kind === "request") {
    return value.length < 1 || value.length > REQUEST_FIELD_MAX_CHARACTERS || value.trim() === ""
      ? "not-value"
      : undefined;
  }
  if (field.maxLength === undefined) {
    throw new Error(
      `The text field ${JSON.stringify(field.name)} of ${owner} states no maxLength, which the manifest validator requires of every text field, so it was never validated: a host defect.`,
    );
  }
  if (value.length < 1 || value.length > field.maxLength || value.trim() === "") return "not-value";
  return holdsRefusedUnit(value) ? "character" : undefined;
}

/**
 * Every way `request`, an agent reading request, asks for what `readings`, the curated readings the session's
 * engine's statement language states (none where it states none), do not take, each read by its own descriptor so no
 * getter is called: a `reading` that is no text naming a stated reading's id is refused
 * `request-reading-not-stated` at `/reading`, and nothing else is read; then its `input`, refused
 * `request-input-value-refused` at `/input` where it is no plain record, otherwise each own key the reading states no
 * field for refused `request-input-key-not-stated` at its pointer, named, and each field the reading states, in its
 * order, refused `request-input-value-refused` at its pointer where it is missing and required, behind an accessor,
 * or present and not a value of the field (`fieldValueFault` answers `not-text` or `not-value`), and a value of a
 * `text` field refused `request-input-character-refused` at its pointer where it holds a character of
 * `TEXT_FIELD_REFUSED_UNITS` (`character`), so the package is never called with one; then `maxRows`, a whole number
 * from 1 to the reading's `rowCeiling`, and `maxBytes`, a positive safe integer, each refused
 * `request-limit-out-of-range` at its pointer, named, otherwise. A refusal names a pointer into the request and, for a
 * key, the key, never a value of the request.
 */
export function checkAgentReadingRequest(
  readings: readonly AgentCuratedReading[] | undefined,
  request: AgentReadingRequest,
): readonly CallRefusal[] {
  const id = valueOf(readOwn(request, "reading"));
  const reading = (readings ?? []).find((stated) => stated.id === id);
  if (reading === undefined) return [{ rule: "request-reading-not-stated", pointer: "/reading" }];
  const refusals: CallRefusal[] = [];
  const input = valueOf(readOwn(request, "input"));
  if (!isPlainRecord(input)) {
    refusals.push({ rule: "request-input-value-refused", pointer: "/input" });
  } else {
    for (const key of Object.getOwnPropertyNames(input)) {
      if (!reading.input.some(({ name }) => name === key)) {
        refusals.push({ rule: "request-input-key-not-stated", pointer: pointerTo("/input", key), name: key });
      }
    }
    const owner = `the curated reading ${JSON.stringify(reading.id)}`;
    for (const field of reading.input) {
      const read = readOwn(input, field.name);
      const fault = read.kind === "data" ? fieldValueFault(owner, field, read.value) : undefined;
      const refused = read.kind === "accessor" || (read.kind === "absent" && field.required);
      if (refused || fault === "not-text" || fault === "not-value") {
        refusals.push({ rule: "request-input-value-refused", pointer: pointerTo("/input", field.name) });
      } else if (fault === "character") {
        refusals.push({ rule: "request-input-character-refused", pointer: pointerTo("/input", field.name) });
      }
    }
  }
  const maxRows = valueOf(readOwn(request, "maxRows"));
  if (typeof maxRows !== "number" || !Number.isSafeInteger(maxRows) || maxRows < 1 || maxRows > reading.rowCeiling) {
    refusals.push({ rule: "request-limit-out-of-range", pointer: "/maxRows", name: "maxRows" });
  }
  const maxBytes = valueOf(readOwn(request, "maxBytes"));
  if (typeof maxBytes !== "number" || !Number.isSafeInteger(maxBytes) || maxBytes < 1) {
    refusals.push({ rule: "request-limit-out-of-range", pointer: "/maxBytes", name: "maxBytes" });
  }
  return refusals;
}

/**
 * The refusal of a panel request `panels`, the monitoring panels of the session's engine, does not offer, or whose
 * limit bounds no list: one `request-panel-not-offered` at `/panel` unless the request's `panel` is text naming an own
 * data property of `panels` whose value is `offered`, each read by its descriptor, so a panel the engine declares
 * not-offered, an absent `panel`, one that is no text and one an object inherits, such as `__proto__`, are refused and
 * nothing throws. For an offered slow queries or active sessions panel, whose answer's list is at most the request's
 * `limit` long, one `request-limit-out-of-range` at `/limit`, named `limit`, unless the limit, read by its descriptor,
 * is a whole number from 1 to that list's `ANSWER_LIST_MAX` bound, so an absent limit, an accessor, `NaN`, an infinity
 * and a limit past the bound, which would bound no list or one past every answer's, are refused. None otherwise; no
 * other panel's limit is read. A refusal names the pointer, never a value of the request.
 */
export function checkMonitoringPanelRequest(
  panels: MonitoringPanels,
  request: MonitoringPanelRequest,
): readonly CallRefusal[] {
  const panel = valueOf(readOwn(request, "panel"));
  if (typeof panel !== "string" || valueOf(readOwn(panels, panel)) !== "offered") {
    return [{ rule: "request-panel-not-offered", pointer: "/panel" }];
  }
  if (panel !== "slowQueries" && panel !== "activeSessions") return [];
  const limit = valueOf(readOwn(request, "limit"));
  if (typeof limit === "number" && Number.isSafeInteger(limit) && limit >= 1 && limit <= ANSWER_LIST_MAX[panel]) {
    return [];
  }
  return [{ rule: "request-limit-out-of-range", pointer: "/limit", name: "limit" }];
}

/**
 * Every way `request` names what `model`, the object model of the session's engine as the session holds it, composed
 * with each member the declaration may leave out at its absent reading (`composeObjectModel`), does not state, in
 * request order: a `containers` parent longer than the model's container levels, which lists below no level the model
 * states (a parent naming every level is the last level's container and passes); a `count`, `list` or `describeMany`
 * container no path shape of the levels admits (`exact`: every level; `prefixes`: one level up to every level), each
 * refused `request-level-not-stated`; and a `list`, `describe` or `describeMany` kind that is no stated kind's id, refused
 * `request-kind-not-stated`, a kind only the key browser enumerates being stated. A describe's object path is not read:
 * its shape depends on the kind's attachment, which the provider reads. A kind is compared with each stated id, so an
 * inherited name such as `__proto__` is unstated and nothing throws. An action outside the vocabulary, and a parent or
 * container that is not a list, are not read here: they are not a request of this shape, and reading the request's
 * frame refuses them by name. A refusal names a pointer into the request, never a value of it.
 */
export function checkTreeRequest(model: ComposedObjectModel, request: TreeRequest): readonly CallRefusal[] {
  const refusals: CallRefusal[] = [];
  const levels = model.containerLevels.length;
  const stated = (kind: unknown) => model.objectKinds.some((objectKind) => objectKind.id === kind);
  // exact: a path naming every level; prefixes: one naming one level up to every level. So a model of no level
  // admits only the empty path under exact and no path under prefixes, and no path longer than the levels either way.
  const addressed = (container: unknown) =>
    !Array.isArray(container) ||
    (model.containerPathShapes === "prefixes"
      ? container.length >= 1 && container.length <= levels
      : container.length === levels);
  switch (request.action) {
    case "containers": {
      const parent: unknown = request.parent;
      if (Array.isArray(parent) && parent.length > levels) {
        refusals.push({ rule: "request-level-not-stated", pointer: "/parent" });
      }
      break;
    }
    case "count":
    case "list":
    case "describeMany":
      if (!addressed(request.container)) refusals.push({ rule: "request-level-not-stated", pointer: "/container" });
      if (request.action !== "count" && !stated(request.kind)) {
        refusals.push({ rule: "request-kind-not-stated", pointer: "/kind" });
      }
      break;
    case "describe":
      if (!stated(request.kind)) refusals.push({ rule: "request-kind-not-stated", pointer: "/kind" });
      break;
  }
  return refusals;
}

/**
 * Every way `request` names what `model`, the object model of the session's engine, does not state for a source read,
 * in request order. The path: no segment is `request-field-empty`, named `path`; an empty segment is a name and passes;
 * and, for a stated kind the key browser does not enumerate, a path longer than the deepest container path the levels
 * admit (the level count, under either path shape) plus the object's name, plus its parent's for a kind attached to
 * another, is `request-path-not-admitted`, since the path's shape below that bound is the provider's to read. A kind
 * the key browser enumerates is addressed by a path of any depth. The kind: one that is no stated kind's id is
 * `request-kind-not-stated`, and a stated kind whose `hasSource` is false `request-source-not-stated`. A kind is
 * compared with each stated id, so an inherited name such as `__proto__` is unstated and nothing throws. A path that
 * is not a list is not read here: it is not a request of this shape, and reading the request's frame refuses it by
 * name. A refusal names a pointer into the request, never a value of it.
 */
export function checkSourceRequest(model: ComposedObjectModel, request: SourceRequest): readonly CallRefusal[] {
  const kind = model.objectKinds.find((objectKind) => objectKind.id === request.kind);
  const refusals = [...pathRefusals(model, kind, request.path)];
  if (kind === undefined) refusals.push({ rule: "request-kind-not-stated", pointer: "/kind" });
  else if (!kind.hasSource) refusals.push({ rule: "request-source-not-stated", pointer: "/kind" });
  return refusals;
}

/**
 * The refusals of `path`, a request's object path, for `kind`, the stated kind it names or undefined where the model
 * states none, read as `checkSourceRequest` documents: no segment, or deeper than `model` admits for the kind.
 */
function pathRefusals(
  model: ComposedObjectModel,
  kind: ComposedObjectKind | undefined,
  path: unknown,
): readonly CallRefusal[] {
  if (!Array.isArray(path)) return [];
  const deepest = model.containerLevels.length + 1 + (kind === undefined || kind.attachedTo === null ? 0 : 1);
  if (path.length === 0) return [{ rule: "request-field-empty", pointer: "/path", name: "path" }];
  if (kind !== undefined && kind.enumeratedBy !== "key-browser" && path.length > deepest) {
    return [{ rule: "request-path-not-admitted", pointer: "/path" }];
  }
  return [];
}

/**
 * Every way `request`, an object edit request of any action, names what `model`, the object model of the session's
 * engine, does not state for an edit, in request order: its path as a source read's path (`checkSourceRequest`), then
 * a kind that is no stated kind's id, `request-kind-not-stated`, or a stated kind that does not accept source edits,
 * `request-edit-not-stated`. Only the address is read here; an apply's plan is what Studio sealed, and a plan's text is
 * the reader's. A refusal names a pointer into the request, never a value of it.
 */
export function checkEditRequest(model: ComposedObjectModel, request: EditRequest): readonly CallRefusal[] {
  const kind = model.objectKinds.find((objectKind) => objectKind.id === request.kind);
  const refusals = [...pathRefusals(model, kind, request.path)];
  if (kind === undefined) refusals.push({ rule: "request-kind-not-stated", pointer: "/kind" });
  else if (!kind.acceptsSourceEdits) refusals.push({ rule: "request-edit-not-stated", pointer: "/kind" });
  return refusals;
}

/**
 * Whether `request`'s own `level` asks for nothing, or asks for one level as the data value `true` of `shape`, which
 * states `levels`. An accessor is present and never called, so it is refused, as a reading that throws is: a level the
 * check could not read must not reach the provider, where reading it would call it.
 */
function levelAdmitted(shape: KeyScanShape, request: unknown): boolean {
  try {
    const level = readOwn(request, "level");
    return (
      level.kind === "absent" ||
      (level.kind === "data" &&
        level.value === true &&
        (shape.levels ?? absentReading("engines[].objects.keyScan.levels")) !== null)
    );
  } catch {
    return false;
  }
}

/**
 * The value of `request`'s own data property `key`, read by its descriptor, or `thrown` where reading it throws, as a
 * revoked Proxy's does; an accessor's getter is never called, and it reads as absent.
 */
function requestMember(request: unknown, key: string): { readonly value: unknown } | "thrown" {
  try {
    return { value: valueOf(readOwn(request, key)) };
  } catch {
    return "thrown";
  }
}

/**
 * Whether `request`'s own `database` names nothing, or names one numbered database as a data value that is a
 * non-negative safe integer, of `shape`, which states `database: "numbered"`. An own data property whose value is
 * `undefined` reads as absent, as the SDK's optional type admits it. An accessor is present and never called, so it is
 * refused, as a reading that throws is.
 */
function databaseAdmitted(shape: KeyScanShape, request: unknown): boolean {
  try {
    const database = readOwn(request, "database");
    if (database.kind === "absent" || (database.kind === "data" && database.value === undefined)) return true;
    return (
      database.kind === "data" &&
      shape.database === "numbered" &&
      typeof database.value === "number" &&
      Number.isSafeInteger(database.value) &&
      database.value >= 0
    );
  } catch {
    return false;
  }
}

/**
 * Every way `request` asks `shape`, the key scan shape of the session's engine's object model, for a page it does not
 * state, in request order: a cursor that is not text in the shape's spelling (`isKeyScanCursor`: digits under
 * `decimal`, a bounded run of a closed character set under `opaque`), refused
 * `request-cursor-unreadable` at `/cursor`; a pattern sent as anything but non-empty text, refused
 * `request-field-empty` at `/pattern`, named `pattern`, since it names no key (an absent pattern walks every key, and a
 * pattern is never trimmed); and a count that is not a whole number from 1 to the shape's `maxCount`, refused
 * `request-limit-out-of-range` at `/count`, named `count`; and a level that is present as anything but the data value
 * `true`, an accessor included, or sent to a shape that does not state `levels`, refused
 * `request-key-scan-level-not-stated` at `/level` (an absent level asks for the walk of keys, under either shape); and
 * a database that is present as anything but a non-negative safe integer data value, an accessor included, or sent to a
 * shape that does not state `database: "numbered"`, refused `request-key-scan-database-not-stated` at `/database` (an
 * absent database walks the one the session is in, under either shape). Each
 * member is read by its own descriptor, a getter never
 * called and a reading that throws refused at the member, so nothing throws. A refusal names a pointer into the
 * request, never a value of it.
 */
export function checkKeyScanRequest(shape: KeyScanShape, request: KeyScanRequest): readonly CallRefusal[] {
  const refusals: CallRefusal[] = [];
  const cursor = requestMember(request, "cursor");
  if (cursor === "thrown" || !isKeyScanCursor(shape, cursor.value)) {
    refusals.push({ rule: "request-cursor-unreadable", pointer: "/cursor" });
  }
  const pattern = requestMember(request, "pattern");
  if (
    pattern === "thrown" ||
    (pattern.value !== undefined && (typeof pattern.value !== "string" || pattern.value === ""))
  ) {
    refusals.push({ rule: "request-field-empty", pointer: "/pattern", name: "pattern" });
  }
  const count = requestMember(request, "count");
  if (
    count === "thrown" ||
    typeof count.value !== "number" ||
    !Number.isSafeInteger(count.value) ||
    count.value < 1 ||
    count.value > shape.maxCount
  ) {
    refusals.push({ rule: "request-limit-out-of-range", pointer: "/count", name: "count" });
  }
  if (!levelAdmitted(shape, request)) refusals.push({ rule: "request-key-scan-level-not-stated", pointer: "/level" });
  if (!databaseAdmitted(shape, request)) {
    refusals.push({ rule: "request-key-scan-database-not-stated", pointer: "/database" });
  }
  return refusals;
}

/**
 * The spec of `operation` in `maintenance`, or `undefined` with a `request-operation-not-offered` refusal when the
 * maintenance does not list the operation; `undefined` alone for a listed operation with no spec.
 */
function listedSpec(
  maintenance: EngineMaintenance,
  operation: MaintenanceOperation,
  refusals: CallRefusal[],
): { readonly listed: boolean; readonly spec?: ComposedMaintenanceSpec } {
  if (!(maintenance.maintenance as readonly unknown[]).includes(operation)) {
    refusals.push({ rule: "request-operation-not-offered", pointer: "/operation" });
    return { listed: false };
  }
  return { listed: true, spec: maintenance.maintenanceSpecs.find((spec) => spec.operation === operation) };
}

/**
 * Every way `request` asks `maintenance`, the session's maintenance, for a run it does not offer, in request order: an
 * operation it does not list; an empty `target`, which names nothing; a placement the operation's spec does not offer,
 * a target where it offers no row or no target where it offers no whole database; an empty `container`. An operation
 * its spec places nowhere, `kill`, takes its target from somewhere neither placement describes and passes, as does an
 * operation listed with no spec. A refusal names a pointer into the request, and the field for an empty one, never a
 * value of it.
 */
export function checkMaintenanceRunRequest(
  maintenance: EngineMaintenance,
  request: MaintenanceRunRequest,
): readonly CallRefusal[] {
  const refusals: CallRefusal[] = [];
  const { spec } = listedSpec(maintenance, request.operation, refusals);
  if (request.target === "") {
    refusals.push({ rule: "request-field-empty", pointer: "/target", name: "target" });
  } else if (spec !== undefined && (spec.perEntity || spec.global)) {
    const placed = request.target === undefined ? spec.global : spec.perEntity;
    if (!placed) refusals.push({ rule: "request-placement-not-offered", pointer: "/target" });
  }
  if (request.container === "") {
    refusals.push({ rule: "request-field-empty", pointer: "/container", name: "container" });
  }
  return refusals;
}

/**
 * Every way `request` asks `maintenance`, the session's maintenance, for a preview it does not offer, in request order:
 * an operation it does not list, or one whose spec does not declare a preview on a row, since a preview belongs to a
 * per-row control; an empty `path`, and each name in it that is empty text. A `path` that is not a list is not read
 * here: it is not a request of this shape, and reading the request's frame refuses it by name. A refusal names a
 * pointer into the request, and the field for an empty one, never a value of it.
 */
export function checkMaintenancePreviewRequest(
  maintenance: EngineMaintenance,
  request: MaintenancePreviewRequest,
): readonly CallRefusal[] {
  const refusals: CallRefusal[] = [];
  const { listed, spec } = listedSpec(maintenance, request.operation, refusals);
  if (listed && !(spec !== undefined && spec.perEntity && spec.preview)) {
    refusals.push({ rule: "request-preview-not-offered", pointer: "/operation" });
  }
  const path: unknown = request.path;
  if (!Array.isArray(path)) return refusals;
  if (path.length === 0) refusals.push({ rule: "request-field-empty", pointer: "/path", name: "path" });
  for (let index = 0; index < path.length; index += 1) {
    if (path[index] === "") {
      refusals.push({ rule: "request-field-empty", pointer: pointerTo("/path", index), name: "path" });
    }
  }
  return refusals;
}

const OFFERS: readonly unknown[] = Object.freeze(["offered", "not-offered"] satisfies FacetOffer[]);
const REQUEST_FIELDS: readonly unknown[] = EXECUTE_REQUEST_FIELDS;
/** The keys a refinement's `calls.console` may have: execute, then every console facet, in schema order. */
const CONSOLE_KEYS: readonly string[] = Object.freeze(["execute", ...CONSOLE_FACETS]);

/** Whether `key` names a console facet. */
function isConsoleFacet(key: string): key is ConsoleFacet {
  return (CONSOLE_FACETS as readonly string[]).includes(key);
}

/**
 * The own string keys of `value`, a plain record, enumerable or not, so the object is read as closed; `null` with a
 * `refinement-unreadable` refusal at `pointer` when `value` is no plain record.
 */
function closedRecord(value: unknown, pointer: string, refusals: CallRefusal[]): readonly string[] | null {
  if (isPlainRecord(value)) return Object.getOwnPropertyNames(value);
  refusals.push({ rule: "refinement-unreadable", pointer });
  return null;
}

/**
 * The value at `key` of `record`, or `undefined` with a `refinement-unreadable` refusal at `pointer` when it is an
 * accessor, whose getter is never called.
 */
function dataAt(
  record: unknown,
  key: string,
  pointer: string,
  refusals: CallRefusal[],
): { readonly value: unknown } | undefined {
  const read = readOwn(record, key);
  if (read.kind === "data") return { value: read.value };
  refusals.push({ rule: "refinement-unreadable", pointer });
  return undefined;
}

/**
 * The refusals of a refinement's facet offer against the declared one; a facet the manifest leaves out, which only one
 * the schema leaves optional can be, is declared not offered.
 */
function readOffer(value: unknown, declared: FacetOffer | undefined, pointer: string, refusals: CallRefusal[]): void {
  if (!OFFERS.includes(value)) refusals.push({ rule: "refinement-unreadable", pointer });
  else if (value === "offered" && declared !== "offered") refusals.push({ rule: "refinement-widens", pointer });
}

/**
 * The refusals of a refinement's `honours` list against the declared one. A list longer than the declared one cannot be
 * a subset of it, so it is refused as `refinement-widens` at the list, by its length, before any item is read: a sparse
 * array's length bounds no loop over it.
 */
function readHonours(
  value: unknown,
  declared: readonly ExecuteRequestField[],
  pointer: string,
  refusals: CallRefusal[],
): void {
  if (!Array.isArray(value)) {
    refusals.push({ rule: "refinement-unreadable", pointer });
    return;
  }
  if (value.length > declared.length) {
    refusals.push({ rule: "refinement-widens", pointer });
    return;
  }
  const seen: unknown[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const at = pointerTo(pointer, index);
    const item = dataAt(value, String(index), at, refusals);
    if (item === undefined) continue;
    if (!REQUEST_FIELDS.includes(item.value) || seen.includes(item.value)) {
      refusals.push({ rule: "refinement-unreadable", pointer: at });
    } else if (!(declared as readonly unknown[]).includes(item.value)) {
      refusals.push({ rule: "refinement-widens", pointer: at });
    }
    seen.push(item.value);
  }
}

/** The refusals of a refinement's `calls.console.execute`. */
function readExecute(value: unknown, declared: ComposedCalls, pointer: string, refusals: CallRefusal[]): void {
  const keys = closedRecord(value, pointer, refusals);
  if (keys === null) return;
  if (!keys.includes("honours"))
    refusals.push({ rule: "refinement-unreadable", pointer: pointerTo(pointer, "honours") });
  for (const key of keys) {
    const at = pointerTo(pointer, key);
    if (key !== "honours") {
      refusals.push({ rule: "refinement-key-unknown", pointer: at, name: key });
      continue;
    }
    const honours = dataAt(value, key, at, refusals);
    if (honours !== undefined) readHonours(honours.value, declared.console.execute.honours, at, refusals);
  }
}

/** The refusals of a refinement's `calls.console`. */
function readConsole(value: unknown, declared: ComposedCalls, pointer: string, refusals: CallRefusal[]): void {
  const keys = closedRecord(value, pointer, refusals);
  if (keys === null) return;
  for (const key of keys) {
    const at = pointerTo(pointer, key);
    if (!CONSOLE_KEYS.includes(key)) {
      refusals.push({ rule: "refinement-key-unknown", pointer: at, name: key });
      continue;
    }
    const read = dataAt(value, key, at, refusals);
    if (read === undefined) continue;
    if (isConsoleFacet(key)) readOffer(read.value, declared.console[key], at, refusals);
    else readExecute(read.value, declared, at, refusals);
  }
}

/** The refusals of a refinement's `calls.objects`. */
function readObjects(value: unknown, declared: Calls, pointer: string, refusals: CallRefusal[]): void {
  readClosed(value, OBJECTS_FACETS, pointer, refusals, (facet, offer, at) =>
    readOffer(offer, declared.objects[facet], at, refusals),
  );
}

/** The refusals of a refinement's `calls.maintenance`. */
function readMaintenance(value: unknown, declared: Calls, pointer: string, refusals: CallRefusal[]): void {
  readClosed(value, MAINTENANCE_FACETS, pointer, refusals, (facet, offer, at) =>
    readOffer(offer, declared.maintenance[facet], at, refusals),
  );
}

/** The refusals of a refinement's `calls.monitoring`. */
function readMonitoring(value: unknown, declared: Calls, pointer: string, refusals: CallRefusal[]): void {
  readClosed(value, MONITORING_FACETS, pointer, refusals, (facet, offer, at) =>
    readOffer(offer, declared.monitoring[facet], at, refusals),
  );
}

/**
 * The segments of the manifest's calls no refinement names: the Test Connection check and the agent facets, which a
 * session cannot withdraw.
 */
type UnrefinedSegment = "testConnection" | "agent";

/**
 * The reader of each segment a refinement's `calls` may have, one per segment of the manifest's calls other than the
 * ones no refinement names (`UnrefinedSegment`), in schema order. It satisfies a type over those segments, so a segment
 * the calls gain fails typecheck here until it has a reader of its own or is named unrefined, and is never read by
 * another segment's, and a reader for a segment the calls do not have fails it too.
 */
const SEGMENT_READERS = Object.freeze({
  console: readConsole,
  objects: readObjects,
  maintenance: readMaintenance,
  monitoring: readMonitoring,
} satisfies {
  readonly [S in Exclude<keyof Calls, UnrefinedSegment>]: (
    value: unknown,
    declared: ComposedCalls,
    pointer: string,
    refusals: CallRefusal[],
  ) => void;
});

/**
 * The keys a refinement's `calls` may have: the segments `SEGMENT_READERS` reads. Any other key is refused by name as
 * `refinement-key-unknown` before any reader runs.
 */
const CALLS_KEYS = Object.freeze(Object.keys(SEGMENT_READERS) as Exclude<keyof Calls, UnrefinedSegment>[]);

/** Whether `key` is one of `keys`. */
function isOneOf<Key extends string>(keys: readonly Key[], key: string): key is Key {
  return (keys as readonly string[]).includes(key);
}

/**
 * The refusals of a closed record whose keys may be only `keys`, each optional, in the record's own key order, each
 * value read by `read` with its key; a key not in `keys` is refused by name as `refinement-key-unknown` and not read.
 */
function readClosed<Key extends string>(
  value: unknown,
  keys: readonly Key[],
  pointer: string,
  refusals: CallRefusal[],
  read: (key: Key, value: unknown, at: string) => void,
): void {
  const own = closedRecord(value, pointer, refusals);
  if (own === null) return;
  for (const key of own) {
    const at = pointerTo(pointer, key);
    if (!isOneOf(keys, key)) {
      refusals.push({ rule: "refinement-key-unknown", pointer: at, name: key });
      continue;
    }
    const data = dataAt(value, key, at, refusals);
    if (data !== undefined) read(key, data.value, at);
  }
}

/** The members of a maintenance narrowing's item, each required. */
const ACCEPTED_KEYS = Object.freeze([
  "operation",
  "perEntity",
  "global",
] as const) satisfies readonly (keyof MaintenanceAccepted)[];
const OPERATIONS: readonly unknown[] = MAINTENANCE_OPERATIONS;

/**
 * The refusals of one item of a maintenance narrowing at `pointer`: a closed record of exactly its operation, one of
 * the vocabulary and none an earlier item named, which `seen` holds, and its two placements, each a boolean. A member
 * it lacks is refused as `refinement-unreadable` at the member's pointer.
 */
function readAccepted(item: unknown, pointer: string, seen: unknown[], refusals: CallRefusal[]): void {
  readClosed(item, ACCEPTED_KEYS, pointer, refusals, (key, value, at) => {
    if (key !== "operation") {
      if (typeof value !== "boolean") refusals.push({ rule: "refinement-unreadable", pointer: at });
      return;
    }
    if (!OPERATIONS.includes(value) || seen.includes(value))
      refusals.push({ rule: "refinement-unreadable", pointer: at });
    seen.push(value);
  });
  if (!isPlainRecord(item)) return;
  for (const key of ACCEPTED_KEYS) {
    if (!Object.hasOwn(item, key)) refusals.push({ rule: "refinement-unreadable", pointer: pointerTo(pointer, key) });
  }
}

/**
 * The refusals of a refinement's `maintenance`, at `pointer`: a list of the placements the session's server accepts,
 * each item read by `readAccepted`. A list longer than the operation vocabulary cannot name each operation once, so it
 * is refused as `refinement-unreadable` at the list, by its length, before any item is read: a sparse array's length
 * bounds no loop over it.
 */
function readNarrowing(value: unknown, pointer: string, refusals: CallRefusal[]): void {
  if (!Array.isArray(value) || value.length > OPERATIONS.length) {
    refusals.push({ rule: "refinement-unreadable", pointer });
    return;
  }
  const seen: unknown[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const at = pointerTo(pointer, index);
    const item = dataAt(value, String(index), at, refusals);
    if (item !== undefined) readAccepted(item.value, at, seen, refusals);
  }
}

/**
 * The keys a refinement may have: the narrowing of its calls, the narrowing of its maintenance, the claim of where
 * its statements run, the explain format it states and the open-named object kinds it serves.
 */
const REFINEMENT_KEYS = Object.freeze([
  "calls",
  "maintenance",
  "runsStatements",
  "explain",
  "objectKinds",
] as const) satisfies readonly (keyof Refinement)[];

/** The form of an object kind's id, as the manifest's schema writes one (`$defs/objectKindId`). */
const OBJECT_KIND_ID_PATTERN = /^[a-z][a-z0-9_-]{0,63}$/;
/** The most kinds a refinement's `objectKinds` may name, as the manifest bounds a list of kinds. */
const OBJECT_KINDS_MAX = 64;

/**
 * The refusals of a refinement's `objectKinds`, at `pointer`: a list of distinct kind ids, each in the manifest's form.
 * A list longer than the bound is refused as `refinement-unreadable` at the list, by its length, before any item is
 * read, and an item that is no kind id, or repeats one before it, at the item. Whether each kind is one the model
 * states as open-named is `sessionObjectModel`'s to read.
 */
function readObjectKinds(value: unknown, pointer: string, refusals: CallRefusal[]): void {
  if (!Array.isArray(value) || value.length > OBJECT_KINDS_MAX) {
    refusals.push({ rule: "refinement-unreadable", pointer });
    return;
  }
  const seen: string[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const at = pointerTo(pointer, index);
    const item = dataAt(value, String(index), at, refusals);
    if (item === undefined) continue;
    const id = item.value;
    if (typeof id !== "string" || !OBJECT_KIND_ID_PATTERN.test(id) || seen.includes(id)) {
      refusals.push({ rule: "refinement-unreadable", pointer: at });
    } else {
      seen.push(id);
    }
  }
}

/**
 * The form of an explain format, as the manifest's schema writes one (`$defs/explainFormat`): a lower-case letter, then
 * lower-case letters, digits and single hyphens, at most 32 characters.
 */
const EXPLAIN_FORMAT_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const EXPLAIN_FORMAT_MAX_LENGTH = 32;

/** Whether `value` is a refinement's `explain`: an explain format's text, or null. */
function isExplainMember(value: unknown): value is string | null {
  if (value === null) return true;
  return typeof value === "string" && value.length <= EXPLAIN_FORMAT_MAX_LENGTH && EXPLAIN_FORMAT_PATTERN.test(value);
}

/** The one value of a refinement's `runsStatements`. */
const HOST_THREAD = "on-host-thread" satisfies Refinement["runsStatements"];

/**
 * Every way `refine`, what `open` answered beside its handle, is not a refinement of `declared`, the manifest's calls
 * composed (`composeCalls`), in the refinement's own key order: a key a refinement cannot have
 * (`refinement-key-unknown`), a value of the wrong type, an accessor or a repeated field (`refinement-unreadable`), and
 * a value that offers or honours more than `declared` (`refinement-widens`). Its `maintenance` is read for its shape
 * alone, since whether each operation is the engine's is `sessionMaintenance`'s to read, and its `runsStatements` is
 * admitted only as its one value, any other value refused as `refinement-unreadable` at the member. Its `explain` is
 * read for its form alone, an explain format's text or null, since whether the format is one the engine declares is
 * `sessionExplainFormat`'s to read; any other value is refused as `refinement-unreadable` at the member. Its
 * `objectKinds` is read for its form alone, a list of distinct kind ids (`readObjectKinds`), since whether each is one
 * the engine's model states as open-named is `sessionObjectModel`'s to read. `undefined` is
 * no refinement. Every pointer is rooted at the refinement, and no refusal carries a value of it; a getter is never
 * called.
 */
export function checkRefinement(declared: ComposedCalls, refine: unknown): readonly CallRefusal[] {
  if (refine === undefined) return [];
  const refusals: CallRefusal[] = [];
  readClosed(refine, REFINEMENT_KEYS, "", refusals, (key, value, at) => {
    if (key === "maintenance") {
      readNarrowing(value, at, refusals);
      return;
    }
    if (key === "runsStatements") {
      if (value !== HOST_THREAD) refusals.push({ rule: "refinement-unreadable", pointer: at });
      return;
    }
    if (key === "explain") {
      if (!isExplainMember(value)) refusals.push({ rule: "refinement-unreadable", pointer: at });
      return;
    }
    if (key === "objectKinds") {
      readObjectKinds(value, at, refusals);
      return;
    }
    readClosed(value, CALLS_KEYS, at, refusals, (segment, segmentValue, segmentAt) =>
      SEGMENT_READERS[segment](segmentValue, declared, segmentAt, refusals),
    );
  });
  return refusals;
}

/**
 * Whether `refine`, a refinement `checkRefinement` admitted, states that its session's statements run on the host's own
 * thread: true exactly where it holds `runsStatements` as an own data property of its one value, read by descriptor as
 * the check read it, so a getter is never called. No refinement states nothing.
 */
export function runsStatementsOnHostThread(refine: Refinement | undefined): boolean {
  return valueOf(readOwn(refine, "runsStatements")) === HOST_THREAD;
}

/**
 * The explain format `refine`'s session states, against `declared`, the explain formats the session's engine declares
 * (its `editor.explainFormat` and then its `editor.explainFormatAlternatives`, an empty list where it declares none):
 * the format, where it is one of them; null, where the session withdraws Explain; and undefined, where `refine` states
 * none or is no refinement, so the declared format stands. It is read by own descriptor, as `checkRefinement` reads it,
 * so a getter is never called.
 *
 * @throws {CallRefusalError} With `refinement-unreadable` at `/explain` for an accessor or a value that is no format
 * text or null, as `checkRefinement` reads it, and `refinement-widens` at `/explain` for a format `declared` does not
 * list; neither names the value.
 */
/**
 * The explain formats `editor`, an engine declaration's editor facts, declares, in the order a session's refinement is
 * read against them (`sessionExplainFormat`): its `explainFormat`, then each of its `explainFormatAlternatives`; an
 * empty list where it leaves its explain format out. Each member it leaves out is read at its absent reading
 * (`absentReading`). Frozen.
 */
export function declaredExplainFormats(
  editor: Pick<EngineDeclaration["editor"], "explainFormat" | "explainFormatAlternatives">,
): readonly string[] {
  const explainFormat = editor.explainFormat ?? absentReading("engines[].editor.explainFormat");
  if (explainFormat === null) return Object.freeze([]);
  const alternatives = editor.explainFormatAlternatives ?? absentReading("engines[].editor.explainFormatAlternatives");
  return Object.freeze([explainFormat, ...alternatives]);
}

export function sessionExplainFormat(
  declared: readonly string[],
  refine: Refinement | undefined,
): string | null | undefined {
  if (refine === undefined) return undefined;
  const read = readOwn(refine, "explain");
  if (read.kind === "absent") return undefined;
  if (read.kind === "accessor" || !isExplainMember(read.value)) {
    throw new CallRefusalError([{ rule: "refinement-unreadable", pointer: "/explain" }]);
  }
  if (read.value === null || declared.includes(read.value)) return read.value;
  throw new CallRefusalError([{ rule: "refinement-widens", pointer: "/explain" }]);
}

/**
 * The object model of `refine`'s session: `declared`, the model its engine states, composed (`composeObjectModel`),
 * with each kind its open names (`objectKinds`) moved from the kinds served only where an open names them
 * (`openNamedKinds`) to the end of the kinds it serves (`objectKinds`), in declaration order, frozen. A refinement that
 * names no kind, or no refinement, answers `declared` itself, so a session of an engine whose servers all have the same
 * kinds holds the engine's model. It is read by own descriptor, as `checkRefinement` reads it, so a getter is never
 * called.
 *
 * @throws {CallRefusalError} With `refinement-unreadable` at `/objectKinds` for an accessor or a value that is no list
 * of distinct kind ids, or at an item that is no kind id, as `checkRefinement` reads it, and `refinement-widens` at each
 * item naming a kind `declared` does not state as open-named, or at every item where the engine states no model;
 * neither names the value.
 */
export function sessionObjectModel(
  declared: ComposedObjectModel | undefined,
  refine: Refinement | undefined,
): ComposedObjectModel | undefined {
  if (refine === undefined) return declared;
  const read = readOwn(refine, "objectKinds");
  if (read.kind === "absent") return declared;
  const refusals: CallRefusal[] = [];
  if (read.kind === "accessor") refusals.push({ rule: "refinement-unreadable", pointer: "/objectKinds" });
  else readObjectKinds(read.value, "/objectKinds", refusals);
  if (refusals.length > 0) throw new CallRefusalError(refusals);
  const named = read.kind === "data" ? (read.value as readonly string[]) : [];
  const openNamed = declared?.openNamedKinds ?? [];
  for (let index = 0; index < named.length; index += 1) {
    if (!openNamed.some((kind) => kind.id === named[index])) {
      refusals.push({ rule: "refinement-widens", pointer: `/objectKinds/${index}` });
    }
  }
  if (refusals.length > 0) throw new CallRefusalError(refusals);
  if (declared === undefined || named.length === 0) return declared;
  return Object.freeze({
    ...declared,
    objectKinds: Object.freeze([...declared.objectKinds, ...openNamed.filter((kind) => named.includes(kind.id))]),
    openNamedKinds: Object.freeze(openNamed.filter((kind) => !named.includes(kind.id))),
  });
}

/**
 * The refusals of the maintenance narrowing in `refine`, against `declared`, the session's engine's maintenance: the
 * shape `checkRefinement` reads, a refinement that is no plain record refused at its top level, and then each item
 * naming an operation `declared` does not list, refused as `refinement-widens` at its operation.
 */
function narrowingRefusals(declared: EngineMaintenance, refine: unknown): readonly CallRefusal[] {
  if (!isPlainRecord(refine)) return [{ rule: "refinement-unreadable", pointer: "" }];
  const read = readOwn(refine, "maintenance");
  if (read.kind === "absent") return [];
  if (read.kind === "accessor") return [{ rule: "refinement-unreadable", pointer: "/maintenance" }];
  const refusals: CallRefusal[] = [];
  readNarrowing(read.value, "/maintenance", refusals);
  if (refusals.length > 0) return refusals;
  const items = read.value as readonly MaintenanceAccepted[];
  const listed: readonly unknown[] = declared.maintenance;
  for (let index = 0; index < items.length; index += 1) {
    if (!listed.includes(items[index]?.operation)) {
      refusals.push({ rule: "refinement-widens", pointer: `/maintenance/${index}/operation` });
    }
  }
  return refusals;
}

/** `spec` copied with every list it holds, frozen. */
function frozenSpec(spec: ComposedMaintenanceSpec, perEntity: boolean, global: boolean): ComposedMaintenanceSpec {
  const kinds = spec.kinds === null ? null : Object.freeze([...spec.kinds]);
  return Object.freeze({ ...spec, perEntity, global, kinds });
}

/**
 * The session's maintenance: `declared`, the maintenance of the engine the session was opened as, narrowed by the
 * placements `refine` says its server accepts, frozen at every depth; `declared` is left as it is.
 *
 * An operation the narrowing names keeps a placement only where both its spec and the narrowing say true, and one left
 * with none leaves both lists, `kill` among them; every other member of a spec, and every operation the narrowing does
 * not name, stays as declared. So the narrowing only withdraws, as Studio's `narrowMaintenance` reads a connected
 * provider's measurement. A refinement without `maintenance`, or no refinement, answers the declaration.
 *
 * @throws {CallRefusalError} With every refusal of the narrowing: its shape, as `checkRefinement` reads it, and each
 * operation the engine does not list, as `refinement-widens`.
 */
export function sessionMaintenance(declared: EngineMaintenance, refine: Refinement | undefined): EngineMaintenance {
  const refusals = refine === undefined ? [] : narrowingRefusals(declared, refine);
  if (refusals.length > 0) throw new CallRefusalError(refusals);
  const accepted = new Map<unknown, MaintenanceAccepted>();
  const items = refine?.maintenance ?? [];
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index] as MaintenanceAccepted;
    accepted.set(item.operation, item);
  }
  const withdrawn = new Set<unknown>();
  const specs: ComposedMaintenanceSpec[] = [];
  for (const spec of declared.maintenanceSpecs) {
    const placements = accepted.get(spec.operation);
    const perEntity = spec.perEntity && (placements?.perEntity ?? true);
    const global = spec.global && (placements?.global ?? true);
    if (placements !== undefined && !perEntity && !global) withdrawn.add(spec.operation);
    else specs.push(frozenSpec(spec, perEntity, global));
  }
  return Object.freeze({
    maintenance: Object.freeze(declared.maintenance.filter((operation) => !withdrawn.has(operation))),
    maintenanceSpecs: Object.freeze(specs),
  });
}

/**
 * The items of `honours` read by index, `0` to `length - 1`, into a new frozen array, the way `checkRefinement` read
 * them: the list is never spread or iterated, so an iterator a package planted on it, or on its prototype, is never
 * called and cannot change which fields the session honours.
 */
function indexedHonours(honours: readonly ExecuteRequestField[]): readonly ExecuteRequestField[] {
  const items: ExecuteRequestField[] = [];
  for (let index = 0; index < honours.length; index += 1) items.push(honours[index]);
  return Object.freeze(items);
}

/**
 * The session's `objects.keyScan` member: the offer where the manifest or the refinement states one, and no member
 * where neither does, which reads as not offered, so a manifest that leaves the facet out answers calls of the same
 * keys it declared.
 */
function keyScanOffer(offer: FacetOffer | undefined): { readonly keyScan?: FacetOffer } {
  return offer === undefined ? {} : { keyScan: offer };
}

/** The session's `objects.edit` member, read as `keyScanOffer` reads the key scan's. */
function editOffer(offer: FacetOffer | undefined): { readonly edit?: FacetOffer } {
  return offer === undefined ? {} : { edit: offer };
}

/**
 * The session's `console.execute.sessions` member: a frozen copy of the statement sessions the manifest states, and no
 * member where it states none, which reads as the editor's session and, where execute honours readOnly, the read-only
 * statement session. No refinement names it, so a session's calls never read as serving a session the manifest left
 * out.
 */
function executeSessions(sessions: readonly ExecuteSession[] | undefined): {
  readonly sessions?: readonly ExecuteSession[];
} {
  return sessions === undefined ? {} : { sessions: Object.freeze([...sessions]) };
}

/**
 * The session's `testConnection` segment: a frozen copy of the one the manifest states, and no member where it states
 * none, which reads as no check offered, so a manifest that leaves the segment out answers calls of the same keys it
 * declared. No refinement names it.
 */
function testConnectionSegment(declared: TestConnectionCalls | undefined): {
  readonly testConnection?: TestConnectionCalls;
} {
  return declared === undefined ? {} : { testConnection: Object.freeze({ check: declared.check }) };
}

/**
 * The session's `agent` segment: a frozen copy of the one the manifest states, and no member where it states none,
 * which reads as no agent facet offered. No refinement names it.
 */
function agentSegment(declared: AgentCalls | undefined): { readonly agent?: AgentCalls } {
  return declared === undefined ? {} : { agent: Object.freeze({ reading: declared.reading }) };
}

/**
 * The session's calls: `declared`, the manifest's calls composed (`composeCalls` in ../manifest/compose.ts), narrowed
 * by `refine`, frozen at every depth. `declared` is left as it is. A key the refinement leaves out keeps the declared
 * value, and the statement sessions execute serves are the declared ones (`executeSessions`), and so are the Test
 * Connection segment (`testConnectionSegment`) and the agent segment (`agentSegment`).
 *
 * @throws {CallRefusalError} With every refusal `checkRefinement` answers, for a refinement it does not admit.
 */
export function sessionCalls(declared: ComposedCalls, refine: Refinement | undefined): ComposedCalls {
  const refusals = checkRefinement(declared, refine);
  if (refusals.length > 0) throw new CallRefusalError(refusals);
  const narrowed = refine?.calls?.console;
  const narrowedObjects = refine?.calls?.objects;
  const narrowedMaintenance = refine?.calls?.maintenance;
  const narrowedMonitoring = refine?.calls?.monitoring;
  const honours = narrowed?.execute?.honours ?? declared.console.execute.honours;
  return Object.freeze({
    console: Object.freeze({
      execute: Object.freeze({
        honours: indexedHonours(honours),
        ...executeSessions(declared.console.execute.sessions),
      }),
      cancel: narrowed?.cancel ?? declared.console.cancel,
      endScope: narrowed?.endScope ?? declared.console.endScope,
      transaction: narrowed?.transaction ?? declared.console.transaction,
    }),
    objects: Object.freeze({
      tree: narrowedObjects?.tree ?? declared.objects.tree,
      source: narrowedObjects?.source ?? declared.objects.source,
      ...keyScanOffer(narrowedObjects?.keyScan ?? declared.objects.keyScan),
      ...editOffer(narrowedObjects?.edit ?? declared.objects.edit),
    }),
    maintenance: Object.freeze({
      run: narrowedMaintenance?.run ?? declared.maintenance.run,
      preview: narrowedMaintenance?.preview ?? declared.maintenance.preview,
    }),
    monitoring: Object.freeze({
      panel: narrowedMonitoring?.panel ?? declared.monitoring.panel,
      poolStats: narrowedMonitoring?.poolStats ?? declared.monitoring.poolStats,
    }),
    ...testConnectionSegment(declared.testConnection),
    ...agentSegment(declared.agent),
  });
}
