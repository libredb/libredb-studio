/**
 * The closed shape of every part of every frame the memory test transport carries.
 *
 * Each part of a call's frame is read as the call type it carries: a record names every member of its type, required
 * or optional as the type has it, and refuses any other key; a value is read by type, and a vocabulary the types state
 * only as a union is read against a `Record<Union, true>` literal, so a member added to a call type, or to one of its
 * unions, fails typecheck here until its reader names it. Each record reader is declared as `ShapeOf` its type, a
 * mapped type that requires one entry per member, marked `required` or `optional` as the member is: a member is
 * optional exactly when the type admits a value without it. A union of records is read as the one form its keys name,
 * a request that names its action or its panel as that action's or that panel's shape, a source part as the form its
 * `unavailable` and `statement` keys name, and a map with free keys, the tree's counts, key by key. A timestamp member is read as a valid `Date`, the value the codec decodes its timestamp to.
 *
 * A reader reads a value `decodeValue` produced, so every record is a plain object and every list dense and no longer
 * than the frame text. It still reads every key by its own descriptor, never calling a getter, and stops a list at its
 * first hole, so a value no frame produced is refused by name rather than walked to its length.
 */
import { ANSWER_LIST_MAX } from "../calls/answers";
import { isStatementTimeout } from "../calls/deadline";
import { isPlainRecord, pointerTo, readOwn } from "../calls/records";
import type { SessionState } from "../errors";
import type {
  AgentReadingAnswer,
  AgentReadingRequest,
  BatchLimit,
  CallContext,
  CancelAnswer,
  CancelRequest,
  Column,
  ActiveSession,
  ActiveSessionDetails,
  ColumnSchema,
  ContractFieldValues,
  Container,
  DatabaseObject,
  DatabaseOverview,
  EgressDecision,
  EndScopeAnswer,
  EndScopeRequest,
  ExclusionConstraintSchema,
  ExecuteAnswer,
  ExecuteRequest,
  ForeignKeySchema,
  HealthInfo,
  IndexSchema,
  IndexStats,
  KindCount,
  MaintenanceFact,
  MaintenancePreview,
  MaintenancePreviewRequest,
  MaintenanceRunAnswer,
  MaintenanceRunRequest,
  MonitoringActiveSessionsRequest,
  MonitoringIndexesRequest,
  MonitoringOverviewRequest,
  MonitoringPanel,
  MonitoringPanelAnswer,
  MonitoringPanelRequest,
  MonitoringPerformanceRequest,
  MonitoringSlowQueriesRequest,
  MonitoringStorageRequest,
  MonitoringTablesRequest,
  ObjectDetail,
  ObjectDetailBatch,
  ObjectPartEdit,
  ObjectReadRange,
  EditAnswer,
  EditApplyAnswer,
  EditApplyRequest,
  EditApplyRevision,
  EditConsequence,
  EditConsequenceClass,
  EditCurrentAnswer,
  EditCurrentRequest,
  EditPlanAnswer,
  EditPlanRequest,
  EditPosition,
  EditRefusal,
  EditRefusalClass,
  EditRequest,
  EditRevision,
  EditSegment,
  EditSessionPin,
  EditStep,
  EditStrategy,
  EditText,
  EditUnit,
  KeyScanAnswer,
  KeyScanRequest,
  ObjectSourceDocument,
  ObjectSourcePart,
  OpenAnswer,
  OpenContext,
  OpenPolicy,
  PageBound,
  PerformanceMetrics,
  PoolSettings,
  PoolStats,
  ReadBudget,
  ReadOnlyExecute,
  ReadOnlyMode,
  RowBatch,
  SessionActivity,
  SlowQuery,
  SlowQueryStats,
  SourceRequest,
  StorageStats,
  TableStats,
  TestConnectionCheckAnswer,
  CheckCaution,
  TlsSettings,
  TransactionAnswer,
  TransactionRequest,
  TreeAction,
  TreeAnswer,
  TreeContainersAnswer,
  TreeContainersRequest,
  TreeCountAnswer,
  TreeCountRequest,
  TreeDescribeAnswer,
  TreeDescribeManyRequest,
  TreeDescribeRequest,
  TreeListAnswer,
  TreeListRequest,
  TreeRequest,
  TrustMaterial,
  TunnelFarEnd,
  VectorColumnShape,
  Warning,
} from "../calls/types";
import type { FramePart, FrameRefusal, ServedCall } from "./frames";

/** One refusal a reader finds, before the call and the part are named. */
interface Found {
  readonly rule: "frame-key-unknown" | "frame-key-missing" | "frame-value-unreadable";
  readonly pointer: string;
  readonly name?: string;
}

/** Reads `value`, at `pointer` into its part, adding every refusal to `found`. */
type Reader = (value: unknown, pointer: string, found: Found[]) => void;

interface Required {
  readonly required: Reader;
}

interface Optional {
  readonly optional: Reader;
}

/** One entry per member of `T`, `required` or `optional` as the member is. */
export type ShapeOf<T> = { readonly [K in keyof T]-?: Partial<Pick<T, K>> extends Pick<T, K> ? Optional : Required };

/**
 * The data a context carries in a frame: everything but its host services, `signal`, `env`, `socketEgress`,
 * `readAllowance` and an open's `metadataEgress`.
 */
export type ContextData<C extends CallContext> = Omit<
  C,
  "signal" | "env" | "socketEgress" | "readAllowance" | "metadataEgress"
>;

/** The data a pull's limit carries in a frame: its numbers, without the host's measure. */
export type BatchLimitData = Omit<BatchLimit, "measure">;

/**
 * A result source as its descriptor crosses in an execute answer: its id, its columns, the provider's row count and
 * its statement of sparse rows.
 */
export interface ResultDescriptor {
  readonly result: string;
  readonly columns: readonly Column[];
  readonly rowCount?: number;
  readonly sparseRows?: true;
}

/**
 * A batch as it crosses in a `result.next` answer frame. JSON has no `undefined`, so a batch of a result that states
 * sparse rows crosses with `null` in each absent place and `absent`, the `[row, cell]` index pair of each such place
 * in ascending order, present only when the batch has one (./absent-cells.ts writes and reads it).
 */
export interface RowBatchFrame extends RowBatch {
  readonly absent?: readonly (readonly number[])[];
}

/** An open answer in its frame: the handle stays with the provider's side. */
export type OpenAnswerFrame = Omit<OpenAnswer<unknown>, "handle">;

/** An execute answer in its frame: each result source crosses as its descriptor. */
export type ExecuteAnswerFrame = Omit<ExecuteAnswer, "results"> & { readonly results: readonly ResultDescriptor[] };

/** The type of each part of each call's frame; a call with no such part has no key for it. */
export interface FrameShapes {
  readonly open: { readonly context: ContextData<OpenContext>; readonly answer: OpenAnswerFrame };
  readonly close: { readonly context: ContextData<CallContext> };
  readonly health: { readonly context: ContextData<CallContext>; readonly answer: HealthInfo };
  readonly "console.execute": {
    readonly context: ContextData<CallContext>;
    readonly request: ExecuteRequest;
    readonly answer: ExecuteAnswerFrame;
  };
  readonly "console.cancel": {
    readonly context: ContextData<CallContext>;
    readonly request: CancelRequest;
    readonly answer: CancelAnswer;
  };
  readonly "console.endScope": {
    readonly context: ContextData<CallContext>;
    readonly request: EndScopeRequest;
    readonly answer: EndScopeAnswer;
  };
  readonly "console.transaction": {
    readonly context: ContextData<CallContext>;
    readonly request: TransactionRequest;
    readonly answer: TransactionAnswer;
  };
  readonly "objects.tree": {
    readonly context: ContextData<CallContext>;
    readonly request: TreeRequest;
    readonly answer: TreeAnswer;
  };
  readonly "objects.source": {
    readonly context: ContextData<CallContext>;
    readonly request: SourceRequest;
    readonly answer: ObjectSourceDocument;
  };
  readonly "objects.keyScan": {
    readonly context: ContextData<CallContext>;
    readonly request: KeyScanRequest;
    readonly answer: KeyScanAnswer;
  };
  readonly "objects.edit": {
    readonly context: ContextData<CallContext>;
    readonly request: EditRequest;
    readonly answer: EditAnswer;
  };
  readonly "maintenance.run": {
    readonly context: ContextData<CallContext>;
    readonly request: MaintenanceRunRequest;
    readonly answer: MaintenanceRunAnswer;
  };
  readonly "maintenance.preview": {
    readonly context: ContextData<CallContext>;
    readonly request: MaintenancePreviewRequest;
    readonly answer: MaintenancePreview;
  };
  readonly "monitoring.panel": {
    readonly context: ContextData<CallContext>;
    readonly request: MonitoringPanelRequest;
    readonly answer: MonitoringPanelAnswer;
  };
  readonly "monitoring.poolStats": { readonly context: ContextData<CallContext>; readonly answer: PoolStats };
  readonly "testConnection.check": {
    readonly context: ContextData<CallContext>;
    readonly answer: TestConnectionCheckAnswer;
  };
  readonly "agent.reading": {
    readonly context: ContextData<CallContext>;
    readonly request: AgentReadingRequest;
    readonly answer: AgentReadingAnswer;
  };
  readonly "result.next": { readonly request: BatchLimitData; readonly answer: RowBatchFrame };
  readonly "result.close": Readonly<Record<never, never>>;
}

/** The parts of `Call`'s frame. */
export type FramePartOf<Call extends ServedCall> = keyof FrameShapes[Call] & FramePart;

const unreadable = (pointer: string, found: Found[]): void => {
  found.push({ rule: "frame-value-unreadable", pointer });
};

/** A reader of the values `admits` answers true for. */
function value(admits: (value: unknown) => boolean): Reader {
  return (item, pointer, found) => {
    if (!admits(item)) unreadable(pointer, found);
  };
}

const text = value((item) => typeof item === "string");
const number = value((item) => typeof item === "number");
const boolean = value((item) => typeof item === "boolean");
const textOrNumber = value((item) => typeof item === "string" || typeof item === "number");
const exactlyTrue = value((item) => item === true);
const exactlyFalse = value((item) => item === false);
/** A valid `Date`, a subclass included: what the value codec decodes a timestamp to. */
const timestamp = value((item) => item instanceof Date && !Number.isNaN(item.getTime()));
/** Any value in the codec's domain: the decoder admitted it. */
const anyValue: Reader = () => {};

/** A reader of the strings `vocabulary` has as keys. */
function vocabulary<Union extends string>(words: Readonly<Record<Union, true>>): Reader {
  return value((item) => typeof item === "string" && Object.hasOwn(words, item));
}

function nullable(reader: Reader): Reader {
  return (item, pointer, found) => {
    if (item !== null) reader(item, pointer, found);
  };
}

/**
 * A reader of a list whose items `reader` reads. Items are read by index and by their own descriptors; the first hole
 * or accessor is refused and ends the list, so no loop runs to the length of a list no frame produced.
 */
function listOf(reader: Reader): Reader {
  return (item, pointer, found) => {
    if (!Array.isArray(item)) return unreadable(pointer, found);
    for (let index = 0; index < item.length; index += 1) {
      const at = pointerTo(pointer, index);
      const read = readOwn(item, String(index));
      if (read.kind !== "data") return unreadable(at, found);
      reader(read.value, at, found);
    }
  };
}

/** Keys a closed record admits beside its shape's: each key of the form `name`, read by `reader`. */
interface OtherKeys {
  readonly name: RegExp;
  readonly reader: Reader;
}

/**
 * A reader of a closed record of `shape`: every own key, enumerable or not, is one the shape defines, or of the form
 * `others` admits, each required key is present, and each member is a data property its reader admits. A getter is
 * never called.
 */
function record<T>(shape: ShapeOf<T>, others?: OtherKeys): Reader {
  const entries: Readonly<Record<string, Required | Optional>> = shape;
  return (item, pointer, found) => {
    if (!isPlainRecord(item)) return unreadable(pointer, found);
    const keys = Object.getOwnPropertyNames(item);
    for (const key of keys) {
      const at = pointerTo(pointer, key);
      const other = others !== undefined && others.name.test(key) ? { optional: others.reader } : undefined;
      const entry = Object.hasOwn(entries, key) ? entries[key] : other;
      if (entry === undefined) {
        found.push({ rule: "frame-key-unknown", pointer: at, name: key });
        continue;
      }
      const read = readOwn(item, key);
      if (read.kind !== "data") unreadable(at, found);
      else ("required" in entry ? entry.required : entry.optional)(read.value, at, found);
    }
    for (const [key, entry] of Object.entries(entries)) {
      if ("required" in entry && !keys.includes(key)) {
        found.push({ rule: "frame-key-missing", pointer: pointerTo(pointer, key), name: key });
      }
    }
  };
}

/**
 * A reader of a record whose every own key, enumerable or not, is free, each a data property whose value `reader`
 * reads; a getter is never called, and any other value is refused at its pointer.
 */
function mapOf(reader: Reader): Reader {
  return (item, pointer, found) => {
    if (!isPlainRecord(item)) return unreadable(pointer, found);
    for (const key of Object.getOwnPropertyNames(item)) {
      const at = pointerTo(pointer, key);
      const read = readOwn(item, key);
      if (read.kind !== "data") unreadable(at, found);
      else reader(read.value, at, found);
    }
  };
}

/** One closed shape of a union of records: the keys its shape defines, and its reader. */
interface RecordForm {
  readonly keys: readonly string[];
  readonly read: Reader;
}

/** The form of the closed shape `shape`. */
function form<T>(shape: ShapeOf<T>): RecordForm {
  return { keys: Object.keys(shape), read: record(shape) };
}

/**
 * A reader of a record that is exactly one of `forms`, closed shapes whose keys are pairwise distinct, told apart by
 * its keys: a record with a key of exactly one form is read as that form, and any other value, a record with keys of
 * two forms or of none among them, is refused at its pointer.
 */
function oneOfRecords(forms: readonly RecordForm[]): Reader {
  return (item, pointer, found) => {
    const keys = isPlainRecord(item) ? Object.getOwnPropertyNames(item) : [];
    const [only, ...others] = forms.filter((candidate) => keys.some((key) => candidate.keys.includes(key)));
    if (only === undefined || others.length > 0) return unreadable(pointer, found);
    only.read(item, pointer, found);
  };
}

/**
 * A reader of a record that is exactly one of two closed shapes, told apart by its keys: a record with a key of one
 * shape and none of the other is read as that shape, and any other value is refused at its pointer.
 */
function eitherRecord<A, B>(first: ShapeOf<A>, second: ShapeOf<B>): Reader {
  const firstKeys = Object.keys(first);
  const secondKeys = Object.keys(second);
  const readFirst = record(first);
  const readSecond = record(second);
  return (item, pointer, found) => {
    const keys = isPlainRecord(item) ? Object.getOwnPropertyNames(item) : [];
    const isFirst = keys.some((key) => firstKeys.includes(key));
    const isSecond = keys.some((key) => secondKeys.includes(key));
    if (isFirst === isSecond) return unreadable(pointer, found);
    (isFirst ? readFirst : readSecond)(item, pointer, found);
  };
}

const required = (reader: Reader): Required => ({ required: reader });
const optional = (reader: Reader): Optional => ({ optional: reader });

const TLS_MODES = Object.freeze<Record<TlsSettings["mode"], true>>({
  disable: true,
  require: true,
  "verify-system": true,
  "verify-ca": true,
  "verify-full": true,
});

const EGRESS_SOURCES = Object.freeze<Record<EgressDecision["source"], true>>({ default: true, set: true });

const VECTOR_KINDS = Object.freeze<Record<VectorColumnShape["kind"], true>>({
  dense: true,
  sparse: true,
  multi: true,
});

const VECTOR_DTYPES = Object.freeze<Record<VectorColumnShape["dtype"], true>>({
  float32: true,
  float64: true,
  float16: true,
  bfloat16: true,
  int8: true,
  uint8: true,
  binary: true,
});

const SPARSE_ENCODINGS = Object.freeze<Record<NonNullable<VectorColumnShape["sparseEncoding"]>, true>>({
  "index-map": true,
  "indices-values": true,
});

const OPEN_TRANSACTIONS = Object.freeze<Record<EndScopeAnswer["openTransaction"], true>>({
  none: true,
  "rolled-back": true,
});

/** The modes of a read-only execute, `READ_ONLY_MODES`, typed so every mode has a word. */
const READ_ONLY_MODE_WORDS = Object.freeze<Record<ReadOnlyMode, true>>({ execute: true, "estimate-plan": true });

const SESSION_STATE_WORDS = Object.freeze<Record<SessionState, true>>({
  "in-transaction": true,
  "not-in-transaction": true,
  unknown: true,
});

/** A transaction request that opens a transaction: the one action that may carry `requireReportedState`. */
type BeginRequest = Extract<TransactionRequest, { action: "begin" }>;

/** A transaction request of any other action, which carries nothing beside it. */
type OtherTransactionRequest = Exclude<TransactionRequest, BeginRequest>;

const readBegin = record<BeginRequest>({
  action: required(vocabulary<BeginRequest["action"]>(Object.freeze({ begin: true }))),
  requireReportedState: optional(exactlyTrue),
});

const readOtherAction = record<OtherTransactionRequest>({
  action: required(
    vocabulary<OtherTransactionRequest["action"]>(Object.freeze({ commit: true, rollback: true, state: true })),
  ),
});

/**
 * A transaction request, read as the closed shape of the action it names: a record whose `action` is the data value
 * `begin` is read as a begin, which may carry `requireReportedState`, and any other value as one of the other actions,
 * which refuses `requireReportedState` as a key it does not define and an `action` that is missing, an accessor or no
 * action. The `action` is read by its own descriptor, so a getter is never called.
 */
const transactionRequest: Reader = (item, pointer, found) => {
  const action = readOwn(item, "action");
  const isBegin = isPlainRecord(item) && action.kind === "data" && action.value === "begin";
  (isBegin ? readBegin : readOtherAction)(item, pointer, found);
};

const path = listOf(text);

/**
 * A foreign key's referenced table's path: one to `ANSWER_LIST_MAX.referencedPath` segments, none empty, as
 * `checkTreeAnswer` reads it.
 */
const referencedPath: Reader = (item, pointer, found) => {
  if (!Array.isArray(item) || item.length === 0 || item.length > ANSWER_LIST_MAX.referencedPath) {
    return unreadable(pointer, found);
  }
  listOf(value((segment) => typeof segment === "string" && segment !== ""))(item, pointer, found);
};

/** The closed shape of each tree request, by the action it names. */
const TREE_REQUESTS = Object.freeze<{ readonly [Action in TreeAction]: Reader }>({
  containers: record<TreeContainersRequest>({
    action: required(vocabulary<TreeContainersRequest["action"]>(Object.freeze({ containers: true }))),
    parent: optional(path),
  }),
  count: record<TreeCountRequest>({
    action: required(vocabulary<TreeCountRequest["action"]>(Object.freeze({ count: true }))),
    container: required(path),
  }),
  list: record<TreeListRequest>({
    action: required(vocabulary<TreeListRequest["action"]>(Object.freeze({ list: true }))),
    container: required(path),
    kind: required(text),
  }),
  describe: record<TreeDescribeRequest>({
    action: required(vocabulary<TreeDescribeRequest["action"]>(Object.freeze({ describe: true }))),
    path: required(path),
    kind: required(text),
  }),
  describeMany: record<TreeDescribeManyRequest>({
    action: required(vocabulary<TreeDescribeManyRequest["action"]>(Object.freeze({ describeMany: true }))),
    container: required(path),
    kind: required(text),
    limit: optional(number),
    defaultSql: optional(exactlyTrue),
  }),
});

/**
 * A tree request, read as the closed shape of the action it names: a record whose `action` is the data value of one
 * of `TREE_ACTIONS` is read as that action's request, which refuses a member of another action as a key it does not
 * define. A record without `action` is refused as `frame-key-missing` there, and one whose `action` is an accessor or
 * no action as `frame-value-unreadable` there; any other value is refused at its pointer. The `action` is read by its
 * own descriptor, so a getter is never called.
 */
const treeRequest: Reader = (item, pointer, found) => {
  if (!isPlainRecord(item)) return unreadable(pointer, found);
  const read = readOwn(item, "action");
  const at = pointerTo(pointer, "action");
  if (read.kind === "absent") {
    found.push({ rule: "frame-key-missing", pointer: at, name: "action" });
    return;
  }
  const word = read.kind === "data" ? read.value : undefined;
  if (typeof word !== "string" || !Object.hasOwn(TREE_REQUESTS, word)) return unreadable(at, found);
  TREE_REQUESTS[word as TreeAction](item, pointer, found);
};

/** The form of a kind count read from a bounded sample, the one that says what bounded it. */
type SampledCount = Extract<KindCount, { readonly sampledFrom: string }>;

/** A counted kind: a count, and the sentence for what bounded it where it was read from a bounded sample. */
type CountedKind = Omit<SampledCount, "sampledFrom"> & Partial<Pick<SampledCount, "sampledFrom">>;

/** A kind count: the sentence of a refused read, or a count, with what bounded it where a sample did. */
const kindCount = eitherRecord<Extract<KindCount, { readonly unavailable: string }>, CountedKind>(
  { unavailable: required(text) },
  { count: required(number), sampledFrom: optional(text) },
);

const readRange = oneOfRecords([
  form<Extract<ObjectReadRange, { readonly key: string }>>({ key: required(text) }),
  form<Extract<ObjectReadRange, { readonly prefix: string }>>({ prefix: required(text) }),
  form<Extract<ObjectReadRange, { readonly start: string }>>({ start: required(text), end: required(text) }),
]);

const PROVENANCES = Object.freeze<Record<NonNullable<ColumnSchema["provenance"]>, true>>({ sampled: true });

const columnSchema = record<ColumnSchema>({
  name: required(text),
  type: required(text),
  baseType: optional(text),
  declaredType: optional(text),
  nullable: required(boolean),
  isPrimary: required(boolean),
  defaultValue: optional(text),
  defaultExpression: optional(text),
  provenance: optional(vocabulary(PROVENANCES)),
  projectable: optional(boolean),
});

const indexSchema = record<IndexSchema>({
  name: required(text),
  columns: required(listOf(text)),
  unique: required(boolean),
});

const unavailableIndexes = record<Extract<ObjectDetail["indexes"], { readonly unavailable: string }>>({
  unavailable: required(text),
});

/** An object's indexes: a list of indexes, or the engine's sentence for a read that was refused. */
const indexes: Reader = (item, pointer, found) => {
  if (Array.isArray(item)) listOf(indexSchema)(item, pointer, found);
  else unavailableIndexes(item, pointer, found);
};

const objectDetail = record<ObjectDetail>({
  path: required(path),
  columns: required(listOf(columnSchema)),
  indexes: required(indexes),
  foreignKeys: required(
    listOf(
      record<ForeignKeySchema>({
        columnName: required(text),
        referencedTable: required(text),
        referencedPath: optional(referencedPath),
        referencedColumn: required(text),
      }),
    ),
  ),
  exclusionConstraints: optional(
    listOf(record<ExclusionConstraintSchema>({ name: required(text), definition: required(text) })),
  ),
});

/**
 * A tree answer, exactly one of its five forms, told apart by its keys. The frame reader reads shapes only: which form
 * answers which action is the host's answer reader's.
 */
const treeAnswer = oneOfRecords([
  form<TreeContainersAnswer>({
    containers: required(
      listOf(
        record<Container>({
          path: required(path),
          name: required(text),
          level: required(number),
          isSessionDefault: optional(boolean),
          kinds: optional(listOf(text)),
        }),
      ),
    ),
    needsConfiguration: optional(text),
  }),
  form<TreeCountAnswer>({ counts: required(mapOf(kindCount)) }),
  form<TreeListAnswer>({
    objects: required(
      listOf(
        record<DatabaseObject>({
          path: required(path),
          name: required(text),
          kind: required(text),
          status: optional(text),
          rowCount: optional(number),
          sizeBytes: optional(number),
          readRanges: optional(listOf(readRange)),
        }),
      ),
    ),
  }),
  form<TreeDescribeAnswer>({ detail: required(objectDetail) }),
  form<ObjectDetailBatch>({
    details: required(listOf(objectDetail)),
    truncated: optional(
      record<NonNullable<ObjectDetailBatch["truncated"]>>({ limit: required(number), reason: required(text) }),
    ),
  }),
]);

/** A readable source part. */
type ReadablePart = Extract<ObjectSourcePart, { readonly text: string }>;

const SOURCE_FORMS = Object.freeze<Record<ReadablePart["form"], true>>({ complete: true, partial: true });
const SOURCE_ORIGINS = Object.freeze<Record<ReadablePart["origin"], true>>({
  stored: true,
  regenerated: true,
  rendered: true,
});

const readOfferedEdit = record<Extract<ObjectPartEdit, { readonly offered: true }>>({ offered: required(exactlyTrue) });
const readRefusedEdit = record<Extract<ObjectPartEdit, { readonly offered: false }>>({
  offered: required(exactlyFalse),
  reason: required(text),
});

/** A part's edit: refused with its sentence where it has a `reason` key, offered otherwise. */
const partEdit: Reader = (item, pointer, found) => {
  (isPlainRecord(item) && Object.hasOwn(item, "reason") ? readRefusedEdit : readOfferedEdit)(item, pointer, found);
};

const readReadablePart = record<ReadablePart>({
  id: required(text),
  label: required(text),
  text: required(text),
  language: required(text),
  form: required(vocabulary(SOURCE_FORMS)),
  origin: required(vocabulary(SOURCE_ORIGINS)),
  truncated: optional(
    record<NonNullable<ReadablePart["truncated"]>>({ limit: required(number), reason: required(text) }),
  ),
  edit: optional(partEdit),
});
const readRefusedPart = record<
  Exclude<Extract<ObjectSourcePart, { readonly unavailable: string }>, { readonly statement: true }>
>({
  id: required(text),
  label: required(text),
  unavailable: required(text),
});
const readStatementPart = record<Extract<ObjectSourcePart, { readonly statement: true }>>({
  id: required(text),
  label: required(text),
  unavailable: required(text),
  statement: required(exactlyTrue),
});

/**
 * A source part, read as the form its keys name: the engine's statement where it has `unavailable` and `statement`
 * keys, the engine's sentence for a part it cannot read where it has `unavailable` alone, and a readable part
 * otherwise. So a text beside `unavailable` is a key the sentence's form cannot have. The frame reader reads shapes only:
 * an empty text, a sentence past its bound and a repeated id are the host's answer check's.
 */
const sourcePart: Reader = (item, pointer, found) => {
  const keys = isPlainRecord(item) ? Object.getOwnPropertyNames(item) : [];
  const reader = !keys.includes("unavailable")
    ? readReadablePart
    : keys.includes("statement")
      ? readStatementPart
      : readRefusedPart;
  reader(item, pointer, found);
};

const sourceRequest = record<SourceRequest>({ path: required(path), kind: required(text) });

/** A source document: its path, its kind and its parts, each read as its form (`sourcePart`). */
const sourceAnswer = record<ObjectSourceDocument>({
  path: required(path),
  kind: required(text),
  parts: required(listOf(sourcePart)),
});

const keyScanRequest = record<KeyScanRequest>({
  cursor: required(text),
  pattern: optional(text),
  count: required(number),
  level: optional(exactlyTrue),
  database: optional(number),
});

const READ_OUTCOME_SCOPES = Object.freeze<Record<NonNullable<KeyScanAnswer["readOutcome"]>["scope"], true>>({
  incomplete: true,
  unknown: true,
});

/**
 * A key scan page: its keys, a level page's folders, cursor, descriptors by key and total, whether it describes one node
 * of a clustered deployment, and what it skipped and could not establish.
 */
const keyScanAnswer = record<KeyScanAnswer>({
  keys: required(listOf(text)),
  prefixes: optional(listOf(text)),
  cursor: required(text),
  types: required(mapOf(text)),
  total: required(number),
  clustered: optional(boolean),
  skipped: optional(record<NonNullable<KeyScanAnswer["skipped"]>>({ count: required(number), reason: required(text) })),
  readOutcome: optional(
    record<NonNullable<KeyScanAnswer["readOutcome"]>>({
      scope: required(vocabulary(READ_OUTCOME_SCOPES)),
      endReason: required(text),
      provenLoss: optional(listOf(text)),
    }),
  ),
});

/**
 * A record read as the closed shape of one of `arms`, chosen by its own data member `key`, a text or a boolean, by its
 * text: a record without `key` is refused as `frame-key-missing` there, one whose `key` is an accessor or names no arm
 * as `frame-value-unreadable` there, and any other value at its pointer. The member is read by its own descriptor, so
 * a getter is never called.
 */
function byMember(key: string, arms: Readonly<Record<string, Reader>>): Reader {
  return (item, pointer, found) => {
    if (!isPlainRecord(item)) return unreadable(pointer, found);
    const read = readOwn(item, key);
    const at = pointerTo(pointer, key);
    if (read.kind === "absent") {
      found.push({ rule: "frame-key-missing", pointer: at, name: key });
      return;
    }
    const chosen = read.kind === "data" ? read.value : undefined;
    const name = typeof chosen === "string" || typeof chosen === "boolean" ? String(chosen) : undefined;
    if (name === undefined || !Object.hasOwn(arms, name)) return unreadable(at, found);
    arms[name](item, pointer, found);
  };
}

const EDIT_STRATEGIES = Object.freeze<Record<EditStrategy, true>>({
  "guarded-atomic-batch": true,
  "transactional-replace": true,
  "replace-in-place-statement": true,
  "replace-in-place-command": true,
  "alter-in-place": true,
  "temp-name-test-create": true,
});
const EDIT_CONSEQUENCE_CLASSES = Object.freeze<Record<EditConsequenceClass, true>>({
  "replaces-whole-container": true,
  "destroys-sibling-part": true,
  "destroys-overloads": true,
  "destroys-index": true,
  "destroys-comment": true,
  "forks-object": true,
  "transfers-security-principal": true,
  "changes-module-semantics": true,
});
const EDIT_REFUSAL_CLASSES = Object.freeze<Record<EditRefusalClass, true>>({
  identity: true,
  privilege: true,
  definition: true,
  guard: true,
  unsupported: true,
});
const REVISION_SCOPES = Object.freeze<Record<Extract<EditRevision, { readonly scope: string }>["scope"], true>>({
  server: true,
  connection: true,
});

/** An edit step's segment: the package's text or a range of the reader's text, by its `from`. */
const editSegment = byMember("from", {
  provider: record<Extract<EditSegment, { readonly from: "provider" }>>({
    from: required(text),
    text: required(text),
  }),
  user: record<Extract<EditSegment, { readonly from: "user" }>>({
    from: required(text),
    start: required(number),
    end: required(number),
  }),
});

const editStep = record<EditStep>({
  text: required(text),
  language: required(text),
  segments: required(listOf(editSegment)),
});

/** An edit unit: statements or one command, by its `medium`. */
const editUnit = byMember("medium", {
  statement: record<Extract<EditUnit, { readonly medium: "statement" }>>({
    medium: required(text),
    steps: required(listOf(editStep)),
  }),
  command: record<Extract<EditUnit, { readonly medium: "command" }>>({
    medium: required(text),
    name: required(text),
    arguments: required(listOf(text)),
    payload: required(editStep),
    trailing: optional(listOf(text)),
    payloadLabel: optional(text),
  }),
});

const editPin = byMember("mode", {
  asserted: record<Extract<EditSessionPin, { readonly mode: "asserted" }>>({
    mode: required(text),
    setting: required(text),
    value: required(text),
  }),
  pinned: record<Extract<EditSessionPin, { readonly mode: "pinned" }>>({
    mode: required(text),
    setting: required(text),
    value: required(text),
  }),
});

const editRevision = byMember("check", {
  guarded: record<Extract<EditRevision, { readonly check: "guarded" }>>({
    check: required(text),
    token: required(text),
    basis: required(text),
    scope: required(vocabulary(REVISION_SCOPES)),
  }),
  compared: record<Extract<EditRevision, { readonly check: "compared" }>>({
    check: required(text),
    token: required(text),
    basis: required(text),
    scope: required(vocabulary(REVISION_SCOPES)),
  }),
  unavailable: record<Extract<EditRevision, { readonly check: "unavailable" }>>({
    check: required(text),
    reason: required(text),
  }),
});

/** The revision an apply request hands back: an `unavailable` one carries no reason, the others as answered. */
const editApplyRevision = byMember("check", {
  guarded: record<Extract<EditApplyRevision, { readonly check: "guarded" }>>({
    check: required(text),
    token: required(text),
    basis: required(text),
    scope: required(vocabulary(REVISION_SCOPES)),
  }),
  compared: record<Extract<EditApplyRevision, { readonly check: "compared" }>>({
    check: required(text),
    token: required(text),
    basis: required(text),
    scope: required(vocabulary(REVISION_SCOPES)),
  }),
  unavailable: record<Extract<EditApplyRevision, { readonly check: "unavailable" }>>({ check: required(text) }),
});

const editConsequence = record<EditConsequence>({
  loses: required(vocabulary(EDIT_CONSEQUENCE_CLASSES)),
  fact: required(record<EditConsequence["fact"]>({ source: required(text), observed: required(text) })),
});

const editPosition = byMember("within", {
  user: record<Extract<EditPosition, { readonly within: "user" }>>({
    within: required(text),
    line: required(number),
    column: required(number),
  }),
  outside: record<Extract<EditPosition, { readonly within: "outside" }>>({ within: required(text) }),
  none: record<Extract<EditPosition, { readonly within: "none" }>>({ within: required(text) }),
});

const editRefusal = record<EditRefusal>({
  refusal: required(vocabulary(EDIT_REFUSAL_CLASSES)),
  sentence: required(text),
  code: optional(text),
  hint: optional(text),
  at: required(editPosition),
});

const editText = record<EditText>({
  text: required(text),
  language: required(text),
  truncated: optional(record<NonNullable<EditText["truncated"]>>({ limit: required(number), reason: required(text) })),
});

/** The address every edit request names: the object's path and kind, and the part's id. */
const EDIT_ADDRESS = { path: required(path), kind: required(text), partId: required(text) } as const;

/** An edit request, read as the closed shape of the action it names. */
const editRequest = byMember("action", {
  plan: record<EditPlanRequest>({ action: required(text), ...EDIT_ADDRESS, text: required(text) }),
  current: record<EditCurrentRequest>({ action: required(text), ...EDIT_ADDRESS }),
  apply: record<EditApplyRequest>({
    action: required(text),
    ...EDIT_ADDRESS,
    strategy: required(vocabulary(EDIT_STRATEGIES)),
    unit: required(editUnit),
    session: required(listOf(editPin)),
    revision: required(editApplyRevision),
    consequences: required(listOf(editConsequence)),
  }),
});

const editPlanAnswer = byMember("built", {
  true: record<Extract<EditPlanAnswer, { readonly built: true }>>({
    built: required(exactlyTrue),
    strategy: required(vocabulary(EDIT_STRATEGIES)),
    unit: required(editUnit),
    session: required(listOf(editPin)),
    revision: required(editRevision),
    consequences: required(listOf(editConsequence)),
    preimage: required(editText),
  }),
  false: record<Extract<EditPlanAnswer, { readonly built: false }>>({
    built: required(exactlyFalse),
    refusal: required(editRefusal),
  }),
});

const editApplyAnswer = byMember("outcome", {
  applied: record<Extract<EditApplyAnswer, { readonly outcome: "applied" }>>({
    outcome: required(text),
    revision: required(editRevision),
  }),
  "applied-with-collateral": record<Extract<EditApplyAnswer, { readonly outcome: "applied-with-collateral" }>>({
    outcome: required(text),
    lost: required(listOf(editConsequence)),
    revision: required(editRevision),
  }),
  "applied-elsewhere": record<Extract<EditApplyAnswer, { readonly outcome: "applied-elsewhere" }>>({
    outcome: required(text),
    undone: required(boolean),
    wrote: optional(text),
  }),
  conflict: byMember("conflict", {
    "object-changed": record<Extract<EditApplyAnswer, { readonly conflict: "object-changed" }>>({
      outcome: required(text),
      conflict: required(text),
      current: required(editText),
    }),
    "engine-refused-concurrent": record<Extract<EditApplyAnswer, { readonly conflict: "engine-refused-concurrent" }>>({
      outcome: required(text),
      conflict: required(text),
      sentence: required(text),
      code: optional(text),
    }),
  }),
  refused: record<Extract<EditApplyAnswer, { readonly outcome: "refused" }>>({
    outcome: required(text),
    refusal: required(editRefusal),
  }),
  interrupted: record<Extract<EditApplyAnswer, { readonly outcome: "interrupted" }>>({
    outcome: required(text),
    committed: required(vocabulary(Object.freeze({ unknown: true, "rolled-back": true }))),
    sentence: required(text),
  }),
});

/**
 * An edit answer, read as the form of the member that names it: a plan by its `built`, an apply outcome by its
 * `outcome`, and a current text by its `current` alone; a record with none of the three is refused at its pointer.
 */
const editAnswer: Reader = (item, pointer, found) => {
  const keys = isPlainRecord(item) ? Object.getOwnPropertyNames(item) : [];
  if (keys.includes("built")) return editPlanAnswer(item, pointer, found);
  if (keys.includes("outcome")) return editApplyAnswer(item, pointer, found);
  if (keys.includes("current")) return record<EditCurrentAnswer>({ current: required(editText) })(item, pointer, found);
  unreadable(pointer, found);
};

const MAINTENANCE_OPERATION_WORDS = Object.freeze<Record<MaintenanceRunRequest["operation"], true>>({
  vacuum: true,
  analyze: true,
  reindex: true,
  kill: true,
  optimize: true,
  check: true,
  compact: true,
  defragment: true,
  disarm: true,
  load: true,
  release: true,
});

const maintenanceOperation = vocabulary(MAINTENANCE_OPERATION_WORDS);

const maintenanceRunRequest = record<MaintenanceRunRequest>({
  operation: required(maintenanceOperation),
  target: optional(text),
  container: optional(text),
});

const readMaintenanceRunAnswer = record<MaintenanceRunAnswer>({
  success: required(boolean),
  executionTime: required(number),
  message: required(text),
  rows: optional(listOf(mapOf(anyValue))),
  fields: optional(listOf(text)),
});

/**
 * A maintenance run's answer: its rows each a record of codec values, keyed by its fields, which it carries whenever
 * it carries rows, so an answer with `rows` and no `fields` is refused as `frame-key-missing` at `fields`.
 */
const maintenanceRunAnswer: Reader = (item, pointer, found) => {
  readMaintenanceRunAnswer(item, pointer, found);
  if (isPlainRecord(item) && Object.hasOwn(item, "rows") && !Object.hasOwn(item, "fields")) {
    found.push({ rule: "frame-key-missing", pointer: pointerTo(pointer, "fields"), name: "fields" });
  }
};

/**
 * The path of the object a maintenance preview reads, container levels first and the object last, so an empty path,
 * which names no object, is refused at its pointer.
 */
const objectPath: Reader = (item, pointer, found) => {
  if (Array.isArray(item) && item.length === 0) return unreadable(pointer, found);
  path(item, pointer, found);
};

const maintenancePreviewRequest = record<MaintenancePreviewRequest>({
  operation: required(maintenanceOperation),
  path: required(objectPath),
});

const maintenancePreview = record<MaintenancePreview>({
  summary: required(text),
  facts: required(listOf(record<MaintenanceFact>({ label: required(text), value: required(text) }))),
  refusal: optional(text),
  note: optional(text),
});

/** The closed shape of each monitoring panel request, by the panel it names. */
const PANEL_REQUESTS = Object.freeze<{ readonly [Panel in MonitoringPanel]: Reader }>({
  overview: record<MonitoringOverviewRequest>({
    panel: required(vocabulary<MonitoringOverviewRequest["panel"]>(Object.freeze({ overview: true }))),
  }),
  performance: record<MonitoringPerformanceRequest>({
    panel: required(vocabulary<MonitoringPerformanceRequest["panel"]>(Object.freeze({ performance: true }))),
  }),
  slowQueries: record<MonitoringSlowQueriesRequest>({
    panel: required(vocabulary<MonitoringSlowQueriesRequest["panel"]>(Object.freeze({ slowQueries: true }))),
    limit: required(number),
  }),
  activeSessions: record<MonitoringActiveSessionsRequest>({
    panel: required(vocabulary<MonitoringActiveSessionsRequest["panel"]>(Object.freeze({ activeSessions: true }))),
    limit: required(number),
  }),
  tables: record<MonitoringTablesRequest>({
    panel: required(vocabulary<MonitoringTablesRequest["panel"]>(Object.freeze({ tables: true }))),
    schema: optional(text),
  }),
  indexes: record<MonitoringIndexesRequest>({
    panel: required(vocabulary<MonitoringIndexesRequest["panel"]>(Object.freeze({ indexes: true }))),
    schema: optional(text),
  }),
  storage: record<MonitoringStorageRequest>({
    panel: required(vocabulary<MonitoringStorageRequest["panel"]>(Object.freeze({ storage: true }))),
  }),
});

/**
 * A monitoring panel request, read as the closed shape of the panel it names: a record whose `panel` is the data value
 * of one of the panels is read as that panel's request, which refuses a member of another panel as a key it does not
 * define. A record without `panel` is refused as `frame-key-missing` there, and one whose `panel` is an accessor or no
 * panel as `frame-value-unreadable` there; any other value is refused at its pointer. The `panel` is read by its own
 * descriptor, so a getter is never called.
 */
const panelRequest: Reader = (item, pointer, found) => {
  if (!isPlainRecord(item)) return unreadable(pointer, found);
  const read = readOwn(item, "panel");
  const at = pointerTo(pointer, "panel");
  if (read.kind === "absent") {
    found.push({ rule: "frame-key-missing", pointer: at, name: "panel" });
    return;
  }
  const word = read.kind === "data" ? read.value : undefined;
  if (typeof word !== "string" || !Object.hasOwn(PANEL_REQUESTS, word)) return unreadable(at, found);
  PANEL_REQUESTS[word as MonitoringPanel](item, pointer, found);
};

const SESSION_ACTIVITIES = Object.freeze<Record<SessionActivity, true>>({
  active: true,
  idle: true,
  "idle-in-transaction": true,
  waiting: true,
  other: true,
});

/** The form of the panel answer whose one key is `Panel`. */
type PanelAnswerOf<Panel extends MonitoringPanel> = Extract<MonitoringPanelAnswer, Readonly<Record<Panel, unknown>>>;

/**
 * A monitoring panel answer, exactly one of its seven forms, each with one key, the panel's own, told apart by it. The
 * frame reader reads shapes only: which form answers which panel is the host's answer reader's.
 */
const panelAnswer = oneOfRecords([
  form<PanelAnswerOf<"overview">>({
    overview: required(
      record<DatabaseOverview>({
        version: required(text),
        uptime: required(text),
        startTime: optional(timestamp),
        activeConnections: optional(number),
        maxConnections: required(number),
        databaseSize: required(text),
        databaseSizeBytes: optional(number),
        tableCount: required(number),
        tableCountSampledFrom: optional(text),
        indexCount: required(number),
      }),
    ),
  }),
  form<PanelAnswerOf<"performance">>({
    performance: required(
      record<PerformanceMetrics>({
        cacheHitRatio: optional(number),
        cacheHitAdvice: optional(text),
        transactionsPerSecond: optional(number),
        queriesPerSecond: optional(number),
        bufferPoolUsage: optional(number),
        deadlocks: optional(number),
        checkpointWriteTime: optional(text),
      }),
    ),
  }),
  form<PanelAnswerOf<"slowQueries">>({
    slowQueries: required(
      listOf(
        record<SlowQueryStats>({
          queryId: optional(text),
          query: required(text),
          calls: required(number),
          totalTime: required(number),
          avgTime: required(number),
          minTime: optional(number),
          maxTime: optional(number),
          rows: required(number),
          sharedBlksHit: optional(number),
          sharedBlksRead: optional(number),
        }),
      ),
    ),
  }),
  form<PanelAnswerOf<"activeSessions">>({
    activeSessions: required(
      listOf(
        record<ActiveSessionDetails>({
          pid: required(textOrNumber),
          user: required(text),
          database: required(text),
          applicationName: optional(text),
          clientAddr: optional(text),
          state: required(text),
          activity: optional(vocabulary(SESSION_ACTIVITIES)),
          query: required(text),
          queryStart: optional(timestamp),
          duration: required(text),
          durationMs: required(number),
          waitEventType: optional(text),
          waitEvent: optional(text),
          blocked: optional(boolean),
          terminable: optional(boolean),
        }),
      ),
    ),
  }),
  form<PanelAnswerOf<"tables">>({
    tables: required(
      listOf(
        record<TableStats>({
          schemaName: required(text),
          tableName: required(text),
          rowCount: optional(number),
          liveRowCount: optional(number),
          deadRowCount: optional(number),
          tableSize: optional(text),
          tableSizeBytes: optional(number),
          indexSize: optional(text),
          indexSizeBytes: optional(number),
          totalSize: required(text),
          totalSizeBytes: required(number),
          lastVacuum: optional(timestamp),
          lastAnalyze: optional(timestamp),
          bloatRatio: optional(number),
        }),
      ),
    ),
  }),
  form<PanelAnswerOf<"indexes">>({
    indexes: required(
      listOf(
        record<IndexStats>({
          schemaName: required(text),
          tableName: required(text),
          indexName: required(text),
          indexType: optional(text),
          columns: required(listOf(text)),
          isUnique: required(boolean),
          isPrimary: required(boolean),
          indexSize: required(text),
          indexSizeBytes: optional(number),
          scans: required(number),
          usageRatio: optional(number),
        }),
      ),
    ),
  }),
  form<PanelAnswerOf<"storage">>({
    storage: required(
      listOf(
        record<StorageStats>({
          name: required(text),
          location: optional(text),
          size: required(text),
          sizeBytes: required(number),
          usagePercent: optional(number),
          walSize: optional(text),
          walSizeBytes: optional(number),
        }),
      ),
    ),
  }),
]);

const poolStats = record<PoolStats>({
  total: required(number),
  idle: required(number),
  active: required(number),
  waiting: required(number),
  max: optional(number),
});

const testConnectionCheck = record<TestConnectionCheckAnswer>({
  cautions: required(listOf(record<CheckCaution>({ text: required(text), id: optional(text) }))),
});

const health = record<HealthInfo>({
  activeConnections: optional(number),
  databaseSize: required(text),
  cacheHitRatio: required(text),
  slowQueries: required(
    listOf(record<SlowQuery>({ query: required(text), calls: required(number), avgTime: required(text) })),
  ),
  activeSessions: required(
    listOf(
      record<ActiveSession>({
        pid: required(textOrNumber),
        user: required(text),
        database: required(text),
        state: required(text),
        query: required(text),
        duration: required(text),
      }),
    ),
  ),
  uptime: optional(text),
  description: optional(text),
  roundTripMs: optional(number),
});

/** One value of a connection field: a string, a number, a boolean or a list of strings. */
const connectionValue: Reader = (item, pointer, found) => {
  if (Array.isArray(item)) listOf(text)(item, pointer, found);
  else if (typeof item !== "string" && typeof item !== "number" && typeof item !== "boolean") {
    unreadable(pointer, found);
  }
};

const field = optional(connectionValue);

/**
 * A field an engine declares for itself, keyed by a name of the manifest's `declaredFieldName` form, read as a
 * connection value beside the contract's fields: the open context carries each one the connection sets.
 */
const DECLARED_CONNECTION_FIELDS: OtherKeys = Object.freeze({
  name: /^[a-z][A-Za-z0-9]{0,63}$/,
  reader: connectionValue,
});

/** The values of the contract's connection fields, keyed by field name, every one optional. */
const CONNECTION = Object.freeze<ShapeOf<ContractFieldValues>>({
  host: field,
  port: field,
  connectionString: field,
  allowInsecureAuth: field,
  user: field,
  password: field,
  privateKey: field,
  privateKeyPassphrase: field,
  database: field,
  warehouse: field,
  apiPath: field,
  schema: field,
  role: field,
});

const callContext = record<ContextData<CallContext>>({ deadline: required(number), studioVersion: optional(text) });

const openContext = record<ContextData<OpenContext>>({
  deadline: required(number),
  studioVersion: optional(text),
  engine: required(text),
  connectionId: required(text),
  seedId: optional(text),
  connection: required(record<ContractFieldValues>(CONNECTION, DECLARED_CONNECTION_FIELDS)),
  serverLevel: optional(exactlyTrue),
  tunnelFarEnd: optional(record<TunnelFarEnd>({ host: required(text), port: required(number) })),
  tunnelRoute: optional(text),
  admittedFile: optional(text),
  // A record keyed by the engine's own host path field names, each an admitted path (`AdmittedHostPaths`).
  admittedHostPaths: optional(mapOf(text)),
  agentReadRoots: optional(listOf(text)),
  stateDirectory: optional(text),
  tls: optional(
    record<TlsSettings>({
      mode: required(vocabulary(TLS_MODES)),
      caCert: optional(text),
      clientCert: optional(text),
      clientKey: optional(text),
      rejectUnauthorized: optional(boolean),
    }),
  ),
  egress: required(
    record<EgressDecision>({ blocksPrivateHosts: required(boolean), source: required(vocabulary(EGRESS_SOURCES)) }),
  ),
  trust: required(record<TrustMaterial>({ certificates: required(listOf(text)) })),
  policy: required(
    record<OpenPolicy>({
      readOnly: required(boolean),
      sendsStatements: required(boolean),
      allowExternalFileAccess: required(boolean),
      refuseWrites: required(boolean),
      managed: required(boolean),
      literalSeedFile: required(boolean),
    }),
  ),
  pool: optional(
    record<PoolSettings>({
      min: required(number),
      max: required(number),
      idleTimeout: required(number),
      acquireTimeout: required(number),
    }),
  ),
  timezone: optional(text),
  statementTimeoutMs: optional(value(isStatementTimeout)),
  operatorQueryTimeoutMs: optional(value(isStatementTimeout)),
});

const openAnswer = record<OpenAnswerFrame>({
  serverVersion: optional(text),
  refine: optional(anyValue),
  engineUser: optional(text),
  cautions: optional(anyValue),
});

const executeRequest = record<ExecuteRequest>({
  statement: required(text),
  runId: optional(text),
  params: optional(listOf(anyValue)),
  page: required(
    eitherRecord<Extract<PageBound, { limit: number }>, Extract<PageBound, { unlimited: true }>>(
      { limit: required(number), offset: required(number) },
      { unlimited: required(exactlyTrue) },
    ),
  ),
  scope: optional(text),
  transaction: optional(exactlyTrue),
  readOnly: optional(
    record<ReadOnlyExecute>({
      budget: required(record<ReadBudget>({ maxRows: required(number), maxBytes: required(number) })),
      mode: optional(vocabulary(READ_ONLY_MODE_WORDS)),
    }),
  ),
  plan: optional(exactlyTrue),
});

const column = record<Column>({
  name: required(text),
  type: optional(text),
  vector: optional(
    record<VectorColumnShape>({
      kind: required(vocabulary(VECTOR_KINDS)),
      dtype: required(vocabulary(VECTOR_DTYPES)),
      dimension: required(nullable(number)),
      sparseEncoding: optional(vocabulary(SPARSE_ENCODINGS)),
    }),
  ),
});

const executeAnswer = record<ExecuteAnswerFrame>({
  results: required(
    listOf(
      record<ResultDescriptor>({
        result: required(text),
        columns: required(listOf(column)),
        rowCount: optional(number),
        sparseRows: optional(exactlyTrue),
      }),
    ),
  ),
  warnings: required(
    listOf(record<Warning>({ message: required(text), code: optional(textOrNumber), severity: optional(text) })),
  ),
  executionTimeMs: required(number),
  pageApplied: required(boolean),
  boundApplied: optional(exactlyTrue),
  sessionState: optional(vocabulary(SESSION_STATE_WORDS)),
});

const agentReadingRequest = record<AgentReadingRequest>({
  reading: required(text),
  input: required(mapOf(text)),
  maxRows: required(number),
  maxBytes: required(number),
});

/** A reader of exactly `word`, the kind of the one form of a union `byMember` chose by it. */
const exactly = (word: string): Reader => value((item) => item === word);

/**
 * An agent reading answer, read as the closed shape of the form its `kind` names: its columns and its rows, each row a
 * list of values in the codec's domain; a refusal's code; or the reading's over-ceiling. Whether the rows are one cell
 * for each column, at most the request's maxRows, and the code one the reading declares is `checkAgentReadingAnswer`'s.
 */
const agentReadingAnswer = byMember("kind", {
  rows: record<Extract<AgentReadingAnswer, { kind: "rows" }>>({
    kind: required(exactly("rows")),
    columns: required(listOf(column)),
    rows: required(listOf(listOf(anyValue))),
  }),
  refused: record<Extract<AgentReadingAnswer, { kind: "refused" }>>({
    kind: required(exactly("refused")),
    code: required(text),
  }),
  "over-ceiling": record<Extract<AgentReadingAnswer, { kind: "over-ceiling" }>>({
    kind: required(exactly("over-ceiling")),
  }),
});

/** The reader of each part of each call's frame, typed so every part `FrameShapes` names has one. */
const READERS = Object.freeze<{
  readonly [Call in ServedCall]: { readonly [Part in keyof FrameShapes[Call]]: Reader };
}>({
  open: { context: openContext, answer: openAnswer },
  close: { context: callContext },
  health: { context: callContext, answer: health },
  "console.execute": { context: callContext, request: executeRequest, answer: executeAnswer },
  "console.cancel": {
    context: callContext,
    request: record<CancelRequest>({ runId: required(text) }),
    answer: record<CancelAnswer>({ cancelled: required(boolean) }),
  },
  "console.endScope": {
    context: callContext,
    request: record<EndScopeRequest>({ scope: required(text) }),
    answer: record<EndScopeAnswer>({ openTransaction: required(vocabulary(OPEN_TRANSACTIONS)) }),
  },
  "console.transaction": {
    context: callContext,
    request: transactionRequest,
    answer: record<TransactionAnswer>({
      sessionState: required(vocabulary(SESSION_STATE_WORDS)),
      stateReported: optional(boolean),
    }),
  },
  "objects.tree": { context: callContext, request: treeRequest, answer: treeAnswer },
  "objects.source": { context: callContext, request: sourceRequest, answer: sourceAnswer },
  "objects.keyScan": { context: callContext, request: keyScanRequest, answer: keyScanAnswer },
  "objects.edit": { context: callContext, request: editRequest, answer: editAnswer },
  "maintenance.run": { context: callContext, request: maintenanceRunRequest, answer: maintenanceRunAnswer },
  "maintenance.preview": { context: callContext, request: maintenancePreviewRequest, answer: maintenancePreview },
  "monitoring.panel": { context: callContext, request: panelRequest, answer: panelAnswer },
  "monitoring.poolStats": { context: callContext, answer: poolStats },
  "testConnection.check": { context: callContext, answer: testConnectionCheck },
  "agent.reading": { context: callContext, request: agentReadingRequest, answer: agentReadingAnswer },
  "result.next": {
    request: record<BatchLimitData>({ maxRows: required(number), maxBytes: required(number) }),
    answer: record<RowBatchFrame>({
      rows: required(listOf(listOf(anyValue))),
      done: required(boolean),
      absent: optional(listOf(listOf(number))),
    }),
  },
  "result.close": {},
});

/**
 * Every way `value`, a decoded part of `call`'s frame, is not the closed shape of its type, each a refusal naming the
 * rule, the call, the part and a JSON Pointer into the part, in the order the value is read. A getter is never called,
 * and no refusal carries a value of the frame.
 */
export function readFrame<Call extends ServedCall>(
  call: Call,
  part: FramePartOf<Call>,
  value: unknown,
): readonly FrameRefusal[] {
  const readers: Readonly<Record<string, Reader>> = READERS[call];
  const found: Found[] = [];
  readers[part](value, "", found);
  return found.map(({ rule, pointer, name }) =>
    name === undefined ? { rule, call, part, pointer } : { rule, call, part, pointer, name },
  );
}
