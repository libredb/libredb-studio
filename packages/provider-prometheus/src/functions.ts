/**
 * The package's function table: by engine id, then by the name the manifest states at a function slot. Prometheus's
 * one engine exports the reader of promql's text request form (`language.ts`). Studio's host calls a function of the
 * table on its server, never through the record.
 */
import { readPrometheusAgentRequest } from "./language";

export const PROMETHEUS_FUNCTIONS = Object.freeze({
  prometheus: Object.freeze({
    promqlAgentRequest: readPrometheusAgentRequest,
  }),
});
