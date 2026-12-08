/**
 * The package's function table: by engine id, then by the name the manifest states at a function slot. Databend's one
 * engine exports its paste reader (./paste) under `pasteReader`, the name its `connection.connectionString.paste.reader`
 * states, the export's typed literal (./sql-writing) under `databendLiteral`, the name its
 * `sqlWriting.export.typedLiteral` states, and its plan's statement function and renderer (./plan) under
 * `planStatement` and `renderPlan`, the names its `editor.plan.statement` and `editor.plan.render` state. The SDK
 * refuses a table holding a name the manifest states at no slot. Studio's host calls a function of the table on its
 * server, never through the record.
 */
import { pasteReader } from "./paste";
import { planStatement, renderPlan } from "./plan";
import { databendLiteral } from "./sql-writing";

export const DATABEND_FUNCTIONS = Object.freeze({
  databend: Object.freeze({ pasteReader, databendLiteral, planStatement, renderPlan }),
});
