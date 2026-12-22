// src/workspace/types.ts
import type { Ref } from "react";

import type { SavedQuery, QueryWarning } from "@/lib/types";
import type { DetailedObject } from "@/lib/db/detailed-object";
import type { VectorColumn } from "@/lib/db/vector/types";
import type {
  Container,
  DatabaseObject,
  KindCount,
  ObjectDetail,
  ObjectEditBuild,
  ObjectEditConsequenceClass,
  ObjectEditOutcome,
  ObjectEditPlan,
  ObjectEditRequest,
  ObjectProfileInput,
  ObjectRequestInput,
  ObjectSourceDocument,
  ProviderCapabilities,
  ProviderLabels,
  SqlWritingAnswer,
  SqlWritingInput,
} from "@/lib/db/types";
import type { StatementVerdict } from "@/lib/editor/statement-analysis";
import type { ProfileData } from "@/lib/export/data-profile";

// === Connection (platform → studio) ===

export interface WorkspaceConnection {
  id: string;
  name: string;
  /**
   * The connection's type id. A host may pass a connection whose type names no provider in this version of the
   * package, such as one its own backend has a provider for, or one with no type. The workspace lists such a
   * connection as unavailable with the reason, never opens it, and refuses a pick of it on a line of its own. A host
   * list that gives the open connection such a type closes it without opening another, and the same line says why,
   * also below the mobile breakpoint, where no sidebar is drawn. Below that breakpoint the workspace draws no connection
   * picker either, so a host that wants the workspace to move on from such a connection drops it from its list; the
   * workspace then opens the first listed connection a provider can open.
   */
  type: string;
  /**
   * What this connection's provider can do, as `getCapabilities()` reports it.
   *
   * The standalone shell reads the same object from `POST /api/db/provider-meta`;
   * the embedded shell cannot — it has no route of its own, and the connection it
   * is handed carries no credentials to describe, so the host is the only party
   * that can answer. Both fields are therefore supplied per connection here.
   *
   * Everything capability-driven is off until they are: the tab's query dialect,
   * so a key-value connection gets its own commands instead of `SELECT * FROM user:*`
   * (#427); the schema explorer's per-row actions; the provider's own wording.
   *
   * Additive and optional, like every field on this published interface. Absent
   * reads exactly as it did before the field existed — studio treats the provider
   * as unknown and falls back to SQL and to the base labels.
   *
   * `supportsResultPagination` is read from here (#816). It is gated on `=== true`, so a
   * host that declares no capabilities, or declares them without that field, gets no Load
   * More control. That is deliberate rather than an omission: only the host knows whether
   * its `onQueryExecute` really applies a positive `offset`, and a control that re-fetches
   * page one is worse than none. Declare it `true` once your implementation pages, and
   * report `pagination.hasMore` honestly: the control also requires `hasMore: true`.
   *
   * The SQL forms a tree click and Generate Query write follow `type`; the `defaultPort` declared here does not choose them.
   */
  capabilities?: ProviderCapabilities;
  /** This provider's UI wording, as `getLabels()` reports it. See `capabilities`. */
  labels?: ProviderLabels;
  /**
   * Read no catalog when this connection opens (#765).
   *
   * The host is the only party that can declare it, for the same reason it declares
   * `capabilities`: it owns the connection and knows which of its tenants' databases holds
   * tens of thousands of objects. The workspace then shows a load action in place of the
   * object tree and reads nothing until the user presses it; the editor and query
   * execution are unaffected.
   *
   * Schema Diff reads the connection through `onSchemaFetch` while the Diff tab is open on it (opening the tab, or
   * selecting the connection with the tab open) or when the user picks it as the target, as standalone Studio's diff
   * does: each is the user's own request for its objects.
   *
   * Additive and optional, like every field on this published interface. Absent reads
   * exactly as it did before the field existed.
   */
  skipObjectScan?: boolean;
}

// === Object reading (studio → platform) ===

/**
 * The host's reading of one connection's OBJECT MODEL, one lazy read at a time (#789, B76).
 *
 * The three methods are `DatabaseProvider`'s own container-scoped surface with a connection id in
 * front, so a host holding a provider (`@libredb/studio/providers` builds one) implements each in
 * a line. They are what the object tree asks for, and nothing more: containers under a parent, the
 * per-kind counts of one container, and the objects of one container-and-kind pair.
 *
 * Required, and this is the major that may add it. The embedded shell mounts the same tree as the
 * standalone one, and that tree used to post to `/api/db/objects/*` - which cannot work here for
 * two independent reasons. The package ships no API routes at all (`package.json`'s `exports` map
 * carries components and types), so those paths belong to whatever server the host mounted the
 * workspace in; and the connection this shell builds from `WorkspaceConnection` carries no host,
 * port, user or file path, because the published interface has no field for one and a host would
 * not want to hand credentials to a browser to post back. Measured before this prop existed, on
 * every connection an adopter could declare: the tree showed "The object list could not be read"
 * over the engine's own refusal (that it requires a host or a connection string).
 *
 * A flat catalog handed over in one call would have closed it too, and is what `onSchemaFetch`
 * already does. It is not what this is: the tree exists to open a 43,512-object schema without
 * reading it, so the seam is per read and stays lazy.
 */
export interface WorkspaceObjectReader {
  /**
   * The containers under `parent`, or the top level when it is absent.
   *
   * A container level is a schema, a database, a keyspace: whatever the engine's own
   * `ProviderCapabilities.containerLevels` declared for this connection. Mark the one the session
   * is already in with `isSessionDefault`, and the workspace opens it on first paint.
   */
  listContainers(connectionId: string, parent?: readonly string[]): Promise<readonly Container[]>;
  /**
   * How many objects of each kind the object surface enumerates (`enumerableKinds()` in
   * `src/lib/db/object-kinds.ts`) this container holds; a kind only the Keys panel enumerates
   * (`ObjectKindSpec.enumeratedBy`) is left out, as the provider leaves it out of `countObjects`
   * (#1089 3.4).
   *
   * The key is the kind id from the connection's declaration. A kind the engine refused to count
   * answers `{ unavailable: <the engine's own sentence> }` rather than a zero, and a real number
   * that stopped at a bound carries `sampledFrom`.
   */
  countObjects(connectionId: string, container: readonly string[]): Promise<Record<string, KindCount>>;
  /** The objects of one container and one kind, which is one opened folder. */
  listObjects(connectionId: string, container: readonly string[], kind: string): Promise<readonly DatabaseObject[]>;
  /**
   * One object's COLUMNS, if this host can read them (#789, columns under an object row).
   *
   * OPTIONAL, and the absence is the documented shape of a thing a shell cannot do rather than an
   * error: when it is missing the workspace declares `readsColumns` false, so the tree gives an
   * object row no twisty and no `aria-expanded`, derives no read, and nothing can fail. An adopter
   * who does nothing sees the tree exactly as it is today; an adopter who implements one method
   * gets the columns. That is B76's rule applied literally, and the failure it rules out is
   * concrete: making every object row expandable unconditionally would send every table in the
   * tree to a host method that is not there, and each one would draw the failure panel.
   *
   * The argument list is `DatabaseProvider.describeObject(path, kind)` with a connection id in
   * front, exactly as the three required methods are their provider originals with one in front,
   * so a host holding a provider implements it in a line. `kind` is required and is not inferred,
   * for the reason the route records: without it a provider has to guess what it is holding from
   * whatever the path's last segment matches in a catalog.
   *
   * THE ADAPTER CALLS IT BOUND, for the reason `objectEditor` states two fields down: a method
   * read off an object as a value and called with no receiver loses whatever it reaches through
   * `this`, so a host implementing this interface as a class instance whose `describeObject`
   * reaches `this.clients[id]` would list fine and fail to expand.
   *
   * `ObjectDetail` is already published through `src/exports/types.ts`, so a host can name the
   * return type today. The declared type is not a runtime guarantee and the seam does not assume
   * it is: `columns` must be an array of records carrying a string `name` and a string `type`,
   * checked at the seam before anything is drawn, and a body failing that check is reported as a
   * failed read with the tree's own sentence rather than thrown into the render. A method that
   * THROWS before returning, or that returns a non-thenable, is turned into a failed read too,
   * because the tree awaits this call inside its loader's try (`readThrough` is `async` and `run`
   * catches, both in `src/components/object-tree/use-tree-nodes.ts`).
   */
  describeObject?(connectionId: string, path: readonly string[], kind: string): Promise<ObjectDetail>;
  /**
   * One object's definition text, if this host can read one (#789 Phase 2).
   *
   * OPTIONAL, and the absence is the documented shape of a thing a shell cannot do rather than
   * an error: when it is missing the workspace passes no `onViewSource`, so the tree offers no
   * action, activation opens no tab, and nothing can fail. An adopter who does nothing sees the
   * tree exactly as it is today; an adopter who implements one method gets the feature.
   *
   * That distinction is what keeps this from repeating B76, whose regression was a surface that
   * ERRORED on every connection: the tree self-fetched `/api/db/objects/*` through a payload
   * this shell cannot fill, and every engine refused it by name. An absent affordance is not a
   * regression; a read that cannot succeed is.
   *
   * A host implementing this owes the same guarantees a provider does, because nothing
   * type-checks a host and the provider conformance helper never runs against one: at least one
   * part, never a part carrying both a text and a refusal, never an empty text, never an empty
   * refusal sentence, unique part ids, a Monaco language id the editor registers, and a RAISE
   * rather than a document for an object it cannot find. What the workspace does NOT trust is
   * checked at the seam: a document failing that check is reported as a failed read, with the
   * viewer's own sentence, and never rendered.
   *
   * The declared return type is not a runtime guarantee either, and the seam does not assume it
   * is. A method that THROWS before returning, or that returns anything which is not a thenable,
   * is turned into a failed read by the adapter rather than into a render-phase throw: measured
   * on the first form of this seam, both took the whole embedded workspace down instead of one
   * tab. See `sourceReader` in `src/workspace/hooks/use-connection-adapter.ts`.
   */
  readObjectSource?(connectionId: string, path: readonly string[], kind: string): Promise<ObjectSourceDocument>;
  /**
   * The request a provider package engine's own function writes for an object, or for a row action, if this host can
   * ask its server for one.
   *
   * Asked only for an engine whose catalog entry's query dialect names request functions (`requestWrittenOnServer`),
   * never for another: the workspace writes every other engine's tree click and Generate Query text in the browser, and
   * no other engine has a row action, which admission holds. A package's code never runs in the browser, so the
   * workspace asks its host, and the host's server answers with `writeObjectRequest` of `@libredb/studio/providers`,
   * which calls the package's function as Studio's own server does. `input` is the request's form, the object's path
   * and its columns as the workspace's tree holds them, each column's name and type alone, `namesKey: true` where the
   * path names one key rather than the object the tree drew, and `readRanges`, the object's readable pieces where the
   * tree listed some; or, for a row action, the `rowAction` form, the object's path, the action's id and the object's
   * kind, which the server export checks against the engine's object model before the package is called
   * (`ObjectRequestInput`). It states no read-only mode, which the server export reads from the connection the host
   * passes it. What this answers is that text, unchanged. Two lines are the whole of a host's part: in the browser,
   * forward `connectionId` and `input` whole to the host's server; on the server,
   * `writeObjectRequest(connectionOf(connectionId), input)`. Forwarding `input` whole is what lets a later input a
   * dialect needs reach the server with no change to the host.
   *
   * OPTIONAL, by B76's rule, which `readObjectSource` above states: where it is missing, Generate Query on such an
   * engine is drawn disabled with the reason, and a tree click or a row action on one of its objects opens nothing and
   * draws the same reason in the workspace's own line, so a host that declares nothing is offered nothing that cannot
   * work.
   *
   * THE ADAPTER CALLS IT BOUND, for the reason `describeObject` above states. The declared type is not a runtime
   * guarantee and the seam does not assume it is: a method that throws before returning, or returns anything but a
   * promise, is turned into a refusal; and the answer is held to the request form, the form the server holds a
   * package's answer to (a text of 1 to 2,097,152 UTF-8 bytes holding no control character but a line feed, no format
   * character and no line or paragraph separator), and refused otherwise. A rejection's `Error` message is drawn to the
   * user, so a host relays the server export's sentence; any other rejection is drawn as the seam's own sentence. See
   * `requestWriter` in `src/workspace/hooks/use-connection-adapter.ts`.
   */
  writeObjectRequest?(connectionId: string, input: ObjectRequestInput): Promise<string>;
  /**
   * The SQL Studio's server writes with a provider package engine's own SQL writing and migration functions, if this
   * host can ask its server for it: the result export's SQL forms (`export`), the schema diff's migration (`migration`)
   * or one row's inline edit bound values (`bound-edit`).
   *
   * Asked only for a form of an engine whose catalog entry names its package's own function for it
   * (`sqlWrittenOnServer`, `migrationWrittenOnServer`), never for another: the workspace writes every other engine's
   * SQL in the browser. A package's code never runs in the browser, so the workspace asks its host, and the host's
   * server answers with `writeEngineSql` of `@libredb/studio/providers`, which writes it as Studio's own server does.
   * `input` is the form and what it is written from (`SqlWritingInput`): an export's rows go as the workspace holds
   * them, in row chunks of at most 4 MiB of JSON each, which the workspace joins. Two lines are the whole of a host's
   * part: in the browser, forward `connectionId` and `input` whole to the host's server; on the server,
   * `writeEngineSql(connectionOf(connectionId), input)`, whose answer goes back unchanged.
   *
   * OPTIONAL, by B76's rule: where it is missing, the workspace refuses those forms of such an engine with its own fixed
   * sentence and writes nothing, since it has no other writer for them.
   *
   * THE WORKSPACE CALLS IT BOUND, for the reason `describeObject` above states.
   */
  writeEngineSql?(connectionId: string, input: SqlWritingInput): Promise<SqlWritingAnswer>;
  /**
   * The data profile of one object, if this host can ask its server for one: its row count, each column's null,
   * distinct, min and max figures, and the first columns' sample values.
   *
   * The workspace's tree offers Profile on a row whose engine offers the column profile, and the profiler asks here,
   * since its standalone route is Studio's. The host's server answers with `readObjectProfile` of
   * `@libredb/studio/providers`, which reads the profile as Studio's own profile route does, on the connection's cached
   * editor session. `input` is the object's path and the names of its columns as the workspace's schema holds them
   * (`ObjectProfileInput`), frozen. Two lines are the whole of a host's part: in the browser, forward `connectionId` and
   * `input` whole to the host's server; on the server, `readObjectProfile(connectionOf(connectionId), input, context,
   * { signal: request.signal })`, whose answer goes back unchanged.
   *
   * OPTIONAL, by B76's rule, which `readObjectSource` above states: where it is missing, the tree offers no Profile item,
   * so a host that declares nothing is offered nothing that cannot work.
   *
   * THE ADAPTER CALLS IT BOUND, for the reason `describeObject` above states. The declared type is not a runtime
   * guarantee and the seam does not assume it is: the answer is copied and held to the profile's shape, and refused
   * with the seam's own sentence otherwise. A rejection's `Error` message is drawn to the user, so a host relays the
   * server export's sentence; any other rejection is drawn as the seam's own sentence. See `profileReader` in
   * `src/workspace/hooks/use-connection-adapter.ts`.
   */
  readObjectProfile?(connectionId: string, input: ObjectProfileInput): Promise<ProfileData>;
  /**
   * The host's own editor, if it has one (#789 Phase 3, from discussion #778).
   *
   * ONE optional property holding TWO REQUIRED methods, and not two optional methods, because
   * nothing type-checks a host: two optionals admit a host that previews and cannot apply, which
   * is a mandatory preview with no apply behind it. An absent editor is an absent affordance and
   * never an error, exactly as `readObjectSource`'s absence is, so an existing adopter who does
   * nothing sees the workspace exactly as it is today.
   *
   * The adapter calls both methods BOUND to the `objectEditor` object, for the reason
   * `readObjectSource`'s docblock already records for a provider: a method read off an object as
   * a value and called with no receiver loses whatever it reaches through `this`.
   *
   * The binding between the host's preview and the host's apply is the HOST's own; this server's
   * plan token does not exist here and is not asked for. That is also why `build` answers
   * `ObjectEditBuild` and not the route's own response type: a host holds no key to seal a plan
   * with, so there is no token on this path.
   *
   * BIND THAT BY `planId` AND NOT BY OBJECT IDENTITY. The plan handed back to `apply` is the
   * workspace's own snapshot of the plan the reader approved, taken while the build answer was
   * measured, and not the object `build` returned: a property read twice can answer twice, so the
   * only way the bytes drawn in the preview can BE the bytes an apply carries is to copy them
   * once. A `WeakMap` keyed on the object a host returned will therefore not find this one, while
   * every value the plan carries, `planId` first, arrives unchanged. `withinAnswerBound` in
   * `src/workspace/hooks/use-connection-adapter.ts` records the two host answers that measured
   * this into existence.
   *
   * What the seam DOES check is shape: a plan that is not a plan, an outcome that is not an
   * outcome, a method that throws before returning, or a method that returns a non-thenable, is
   * turned into a FAILED apply by the adapter and by the pane's own narrowing rather than into a
   * render-phase throw that takes the adopter's whole page down. See `sourceApplier` in
   * `src/workspace/hooks/use-connection-adapter.ts` for the wrapper and the bound call, and
   * `tests/components/studio/embedded-source.test.tsx` for the shapes that are driven.
   */
  readonly objectEditor?: {
    build(connectionId: string, request: ObjectEditRequest): Promise<ObjectEditBuild>;
    apply(
      connectionId: string,
      plan: ObjectEditPlan,
      acknowledged: readonly ObjectEditConsequenceClass[],
    ): Promise<ObjectEditOutcome>;
  };
}

// === User (platform → studio) ===

export interface WorkspaceUser {
  id: string;
  name?: string;
  role?: string;
}

// === Query result (studio ← platform) ===

export interface WorkspaceQueryResult {
  rows: Record<string, unknown>[];
  fields: string[];
  /**
   * The declared type of each column, as the engine spells it. Optional per
   * column, because a computed projection often has none. The adapter turns this
   * into the grid's `columnTypes` map (#285).
   */
  columns?: { name: string; type?: string }[];
  rowCount: number;
  executionTime: number;
  /**
   * Notices the engine attached to this run — an analytics engine answering 200
   * with rows missing, a query service returning advice about the statement. The
   * grid renders them from the field's presence, so a host that has none should
   * omit the field rather than send an empty array (#285).
   *
   * Additive and optional: this interface is published (`src/exports/workspace.ts`)
   * and implemented outside this repo, so a required field would stop every
   * existing host from compiling.
   */
  warnings?: QueryWarning[];
  pagination?: {
    limit: number;
    offset: number;
    hasMore: boolean;
    totalReturned: number;
    wasLimited: boolean;
  };
  /**
   * The columns of this result that hold vectors, keyed by their names in `fields`, exactly as
   * `QueryResult.vectorColumns` declares them: a declared column renders as a vector cell and Copy Cell copies it
   * whole in the engine's own encoding, and an undeclared column renders as before.
   *
   * Absent when the result has no vector column, never an empty object. Additive and optional, as `warnings` is,
   * because hosts outside this repository implement this interface. A page fetched by Load More that carries none
   * keeps the declaration of the rows already on screen.
   */
  vectorColumns?: Readonly<Record<string, VectorColumn>>;
}

// === Feature flags ===

/**
 * There is deliberately no `agent` flag here (#329).
 *
 * The agent runtime is standalone-only in Phase 1: it is gated by a server-side
 * setting the standalone shell discovers at runtime, and no embedded code path
 * reaches it. A capability declared here would therefore be set by a host and
 * never read — which is precisely the state the deprecated `inlineEditing` note
 * below records this repository as avoiding (#288). It is also not a gap a host
 * can close by asking: nothing in `StudioWorkspace` renders an agent surface,
 * and `tests/unit/agent-package-boundary.test.ts` pins that no agent module is
 * even reachable from the published entry points.
 *
 * When the embedded shell does grow one, the flag arrives in the same change as
 * the code that reads it — additive and optional, like every field here, because
 * this interface is implemented outside this repository.
 *
 * There is also no `ai` flag any more (#331 T2). It gated exactly one thing — the
 * NL2SQL panel's open state at the two `StudioWorkspace` call sites — and that
 * panel is gone, so the field would have been read nowhere at all. That is a
 * different case from the `inlineEditing` note below, which is kept: inlineEditing
 * describes a capability that still exists in the standalone shell and is to
 * become real in the embedded one or go away in the next major (#3702), so a
 * host that sets it is describing something coherent.
 * `ai` would have described a surface this package no longer
 * contains — a published flag that gates nothing, which is worse than absent
 * because a host cannot tell by reading it. Removing it is a breaking change for
 * any consumer of the published `@libredb/studio` package that sets the flag, and
 * this docblock is where that change is recorded; libredb-platform was checked on
 * 2026-08-13 and never set it.
 */
export interface WorkspaceFeatures {
  /**
   * @deprecated Declared but not read: setting it has no effect.
   *
   * `StudioWorkspace` reads it nowhere: the results panel offers its charts view
   * whether it is set or not.
   *
   * Kept rather than removed because this interface is published and implemented
   * outside this repo, so deleting the field would stop a host that sets it from
   * compiling. It becomes real, or goes away in the next major (#3702).
   */
  charts?: boolean;
  codeGenerator?: boolean;
  testDataGenerator?: boolean;
  schemaDiagram?: boolean;
  dataImport?: boolean;
  /**
   * @deprecated Declared but not read: setting it has no effect (#288).
   *
   * The embedded workspace has no editing path to switch on. `StudioWorkspace`
   * hard-codes `editingEnabled={false}` at both grid call sites, and the embedded
   * query adapter's `executeQuery` takes no execution options, so it could not
   * carry the `skipSafety` flag the standalone inline-edit path relies on (#269)
   * even if a caller reached it.
   *
   * Kept rather than removed because this interface is published and implemented
   * outside this repo, so deleting the field would stop a host that sets it from
   * compiling. Saying so here is the honest half: a declared capability that is
   * neither implemented nor rejected is the state to avoid, and this rejects it
   * where a host reads the contract. It becomes real, or goes away in the next
   * major (#3702).
   */
  inlineEditing?: boolean;
  /**
   * @deprecated Declared but not read: setting it has no effect.
   *
   * The embedded workspace runs no transaction: `StudioWorkspace` hard-codes
   * `transactionActive={false}` and withholds the begin, commit and rollback
   * callbacks from the query toolbar (`QueryToolbar`).
   *
   * Kept rather than removed because this interface is published and implemented
   * outside this repo, so deleting the field would stop a host that sets it from
   * compiling. It becomes real, or goes away in the next major (#3702).
   */
  transactions?: boolean;
  /**
   * @deprecated Declared but not read: setting it has no effect.
   *
   * The connections are the host's `connections` prop: `StudioWorkspace` passes
   * the sidebar no add, edit or delete callback whether it is set or not.
   *
   * Kept rather than removed because this interface is published and implemented
   * outside this repo, so deleting the field would stop a host that sets it from
   * compiling. It becomes real, or goes away in the next major (#3702).
   */
  connectionManagement?: boolean;
  /**
   * @deprecated Declared but not read: setting it has no effect.
   *
   * The embedded results grid masks nothing: `StudioWorkspace` hard-codes
   * `maskingEnabled={false}` with a masking configuration that has no rule.
   *
   * Kept rather than removed because this interface is published and implemented
   * outside this repo, so deleting the field would stop a host that sets it from
   * compiling. It becomes real, or goes away in the next major (#3702).
   */
  dataMasking?: boolean;
}

export const DEFAULT_WORKSPACE_FEATURES: Required<WorkspaceFeatures> = {
  charts: true,
  codeGenerator: true,
  testDataGenerator: true,
  schemaDiagram: true,
  dataImport: true,
  // Deprecated and unread — see the field's note above (#288). It stays in the
  // defaults because the type is `Required<WorkspaceFeatures>`, and `false` is
  // the only value that matches what the embedded workspace actually does.
  inlineEditing: false,
  transactions: false,
  connectionManagement: false,
  dataMasking: false,
};

// === Saved query input ===

export interface SavedQueryInput {
  name: string;
  query: string;
  description?: string;
  connectionType?: string;
  tags?: string[];
}

// === Host-callable handle ===

/**
 * What a host can ASK the workspace to do, as opposed to what the workspace asks the host (D79).
 *
 * Reached through the `ref` prop below, which React 19 passes to a function component like any
 * other prop:
 *
 * ```tsx
 * const studio = useRef<StudioWorkspaceHandle>(null);
 * <StudioWorkspace ref={studio} ... />;
 * // after the host's own migration runner, editor or admin screen changed the schema:
 * studio.current?.catalogChanged();
 * ```
 *
 * A HANDLE AND NOT A FIELD ON THE `onQueryExecute` ANSWER, and the two are not equivalent, which
 * is why the choice is recorded rather than assumed. A field would be answered per statement, so
 * it would only ever describe a statement the WORKSPACE issued, and the party this entry is about
 * is the host: a host that runs its own migration, its own schema editor or another tab of its own
 * app never routes that through `onQueryExecute` at all, and there would be no answer to put a
 * field on. A handle is callable at any time, by a host that routes through `onQueryExecute` and
 * by one that does not, and a host that only wants the per-statement behaviour gets it by calling
 * the handle from inside its own `onQueryExecute`. The field is reachable from the handle and the
 * handle is not reachable from the field, so the handle is the surface, and the answer type stays
 * a result set rather than growing a second meaning.
 *
 * Additive and optional, like every other member of this published interface. A host that passes
 * no ref behaves exactly as it did before the handle existed.
 */
export interface StudioWorkspaceHandle {
  /**
   * Tell the workspace that the catalog it is looking at has changed.
   *
   * WHAT IT DOES: moves the workspace's catalog-change counter, which marks every open Source tab
   * read before the call as stale. The reader gets the viewer's stale banner and its "read again"
   * control on each of them.
   *
   * WHAT IT DELIBERATELY DOES NOT DO: re-read anything. The call carries no address, so the
   * workspace does not know WHICH object moved, and clearing a tab on "something, somewhere,
   * changed" would throw away a definition that is still current and send a read for an object
   * that may be untouched. An apply the workspace itself issued does clear its own tab, because
   * that one is addressed. The object tree is not re-read either: it reads lazily through
   * `WorkspaceObjectReader` as folders are opened, and it has its own load action.
   *
   * Idempotent in effect and cheap: calling it twice marks the same tabs stale twice.
   */
  catalogChanged(): void;
}

// === Main props ===

export interface StudioWorkspaceProps {
  connections: WorkspaceConnection[];
  currentUser?: WorkspaceUser;

  /**
   * Runs one statement and answers with its rows.
   *
   * HONOUR `options.limit`. It is optional in the type and it has always been, but what travels in
   * it changed with #816: the statement the workspace sends for a schema-tree click no longer
   * carries a row bound of its own. It used to read `SELECT * FROM t LIMIT 50`, and a host that
   * ignored the options was bounded by the text anyway; today the same click sends
   * `SELECT * FROM t` with `{ limit: 50 }`, and a host that ignores it returns every row of the
   * table.
   *
   * The bound left the text because nothing downstream could tell a preview cap the product
   * generated from a bound the user typed, and a statement carrying its own bound is one no page
   * after the first can be requested for.
   *
   * `offset` is what a Load More click asks for, and `limit` on that call is the size of the page
   * already on screen. A host that cannot apply a positive `offset` should leave
   * `capabilities.supportsResultPagination` undeclared and report `pagination.hasMore: false`:
   * `pageOfferFor` offers the control only when both are true, and `pagination.wasLimited`
   * drives the "limited" badge, and the export menu's cut sentence whenever no next page is
   * offered.
   */
  onQueryExecute: (
    connectionId: string,
    sql: string,
    options?: {
      limit?: number;
      offset?: number;
      unlimited?: boolean;
    },
  ) => Promise<WorkspaceQueryResult>;
  /**
   * The host's verdict on a statement of a provider package engine that reads its own confirmation, if this host can
   * ask its server for it: `run`, `confirm` with what the person types where the reader asks it, or `refuse` with a
   * sentence.
   *
   * Asked once per run entry (Run, a tree click, a row action, a modal's statement), for an engine whose catalog entry
   * names its package's own confirmation reader (`confirmationReadByServer`), after the workspace's own checks of the
   * text and before the safety dialog and `onQueryExecute`; never while typing, never on the dialog's Proceed, a later
   * page or an unlimited run, and never for another engine, whose statements the workspace reads in the browser. A
   * package's code never runs in the browser, so the workspace asks its host, and the host's server answers with
   * `readStatementVerdict` of `@libredb/studio/providers`, the verdict Studio's own run gate reads. Two lines are the
   * whole of a host's part: in the browser, forward `connectionId` and `statement` to the host's server; on the server,
   * `readStatementVerdict(connectionOf(connectionId), statement)`, whose answer goes back unchanged.
   *
   * A verdict of `refuse` is drawn on the tab as a refused statement is, and nothing runs; `confirm` opens the safety
   * dialog with its typed ask, and Proceed runs the statement through `onQueryExecute` without asking again; `run` calls
   * `onQueryExecute` with no dialog.
   *
   * OPTIONAL: where it is missing, the workspace asks one click about every statement of such an engine, one the reader
   * would refuse and one it would run unasked included, and asks nothing typed, since the browser holds no package code.
   *
   * ADVISORY: the verdict decides what the workspace asks the person, never what runs; what runs is decided by
   * `onQueryExecute` and, under it, by the package's own session. A host that answers `run` for everything runs every
   * statement of these engines unasked, which is its own choice about its own users.
   *
   * A throw, a rejection and a value of no verdict's form, promised or not, refuse the run with a sentence on
   * the tab, and nothing runs. A rejection's `Error` message is drawn, so a host relays the server export's sentence;
   * any other failure is drawn as the workspace's own sentence. A verdict that lands after the open connection changed
   * runs nothing either. See `heldStatementVerdict` in src/workspace/statement-verdict.ts.
   *
   * The host's endpoint for it runs the package's reader on a text the browser sent, so it belongs behind the session
   * and the limits of the host's run endpoint.
   */
  onStatementVerdict?: (connectionId: string, statement: string) => Promise<StatementVerdict>;
  /**
   * The host's reading of one connection's objects (#789).
   *
   * `DetailedObject`, which carries the `kind` its engine declared and the `path` its segments
   * make up beside the columns. Every consumer filter in the workspace reads that kind: a view
   * is not offered as an import target, and a routine is not drawn in the diagram.
   *
   * BOTH FIELDS ARE REQUIRED as of the major that deleted `TableSchema` (#789). They were
   * optional while a flat reading with nowhere to put them was still live, and a host that
   * answered without them had its objects reach every consumer unfiltered, because a
   * declaration nobody made cannot narrow anything. There is no such reading left, so a host
   * says what each object IS and where it lives rather than handing over a qualified name for
   * this package to split - which it may not do, since a table literally called `a.b` is
   * indistinguishable from `b` in `a` once either side is one string.
   *
   * This shell has no object routes of its own, so nothing here can fill the fields in on
   * the host's behalf: the standalone app reads `/api/db/objects/inventory` and this one
   * reads whatever the host returns.
   *
   * Schema Diff asks it for any listed connection the user compares, on opening the Diff tab, selecting another
   * connection with the tab open, picking a target, Refresh and Snapshot, and compares the whole answer: it offers no
   * container to narrow a read to and sends nothing the read could be narrowed by. A migration writes a column's
   * default from its `defaultExpression` where the reading carries one and from `defaultValue` otherwise, so a host
   * reads columns with `describeObjects`' `{ defaultSql: true }`, as the standalone diff does, or a default its
   * engine's catalog reports as a value reaches the migration unquoted.
   * `readSchemaObjects` from `@libredb/studio/providers` answers this read on the host's server, default SQL included.
   *
   * A rejection of the read the workspace issues for the open connection empties the schema, and its `Error` message is
   * drawn to the user, so a host relays the server's sentence: on a line in the workspace body, at every width, and in
   * the ER diagram, whose Try again calls `onSchemaFetch` again. Any other rejection is drawn as "Unknown error". The
   * line goes when the next read of that connection starts or another connection is opened. A rejected read of the Diff
   * tab is stated in that tab.
   */
  onSchemaFetch: (connectionId: string) => Promise<readonly DetailedObject[]>;
  /**
   * The host's per-read object surface, which is what the object tree in the sidebar calls
   * (#789, B76). See `WorkspaceObjectReader` for why it is required and why it is not
   * `onSchemaFetch`.
   *
   * `onSchemaFetch` is NOT superseded by it and both are required: this one feeds the tree, and
   * the flat reading still feeds the ER diagram, the code and test-data generators,
   * the schema diff, and the schema context the editor completes against.
   */
  onObjectsFetch: WorkspaceObjectReader;

  /**
   * @deprecated Declared but not read: passing it has no effect.
   *
   * The embedded workspace draws no connection dialog: the connections are the host's `connections` prop, so nothing
   * here tests one.
   *
   * Kept rather than removed because this interface is published and implemented outside this repo, so deleting the
   * prop would stop a host that passes it from compiling. It goes away in the next major (#3702).
   */
  onTestConnection?: (config: {
    type: string;
    host: string;
    port: number;
    database: string;
    username: string;
    password: string;
    sslEnabled?: boolean;
  }) => Promise<{ success: boolean; message: string }>;
  /**
   * Saves a query the user named in the Save Query dialog. Where it is missing the query toolbar draws no Save button.
   *
   * With this prop or `onLoadSavedQueries` the Saved tab lists the host's saved queries and never the browser's store,
   * which a save through this prop does not reach.
   */
  onSaveQuery?: (query: SavedQueryInput) => Promise<void>;
  /**
   * The host's saved queries, which the Saved tab lists: read when the tab opens and again after each save through
   * `onSaveQuery`. The tab lists those of the open connection's type, and offers no import and no delete over them.
   *
   * Each entry holds text `id`, `name` and `query`, a `connectionType` equal to a `WorkspaceConnection`'s `type`, which
   * is what the tab filters by, and `createdAt` and `updatedAt` as a `Date` or as ISO text, as a host answering from JSON
   * sends them. It may hold a text `description` and `tags` as a list of text, either of which may be absent or null.
   * An entry of another `connectionType`, or of none, is not listed.
   *
   * A rejection is drawn in the tab with its `Error` message, and so is a throw. An answer that is no promise (anything
   * with a callable `then` is read as one), or no list of such entries, is drawn as a failed read with a sentence saying
   * what is wrong with it. Where this prop is missing and `onSaveQuery` is given, the tab lists nothing and says the
   * host lists none; where both are missing, the tab lists the browser's own store.
   */
  onLoadSavedQueries?: () => Promise<SavedQuery[]>;

  features?: WorkspaceFeatures;
  className?: string;
  /**
   * The host's handle on this workspace (D79). See `StudioWorkspaceHandle`.
   *
   * Declared as a prop rather than reached through `forwardRef`, which React 19 made the plain
   * spelling for a function component.
   */
  ref?: Ref<StudioWorkspaceHandle>;
}
