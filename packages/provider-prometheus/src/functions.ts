/**
 * The package's function table: by engine id, then by the name the manifest states at a function slot. Prometheus's
 * engine states no function slot, so its table holds no function; each function its manifest names at a slot is bound
 * here, and Studio's host calls a function of the table on its server, never through the record.
 */
export const PROMETHEUS_FUNCTIONS = Object.freeze({
  prometheus: Object.freeze({}),
});
