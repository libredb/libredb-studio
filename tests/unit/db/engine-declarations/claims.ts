/**
 * The claims of an engine declaration outside its `policy` and `mcp` segments, as dotted members: the members of the
 * connection, facets, agent and SQL text segments docs/providers/CONTRACT.md, clause M-53, names as claims.
 *
 * Every member of the schema's `policyClaims` and `mcpClaims` is a claim too, and is read from the schema where it is
 * needed. The census (tests/unit/db/engine-declarations.test.ts) holds this list equal to the members its
 * `SEGMENT_CLAIM_RECORDS` reads back, so a claim the census gains or loses moves this list with it, and the closed
 * list of declaration readers (tests/unit/db/engine-declaration-readers.test.ts) refuses a reader of any of them that
 * its `CLAIM_READERS` does not list.
 */
export const SEGMENT_CLAIMS: readonly string[] = Object.freeze([
  "connection.opensLocalFile",
  "connection.hostPathFields",
  "connection.serverLevelWithoutDatabase",
  "connection.sshTunnel",
  "connection.agentCredential",
  "connection.declaredFields",
  "agent.statementLanguage",
  "facets.agentReadings",
  "sqlText.redaction",
  "agent.overlay.dialect.catalogRead.commandShaped",
]);

/**
 * The confirmation gate's claims a declaration authors (docs/providers/CONTRACT.md, clauses M-52 and S-8): a declared
 * `readsSqlText: false`, and each exempt form of the grammar's `confirmExemptForms`. Both are members of the SQL text's
 * authored members, every other reader of which reads them as declared, so they are not in `SEGMENT_CLAIMS`: the gate
 * counts each only where Studio grants it from the engine's register row for the grammar that row reviewed, and reads
 * any other as if the declaration had not made it. tests/unit/db/engine-declaration-readers.test.ts holds that they are the only authored
 * claims and that only the SQL text's modules read them.
 */
export const CONFIRMATION_GATE_CLAIMS: readonly string[] = Object.freeze([
  "sqlText.readsSqlText",
  "sqlText.grammar.confirmExemptForms",
]);
