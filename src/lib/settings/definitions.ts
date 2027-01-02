/**
 * Every setting of the server that Admin, Settings lists, apart from those other sources declare: the variables of the
 * built-in samples (src/lib/seed/sample-names.ts) and those of the admitted provider packages (./screen adds both).
 * tests/unit/lib/settings/definitions.test.ts holds the list against `.env.example`, both ways.
 *
 * The names stand unquoted: tests/unit/env-documentation.test.ts takes a quoted one for a read of the environment.
 */
import { PROVIDERS } from "@/lib/llm/model-defaults";
import { LLM_MODEL_EFFORTS } from "@/lib/llm/types";
import type { SettingControl, SettingGroup } from "./answer";

/**
 * What may be shown of a setting, stated for each by hand and never guessed from its name:
 * - `secret`: its value never leaves the server;
 * - `identity`: shown; it decides where a secret is sent, or which one is accepted;
 * - `public`: shown.
 */
export type SettingClass = "secret" | "identity" | "public";

export interface SettingDefinition {
  readonly group: SettingGroup;
  readonly label: string;
  /** One sentence in plain words, which names no variable. */
  readonly help: string;
  readonly class: SettingClass;
  /** For a value the build writes into Studio, which the environment of the server does not change. */
  readonly fixedAtBuild?: true;
  /** How the page edits it; a setting without one is changed only in the environment. */
  readonly control?: SettingControl;
}

const LIMIT = { kind: "number", min: 1, max: 1_000_000, zero: "no limit", unit: "requests" } as const;
const LIMIT_WINDOW = { kind: "number", min: 1, max: 86_400, zero: null, unit: "s" } as const;
// A sign-in limit also counts the mistakes of the administrator who saved it. These bounds leave room for a mistyped
// password and, where the window is saved here too, end a lockout after 15 minutes, so that a saved value can be undone
// on the page.
const SIGN_IN_LIMIT = {
  ...LIMIT,
  min: 3,
  unit: "attempts",
  reason: { below: "A lower limit could keep you out of Studio after one or two failed sign-ins." },
} as const;
const SIGN_IN_WINDOW = {
  ...LIMIT_WINDOW,
  max: 900,
  reason: { above: "A longer window could keep you out of Studio for more than 15 minutes." },
} as const;

const DEFINITIONS = {
  LLM_PROVIDER: {
    group: "ai",
    label: "Model provider",
    help: "Which kind of model service Studio talks to.",
    class: "identity",
    control: { kind: "choice", values: PROVIDERS },
  },
  LLM_API_KEY: {
    group: "ai",
    label: "API key",
    help: "Key that Studio sends to the model provider.",
    class: "secret",
    control: { kind: "secret" },
  },
  LLM_MODEL: {
    group: "ai",
    label: "Model",
    help: "Name of the model that the agent and the AI features ask.",
    class: "public",
    control: { kind: "text" },
  },
  LLM_API_URL: {
    group: "ai",
    label: "API address",
    help: "Address of the model service, for a proxy or a server of your own.",
    class: "identity",
    control: { kind: "address" },
  },
  LLM_MODEL_EFFORT: {
    group: "ai",
    label: "Reasoning effort",
    help: "How much an OpenAI model reasons before it answers.",
    class: "public",
    control: { kind: "choice", values: LLM_MODEL_EFFORTS },
  },
  LLM_CONTEXT_WINDOW: {
    group: "ai",
    label: "Context window",
    help: "The most tokens of the model's context the agent may count on.",
    class: "public",
    control: { kind: "number", min: 1, max: null, zero: null, unit: "tokens" },
  },
  LIBREDB_AGENT_ENABLED: {
    group: "agent",
    label: "Agent",
    help: "Whether the database agent is offered once a model is set up.",
    class: "public",
    control: { kind: "switch" },
  },
  LIBREDB_AI_ON_USER_CONNECTIONS: {
    group: "agent",
    label: "AI on users' connections",
    help: "Whether the agent and MCP may use connections that people keep on the server.",
    class: "public",
    control: { kind: "switch" },
  },
  LIBREDB_AGENT_THREAD_CONTEXT: {
    group: "agent",
    label: "Conversation context",
    help: "Whether a question sends the model the earlier questions and answers of its conversation.",
    class: "public",
    control: { kind: "switch" },
  },
  AGENT_MODEL_TURN_TIMEOUT_MS: {
    group: "agent",
    label: "Model call timeout",
    help: "Milliseconds one model call may take, unless the model has a limit of its own.",
    class: "public",
    control: { kind: "number", min: 1, max: 179_999, zero: null, unit: "ms" },
  },
  AGENT_MODEL_TUNING_PATH: {
    group: "agent",
    label: "Model tuning file",
    help: "File with measured settings for single models, added to those Studio ships with.",
    class: "public",
  },
  WORKFLOW_TARGET_WORLD: {
    group: "agent",
    label: "Run record store",
    help: "Whether the agent's run records are kept in files or in a database.",
    class: "public",
  },
  WORKFLOW_LOCAL_DATA_DIR: {
    group: "agent",
    label: "Run record directory",
    help: "Directory of the agent's run records while they are kept in files.",
    class: "public",
  },
  WORKFLOW_POSTGRES_URL: {
    group: "agent",
    label: "Run record database",
    help: "Address of the database that keeps the agent's run records, when one does.",
    class: "secret",
  },
  LIBREDB_AGENT_RESUME_SWEEP_INTERVAL_MS: {
    group: "agent",
    label: "Resume check interval",
    help: "How often Studio looks for agent runs a stopped process left behind, in milliseconds.",
    class: "public",
  },
  LIBREDB_AGENT_STALE_RUN_AFTER_MS: {
    group: "agent",
    label: "Resume delay",
    help: "How long an unfinished agent run is inactive before Studio resumes it, in milliseconds.",
    class: "public",
  },
  LIBREDB_MCP_ENABLED: {
    group: "mcp",
    label: "MCP server",
    help: "Whether people may connect an AI client of their own to Studio.",
    class: "public",
    control: { kind: "switch" },
  },
  LIBREDB_MCP_URL: {
    group: "mcp",
    label: "MCP address",
    help: "Address that MCP clients use and every MCP token is bound to.",
    class: "identity",
    control: { kind: "address" },
  },
  LIBREDB_MCP_TOKEN_LABEL: {
    group: "mcp",
    label: "Token label",
    help: "Text every MCP token is bound to; changing it ends all of them.",
    class: "identity",
    control: { kind: "text" },
  },
  LIBREDB_MCP_TOKEN_TTL_DAYS: {
    group: "mcp",
    label: "Token lifetime",
    help: "How many days a new MCP token stays valid.",
    class: "public",
    control: { kind: "number", min: 1, max: 365, zero: null, unit: "days" },
  },
  RATE_LIMIT_LOGIN_MAX: {
    group: "rate-limits",
    label: "Failed sign-ins per address",
    help: "How many failed sign-ins one address may make per window; 0 means no limit.",
    class: "public",
    control: SIGN_IN_LIMIT,
  },
  RATE_LIMIT_LOGIN_WINDOW_SEC: {
    group: "rate-limits",
    label: "Window of failed sign-ins per address",
    help: "How long failed sign-ins of one address are counted together, in seconds.",
    class: "public",
    control: SIGN_IN_WINDOW,
  },
  RATE_LIMIT_LOGIN_ACCOUNT_MAX: {
    group: "rate-limits",
    label: "Failed sign-ins per account",
    help: "How many failed sign-ins one account may have per window; 0 means no limit.",
    class: "public",
    control: SIGN_IN_LIMIT,
  },
  RATE_LIMIT_LOGIN_ACCOUNT_WINDOW_SEC: {
    group: "rate-limits",
    label: "Window of failed sign-ins per account",
    help: "How long failed sign-ins of one account are counted together, in seconds.",
    class: "public",
    control: SIGN_IN_WINDOW,
  },
  RATE_LIMIT_PASSKEY_MAX: {
    group: "rate-limits",
    label: "Failed passkey sign-ins",
    help: "How many failed passkey sign-ins one address may make per window; 0 means no limit.",
    class: "public",
    control: SIGN_IN_LIMIT,
  },
  RATE_LIMIT_PASSKEY_WINDOW_SEC: {
    group: "rate-limits",
    label: "Window of failed passkey sign-ins",
    help: "How long failed passkey sign-ins of one address are counted together, in seconds.",
    class: "public",
    control: SIGN_IN_WINDOW,
  },
  RATE_LIMIT_AI_MAX: {
    group: "rate-limits",
    label: "AI requests",
    help: "How many requests to a model one person may start per window; 0 means no limit.",
    class: "public",
    control: LIMIT,
  },
  RATE_LIMIT_AI_WINDOW_SEC: {
    group: "rate-limits",
    label: "Window of AI requests",
    help: "How long the AI requests of one person are counted together, in seconds.",
    class: "public",
    control: LIMIT_WINDOW,
  },
  RATE_LIMIT_QUERY_MAX: {
    group: "rate-limits",
    label: "Database requests",
    help: "How many database requests one person may send per window; 0 means no limit.",
    class: "public",
    control: LIMIT,
  },
  RATE_LIMIT_QUERY_WINDOW_SEC: {
    group: "rate-limits",
    label: "Window of database requests",
    help: "How long the database requests of one person are counted together, in seconds.",
    class: "public",
    control: LIMIT_WINDOW,
  },
  RATE_LIMIT_UPLOAD_MAX: {
    group: "rate-limits",
    label: "Upload requests",
    help: "How many parts of files one person may upload per window; 0 means no limit.",
    class: "public",
    control: LIMIT,
  },
  RATE_LIMIT_UPLOAD_WINDOW_SEC: {
    group: "rate-limits",
    label: "Window of upload requests",
    help: "How long the upload requests of one person are counted together, in seconds.",
    class: "public",
    control: LIMIT_WINDOW,
  },
  RATE_LIMIT_IMPORT_MAX: {
    group: "rate-limits",
    label: "Connection imports",
    help: "How many connection imports one person may start per window; 0 means no limit.",
    class: "public",
    control: LIMIT,
  },
  RATE_LIMIT_IMPORT_WINDOW_SEC: {
    group: "rate-limits",
    label: "Window of connection imports",
    help: "How long the connection imports of one person are counted together, in seconds.",
    class: "public",
    control: LIMIT_WINDOW,
  },
  RATE_LIMIT_PASTE_MAX: {
    group: "rate-limits",
    label: "Pasted connection strings",
    help: "How many pasted connection strings of one person are read per window; 0 means no limit.",
    class: "public",
    control: LIMIT,
  },
  RATE_LIMIT_PASTE_WINDOW_SEC: {
    group: "rate-limits",
    label: "Window of pasted connection strings",
    help: "How long the pasted connection strings of one person are counted together, in seconds.",
    class: "public",
    control: LIMIT_WINDOW,
  },
  RATE_LIMIT_ANON_MAX: {
    group: "rate-limits",
    label: "Logged refusals",
    help: "How many refused requests of one address or person are logged per window; 0 logs all.",
    class: "public",
  },
  RATE_LIMIT_ANON_WINDOW_SEC: {
    group: "rate-limits",
    label: "Window of logged refusals",
    help: "How long refused requests of one address or person are counted together, in seconds.",
    class: "public",
  },
  OBJECT_DOWNLOAD_MAX_BYTES: {
    group: "file-limits",
    label: "Largest download",
    help: "Largest stored object that can be downloaded, in bytes; 0 turns downloads off.",
    class: "public",
    control: { kind: "number", min: 1, max: null, zero: "downloads are off", unit: "bytes" },
  },
  OBJECT_UPLOAD_MAX_BYTES: {
    group: "file-limits",
    label: "Largest upload",
    help: "Largest file that can be uploaded to a store, in bytes; 0 turns uploads off.",
    class: "public",
    control: { kind: "number", min: 1, max: null, zero: "uploads are off", unit: "bytes" },
  },
  ALLOW_CUSTOM_CONNECTIONS: {
    group: "policy",
    label: "Connections of users",
    help: "Whether people may open connections of their own beside the operator's; unset, they may without governance.",
    class: "public",
  },
  LIBREDB_RUN_CONFIRMATION: {
    group: "policy",
    label: "Run confirmation",
    help: "Whether statements without a needed confirmation are refused everywhere, not only on production and in migrations.",
    class: "public",
  },
  LIBREDB_ADMIN_FILE_ACCESS: {
    group: "policy",
    label: "Administrator file access",
    help: "What an administrator's statements reach: the connection's own database file, or every file and address.",
    class: "public",
  },
  LIBREDB_ENABLED_PROVIDERS: {
    group: "policy",
    label: "Enabled engines",
    help: "The engines this server uses; unset, those an administrator chose under Admin, Engines, or every engine.",
    class: "public",
  },
  AUTH_SESSION_TTL_SECONDS: {
    group: "policy",
    label: "Session lifetime",
    help: "How long a sign-in lasts, in seconds.",
    class: "public",
  },
  MASKING_POLICY_PATH: {
    group: "policy",
    label: "Display masking policy file",
    help: "File with the display masking policy, read at startup.",
    class: "public",
  },
  NEXT_PUBLIC_AUTH_PROVIDER: {
    group: "sign-in",
    label: "Sign-in mode",
    help: "How people sign in: with a password, an identity provider or OpenShift.",
    class: "public",
  },
  ADMIN_EMAIL: {
    group: "sign-in",
    label: "Administrator email",
    help: "Email of the administrator account that the environment sets up.",
    class: "public",
  },
  ADMIN_PASSWORD: {
    group: "sign-in",
    label: "Administrator password",
    help: "Password of the administrator account that the environment sets up.",
    class: "secret",
  },
  ADMIN_TOTP_SECRET: {
    group: "sign-in",
    label: "Administrator second factor",
    help: "Secret of the authenticator app of the administrator account the environment sets up.",
    class: "secret",
  },
  ADMIN_PASSWORD_RESET: {
    group: "sign-in",
    label: "Administrator reset",
    help: "Whether each start restores the administrator account and its password from the environment.",
    class: "public",
  },
  USER_EMAIL: {
    group: "sign-in",
    label: "User email",
    help: "Email of the user account that the environment sets up.",
    class: "public",
  },
  USER_PASSWORD: {
    group: "sign-in",
    label: "User password",
    help: "Password of the user account that the environment sets up; without one, it sets up none.",
    class: "secret",
  },
  USER_TOTP_SECRET: {
    group: "sign-in",
    label: "User second factor",
    help: "Secret of the authenticator app of the user account the environment sets up.",
    class: "secret",
  },
  JWT_SECRET: {
    group: "sign-in",
    label: "Session secret",
    help: "Secret that signs every session and, without a storage encryption key, encrypts saved credentials.",
    class: "secret",
  },
  AUTH_BOOTSTRAP: {
    group: "sign-in",
    label: "First-start secrets",
    help: "Whether Studio makes a missing session secret and administrator password at first start; unset, it does.",
    class: "public",
  },
  AUTH_COOKIE_SECURE: {
    group: "sign-in",
    label: "Secure cookies",
    help: "Whether browsers send Studio's cookies over HTTPS only; unset, they do, except on localhost.",
    class: "public",
  },
  PASSKEY_ORIGIN: {
    group: "sign-in",
    label: "Passkey address",
    help: "The exact address people open Studio at to sign in with a passkey.",
    class: "public",
  },
  LAUNCH_TOKEN_SECRET: {
    group: "sign-in",
    label: "Launch secret",
    help: "Secret a hosting platform signs its sign-in links with.",
    class: "secret",
  },
  LAUNCH_TOKEN_AUDIENCE: {
    group: "sign-in",
    label: "Launch audience",
    help: "Name of this Studio in the sign-in links of a hosting platform.",
    class: "public",
  },
  LAUNCH_TOKEN_ISSUER: {
    group: "sign-in",
    label: "Launch issuer",
    help: "Name of the hosting platform in its sign-in links.",
    class: "public",
  },
  OIDC_ISSUER: {
    group: "sign-in",
    label: "Identity provider",
    help: "Address of the identity provider people sign in with.",
    class: "public",
  },
  OIDC_PUBLIC_URL: {
    group: "sign-in",
    label: "Studio address for sign-in",
    help: "Address of Studio that the identity provider sends people back to.",
    class: "public",
  },
  OIDC_CLIENT_ID: {
    group: "sign-in",
    label: "Client id",
    help: "Name Studio is registered under at the identity provider.",
    class: "public",
  },
  OIDC_CLIENT_SECRET: {
    group: "sign-in",
    label: "Client secret",
    help: "Secret Studio identifies itself to the identity provider with.",
    class: "secret",
  },
  OIDC_SCOPE: {
    group: "sign-in",
    label: "Scopes",
    help: "What Studio asks the identity provider to tell about a person.",
    class: "public",
  },
  OIDC_ROLE_CLAIM: {
    group: "sign-in",
    label: "Role claim",
    help: "Where in the identity provider's answer the roles of a person are.",
    class: "public",
  },
  OIDC_ADMIN_ROLES: {
    group: "sign-in",
    label: "Administrator roles",
    help: "Roles at the identity provider that make a person a Studio administrator.",
    class: "public",
  },
  OIDC_USER_ROLES: {
    group: "sign-in",
    label: "User roles",
    help: "Roles at the identity provider that may sign in as a user; unset, none is required.",
    class: "public",
  },
  OIDC_ROLE_PREFIX: {
    group: "sign-in",
    label: "Role prefix",
    help: "Beginning of the provider roles that Studio also matches against its connections.",
    class: "public",
  },
  OIDC_ALLOWED_EMAIL_DOMAINS: {
    group: "sign-in",
    label: "Allowed email domains",
    help: "Email domains whose accounts may sign in; unset, every account may.",
    class: "public",
  },
  OIDC_PROMPT: {
    group: "sign-in",
    label: "Sign-in prompt",
    help: "What Studio tells the identity provider to ask a person at sign-in.",
    class: "public",
  },
  OIDC_AUTO_REDIRECT: {
    group: "sign-in",
    label: "Automatic redirect",
    help: "Whether the sign-in page sends people straight to the identity provider.",
    class: "public",
  },
  OIDC_LOGOUT_HINT: {
    group: "sign-in",
    label: "Sign-out hint",
    help: "Whether signing out hands the identity provider the ID token of the sign-in.",
    class: "public",
  },
  OIDC_BEARER_AUDIENCE: {
    group: "sign-in",
    label: "App token audience",
    help: "Audience of the access tokens with which native apps may call Studio.",
    class: "public",
  },
  OIDC_BEARER_CLIENT_IDS: {
    group: "sign-in",
    label: "App client ids",
    help: "Apps whose access tokens Studio accepts; unset, any client of the provider.",
    class: "public",
  },
  STORAGE_PROVIDER: {
    group: "storage",
    label: "Storage",
    help: "Where connections and saved work are kept: in the browser or on the server.",
    class: "public",
  },
  STORAGE_SQLITE_PATH: {
    group: "storage",
    label: "Storage file",
    help: "File of the storage database; its directory also holds generated secrets and samples in every mode.",
    class: "public",
  },
  STORAGE_LIBREDB_PATH: {
    group: "storage",
    label: "LibreDB storage file",
    help: "File of the storage database when it is LibreDB; unset, it is beside the storage file.",
    class: "public",
  },
  STORAGE_POSTGRES_URL: {
    group: "storage",
    label: "Storage database",
    help: "Address of the storage database when it is a database server.",
    class: "secret",
  },
  STORAGE_POSTGRES_SCHEMA: {
    group: "storage",
    label: "Storage schema",
    help: "Schema of Studio's tables in the storage database on a database server.",
    class: "public",
  },
  STORAGE_ENCRYPTION_KEY: {
    group: "storage",
    label: "Storage encryption key",
    help: "Key that encrypts saved credentials; unset, it is made from the session secret.",
    class: "secret",
  },
  STORAGE_ENCRYPTION_RESEAL: {
    group: "storage",
    label: "Re-seal",
    help: "Whether the next start encrypts every saved credential again.",
    class: "public",
  },
  STORAGE_ENCRYPTION_REQUIRE_V2: {
    group: "storage",
    label: "Current encryption only",
    help: "Whether Studio reads only credentials saved in the current encryption format.",
    class: "public",
  },
  STORAGE_LEGACY_OWNER_PROOF: {
    group: "storage",
    label: "Owner of earlier work",
    help: "Which kind of email proves at sign-in whose work an earlier release saved.",
    class: "public",
  },
  LIBREDB_STORED_SETTINGS: {
    group: "storage",
    label: "Stored settings",
    help: "Whether Studio uses the settings saved in its store beside those of the environment.",
    class: "public",
  },
  LIBREDB_DATA_PERSISTENCE: {
    group: "storage",
    label: "Data directory",
    help: "Whether the operator states that the data directory survives a restart.",
    class: "public",
  },
  HOSTNAME: {
    group: "network",
    label: "Listen address",
    help: "Address the server listens on; some launchers and the desktop application set it themselves.",
    class: "public",
  },
  BASE_PATH: {
    group: "network",
    label: "Base path",
    help: "Path under which Studio is served.",
    class: "public",
    fixedAtBuild: true,
  },
  ALLOWED_ORIGINS: {
    group: "network",
    label: "Allowed origins",
    help: "Further addresses from which browsers may send changes to Studio.",
    class: "public",
  },
  TRUST_PROXY_HEADERS: {
    group: "network",
    label: "Proxy headers",
    help: "Whether Studio trusts the client address, host and protocol a proxy states; unset, it does.",
    class: "public",
  },
  TRUSTED_PROXY_HOPS: {
    group: "network",
    label: "Proxies in front",
    help: "How many proxies stand between Studio and its clients.",
    class: "public",
  },
  NODE_EXTRA_CA_CERTS: {
    group: "network",
    label: "Extra certificates",
    help: "File with further certificate authorities that Studio trusts.",
    class: "public",
  },
  DB_HTTP_BLOCK_PRIVATE_HOSTS: {
    group: "network",
    label: "Block private addresses",
    help: "Whether HTTP database connections are kept off private addresses, except the operator's own.",
    class: "public",
  },
  CSP_REPORT_ONLY: {
    group: "network",
    label: "Content policy",
    help: "Whether browsers only report what the content security policy would block.",
    class: "public",
  },
  HSTS_INCLUDE_SUBDOMAINS: {
    group: "network",
    label: "HTTPS for subdomains",
    help: "Whether browsers must use HTTPS for the subdomains of Studio's host too.",
    class: "public",
  },
  NEXT_PUBLIC_MONACO_VS_PATH: {
    group: "network",
    label: "Editor files",
    help: "Address the browser loads the code editor from.",
    class: "public",
    fixedAtBuild: true,
  },
  LOG_LEVEL: {
    group: "network",
    label: "Log level",
    help: "Least important messages the server still logs: debug, info, warn or error.",
    class: "public",
  },
  LIBREDB_NO_BANNER: {
    group: "network",
    label: "Startup banner",
    help: "Whether the server leaves out the banner it prints when it starts.",
    class: "public",
  },
  GLIBC_TUNABLES: {
    group: "network",
    label: "C library settings",
    help: "Memory settings the C library reads when the server process starts on Linux.",
    class: "public",
  },
  SEED_CONFIG_PATH: {
    group: "connections",
    label: "Connections file",
    help: "File with the connections the operator provides.",
    class: "public",
  },
  SEED_CACHE_TTL_MS: {
    group: "connections",
    label: "Connections file cache",
    help: "How long Studio uses the connections and discovery files before reading them again, in milliseconds.",
    class: "public",
  },
  SEED_LITERAL_VALUES: {
    group: "connections",
    label: "Literal values",
    help: "Whether the connections file is used as written, without filling in references.",
    class: "public",
  },
  SEED_DISCOVERY_PATH: {
    group: "connections",
    label: "Discovery file",
    help: "File in which a platform's discovery lists the databases it found.",
    class: "public",
  },
  SEED_DISCOVERY_MAX_AGE_MS: {
    group: "connections",
    label: "Discovery file age",
    help: "How old the discovery file may grow before its connections disappear, in milliseconds.",
    class: "public",
  },
  SEED_KUBERNETES_DISCOVERY_PATH: {
    group: "connections",
    label: "Cluster discovery file",
    help: "File in which a cluster's discovery lists the databases it found.",
    class: "public",
  },
  SEED_KUBERNETES_DISCOVERY_MAX_AGE_MS: {
    group: "connections",
    label: "Cluster discovery file age",
    help: "How old the cluster discovery file may grow before its connections disappear, in milliseconds.",
    class: "public",
  },
  SEED_KUBERNETES_DISCOVERY_CLUSTER_DOMAIN: {
    group: "connections",
    label: "Cluster domain",
    help: "DNS domain of the cluster whose databases are discovered.",
    class: "public",
  },
  VAULT_ADDR: {
    group: "connections",
    label: "Vault address",
    help: "Address of the Vault server that holds credentials of the operator's connections.",
    class: "public",
  },
  VAULT_TOKEN: {
    group: "connections",
    label: "Vault token",
    help: "Token Studio reads Vault with.",
    class: "secret",
  },
  VAULT_ROLE: {
    group: "connections",
    label: "Vault role",
    help: "Role Studio signs in to Vault with when it has no token.",
    class: "public",
  },
  VAULT_K8S_TOKEN_PATH: {
    group: "connections",
    label: "Vault sign-in token file",
    help: "File with the service account token Studio signs in to Vault with.",
    class: "public",
  },
  VAULT_K8S_AUTH_PATH: {
    group: "connections",
    label: "Vault sign-in path",
    help: "Where Vault offers the service account sign-in.",
    class: "public",
  },
  VAULT_NAMESPACE: {
    group: "connections",
    label: "Vault namespace",
    help: "Namespace in Vault that Studio reads.",
    class: "public",
  },
  VAULT_CACHE_TTL_MS: {
    group: "connections",
    label: "Vault cache",
    help: "How long Studio keeps a credential it read from Vault, in milliseconds.",
    class: "public",
  },
  LIBREDB_PROVIDERS_DIR: {
    group: "providers",
    label: "Packages directory",
    help: "Directory with further provider packages, read when the server starts.",
    class: "public",
  },
  LIBREDB_PROVIDER_INSTALL: {
    group: "providers",
    label: "Install from Admin",
    help: "Whether administrators may install provider packages under Admin, Engines.",
    class: "public",
  },
  LIBREDB_PROVIDER_INSTALL_DIR: {
    group: "providers",
    label: "Install directory",
    help: "Directory into which each start installs the packages chosen in Admin.",
    class: "public",
  },
  LIBREDB_PROVIDER_GRANTS_FILE: {
    group: "providers",
    label: "Grants file",
    help: "File that states what the installed provider packages may do.",
    class: "public",
  },
  KUBERNETES_ACCESS_REVIEW: {
    group: "cluster",
    label: "Access review",
    help: "Whether the cluster decides who may sign in, who administers Studio, and which discovered connections open.",
    class: "public",
  },
  KUBERNETES_ACCESS_REVIEW_ADMIN_DEPLOYMENT: {
    group: "cluster",
    label: "Administrator deployment",
    help: "Studio's Deployment; whoever may update it is a Studio administrator.",
    class: "public",
  },
  KUBERNETES_ACCESS_REVIEW_ADMIN_LIBREDBSTUDIO: {
    group: "cluster",
    label: "Administrator resource",
    help: "Studio's operator resource; whoever may update it is a Studio administrator.",
    class: "public",
  },
  KUBERNETES_ACCESS_REVIEW_SIGN_IN: {
    group: "cluster",
    label: "Sign-in review",
    help: "What a person must be allowed to do in the cluster to sign in.",
    class: "public",
  },
  KUBERNETES_ACCESS_REVIEW_API_URL: {
    group: "cluster",
    label: "Review API address",
    help: "Address of the cluster's API server that answers the access reviews.",
    class: "public",
  },
  KUBERNETES_ACCESS_REVIEW_TOKEN_PATH: {
    group: "cluster",
    label: "Review token file",
    help: "File with the service account token Studio asks for access reviews with.",
    class: "public",
  },
  KUBERNETES_ACCESS_REVIEW_CA_PATH: {
    group: "cluster",
    label: "Review certificate file",
    help: "File with the certificate authority of the API server that answers access reviews.",
    class: "public",
  },
  KUBERNETES_ACCESS_REVIEW_CACHE_SECONDS: {
    group: "cluster",
    label: "Review cache",
    help: "How long Studio keeps the answer of an access review, in seconds.",
    class: "public",
  },
  OPENSHIFT_OAUTH_CLIENT_ID: {
    group: "cluster",
    label: "OpenShift client id",
    help: "Service account Studio signs people in with on OpenShift.",
    class: "public",
  },
  OPENSHIFT_PUBLIC_URL: {
    group: "cluster",
    label: "OpenShift Studio address",
    help: "Address of Studio that OpenShift sends people back to after sign-in.",
    class: "public",
  },
  OPENSHIFT_OAUTH_TOKEN_FILE: {
    group: "cluster",
    label: "OpenShift client token file",
    help: "File with the token Studio identifies itself to OpenShift's sign-in with.",
    class: "public",
  },
  OPENSHIFT_API_URL: {
    group: "cluster",
    label: "OpenShift API address",
    help: "Address of the OpenShift API server that says who signed in and what they may use.",
    class: "public",
  },
  OPENSHIFT_API_CA_FILE: {
    group: "cluster",
    label: "OpenShift certificate file",
    help: "File with the certificate authority of the OpenShift API server.",
    class: "public",
  },
  GOVERNANCE_SOURCE: {
    group: "governance",
    label: "Governance",
    help: "Whether a control plane decides who may use which connection.",
    class: "public",
  },
  GOVERNANCE_POSTGRES_URL: {
    group: "governance",
    label: "Governance database",
    help: "Address of the database in which the control plane publishes connections and grants.",
    class: "secret",
  },
  GOVERNANCE_POSTGRES_SCHEMA: {
    group: "governance",
    label: "Governance schema",
    help: "Schema of the control plane's tables in that database.",
    class: "public",
  },
  GOVERNANCE_REFRESH_MS: {
    group: "governance",
    label: "Refresh interval",
    help: "How often Studio reads the governance database without being notified, in milliseconds.",
    class: "public",
  },
  GOVERNANCE_MAX_STALENESS_MS: {
    group: "governance",
    label: "Longest staleness",
    help: "How long Studio goes on without reaching the governance database, in milliseconds.",
    class: "public",
  },
  GOVERNANCE_ALLOWED_ENGINES: {
    group: "governance",
    label: "Governed engines",
    help: "The database engines whose connections Studio takes from the control plane.",
    class: "public",
  },
  GOVERNANCE_INSTANCE_ID: {
    group: "governance",
    label: "Instance id",
    help: "Name under which this Studio reports to the control plane.",
    class: "public",
  },
  GOVERNANCE_PRIVATE_KEYS_FILE: {
    group: "governance",
    label: "Governance key file",
    help: "File with the keys that open the credentials of governed connections.",
    class: "public",
  },
} as const satisfies Record<string, SettingDefinition>;

export type SettingName = keyof typeof DEFINITIONS;

export type ListedSetting = SettingDefinition & { readonly name: SettingName };

/** The list, in the order the page shows it. */
export const SETTINGS: readonly ListedSetting[] = Object.entries<SettingDefinition>(DEFINITIONS).map(
  ([name, definition]) => ({ ...definition, name: name as SettingName }),
);

/** The settings the page edits: those with a control. */
export type EditableSettingName = {
  [Name in SettingName]: (typeof DEFINITIONS)[Name] extends { readonly control: SettingControl } ? Name : never;
}[SettingName];

/** The settings of MCP, all of which the page edits. */
export type McpSettingName = Extract<EditableSettingName, `LIBREDB_MCP_${string}`>;

/** The control of each setting the page edits. */
export const EDITABLE_SETTINGS: ReadonlyMap<EditableSettingName, SettingControl> = new Map(
  SETTINGS.flatMap(({ name, control }) => (control === undefined ? [] : [[name as EditableSettingName, control]])),
);

export function controlOf(name: EditableSettingName): SettingControl {
  return DEFINITIONS[name].control;
}

export function isEditableSetting(name: string): name is EditableSettingName {
  return EDITABLE_SETTINGS.has(name as EditableSettingName);
}

const PUBLIC_SETTINGS: ReadonlySet<string> = new Set(
  SETTINGS.filter((setting) => setting.class === "public").map(({ name }) => name),
);

/**
 * Whether `name` is a secret, or decides where one is sent or which one is accepted; a name this Studio does not know
 * may be either. A change of such a setting needs a recent sign-in.
 */
export const decidesAboutASecret = (name: string): boolean => !PUBLIC_SETTINGS.has(name);
