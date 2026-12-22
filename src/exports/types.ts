// src/exports/types.ts
// Re-export all public types for npm consumers
export type {
  ConnectionEnvironment,
  SSLMode,
  SSLConfig,
  SSHTunnelConfig,
  DatabaseConnection,
  ColumnSchema,
  IndexSchema,
  ForeignKeySchema,
  ExclusionConstraintSchema,
  JsonCellText,
  QueryPagination,
  QueryResult,
  QueryResultSet,
  QueryWarning,
  QueryTab,
  QueryHistoryItem,
  SavedQuery,
  SchemaSnapshot,
  SavedChartConfig,
  AggregationType,
  DateGrouping,
} from "../lib/types";

// Also export provider types
export type {
  ProviderCapabilities,
  ProviderLabels,
  CreateTableSpec,
  MaintenanceOperationSpec,
  MaintenancePreview,
} from "../lib/db/types";

/**
 * The server-side execution context the provider factories take (a non-admin user's file access).
 *
 * Exported because an ABSENT context denies file access: `createDatabaseProvider` and `getOrCreateProvider` called
 * without one open a provider whose engine reads the posture with file access denied.
 * Pass `{ allowExternalFileAccess: true }` as the third argument for the full editor reach.
 * `getOrCreateProvider` takes the narrower `EditorExecutionContext` and refuses a `readOnly`.
 */
export type { EditorExecutionContext, ProviderExecutionContext } from "../lib/db/types";

/**
 * The verdict a host's server answers with `readStatementVerdict` of `@libredb/studio/providers`, and the typed ask a
 * verdict of `confirm` carries, which the published `QuerySafetyDialog`'s `typedConfirmation` prop takes too.
 */
export type { StatementVerdict, TypedConfirmation } from "../lib/editor/statement-analysis";

// The vector column declaration a result carries (`QueryResult.vectorColumns`, `WorkspaceQueryResult.vectorColumns`)
export type { VectorColumn, VectorKind, VectorDType, SparseEncoding } from "../lib/db/vector/types";

/**
 * The shape a consumer of `StudioWorkspaceProps.onSchemaFetch` returns (#789).
 *
 * Exported because the prop's type names it: a host that types its own schema reader has to be
 * able to name what it returns. `kind` and `path` are REQUIRED on it as of the major that
 * deleted `TableSchema`: every entry now comes from the object surface, and a host reading its
 * own catalog has to say what each entry is and where it lives rather than handing over a
 * qualified name for this package to split.
 *
 * `StoredObject` is the same shape with those two optional, and it is what `SchemaSnapshot`
 * holds, because a snapshot written before the object model cannot have them.
 */
export type { DetailedObject, StoredObject } from "../lib/db/detailed-object";

/**
 * The data profile of one object, what a host's server answers with `readObjectProfile` of `@libredb/studio/providers`
 * and the embedded workspace's `WorkspaceObjectReader.readObjectProfile` answers, and one column's figures in it.
 */
export type { ColumnProfile, ProfileData } from "../lib/export/data-profile";

/**
 * What an AI schema description is written from: the input of the embedded workspace's
 * `StudioWorkspaceProps.onDescribeSchema`, and of `describeSchema` of `@libredb/studio/providers`, which answers it.
 */
export type { SchemaDescriptionInput } from "../lib/ai/describe-schema";

// The container-aware object model (#789)
export type {
  ObjectRole,
  ObjectKindSpec,
  ContainerLevelSpec,
  Container,
  KindRowAction,
  DatabaseObject,
  ObjectReadRange,
  KindCount,
  ObjectDetail,
  ObjectDetailBatch,
  ObjectSourceForm,
  ObjectSourceOrigin,
  ObjectSourcePart,
  ObjectSourceDocument,
  ObjectRequestForm,
  ObjectRequestColumn,
  ObjectRequestInput,
  ObjectProfileInput,
  SqlWritingAnswer,
  SqlWritingInput,
  ObjectPartEdit,
  ObjectEditStrategy,
  ObjectEditSegment,
  ObjectEditStep,
  ObjectEditUnit,
  ObjectEditSessionPin,
  ObjectEditRevision,
  ObjectEditCatalogFact,
  ObjectEditConsequenceClass,
  ObjectEditConsequence,
  ObjectEditPlan,
  ObjectEditPreimage,
  ObjectEditRefusalClass,
  ObjectEditPosition,
  ObjectEditRefusal,
  ObjectEditBuild,
  ObjectEditCurrentText,
  ObjectEditOutcome,
  ObjectEditRequest,
} from "../lib/db/types";
