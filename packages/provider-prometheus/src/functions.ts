/**
 * The package's function table: by engine id, then by the name the manifest states at a function slot. Prometheus's
 * one engine exports the two requests the tree click and Generate Query write (`generators.ts`), named at the dialect
 * row's request function slots, and the reader of promql's text request form (`language.ts`). Studio's host calls a
 * function of the table on its server, never through the record.
 */
import { promqlSelectQuery, promqlTableQuery } from "./generators";
import { readPrometheusAgentRequest } from "./language";

export const PROMETHEUS_FUNCTIONS = Object.freeze({
  prometheus: Object.freeze({
    promqlTableQuery,
    promqlSelectQuery,
    promqlAgentRequest: readPrometheusAgentRequest,
  }),
});
