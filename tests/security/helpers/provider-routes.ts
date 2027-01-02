/**
 * The route inventory of the security tests: every route handler under `src/app/api/`, the routes that reach no
 * database or LLM provider with the reason for each, and the provider-reaching rest, split into the routes that turn a
 * request body into a connection and the others, each with its reason.
 *
 * Moved unchanged out of tests/security/route-auth.test.ts, which proves every provider route requires a session, so
 * the governance security tests share the same inventory instead of keeping a second one that could drift from it.
 */
import { join } from "node:path";
import { discoverRoutes } from "./discover-routes";

// Enumerated from disk instead of hardcoded, so a route added ANYWHERE under src/app/api/ is
// checked automatically instead of silently escaping route-auth.test.ts. This replaces a curated
// GUARDED_ROUTES list (AI routes discovered dynamically, plus one hand-picked db/ entry) that
// was itself an instance of the exact failure it was trying to prevent: it never covered
// db/query, db/multi-query, db/transaction, db/maintenance, db/cancel, db/health,
// db/monitoring, db/pool-stats, db/profile, db/provider-meta, db/schema, db/schema/list,
// db/schema/relations, db/schema-snapshot, db/test-connection or admin/fleet-health - eleven of
// which reached a database provider through a bare inline getSession() with no rate limit and
// no denial audit, sitting undetected next to routes that had already been fixed. Walking the
// whole tree and requiring an explicit reason for every exemption is what makes a newly added
// provider-reaching route red by default instead of invisible by default.
export const SRC_ROOT_DIR = join(import.meta.dir, "..", "..", "..", "src");
export const API_ROOT_DIR = join(SRC_ROOT_DIR, "app", "api");

export const ALL_ROUTES = discoverRoutes(API_ROOT_DIR);

/**
 * Every route that legitimately reaches no database or LLM provider, so the enumeration in
 * route-auth.test.ts does not require it to call guardRoute. Every entry needs a reason: an
 * unexplained addition here is exactly the hand-maintained-inventory drift this enumeration exists
 * to prevent, and the sanity check there fails if a key does not match a route that actually exists.
 *
 * One entry (`mcp`) is NOT in that category and says so in its own reason: it does reach a
 * provider, and it is exempt from THIS enumeration only because the enumeration probes with a
 * POST carrying no credential and asserts guardRoute's exact 401 body. It takes no user session:
 * it is called by an MCP client of the user's own and verifies a scoped bearer token, because a
 * session cookie must not open a machine API, proven in tests/security/mcp-auth.test.ts. An exemption
 * whose reason is a different verified control is the only kind allowed here; "it has no auth"
 * never is.
 */
export const ROUTES_WITHOUT_A_PROVIDER: Record<string, string> = {
  "admin/accounts":
    "reads and writes the app's own account registry on the storage backend (STORAGE_PROVIDER), not a user database or LLM provider",
  "admin/accounts/[email]":
    "same account registry as admin/accounts, one account at a time (PATCH and DELETE, no POST export)",
  "admin/audit": "reads/writes the in-process audit ring buffer only; no database or LLM provider",
  "admin/discovery":
    "reads the CapRover discovery status for the admin Overview card: an export file on disk, plus a bare TCP reachability probe for built-image candidates, and never a database or LLM provider (GET, no POST export). It still calls guardRoute with the query bucket and answers 403 to a non-admin (tests/api/admin/discovery.test.ts)",
  "admin/governance":
    "reads the governance status for the admin Overview card: the in-process governance state, the process environment and the keyring file, and never a database or LLM provider or the governance source itself (GET, no POST export). It still calls guardRoute with the query bucket and answers 403 to a non-admin (tests/api/admin/governance.test.ts)",
  "admin/engines":
    "answers which engines of this server are in use and saves the choice of them, over what the server's boot recorded, the app's own storage backend (STORAGE_PROVIDER) and the operator's seed sources, and never opens a database or LLM provider. It calls guardRoute with the query bucket, answers 401 without a session and 403 to a non-admin (tests/api/admin/engines.test.ts, tests/api/admin/engines-save.test.ts)",
  "admin/providers":
    "reads the provider package states the server's boot recorded in this process for the admin tab Provider packages and, in provider install store mode, the desired provider set from the app's own storage backend (STORAGE_PROVIDER), and never a database or LLM provider nor any package code (GET, no POST export). It still calls guardRoute with the query bucket and answers 403 to a non-admin (tests/api/admin/providers.test.ts)",
  "admin/providers/catalog":
    "reads the provider catalog through the installer run as a child process (src/lib/provider-install/installer-child.ts), which reads the npm registry, and the desired provider set from the app's own storage backend; it imports no package code and opens no database or LLM provider (GET, no POST export). It still calls guardRoute with the query bucket and answers 403 to a non-admin (tests/api/admin/providers-catalog.test.ts)",
  "admin/providers/plans":
    "tries a planned provider set with the installer run as a child process, whose own child admission is the only place package code runs, and writes the plan to the app's own storage backend; it imports no package code and opens no database or LLM provider. It calls guardRoute with the query bucket, answers 401 without a session and 403 to a non-admin (tests/api/admin/providers-plans.test.ts)",
  "admin/providers/plans/[id]/apply":
    "applies a stored plan as the next provider set version in the app's own storage backend by its compare and set; no database or LLM provider and no package code. It calls guardRoute with the query bucket, answers 401 without a session and 403 to a non-admin (tests/api/admin/providers-apply.test.ts)",
  "admin/providers/packages/[name]":
    "applies a stored removal plan as the next provider set version in the app's own storage backend; no database or LLM provider and no package code (DELETE, no POST export). It calls guardRoute with the query bucket, answers 401 without a session and 403 to a non-admin (tests/api/admin/providers-apply.test.ts)",
  "admin/providers/rollout":
    "reads the provider set versions and the replicas' reports from the app's own storage backend; no database or LLM provider and no package code (GET, no POST export). It still calls guardRoute with the query bucket and answers 403 to a non-admin (tests/api/admin/providers-rollout.test.ts)",
  "admin/seed-sources":
    "reads the operator seed sources' status for the admin Overview card: seed files on disk and the process environment, and never a database or LLM provider (GET, no POST export). It still calls guardRoute with the query bucket and answers 403 to a non-admin (tests/api/admin/seed-sources.test.ts)",
  "admin/settings":
    "lists the settings of this server for Admin, Settings and saves the ones the page edits, in the app's own storage backend (STORAGE_PROVIDER), and never opens a user database or asks an LLM provider. It calls guardRoute with the settings bucket and answers 403 to a non-admin (tests/api/admin/settings.test.ts, tests/api/admin/settings-save.test.ts)",
  "admin/settings/copy":
    "copies settings from the process environment into the app's own storage backend (STORAGE_PROVIDER), by name, and never opens a user database or asks an LLM provider. It calls guardRoute with the settings bucket, answers 401 without a session and 403 to a non-admin (tests/api/admin/settings-copy.test.ts)",
  "admin/settings/revert":
    "says what going back to an earlier version of the stored settings changes, and writes that version's values as a new one, in the app's own storage backend; no user database and no LLM provider. It calls guardRoute with the settings bucket, answers 401 without a session and 403 to a non-admin (tests/api/admin/settings-revert.test.ts)",
  "admin/storage-owners":
    "lists and decides who the storage rows of earlier releases belong to, in the app's own storage backend (STORAGE_PROVIDER), not a user database or LLM provider. It calls guardRoute with the query bucket, answers 401 without a session and 403 to a non-admin (tests/api/admin/storage-owners.test.ts)",
  "agent/config":
    "answers whether the agent runtime is enabled, from process.env alone; no database or LLM provider (GET, no POST export). It still requires a session — a bare getSession() like connections/managed, because metering a visibility probe out of the ai bucket would spend a run's budget on rendering a panel — and tests/api/agent/config.test.ts proves an unauthenticated caller learns nothing about the flag",
  "agent/window":
    "asks the configured model server how many tokens it serves the model with, a read of its model list that sends no prompt and never loads a model, and its answer is kept for five seconds per process; no database and no model call (GET, no POST export). It still requires a session, with a bare getSession() like agent/config, because the ai bucket would spend a person's questions on rendering a panel, and tests/api/agent/window.test.ts proves an unauthenticated caller gets 401 and no server is asked",
  "agent/conversations":
    "lists the caller's own conversations from their history index and the ledgers of the runs without an end; no database or LLM provider (GET, no POST export). It calls guardRoute with the query bucket and answers 401 without a session (tests/api/agent/conversations.test.ts)",
  "agent/conversations/[conversationId]":
    "reads the ledgers of one of the caller's own conversations; no database or LLM provider (GET, no POST export). It calls guardRoute with the query bucket, and another person's conversation and one that does not exist are one 404 byte for byte (tests/api/agent/conversations.test.ts)",
  "agent/runs/[runId]":
    "reads, cancels, pauses and resumes one run's own durable ledger; the resume action drives the run in-process, which reaches a provider, but the route still requires a session (guardRoute, through src/lib/api/agent-run-access.ts)",
  "agent/runs/[runId]/artifacts/[correlationId]":
    "hands back rows one run already stored, from process memory, and for a plan operation the plan drawn from those rows by the format the run's engine declares, by the function its package declares where it names a renderer, package code that is handed the stored rows and reaches no connection; no database or LLM provider is reached to answer it (GET, no POST export). Same guardRoute path as above, through src/lib/api/agent-run-access.ts, and tests/api/agent/artifacts.test.ts proves an unauthenticated caller gets 401 and reads nothing",
  "agent/runs/[runId]/stream":
    "follows one run's own durable ledger; no database or LLM provider (GET, no POST export). Same guardRoute path as above",
  "auth/launch": "exchanges a platform launch token for a session; a session cannot be required before one exists",
  "auth/login": "authenticates the credential itself; a session cannot be required before one exists",
  "auth/totp":
    "enrols a TOTP secret on the caller's own stored account; the storage backend is not a user database or LLM provider",
  "auth/passkey":
    "manages passkeys on the caller's own stored account (list, register, rename, remove); the storage backend is not a user database or LLM provider",
  "auth/passkey/sign-in": "authenticates a passkey assertion itself; a session cannot be required before one exists",
  "auth/logout": "clears the session cookie unconditionally; touches no provider either way",
  "auth/me": "reads the caller's own session claims only (GET, no POST export)",
  "auth/oidc/callback": "completes the OIDC exchange that CREATES the session (GET, no POST export)",
  "auth/oidc/login": "starts the OIDC redirect before a session exists (GET, no POST export)",
  "auth/openshift/callback":
    "completes the OpenShift OAuth exchange that CREATES the session; it calls only the cluster's API and OAuth servers, never a user database or LLM provider (GET, no POST export)",
  "auth/openshift/login":
    "starts the OpenShift OAuth redirect before a session exists; it reads only the cluster's OAuth metadata (GET, no POST export)",
  "connections/managed":
    "reads seed config metadata and the CapRover discovery export, or under governance the in-process governance snapshot; never opens a database connection, and its only network use is a bare node:net reachability probe for built-image candidates when SEED_DISCOVERY_PATH is set and, with KUBERNETES_ACCESS_REVIEW on, one SubjectAccessReview to the Kubernetes API per connection that names its Kubernetes Secret (GET, no POST export)",
  "connections/policy":
    "answers whether custom connections are allowed, from process.env alone (ALLOW_CUSTOM_CONNECTIONS); no database or LLM provider (GET, no POST export). It requires a session, a bare getSession() answering the session-required 401 like connections/managed, and tests/api/seed/policy-route.test.ts proves an unauthenticated caller learns nothing about the policy",
  engines:
    "answers the served catalog's client facts and grants of every served engine, data composed at boot, with no database or LLM provider (GET, no POST export). It requires a session, a bare getSession() answering the session-required 401 like connections/policy, and tests/api/engines.test.ts proves an unauthenticated caller learns nothing of the catalog",
  health:
    "liveness only: returns a fixed body and touches nothing, so there is no provider to require a session for (GET, no POST export). The connection-scoped check is POST /api/db/health, which is not on this list",
  "masking-policy":
    "reads and writes the deployment-wide display masking policy in the app's own storage backend (STORAGE_PROVIDER) or from MASKING_POLICY_PATH / built-in defaults, and never opens a user database or LLM provider (GET and PUT, no POST export). Both handlers call guardRoute, GET requires a session, and PUT answers 403 to a non-admin (tests/api/masking-policy.test.ts)",
  mcp: "reaches a provider, but is called by an MCP client of the user's own and verifies a scoped bearer token instead of a session (src/lib/mcp/bearer.ts): its 401 body differs from guardRoute's on purpose, and tests/security/mcp-auth.test.ts proves that no refused identity constructs a provider",
  ready:
    "readiness only, public because an orchestrator's probe carries no session: answers from the in-process governance state and never opens a user database or an LLM provider (GET, no POST export). Under governance a probe that finds no usable snapshot asks the governance source for a single-flight load without waiting for it, which is the refresher's own read and never a user database (tests/api/ready.test.ts)",
  storage: "reaches the app's own storage backend (STORAGE_PROVIDER), not a user database or LLM provider (GET only)",
  "storage/[collection]": "same storage backend as above, scoped to the caller's own data (PUT, no POST export)",
  "storage/config": "publicly documents whether server storage is enabled; no session, no provider (GET only)",
  "storage/owner":
    "same storage backend as above: the caller's own earlier storage keys and what became of them (GET, no POST export)",
};

export const PROVIDER_ROUTES = ALL_ROUTES.filter(([key]) => !(key in ROUTES_WITHOUT_A_PROVIDER));

/**
 * The provider routes that pass the request body to `resolveServedConnection` (the one resolve, which Test Connection,
 * the query route, the transaction route, the multi-query route, the cancel and disconnect routes, the monitoring,
 * health and pool statistics routes, the maintenance and preview routes, fleet health, the provider metadata, column
 * profile and statement analysis routes, the agent runs route, an agent run's drive and
 * `handleObjectRequest` call), directly or through `handleObjectRequest` in
 * src/lib/api/object-route.ts, each with a minimal well-formed body: the fields the route reads beside the connection.
 * A test adds a `connectionId` or an inline `connection` to it, so every route that turns a request into a connection
 * is sent both, and the inventory test in tests/security/governance-grants.test.ts fails until a new provider route is
 * classified here or in `PROVIDER_ROUTES_WITHOUT_A_CONNECTION_BODY`.
 */
export const CONNECTION_ROUTES: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  "db/cancel": { queryId: "governance-probe" },
  "db/health": {},
  "db/keys/scan": { cursor: "0" },
  "db/maintenance": { type: "analyze", target: "orders" },
  "db/maintenance/preview": { type: "analyze", target: "orders" },
  "db/monitoring": {},
  "db/multi-query": { sql: "SELECT 1; SELECT 2" },
  "db/objects/containers": {},
  "db/objects/content": { path: ["public", "orders_view"], kind: "view", action: "stat" },
  "db/objects/counts": { container: ["public"] },
  "db/objects/describe": { path: ["public", "orders"], kind: "table" },
  "db/objects/edit-apply": { plan: { kind: "view" }, planToken: "governance-probe" },
  "db/objects/edit-plan": { path: ["public", "orders_view"], kind: "view", partId: "definition", text: "SELECT 1" },
  "db/objects/inventory": {},
  "db/objects/list": { container: ["public"], kind: "table" },
  "db/objects/request": { form: "table", path: ["public", "orders"] },
  "db/objects/search": { term: "orders" },
  "db/objects/source": { path: ["public", "orders_view"], kind: "view" },
  "db/objects/upload": { path: ["public", "orders_view"], kind: "view", action: "look" },
  "db/pool-stats": {},
  "db/profile": { tablePath: ["public", "orders"], columns: ["id"] },
  "db/provider-meta": {},
  "db/query": { sql: "SELECT 1" },
  "db/schema-migration": { sql: "CREATE TABLE _probe (id INTEGER)" },
  "db/sql-writing": { form: "bound-edit", edits: [] },
  "db/statement/analyze": { text: "SELECT 1", selection: { start: 0, end: 0 }, cursor: 0 },
  "db/test-connection": {},
  "db/transaction": { action: "begin" },
};

/**
 * Every other provider route, with the reason it passes no request body to `resolveServedConnection`, or not one that
 * names a stored connection. An entry needs a reason, as `ROUTES_WITHOUT_A_PROVIDER` does, and the inventory test
 * fails when an entry names no provider route.
 */
export const PROVIDER_ROUTES_WITHOUT_A_CONNECTION_BODY: Readonly<Record<string, string>> = {
  "admin/fleet-health":
    "resolves each item of its `connections` list through resolveServedConnection on its own and reports a refusal as that item's error, so it never answers one connection's refusal for the whole request (tests/api/admin/fleet-health.test.ts)",
  "admin/settings/model-test":
    "asks the configured AI model one fixed question for Admin, Settings and takes no connection: its body holds only settings of the model, and it answers 403 to a non-admin (tests/api/admin/settings-model-test.test.ts)",
  "agent/containers":
    "takes only a connectionId, which it resolves as a seed id, never an inline connection; under governance it answers as with the agent switched off (tests/security/governance-holds.test.ts)",
  "agent/containers/counts":
    "takes only a connectionId, which it resolves as a seed id, never an inline connection; under governance it answers as with the agent switched off (tests/security/governance-holds.test.ts)",
  "agent/runs":
    "takes only a connectionId, which it resolves as a seed id, never an inline connection; under governance it answers as with the agent switched off (tests/security/governance-holds.test.ts)",
  "agent/runs/[runId]/results/[resultId]/read":
    "resolves only the connectionId the run recorded, as the person who is signed in, and reads neither a connection nor a statement from the request; under governance it answers as with the agent switched off (tests/security/governance-holds.test.ts)",
  "connections/import":
    "runs a provider package's connection importer on a pasted text and takes no connection: it opens no provider and resolves no connection, only the engine its body names, and with custom connections off, governance mode among them, it answers 403 before it reads the body (tests/api/connection-import.test.ts)",
  "connections/paste":
    "runs a provider package's paste reader on a pasted connection string and takes no connection: it opens no provider and resolves no connection, only the engine its body names, and with custom connections off, governance mode among them, it answers 403 before it reads the body (tests/api/connections/paste.test.ts)",
  "ai/describe-schema": "reaches only an LLM: the schema it describes arrives as text, and no connection is resolved",
  "ai/explain": "reaches only an LLM: the statement and the plan arrive as text, and no connection is resolved",
  "ai/query-safety": "reaches only an LLM: the statement arrives as text, and no connection is resolved",
  "db/connection-containers":
    "opens only a connection typed in the dialog: it refuses a connectionId, and an inline id in the seed: or own: namespace, with 400 before it resolves anything, and passes the inline connection alone to resolveServedConnection, so under governance it answers 403 as every inline connection does (tests/api/db/connection-containers.test.ts)",
  "db/disconnect":
    "builds none, and under governance resolves no connection: it removes only the caller's own cached providers of the connection id it names, which needs no grant; without governance it resolves a connection of the user's own, of any engine, through resolveServedConnection only to name the cache entries it removes, a legacy provider's editor and execution-profile entries or a provider package's editor and metadata sessions of that record (tests/api/db/disconnect.test.ts)",
  "mcp/token":
    "mints an MCP token for the session's own user and takes no connection; under governance MCP is held off, so it mints none (tests/unit/mcp/config.test.ts)",
};
