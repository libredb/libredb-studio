/**
 * What `run_read_query` answers a too-large refusal with when the engine's server, not Studio's budget, is what made
 * the result too large to read: a value the server cut at the byte ceiling, or a result the server returned as one
 * serialised value. An engine raises either as its budget's kind (`cut-value-refusal`, `serialised-result-refusal`),
 * and the MCP tool reads these answers here, in the SQL family's core module, in words that name no engine.
 */
export const ENGINE_TOO_LARGE_TEXTS: Readonly<{ "cut-value": string; serialised: string }> = Object.freeze({
  "cut-value":
    "One value in this result is 1 MiB or larger, and the server cut it at the most this server reads for one call. Select fewer or narrower columns, for example a substring of a long text column.",
  serialised:
    "The server returned this result as one serialised value, which this server cannot bound. Select the rows themselves rather than one serialised value.",
});
