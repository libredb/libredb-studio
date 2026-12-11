/**
 * The provider contract's calls (CONTRACT.md, "5. Calls"): the shapes of the mandatory calls, the
 * optional console facets, the optional object facets, the optional maintenance facets, the optional monitoring facets
 * and the optional Test Connection check, the contexts the host passes them, with `READ_ROOTS_MAX` and
 * `READ_ROOT_MAX_CHARACTERS`, the bounds of the read roots an open is handed, `defineProvider` and `checkProviderModule`, which make and check the
 * record a package's entry default-exports, the function table's slots `FUNCTION_TABLE_SLOTS` with
 * `readFunctionSlots`, the reader of the names an engine states there, and `checkFunctionAnswer`, which holds what a
 * function Studio calls answered to its slot's form and bound, the forms of a plan's three functions
 * (`PlanStatementFunction` answering a `PlanStatementAnswer`, `PlanRenderFunction` and `PlanSummaryFunction`) and the
 * bounds of their answers (`PLAN_STATEMENT_SLACK_BYTES`, `PLAN_DECLINE_MAX_CHARACTERS`, `PLAN_STEPS_MAX`,
 * `PLAN_DEPTH_MAX`, `PLAN_LABEL_MAX_CHARACTERS`, `PLAN_DETAIL_MAX_CHARACTERS`, `PLAN_RAW_MAX_BYTES`,
 * `PLAN_FINDINGS_MAX`, `PLAN_INSIGHTS_MAX`, `PLAN_PROCESSED_MAX_CHARACTERS`), `dialectRequestArguments`, the arguments
 * Studio hands a dialect's request function (`DialectRequestFunction`): the object's path, its columns' names and
 * types (`DialectRequestColumn`) and its scope (`DialectRequestScope`): whether the path names one key, the object's
 * readable pieces and the connection's read-only mode, the forms of the SQL writing functions of its own a package's
 * engine may name (`TypedLiteralFunction` answering a `TypedLiteralAnswer`, `DeclareFromSampleFunction`,
 * `BoundEditFunction`, `CreateTableKeyClauseFunction`) and the bounds of their answers and of a migration function's (`SQL_LITERAL_MAX_BYTES`,
 * `SQL_UNWRITABLE_MAX_CHARACTERS`, `SQL_DECLARED_TYPE_MAX_CHARACTERS`, `SQL_DDL_TEXT_MAX_BYTES`,
 * `SQL_DDL_STATEMENTS_MAX`), `dialectRowActionArguments`, the arguments Studio hands a
 * dialect's row action function (`DialectRowActionFunction`): the object's path, the action's id and its scope
 * (`DialectRowActionScope`): the object's kind and the connection's read-only mode, `testDataRequestArguments`, the
 * arguments Studio hands Generate Test Data's function (`TestDataRequestFunction`): the object's path, its columns, its
 * scope (`TestDataRequestScope`): the row count, bounded by `TEST_DATA_ROWS_MAX`, the unique columns and the
 * connection's read-only mode, and Studio's value writer (`TestDataValueWriter`), `envReader`, the declared
 * environment behind `ctx.env`, `SocketEgress`, the host's socket egress service behind `ctx.socketEgress` and an open's `ctx.metadataEgress`,
 * `ReadAllowance`, the host's billed-read allowance service
 * behind `ctx.readAllowance`, and the host's
 * checks of a call: `checkExecuteRequest`, which refuses a request field the session does not honour,
 * `checkReadOnlyRequest`, which refuses a read-only execute to a session not opened for one and any other execute to
 * one that is,
 * `checkConsoleFacet`, `checkObjectsFacet`, `checkMaintenanceFacet`, `checkMonitoringFacet` and
 * `checkTestConnectionFacet`, which refuse a console, object, maintenance, monitoring or Test Connection facet the
 * session does not offer, `checkMaintenanceRunRequest` and
 * `checkMaintenancePreviewRequest`, which refuse a maintenance request the session's maintenance does not take,
 * `checkEditRequest`, which refuses an object edit request naming a kind the session's object model does not state
 * accepts source edits or a path it does not admit,
 * `checkMonitoringPanelRequest`, which refuses a panel the session's engine does not offer and a limit outside its
 * list's bound, `checkTreeRequest`, which refuses a tree request naming a level or a kind the session's object model
 * does not state, `checkSourceRequest`, which refuses a source request naming a kind the model states without source
 * or a path deeper than it admits, `checkKeyScanRequest`, which refuses a key scan request whose cursor, pattern,
 * count, level or database the engine's key scan shape does not admit, `checkTransactionAnswer` and `checkTransactionStatement`, which refuse a session
 * state a transaction call or a statement inside the transaction answered that the host cannot read,
 * `checkExecuteAnswer`, which refuses a member of an execute answer the host reads that is not of the SDK's type there,
 * `checkTreeAnswer`, which refuses a tree answer that is not its action's form, `checkSourceAnswer`, which refuses a
 * source answer that is not the SDK's closed source document, `checkKeyScanAnswer`, which refuses a key scan page that
 * is not the SDK's `KeyScanAnswer` for its request and the engine's key scan shape, `isKeyScanCursor`, the one reading
 * of a key scan cursor in a shape's spelling both checks share, with `KEY_SCAN_OPAQUE_CURSOR_MAX_LENGTH`, the most
 * characters an opaque cursor holds, `checkPanelAnswer`, `checkPoolStatsAnswer`,
 * `checkHealthAnswer`, `checkMaintenanceRunAnswer`, `checkMaintenancePreviewAnswer`, `checkCancelAnswer` and
 * `checkEndScopeAnswer`, which refuse a monitoring panel, pool statistics, health, maintenance run, maintenance
 * preview, cancel or end of scope answer outside the SDK's type, each answering the answer itself, typed, where it refuses nothing
 * (`AnswerCheck`), and each holding every list to its bound, `ANSWER_LIST_MAX`, the source bounds `SOURCE_PART_LIMIT`
 * and `SOURCE_CHARACTER_LIMIT` with the bound helper `applySourceBound`, its sentence `sourceBoundTruncationReason`, and
 * `boundSourceAnswer`, the host's cut of a source answer, `checkRefinement` and `sessionCalls`, which narrow a session's
 * calls by the refinement `open` answers, `sessionMaintenance`, which narrows a session's maintenance by the placements its
 * server accepts, `runsStatementsOnHostThread`, which reads whether the refinement states that the session's statements
 * run on the host's own thread, `sessionExplainFormat`, which reads the explain format the refinement states against the
 * ones its engine declares (`declaredExplainFormats`), and `freezeContext` and `freezeData`, which deep-freeze the contexts and requests the host passes;
 * and the byte budgets of a result, `BATCH_MAX_BYTES` and `PAGE_MAX_BYTES`, with `encodedRowBytes`, the row measure,
 * `rowsSource`, a batch holder for rows already in memory, and `sparseRowsSource`, its twin for a result that states
 * sparse rows, whose absent cell is a member a row lacks, and `pumpPage`, the host's pump that cuts a page by size and
 * hands each pull its own row measure, so each row is measured once; and a call's deadline: `deadlineSignal`, the
 * signal that aborts at it, `checkCallStart`, which refuses a call that would start after its deadline passed or its
 * signal aborted, and `awaitWithin`, the host's wait on an answer, ended by that signal, which hands an abandoned
 * answer's late outcome to the host; and `cleanupContext`, the context of a cleanup call of its own,
 * `CLEANUP_DEADLINE_MS` ahead; and `DEFAULT_CONNECT_BUDGET_MS`, how long the host waits for an open of an engine that
 * declares no connect budget of its own; and `isStatementTimeout`, the one range check of the statement timeout an open
 * may be handed; and the metadata-only answer mode: `projectMetadata`, which
 * builds a metadata-only answer's rows from a projection's reads, each cell held to its column's kind,
 * `declareMetadataOnly`, the statement of a set of projections without their readers, and the host's hold of a
 * package's read-only answer to its declaration's `safeguards.metadataOnly` by the same kind rules,
 * `checkMetadataOnlyColumns`, which answers the stated operation an answer's first result's columns are, and
 * `checkMetadataOnlyRows`, which reads a page's cells against that operation's kinds; and an open's cautions:
 * `checkOpenCautions`, which reads the cautions an open answered against the ones its engine declares,
 * and `cautionText`, which writes a named caution's declared sentence with its counts; and a Test Connection check's
 * answer: `checkTestConnectionAnswer`, which reads it into Studio's own frozen copy within its bounds,
 * `CHECK_CAUTIONS_MAX` and `CHECK_CAUTION_TEXT_MAX`, and `TEST_CONNECTION_CHECK_BUDGET_MS`, how long Studio waits for
 * a check at most; and an object edit's answer: `checkEditAnswer`, which reads a plan, a current text or an apply
 * outcome into Studio's own frozen copy, its steps held to the request's text, within the edit's bounds,
 * `EDIT_CHARACTER_LIMIT` and `EDIT_PLAN_EXECUTABLE_LIMIT`, the latter measured by `editUnitExecutableLength`; and a
 * curated reading's call: `checkAgentFacet`, which refuses an agent facet the session does not offer,
 * `checkAgentReadingSession`, which refuses one asked on a session not opened read-only to be sent statements,
 * `checkAgentReadingRequest`, which refuses a request naming a reading the session's engine does not state or an input
 * outside the reading's fields, and `checkAgentReadingAnswer`, which reads the answer by its closed forms, its columns
 * bounded by `AGENT_READING_COLUMNS_MAX` and its rows past the request's maxRows read as over-ceiling; and a
 * recommendation card: `readAgentCardValues`, the one reader of the values written for a card's fields, refusing by
 * `AGENT_CARD_VALUE_RULES` at a path (`agentCardValueSentence`), `fieldValueFault`, the rule of one value it shares
 * with the reading request's check, `agentCardArguments`, what Studio hands the card's check (`AgentCardChecker`, its
 * answer at most `CARD_CHECK_REFUSALS_MAX` refusals), `agentCardLeafPaths`, the paths a check's refusal may name, and
 * `declaredCardCheck`, which reads a check's answer against the codes and leaves its card declares.
 */
export {
  AGENT_CARD_VALUE_RULES,
  type AgentCardValueRefusal,
  type AgentCardValueRule,
  type AgentCardValuesRead,
  agentCardArguments,
  agentCardLeafPaths,
  agentCardValueSentence,
  type DeclaredCardCheck,
  type DeclaredCardRefusal,
  declaredCardCheck,
  readAgentCardValues,
} from "./agent-card";
export {
  checkProviderModule,
  DEFINITION_REFUSAL_RULES,
  type DefinitionRefusal,
  type DefinitionRefusalRule,
  defineProvider,
  definitionRefusalSentence,
  ProviderDefinitionError,
} from "./define-provider";
export {
  awaitWithin,
  CLEANUP_DEADLINE_MS,
  checkCallStart,
  cleanupContext,
  DEFAULT_CONNECT_BUDGET_MS,
  deadlineSignal,
  isStatementTimeout,
  type LateOutcome,
} from "./deadline";
export {
  AGENT_READING_COLUMNS_MAX,
  ANSWER_LIST_MAX,
  type AnswerCheck,
  checkAgentReadingAnswer,
  checkCancelAnswer,
  checkEndScopeAnswer,
  checkExecuteAnswer,
  checkHealthAnswer,
  checkKeyScanAnswer,
  isKeyScanCursor,
  KEY_SCAN_OPAQUE_CURSOR_MAX_LENGTH,
  checkMaintenancePreviewAnswer,
  checkMaintenanceRunAnswer,
  checkPanelAnswer,
  checkPoolStatsAnswer,
  checkSourceAnswer,
  checkTreeAnswer,
} from "./answers";
export { cautionText, checkOpenCautions, type NamedCaution, type OpenCautionsCheck } from "./cautions";
export type { SocketEgress } from "./egress";
export { type EnvReader, envReader, UndeclaredEnvironmentError } from "./env";
export {
  type AgentCardCheck,
  type AgentCardCheckRefusal,
  type AgentCardChecker,
  type AgentCardValues,
  type AnsweredFunctionSlot,
  CAPTURE_NAME_MAX_CHARACTERS,
  CAPTURE_TEXT_MAX_CHARACTERS,
  CARD_CHECK_REFUSALS_MAX,
  checkFunctionAnswer,
  COMPOSED_STATEMENT_MAX_BYTES,
  CONFIRMATION_REFUSAL_MAX_CHARACTERS,
  CONFIRMATION_TARGET_MAX_CHARACTERS,
  CONFIRMATION_TARGETS_MAX,
  CONFIRMATION_TEXT_MAX_BYTES,
  CONFIRMATION_TYPED_TEXT_MAX_CHARACTERS,
  type ConfirmationReader,
  type ConfirmationReading,
  type ConfirmationTypedAsk,
  CONNECTION_IMPORT_ANSWER_MAX_CHARACTERS,
  CONNECTION_IMPORT_ENTRIES_MAX,
  CONNECTION_IMPORT_FIELDS_MAX,
  CONNECTION_IMPORT_NAME_MAX_CHARACTERS,
  CONNECTION_IMPORT_NOTICES_MAX,
  CONNECTION_IMPORT_REFUSALS_MAX,
  CONNECTION_IMPORT_SENTENCE_MAX_CHARACTERS,
  CONNECTION_IMPORT_TEXT_MAX_BYTES,
  CONNECTION_IMPORT_VALUE_MAX_CHARACTERS,
  type ConnectionImportAnswer,
  type ConnectionImportEntry,
  type ConnectionImportReader,
  type ConnectionImportSsl,
  CONNECTION_PASTE_FIELDS_MAX,
  CONNECTION_PASTE_SENTENCE_MAX_CHARACTERS,
  CONNECTION_PASTE_SENTENCES_MAX,
  CONNECTION_PASTE_TEXT_MAX_BYTES,
  CONNECTION_PASTE_VALUE_MAX_CHARACTERS,
  type ConnectionPasteReader,
  type BoundEditFunction,
  type CreateTableKeyClauseFunction,
  type DeclareFromSampleFunction,
  DIALECT_REQUEST_MAX_BYTES,
  type DialectRequestColumn,
  type DialectRequestFunction,
  type DialectRequestScope,
  dialectRequestArguments,
  type DialectRowActionFunction,
  type DialectRowActionScope,
  dialectRowActionArguments,
  DISCOVERED_FIELDS_MAX,
  DISCOVERED_VALUE_MAX_CHARACTERS,
  type DiscoveredConnection,
  type DiscoveredConnectionFunction,
  type DiscoveredContainer,
  type DiscoveredResource,
  ESTIMATE_NAME_MAX_CHARACTERS,
  FUNCTION_ANSWER_FORMS,
  FUNCTION_TABLE_SLOTS,
  type FunctionAnswer,
  type FunctionAnswerCheck,
  type FunctionAnswerRefusal,
  type FunctionTableSlot,
  INVENTORY_CHECK_NAME_MAX_CHARACTERS,
  INVENTORY_CHECK_NAMES_MAX,
  INVENTORY_CHECK_PROBLEM_MAX_CHARACTERS,
  type InventoryCheckAnswer,
  type InventoryCheckFunction,
  type InventoryCheckInventory,
  type InventoryCheckObject,
  KEPT_STATEMENT_MAX_BYTES,
  PLAN_DECLINE_MAX_CHARACTERS,
  PLAN_DEPTH_MAX,
  PLAN_DETAIL_MAX_CHARACTERS,
  PLAN_FINDINGS_MAX,
  PLAN_INSIGHTS_MAX,
  PLAN_LABEL_MAX_CHARACTERS,
  PLAN_PROCESSED_MAX_CHARACTERS,
  PLAN_RAW_MAX_BYTES,
  PLAN_STATEMENT_SLACK_BYTES,
  PLAN_STEPS_MAX,
  type PlanRenderFunction,
  type PlanStatementAnswer,
  type PlanStatementFunction,
  type PlanSummaryFunction,
  type ProviderFunction,
  type PasteReading,
  type ProviderFunctions,
  REQUEST_IDENTITY_MAX_CHARACTERS,
  type RequestReading,
  type ResourceConnection,
  type ResourceConnectionFunction,
  readFunctionSlots,
  SEED_REFUSAL_SENTENCE_MAX_CHARACTERS,
  SEED_REFUSALS_MAX,
  type SeedCheckEntry,
  type SeedRefusal,
  SHAPE_TEST_MAX_BYTES,
  SQL_DDL_STATEMENTS_MAX,
  SQL_DDL_TEXT_MAX_BYTES,
  SQL_DECLARED_TYPE_MAX_CHARACTERS,
  SQL_LITERAL_MAX_BYTES,
  SQL_UNWRITABLE_MAX_CHARACTERS,
  type StatedFunctionName,
  type TypedLiteralAnswer,
  TEST_DATA_ROWS_MAX,
  type TestDataRequestFunction,
  type TestDataRequestScope,
  testDataRequestArguments,
  type TestDataValueWriter,
  type TypedLiteralFunction,
  type UnreadSlot,
} from "./functions";
export { freezeContext, freezeData } from "./freeze";
export {
  checkMetadataOnlyColumns,
  checkMetadataOnlyRows,
  declareMetadataOnly,
  type MetadataCell,
  type MetadataColumn,
  type MetadataField,
  type MetadataKind,
  type MetadataOnlyDeclaration,
  type MetadataProjection,
  MetadataProjectionError,
  type MetadataRows,
  projectMetadata,
} from "./metadata-only";
export {
  CALL_REFUSAL_RULES,
  type CallRefusal,
  CallRefusalError,
  type CallRefusalRule,
  callRefusalSentence,
} from "./refusals";
export {
  BATCH_MAX_BYTES,
  encodedRowBytes,
  PAGE_ENDS,
  PAGE_MAX_BYTES,
  type Page,
  type PageEnd,
  type PumpLimits,
  pumpPage,
  rowsSource,
  sparseRowsSource,
} from "./results";
export {
  AGENT_DNS_LABEL_PATTERN,
  checkAgentFacet,
  checkAgentReadingRequest,
  checkAgentReadingSession,
  checkConsoleFacet,
  checkExecuteRequest,
  checkEditRequest,
  checkKeyScanRequest,
  checkMaintenanceFacet,
  checkMaintenancePreviewRequest,
  checkMaintenanceRunRequest,
  checkMonitoringFacet,
  checkMonitoringPanelRequest,
  checkObjectsFacet,
  checkReadOnlyRequest,
  checkRefinement,
  checkSourceRequest,
  checkTestConnectionFacet,
  checkTreeRequest,
  type FieldValueFault,
  fieldValueFault,
  runsStatementsOnHostThread,
  sessionCalls,
  declaredExplainFormats,
  sessionExplainFormat,
  sessionMaintenance,
  sessionObjectModel,
} from "./session";
export {
  applySourceBound,
  boundSourceAnswer,
  SOURCE_CHARACTER_LIMIT,
  SOURCE_PART_LIMIT,
  sourceBoundTruncationReason,
} from "./source";
export {
  CHECK_CAUTION_TEXT_MAX,
  CHECK_CAUTIONS_MAX,
  checkTestConnectionAnswer,
  TEST_CONNECTION_CHECK_BUDGET_MS,
} from "./test-connection-check";
export {
  checkEditAnswer,
  EDIT_CHARACTER_LIMIT,
  EDIT_PLAN_EXECUTABLE_LIMIT,
  editUnitExecutableLength,
} from "./object-edit";
export { checkTransactionAnswer, checkTransactionStatement } from "./transaction";
export * from "./types";
