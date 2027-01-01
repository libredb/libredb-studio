/**
 * API Error Codes
 * Single source of truth for all error codes used across server and client
 */

export const ApiErrorCode = {
  // Database errors
  QUERY_CANCELLED: "QUERY_CANCELLED",
  QUERY_ERROR: "QUERY_ERROR",
  CONFIG_ERROR: "CONFIG_ERROR",
  /**
   * The connection's type is absent, not text, or names no provider this Studio has (400, `UnknownProviderError`), answered before
   * any provider is built or any SSH tunnel opened. Distinct from CONFIG_ERROR, which is a provider this Studio has
   * refusing a setting: the remedy here is a provider, not a field, and the sentence quotes the type when it is a
   * non-empty string.
   */
  PROVIDER_UNKNOWN: "PROVIDER_UNKNOWN",
  /**
   * The connection's type is an engine only a provider package serves, and the package was refused when the server
   * started (503, `ProviderUnavailableError`), answered before any provider is built. The sentence names the refusal
   * codes and never the package; the remedy is the operator's, who fixes or locks the package again and restarts the
   * server, after which the same request succeeds. Distinct from IDENTITY_PROVIDER_UNAVAILABLE, a sign-in provider.
   */
  PROVIDER_UNAVAILABLE: "PROVIDER_UNAVAILABLE",
  /**
   * The connection's type is an engine that is on the server and not in use (400, `EngineNotInUseError`), answered
   * before any provider is built. The sentence names the engine by its display name; the remedy is an administrator's,
   * who puts the engine in use, and no retry helps until then. Distinct from PROVIDER_UNKNOWN, an engine no provider
   * package on the server names, and from PROVIDER_UNAVAILABLE, one whose package was refused.
   */
  ENGINE_NOT_IN_USE: "ENGINE_NOT_IN_USE",
  /**
   * The connection's type is an engine an admitted provider package serves, and the caller asked a member of the
   * published library's session-backed provider the package's declaration does not back (501,
   * `PackageEngineUnsupportedError`).
   * Every request of this Studio serves such an engine or refuses it by its record's offer,
   * so no request answers it. No setting is at fault and no retry succeeds.
   */
  PACKAGE_ENGINE_UNSUPPORTED: "PACKAGE_ENGINE_UNSUPPORTED",
  /**
   * The request names a facet member the connection's engine does not offer in this Studio, or one the connected
   * server does not accept (400, `FacetNotOfferedError`). The first is answered before any provider is built; the
   * sentence names the member and the engine. Distinct from CONFIG_ERROR and QUERY_ERROR: no setting or statement is
   * at fault, and no retry on this engine succeeds.
   */
  FACET_NOT_OFFERED: "FACET_NOT_OFFERED",
  AUTH_ERROR: "AUTH_ERROR",
  /**
   * A database accepted the credential and refused the statement for a privilege that credential lacks (403), such as
   * a server's `permission denied for table orders`. Distinct from AUTH_ERROR, which is a database refusing the
   * credential itself: answering a missing grant with that code told the user to re-enter a password that was right.
   */
  PERMISSION_DENIED: "PERMISSION_DENIED",
  TIMEOUT_ERROR: "TIMEOUT_ERROR",
  CONNECTION_ERROR: "CONNECTION_ERROR",
  POOL_EXHAUSTED: "POOL_EXHAUSTED",
  DATABASE_ERROR: "DATABASE_ERROR",
  /**
   * A submitted object edit plan is not one this server will execute (#789 Phase 3).
   *
   * The ONE code this phase adds, and it is here because the client's response to it is specific
   * and not a rendered sentence: the preview is rebuilt from a fresh read and the user re-confirms.
   * A bare `{ error }` would force the browser to match on the message text to tell this apart from
   * every other 400 the apply route answers, which is the string matching a code vocabulary exists
   * to remove.
   *
   * Two other candidates were considered and DROPPED rather than forgotten. "Not editable" is the
   * same 400 `{ error }` that `requireSourceReader` already answers for an unreadable kind, and the
   * client does the same thing with both: show it. "Too large" is carried by the 413 status itself,
   * and a code restating a status is a second vocabulary for one fact.
   */
  EDIT_PLAN_INVALID: "EDIT_PLAN_INVALID",

  /**
   * An object search would list more container and kind pairs than `INVENTORY_PAIR_LIMIT` (400,
   * src/app/api/db/objects/search/route.ts), so it was refused before its first listing. The body's `limit` is the
   * bound and `pairs` the count the search would have listed, so a client can narrow `kinds` without reading the
   * sentence. Distinct from the plain `{ error }` 400 a malformed body gets: naming fewer kinds answers this one.
   */
  INVENTORY_PAIR_LIMIT: "INVENTORY_PAIR_LIMIT",

  /**
   * The statement needs a confirmation before it runs (428, `src/lib/api/run-confirmation.ts`): the request asked
   * (`"confirmation": "ask"`), or the server requires one (LIBREDB_RUN_CONFIRMATION=required). A request that asked
   * with `"ask-as-result"`, as Studio's editor does, gets the same offer as a 200 result with no code instead
   * (`src/lib/api/run-confirmation-result.ts`). Nothing was built, opened or run. The body's `confirmation` carries the token to send back and what the confirmation asks.
   */
  CONFIRMATION_REQUIRED: "CONFIRMATION_REQUIRED",

  /**
   * The confirmation token a request sent does not confirm it (400): not verifiable, expired, already used, or issued
   * for another route, session, connection, statement or reading of the statement. The sentence names which, and
   * nothing ran. Distinct from CONFIRMATION_REQUIRED: asking again with `"confirmation": "ask"` issues a new token.
   */
  CONFIRMATION_INVALID: "CONFIRMATION_INVALID",

  /**
   * The statement language's confirmation reader, read on the server, refuses the statement (400,
   * `src/lib/api/run-confirmation.ts`): the sentence is the reader's. Nothing was built, opened, sent or recorded, in
   * every mode and whatever confirmation the request carried, so sending the same statement again is refused again.
   */
  STATEMENT_REFUSED: "STATEMENT_REFUSED",

  /**
   * The engine does not explain the statement an explain request named (400, src/app/api/db/query/route.ts): it leads
   * with neither SELECT nor WITH where the plan is a statement Studio builds, or the engine's plan builder declines it.
   * Nothing was sent. The body's `reason` is the builder's sentence, or null where it has none and `error` says only
   * that a SELECT is explained; the editor shows it as a declined Explain rather than as a failed run.
   */
  PLAN_DECLINED: "PLAN_DECLINED",

  // LLM errors
  LLM_SAFETY: "LLM_SAFETY",
  LLM_AUTH: "LLM_AUTH",
  LLM_RATE_LIMIT: "LLM_RATE_LIMIT",
  LLM_CONFIG: "LLM_CONFIG",
  LLM_UNCONFIGURED: "LLM_UNCONFIGURED",
  LLM_STREAM: "LLM_STREAM",
  LLM_ERROR: "LLM_ERROR",

  /**
   * The agent is switched off on this server, by its switch or by a mode that holds it off (404,
   * src/lib/api/agent-off.ts). Distinct from the plain 404 of a run or a conversation that is not the caller's or does
   * not exist: the conversations are kept, and the panel shows them again once the agent is on. A server that has no
   * model set up answers LLM_UNCONFIGURED in its place.
   */
  AGENT_OFF: "AGENT_OFF",

  /**
   * The request carries no session, or one that no longer verifies (#1420). Distinct from
   * AUTH_ERROR, which is a database refusing its credentials while the Studio session is fine: the
   * browser sends the user to sign in again for this code and only for this code.
   */
  AUTH_REQUIRED: "AUTH_REQUIRED",

  /**
   * The server account store (any STORAGE_PROVIDER but local) could not be read during
   * session verification or MCP token check (503). Distinct from AUTH_REQUIRED: the client keeps
   * its session cookie or MCP token and retries (#1942).
   */
  ACCOUNT_STORE_UNAVAILABLE: "ACCOUNT_STORE_UNAVAILABLE",

  /**
   * The request names, in X-LibreDB-Workspace-Owner, an account other than the signed-in one
   * (409): the tab claimed its browser copy for that account, and the session is now another
   * account's. The browser reloads the tab for this code, so the owner check runs again.
   */
  WORKSPACE_OWNER_MISMATCH: "WORKSPACE_OWNER_MISMATCH",

  /**
   * The operator switched custom connections off (ALLOW_CUSTOM_CONNECTIONS) and the request supplied a
   * connection of its own (403). Distinct from AUTH_ERROR, which the same 403 carries when the role
   * filter refuses a seed: this refusal is the server's policy and no role or credential changes it.
   */
  CUSTOM_CONNECTIONS_DISABLED: "CUSTOM_CONNECTIONS_DISABLED",

  /**
   * A request named a user's own stored connection (`own:<id>`, #3632) while Agent, Plan and MCP may not use one on this
   * server (403): the message names every unmet condition, each with the setting that meets it and who sets it
   * (`ownConnectionsAvailability` in src/lib/own-connections/availability.ts). No store was read.
   */
  OWN_CONNECTIONS_UNAVAILABLE: "OWN_CONNECTIONS_UNAVAILABLE",

  /**
   * Under governance, the snapshot of the governance source cannot be served (503): it is still loading, older
   * than GOVERNANCE_MAX_STALENESS_MS, misconfigured or incompatible (docs/GOVERNANCE.md, freshness and readiness).
   * Distinct from CONNECTION_ERROR, which is a user's database failing: with this code no user database was tried.
   */
  GOVERNANCE_UNAVAILABLE: "GOVERNANCE_UNAVAILABLE",

  /**
   * A bearer access token could not be verified because the identity provider's discovery document or key set could
   * not be read, or the bearer channel is misconfigured (503, src/lib/oidc-bearer.ts). Not AUTH_REQUIRED: the token
   * may be good, so a client keeps it and retries instead of signing the user out.
   */
  IDENTITY_PROVIDER_UNAVAILABLE: "IDENTITY_PROVIDER_UNAVAILABLE",

  /**
   * A bearer access token verified, but its claims map to no role Studio accepts under OIDC_ROLE_CLAIM,
   * OIDC_ADMIN_ROLES and OIDC_USER_ROLES (403). Not AUTH_REQUIRED: a fresh token for the same account is refused the
   * same way until an administrator changes the account, so a client shows the refusal instead of refreshing.
   */
  BEARER_NO_ROLE: "BEARER_NO_ROLE",

  /**
   * A bearer access token verified, but the account speaks for a domain outside OIDC_ALLOWED_EMAIL_DOMAINS (403,
   * src/lib/oidc-identity.ts). Like BEARER_NO_ROLE, a fresh token is refused the same way until the account changes.
   */
  BEARER_DOMAIN_NOT_ALLOWED: "BEARER_DOMAIN_NOT_ALLOWED",

  /**
   * A bearer access token verified, but it carries no subject or no user name Studio can use (403,
   * src/lib/oidc-identity.ts): no email the provider has not marked unverified, and no preferred_username without "@".
   * Like BEARER_NO_ROLE, a fresh token is refused the same way until the account changes.
   */
  BEARER_NO_IDENTITY: "BEARER_NO_IDENTITY",

  /** The caller holds a session, but the route is for admins only (403). */
  ADMIN_REQUIRED: "ADMIN_REQUIRED",

  /**
   * Under governance, with the runtime setting `queryLog.onSinkFailure` at `refuse`, Studio cannot record query events
   * right now (503): its query event sink is backing off after a failed insert, or its queue is at least 90% full. The
   * request was refused before any statement ran (src/lib/query-events/admission.ts). Distinct from
   * GOVERNANCE_UNAVAILABLE, which is the snapshot of the governance source: here the snapshot serves, and only the
   * record of what would run cannot be kept.
   */
  AUDIT_UNAVAILABLE: "AUDIT_UNAVAILABLE",

  /**
   * Under governance, the connection a request names is not one the caller holds a grant on (404): it does not exist,
   * it is granted to someone else, its grant expired, or Studio did not admit the governance source's row. One code
   * for all of them, decided from the caller's own grants alone, so the answer never tells a caller which ids exist.
   */
  CONNECTION_NOT_FOUND: "CONNECTION_NOT_FOUND",

  /**
   * Under governance, the caller's own open transaction was opened under a credential the caller no longer resolves
   * (409): its grant level or the connection's credential changed while it was open, so the request resolves another
   * provider. Studio rolled the transaction back and released its owner record, and the body's `rolledBack` says
   * whether that rollback was confirmed (src/app/api/db/transaction/route.ts).
   */
  TRANSACTION_CREDENTIAL_CHANGED: "TRANSACTION_CREDENTIAL_CHANGED",

  /**
   * The transaction open on the connection belongs to another session (409, src/app/api/db/transaction/route.ts): the
   * caller may not run, commit or roll back a transaction it did not begin.
   */
  TRANSACTION_NOT_OWNED: "TRANSACTION_NOT_OWNED",

  /**
   * A call of the caller's that Studio stopped waiting for, its caller gone or its deadline passed, is still running on
   * the caller's transaction (409, src/app/api/db/transaction/route.ts): until it settles nothing about the session's
   * state is known, so a BEGIN, a statement, a COMMIT or a ROLLBACK is refused before it is sent rather than queued
   * behind that call, which may end the transaction first. The status action is still answered; the request succeeds
   * once that call has finished. Distinct from TRANSACTION_NOT_OWNED: the transaction is the caller's own. A schema
   * migration that runs on the connection answers it too, to anybody who would act on the console's transaction or start
   * another migration meanwhile (src/app/api/db/schema-migration/route.ts).
   */
  TRANSACTION_CALL_RUNNING: "TRANSACTION_CALL_RUNNING",

  /**
   * The connection has an open transaction, the caller's own or another session's, and a schema migration does not start
   * beside one (409, src/app/api/db/schema-migration/route.ts): it would run inside that transaction. The request
   * succeeds once the transaction has been committed or rolled back.
   */
  TRANSACTION_OPEN: "TRANSACTION_OPEN",

  /**
   * The database session a held transaction ran on has ended (503): the server ended the transaction with it, so the
   * provider holds none from then on. Distinct from CONNECTION_ERROR, after which a transaction may still be open: the
   * editor leaves transaction mode for this code (`transactionGone()` in src/hooks/use-transaction-control.ts).
   */
  TRANSACTION_LOST: "TRANSACTION_LOST",

  /**
   * Under governance, the control plane set the runtime setting `ai.enabled` to false, and a route of the AI bucket
   * or of the agent refused the request before any LLM provider was built (403). Distinct from LLM_UNCONFIGURED, which is the
   * environment naming no model: this refusal is the control plane's switch, and no LLM_* variable changes it.
   */
  AI_DISABLED: "AI_DISABLED",

  /**
   * An agent run whose ledger header names a statement language, workflow or goal rule this Studio does not have, or has
   * retired (409). Answered by the agent run routes rather than `createErrorResponse`
   * (`agentRunUnavailableResponse` in src/lib/api/agent-run-access.ts), to the run's owner alone; anyone else gets the
   * 404 a missing run gets. 409 because the run's own record is what is in the way, and no retry on this build
   * succeeds.
   */
  AGENT_RUN_UNAVAILABLE: "AGENT_RUN_UNAVAILABLE",

  /**
   * In oidc mode, rows an earlier release filed under a claim of the caller's ID token wait for a decision (409,
   * `StorageOwnerRefused`): the storage routes read and write nothing for the caller until an administrator decides,
   * so a move never meets rows to merge. `GET /api/storage/owner` names the caller's own keys.
   */
  STORAGE_OWNER_PENDING: "STORAGE_OWNER_PENDING",

  /**
   * In oidc mode, the session was signed in by another issuer than `OIDC_ISSUER` (409, `StorageOwnerRefused`), as a
   * multi-tenant provider endpoint allows, and a subject is unique only within its issuer, so no row is filed for it.
   */
  STORAGE_OWNER_ISSUER: "STORAGE_OWNER_ISSUER",

  /**
   * A saved connections list is stored without the connections `refused` names (422, `ConnectionsPartlyStored`): this
   * server cannot store them, and of each it keeps the version it had. Sending the list again changes nothing until
   * such a connection changes or the server serves its engine.
   */
  CONNECTIONS_PARTLY_STORED: "CONNECTIONS_PARTLY_STORED",

  /**
   * This server hands over no more of an object's bytes (`POST /api/db/objects/content`): downloads are turned off (403),
   * the object is larger than `OBJECT_DOWNLOAD_MAX_BYTES` (413, with `size` and `limit` beside it), or the account already
   * runs as many downloads as Studio runs at once (429). The engine is not at fault, and only the last passes by itself.
   */
  OBJECT_DOWNLOAD_REFUSED: "OBJECT_DOWNLOAD_REFUSED",
  /** The object was replaced or deleted before the whole of it was read (409); a new download starts from what it is now. */
  OBJECT_CHANGED: "OBJECT_CHANGED",
  /** The object, or what the connection's account may read of it, is why its bytes are not handed over (409). */
  OBJECT_CONTENT_UNAVAILABLE: "OBJECT_CONTENT_UNAVAILABLE",

  /**
   * This server takes no more of a file (`POST /api/db/objects/upload`): uploads are turned off or the connection is in
   * read-only mode (403), the file is larger than `OBJECT_UPLOAD_MAX_BYTES` or than its kind takes (413, with `size` and
   * `limit` beside it), or the account already runs as many uploads as Studio runs at once (429). The engine is not at
   * fault, and only the last passes by itself.
   */
  OBJECT_UPLOAD_REFUSED: "OBJECT_UPLOAD_REFUSED",
  /**
   * A query event's code for an upload whose write was sent and whose outcome is not known (docs/GOVERNANCE.md, "Query
   * events"): the object may be stored. The route answers it as `{ unconfirmed }`, never as an error.
   */
  OBJECT_UPLOAD_UNCONFIRMED: "OBJECT_UPLOAD_UNCONFIRMED",
  /**
   * An upload request's token does not verify (400): the page looks at the object again, or starts the upload again, as
   * the sentence says.
   */
  UPLOAD_TOKEN_INVALID: "UPLOAD_TOKEN_INVALID",

  /**
   * The request needs a stored setting whose value this server cannot tell (503, src/lib/settings/unknown.ts): its store
   * has not answered yet, the stored settings are not in force, or the stored value cannot be used. The request was not
   * carried out. The sentence names the setting and who can help.
   */
  SETTINGS_UNKNOWN: "SETTINGS_UNKNOWN",

  // Application rate limiting (distinct from LLM_RATE_LIMIT, which is the provider's limit)
  RATE_LIMITED: "RATE_LIMITED",

  // Generic
  INTERNAL_ERROR: "INTERNAL_ERROR",
  NETWORK_ERROR: "NETWORK_ERROR",
} as const;

export type ApiErrorCode = (typeof ApiErrorCode)[keyof typeof ApiErrorCode];
