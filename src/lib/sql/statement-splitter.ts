/**
 * Where one SQL text's statements and execution units begin and end: Studio's statement splitter, which lives in the
 * provider SDK (libredb-studio-plugins/sdk/src/sql/statement-splitter.ts) and is exported from `@libredb/provider-sdk/sql`,
 * so Studio and a provider package split one text with one implementation. This module re-exports every name it held
 * before the move, so Studio's readers import it here unchanged.
 */
export {
  countCodeStatements,
  type ExecutionUnit,
  isMultiStatement,
  type SplitStatement,
  splitCursorTargets,
  splitExecutionUnits,
  splitStatements,
  unitIsModuleBody,
} from "@libredb/provider-sdk/sql";
