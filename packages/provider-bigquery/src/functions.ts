/**
 * The package's function table: by engine id, then by the name the manifest states at a function slot. BigQuery's one
 * engine exports its plan's renderer (./plan) under `renderPlan`, the name its `editor.plan.render` states. The SDK
 * refuses a table holding a name the manifest states at no slot. Studio's host calls a function of the table on its
 * server, never through the record.
 */
import { renderPlan } from "./plan";

export const BIGQUERY_FUNCTIONS = Object.freeze({
  bigquery: Object.freeze({ renderPlan }),
});
