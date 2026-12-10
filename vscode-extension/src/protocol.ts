// The backend interface between the extension host and the child, the JSON-RPC method names and the wire types.
// Every LibreDB import is type-only, so this module adds no provider code to the host bundle.
import type { CancellationToken } from "vscode-jsonrpc";
import type { EditorQueryBody } from "@/lib/api/editor-query";
import type { ApiErrorCode } from "@/lib/api/error-codes";
import type { RunConfirmationOffer } from "@/lib/api/run-confirmation";
import type { TestConnectionAnswer } from "@/lib/api/test-connection";
import type { ParsedConnection } from "@/lib/connection-string-parser";
import type { ErrorKind, ExecuteOutcome } from "@libredb/provider-sdk/errors";
import type {
  Container,
  DatabaseObject,
  EditorExecutionContext,
  KindCount,
  ObjectDetail,
  ProviderCapabilities,
  ProviderLabels,
} from "@/lib/db/types";
import type { EditorLanguage } from "@/lib/editor/tab-language";
import type { SqlSpanGrammar } from "@/lib/sql/spans";
import type { DatabaseConnection } from "@/lib/types";

/**
 * The version initialize carries both ways; the child refuses any other with PROTOCOL_MISMATCH. Version 5: engines/list
 * lists a declared select with its choices and whether it offers None (`DeclaredEngineField`), which a version 4 host
 * would ask in a box as text. Version 4: engines/list
 * lists the fields an engine declares for itself, each with the class Studio grants it (`EngineField.declared`), which a
 * version 3 host would ask and store as one of Studio's own fields. Version 3: engines/list
 * lists the backend's served records, in the picker's order, and the backend decides its own enabled set; a version 2
 * host would fork it with a list of its own; and connection/open answers the engine's span grammar for the Results
 * view. Version 2 carried the run confirmation: a version 1 child offers none and runs a write the host never asked
 * about.
 */
export const PROTOCOL_VERSION = 5;

/**
 * A DatabaseConnection as JSON carries it; the child revives createdAt. `type` is the profile's type as text: an id the
 * child's served catalog may not hold, which the child refuses by name, so the host claims no closed union for it.
 */
export type WireConnection = Omit<DatabaseConnection, "createdAt" | "type"> & { createdAt: string; type: string };

/** Always explicit: the provider factory reads an absent posture as deny. */
export type Posture = Required<Pick<EditorExecutionContext, "allowExternalFileAccess">>;

/**
 * data.code of an error response: the route's ApiErrorCode, or one of the seven the extension adds. REQUEST_DECLINED is
 * objects/selectStatement's 422 where a provider package's request function writes no request for the object, the
 * refusal POST /api/db/objects/request answers with the same status and sentence.
 */
export type BackendErrorCode =
  | ApiErrorCode
  | "CONNECTION_NOT_OPEN"
  | "SHUTTING_DOWN"
  | "PROTOCOL_MISMATCH"
  | "RUNTIME_UNSUPPORTED"
  | "TEXT_TOO_LARGE"
  | "CANCEL_UNSUPPORTED"
  | "REQUEST_DECLINED";

/** data of an error response that carries a code; InvalidParams and ServerNotInitialized carry none. */
export interface BackendErrorData {
  code: BackendErrorCode;
  retryable?: boolean;
  details?: unknown;
  fixStatement?: string;
  /** On a database error only: its kind and whether the statement may have reached the database, as the route body. */
  kind?: ErrorKind;
  outcome?: ExecuteOutcome;
  /**
   * On a database error of a provider step only: the SQLSTATE the driver reported, when there is one and the error's
   * text was not withheld, as the route body.
   */
  sqlState?: string;
  /** On a CONFIRMATION_REQUIRED only: the 428's offer, the token to send back and what the gate asks. */
  confirmation?: RunConfirmationOffer;
}

export interface InitializeParams {
  protocolVersion: number;
}

export interface InitializeResult {
  protocolVersion: number;
  runtime: { node: string; electron: string | null; modules: string; platform: string; arch: string };
  /** The served engine ids the backend enables, the ids its start set in process, or null where every one is enabled. */
  enabledProviders: readonly string[] | null;
}

export interface ProviderDescription {
  /**
   * The opened provider's capabilities where the engine's record offers per-connection declarations, else the
   * record's own with the run controls of the editor session the open opened (`sessionRunControls`), as
   * POST /api/db/provider-meta answers each once that session is open.
   */
  capabilities: ProviderCapabilities & { supportsQueryCancel: boolean };
  /** The opened provider's labels, or null where the record answers none per connection, a package engine's. */
  labels: ProviderLabels | null;
  /**
   * `servedEditorLanguageOf(engine)`, computed in the child from the engine's record and the served catalog: the tab
   * type the record states, rendered in the Monaco id the served engines' records state for it.
   */
  editorLanguage: EditorLanguage;
  /** The commit keyword of the engine record's execution UI facts: the keyword the rolled-back notice names. */
  commitKeyword: string;
  /**
   * The lexical facts of the engine's statement grammar, `spanGrammarOf` of its record's grammar where a register row
   * reviewed it, null otherwise: what the Results view reads a statement's order under. Computed in the child, since
   * the host bundles no SQL reader.
   */
  spanGrammar: SqlSpanGrammar | null;
}

/** The core's own union, so the wire answer cannot drift from the route's. */
export type TestConnectionResult = TestConnectionAnswer;

export interface ConnectionParams {
  connection: WireConnection;
  posture: Posture;
}

export interface OpenResult {
  description: ProviderDescription;
}

export interface ConnectionIdParams {
  connectionId: string;
}

export interface ContainersParams extends ConnectionIdParams {
  parent?: readonly string[];
}

export interface CountsParams extends ConnectionIdParams {
  container: readonly string[];
}

export interface ListParams extends ConnectionIdParams {
  container: readonly string[];
  kind: string;
}

export interface DescribeParams extends ConnectionIdParams {
  path: readonly string[];
  kind: string;
}

export interface SelectStatementParams extends ConnectionIdParams {
  object: DatabaseObject;
}

export interface SelectStatementResult {
  statement: string;
}

/** A [start, end) pair of UTF-16 offsets into a document's text. */
export interface OffsetRange {
  start: number;
  end: number;
}

export interface RunTargetParams extends ConnectionIdParams {
  text: string;
  selection: OffsetRange;
  cursor: number;
  /** The catalog the run will reach, as query/run sends it, since the token binds it. */
  catalog?: string;
}

/**
 * range is absent when the statement is the whole text; statement is "" when the target holds no code. confirmation
 * is the server's run gate's verdict on the statement, asked with "ask": null where the gate does not ask (and for a
 * target with no code), else the 428's offer, whose token query/run accepts once for this statement.
 */
export interface RunTargetResult {
  statement: string;
  range?: OffsetRange;
  confirmation: RunConfirmationOffer | null;
}

/** The run routes' confirmation field: "ask", or the token of an offer and what the person typed where it asks. */
export type RunConfirmationParam = "ask" | { token: string; typed?: string };

export interface RunQueryParams {
  connectionId: string;
  /** Host-minted crypto.randomUUID(), fresh for every run and every page read. */
  queryId: string;
  /** The editor text as sent; the child adds only the row bound. */
  statement: string;
  /** Only where capabilities.catalogSessions is true. */
  catalog?: string;
  /** libredb.query.rowLimit, default 500. */
  limit: number;
  /** 0 for a run; the previous offset plus the rows returned for a page read. */
  offset: number;
  /** As the run routes read it: absent takes no part, except on a production connection. The host always sends it. */
  confirmation?: RunConfirmationParam;
}

/**
 * The body POST /api/db/query answers (EditorQueryBody, which has no explainFormat), plus resultSetCount above 1, and
 * confirmation "unconfirmed" where advisory mode ran a statement the gate asks about without its confirmation.
 */
export type QueryPage = EditorQueryBody & { resultSetCount?: number; confirmation?: "unconfirmed" };

export interface CancelParams {
  connectionId: string;
  queryId: string;
}

export interface CancelResult {
  cancelled: boolean;
}

/** One choice of a declared select: the value a pick writes, and the label it is listed by. */
export interface DeclaredFieldChoice {
  value: string;
  label: string;
}

/**
 * How the add-connection flow asks and stores a field an engine declares for itself (`client.connection.declaredFields`
 * of its record): the class Studio grants it (`grants.connectionFieldClasses`), which decides whether its value is
 * masked and kept in SecretStorage, and its input kind, read from the control it declares: a text box is asked in a box
 * as text, a text area never, and a select as a pick of its `choices` (the engine's `dialog.options` entry for the
 * field, in order), None first where `offerNone`, which writes nothing.
 */
export type DeclaredEngineField =
  | { class: "secret" | "public" | "identity"; input: "text" | "none" }
  | {
      class: "secret" | "public" | "identity";
      input: "select";
      choices: DeclaredFieldChoice[];
      offerNone: boolean;
    };

/**
 * One field as the add-connection flow asks for it (part 2, "Backend methods this part adds"), read from the served
 * record's `client.connection.form.dialog` lists.
 */
export interface EngineField {
  /** One of Studio's connection fields (`ConnectionField`) where `declared` is null, else a name the engine declares. */
  name: string;
  /** The `dialog.labels` entry's text for the field, with "" and none sent as null. */
  label: string | null;
  /** The `dialog.hints` entry's text for the field, with "" and none sent as null. */
  hint: string | null;
  /** The `dialog.placeholders` entry's text for the field, with "" and none sent as null. */
  placeholder: string | null;
  /**
   * "advanced" for a field the engine declares behind the web dialog's Advanced accordion (its declaration's
   * `dialog.advanced`), "open" for every other field.
   */
  placement: "open" | "advanced";
  /** null for one of Studio's connection fields; for a field the engine declares for itself, how it is asked and stored. */
  declared: DeclaredEngineField | null;
}

/** One engine the add-connection flow offers, read from its served record's `client` facts. */
export interface EngineForm {
  /** The served engine's id, `record.id`. */
  type: string;
  /** `client.displayName` */
  label: string;
  /** `client.connection.form.defaults.host`, null where the form declares none. */
  defaultHost: string | null;
  /** `client.connection.form.defaults.port` as decimal text, "" where the form declares none. */
  defaultPort: string;
  /** `client.connectionString.scheme` */
  pasteScheme: string | null;
  /** `client.connection.dialogOffersUri` */
  keepsPastedString: boolean;
  /** Whether `client.connection.form.tls.modes` lists any mode. */
  offersSsl: boolean;
  /** `client.connection.fields`, in its order. */
  fields: EngineField[];
}

export interface EngineCatalog {
  engines: EngineForm[];
  /** `pasteFormatsText` of src/lib/connection-paste-formats.ts: the forms the paste box reads, as one phrase. */
  pasteFormats: string;
}

/** The text a person pasted: a credential, which no trace ever writes. */
export interface ParseParams {
  text: string;
}

export interface PastedConnection {
  /**
   * parsePaste(text) over the paste rows of the served catalog (servedPasteRows), a provider package's reader read in
   * the backend child through readServedPaste
   */
  parsed: ParsedConnection | null;
  /** The served entry's display name for parsed.type when parsed is not null. */
  label: string | null;
}

export interface BackendApi {
  initialize(params: InitializeParams): Promise<InitializeResult>;
  testConnection(params: ConnectionParams, token?: CancellationToken): Promise<TestConnectionResult>;
  openConnection(params: ConnectionParams, token?: CancellationToken): Promise<OpenResult>;
  closeConnection(params: ConnectionIdParams): Promise<null>;
  listContainers(params: ContainersParams, token?: CancellationToken): Promise<Container[]>;
  countObjects(params: CountsParams, token?: CancellationToken): Promise<Record<string, KindCount>>;
  listObjects(params: ListParams, token?: CancellationToken): Promise<DatabaseObject[]>;
  describeObject(params: DescribeParams, token?: CancellationToken): Promise<ObjectDetail>;
  runQuery(params: RunQueryParams, token?: CancellationToken): Promise<QueryPage>;
  cancelQuery(params: CancelParams): Promise<CancelResult>;
  shutdown(): Promise<null>;
  listEngines(params: Record<string, never>): Promise<EngineCatalog>;
  parsePastedConnection(params: ParseParams): Promise<PastedConnection>;
  selectStatement(params: SelectStatementParams, token?: CancellationToken): Promise<SelectStatementResult>;
  runTarget(params: RunTargetParams): Promise<RunTargetResult>;
}

/** One JSON-RPC method name per BackendApi method, so no method can be added without its name. */
export const METHODS = {
  initialize: "initialize",
  testConnection: "connection/test",
  openConnection: "connection/open",
  closeConnection: "connection/close",
  listContainers: "objects/containers",
  countObjects: "objects/counts",
  listObjects: "objects/list",
  describeObject: "objects/describe",
  runQuery: "query/run",
  cancelQuery: "query/cancel",
  shutdown: "shutdown",
  listEngines: "engines/list",
  parsePastedConnection: "connection/parse",
  selectStatement: "objects/selectStatement",
  runTarget: "query/target",
} as const satisfies Record<keyof BackendApi, string>;

/** The notification that ends the child once shutdown has answered. */
export const EXIT_NOTIFICATION = "exit";
