import type { EngineGrants } from "@/lib/db/claim-grants";
import type { SeedAgentCredential } from "@/lib/db/connection-fields";
import type { AgentCredentialRefusal } from "@/lib/db/credential-form-rules";
import type { OwnConnectionsUnavailableReason, OwnConnectionsUnmet } from "@/lib/own-connections/vocabulary";
import { SERVER_STORES } from "@/lib/storage/provider-type";

/**
 * Every sentence Studio shows about Agent, Plan and MCP on a user's own connections (#3632), in one
 * place, so the connection dialog, the agent panel and the MCP settings page say the same thing.
 *
 * Import-free except the vocabulary, the names of the stores and types, so the browser reads it. The three hold sentences are the
 * agent's own: `src/lib/agent/config.ts` returns these constants as the detail of its holds, so the
 * text has one home.
 */

export const GOVERNANCE_HOLD_SENTENCE =
  "GOVERNANCE_SOURCE is set: this version of Studio does not run the agent under governance, so this server runs no agent whatever else is configured";

export const ACCESS_REVIEW_HOLD_SENTENCE =
  "KUBERNETES_ACCESS_REVIEW is on: this version of Studio does not run the agent under the Kubernetes access review, so this server runs no agent whatever else is configured";

export const SIGN_IN_MODE_HOLD_SENTENCE =
  "NEXT_PUBLIC_AUTH_PROVIDER is not local or oidc: this version of Studio does not run the agent with OpenShift sign-in, so this server runs no agent whatever else is configured";

const SENTENCES: Readonly<Record<OwnConnectionsUnavailableReason, string>> = {
  GOVERNANCE_HOLD: `${GOVERNANCE_HOLD_SENTENCE}.`,
  ACCESS_REVIEW_HOLD: `${ACCESS_REVIEW_HOLD_SENTENCE}.`,
  SIGN_IN_MODE_HOLD: `${SIGN_IN_MODE_HOLD_SENTENCE}.`,
  CUSTOM_CONNECTIONS_OFF:
    "This server opens only the operator's connections (ALLOW_CUSTOM_CONNECTIONS is off), so your own connections cannot be used here.",
  STORAGE_LOCAL: `Your connections are kept only in this browser, so the server cannot open them for Agent, Plan or MCP. The operator who runs Studio turns this on by setting STORAGE_PROVIDER to ${SERVER_STORES}.`,
  SWITCH_OFF:
    "Agent, Plan and MCP are off for your own connections on this server. An administrator turns them on with LIBREDB_AI_ON_USER_CONNECTIONS.",
  SETTINGS_UNKNOWN:
    "Studio cannot use its stored settings, so it does not know whether Agent, Plan and MCP may use your own connections, and keeps them off. An administrator can see why on Admin, Settings.",
  POLICY_UNREAD:
    "Studio could not read this server's connection policy, so it cannot tell whether Agent, Plan and MCP can use your own connections. Reload the page to read it again.",
};

export function ownConnectionsUnavailableSentence(reason: OwnConnectionsUnavailableReason): string {
  return SENTENCES[reason];
}

/** The sentences of the unmet conditions, joined by one space. */
export function ownConnectionsRefusal(unmet: readonly OwnConnectionsUnmet[]): string {
  return unmet.map(ownConnectionsUnavailableSentence).join(" ");
}

/** The answer to an `own:` id that names none of the caller's stored connections, which names no other owner. */
export const OWN_CONNECTION_NOT_FOUND_MESSAGE = "None of your connections has this id: it may have been deleted.";

/** The answer while the server's store cannot be read; the log line carries the cause. */
export const OWN_CONNECTIONS_UNREADABLE_MESSAGE =
  "Your stored connections could not be read from the server's store. Try again; the server log names the cause.";

/** `items` as a sentence names them: "a", "a and b", "a, b and c". */
function listed(items: readonly string[]): string {
  if (items.length < 2) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/**
 * The refusal of a stored connection with a saved secret the server could not open, naming each field: the connection
 * is never opened with a field missing, so its owner enters the value again.
 */
export function ownSecretUnreadableSentence(paths: readonly string[]): string {
  const pronoun = paths.length === 1 ? "it" : "them";
  return `The server could not open the saved ${listed(paths)} of this connection, so it does not open the connection without ${pronoun}. Enter ${listed(paths)} again in the connection dialog and save.`;
}

/** The label of each field a refusal of the agent credential names, under any form but a secret alone. */
const AGENT_FIELD_LABELS: Readonly<Record<AgentCredentialRefusal["field"], string>> = {
  agentUser: "Agent user",
  agentPassword: "Agent password",
  connectionString: "the connection string",
};

/**
 * The label the connection dialog's AI access panel gives `field`, and the name every sentence to its owner uses for it:
 * an engine whose agent credential `form` is a secret alone names agentPassword "Agent secret". `form` is null where the
 * engine takes no agent credential.
 */
export function agentFieldLabel(
  field: AgentCredentialRefusal["field"],
  form: SeedAgentCredential["form"] | null,
): string {
  return field === "agentPassword" && form === "secret" ? "Agent secret" : AGENT_FIELD_LABELS[field];
}

/**
 * The refusal of a stored connection whose agent credential field is present and not text, which no rule of the
 * engine's form can read, naming the field by its label in the connection dialog's AI access panel (`agentFieldLabel`).
 */
export function ownAgentFieldNotTextSentence(
  field: "agentUser" | "agentPassword",
  form: SeedAgentCredential["form"] | null,
): string {
  const label = agentFieldLabel(field, form);
  return `The saved ${label} of this connection is not text, so Studio cannot read it. Enter ${label} again in this connection's AI access and save, or clear it.`;
}

/**
 * The refusal of a stored connection's agent credential under its engine's form, in the owner's words: each rule says
 * what is wrong and ends with what to change, in the connection's AI access where the change is made there.
 * `engineLabel` is the engine's display name; `separateFields` the fields its connection takes besides a connection
 * string, which `beside-connection-string` names; `form` the engine's agent credential form, null where it takes none,
 * which names each field as the panel labels it.
 */
export function ownAgentCredentialSentence(
  refusal: AgentCredentialRefusal,
  engineLabel: string,
  separateFields: readonly string[],
  form: SeedAgentCredential["form"] | null,
): string {
  const label = agentFieldLabel(refusal.field, form);
  const agentUser = agentFieldLabel("agentUser", form);
  switch (refusal.rule) {
    case "takes-none":
      return `${engineLabel} takes no agent credential, so Agent, Plan and MCP cannot run under one. Clear ${label} in this connection's AI access.`;
    case "secret-alone":
      return `An agent credential on ${engineLabel} is a secret alone. Clear ${agentUser} in this connection's AI access.`;
    case "half-pair":
      return `An agent credential on ${engineLabel} is a user and a password together. Set both in this connection's AI access, or clear ${label}.`;
    case "beside-connection-string":
      return `An agent credential is not used beside a connection string on ${engineLabel}. Enter this connection in its separate fields (${separateFields.join(", ")}), or clear the agent credential in this connection's AI access.`;
    case "superseded":
      return `This connection sets ${refusal.superseding}, which ${engineLabel} signs in with in preference to a user and a password, so Agent, Plan and MCP would run under the connection's own credential. Remove ${refusal.superseding}, or clear the agent credential in this connection's AI access.`;
    case "own-user":
      return `${agentUser} names this connection's own user, and ${engineLabel} takes only an agent user of its own. Name a dedicated agent user in this connection's AI access.`;
    case "published-default":
      return `${refusal.warning} An agent credential exists to narrow what Agent, Plan and MCP can do, and a published default narrows nothing. Give the agent a credential of its own in this connection's AI access.`;
    case "secret-beside-user":
      return `${engineLabel} signs in with this connection's user beside the agent's secret, which has no read-only form. Remove the user from this connection, or clear ${label} in this connection's AI access.`;
  }
}

/** What `/settings/mcp` says of a user's own connections while Agent, Plan and MCP may use them. */
export const MCP_OWN_CONNECTIONS_AVAILABLE_SENTENCE =
  "Your own connections: tick Expose to MCP clients in a connection's AI access panel, and your tokens list it beside the connections above.";

/** Why MCP lists a user's ticked connection unavailable when its engine is offered to no MCP client. */
export function ownMcpNotOfferedSentence(engineLabel: string): string {
  return `LibreDB Studio does not offer ${engineLabel} to MCP clients, so your tokens cannot read this connection. Untick Expose to MCP clients in this connection's AI access.`;
}

/** Why MCP lists a user's ticked connection unavailable when its engine is read only under an agent credential. */
export function ownMcpCredentialRequiredSentence(engineLabel: string): string {
  return `MCP reads ${engineLabel} only under a read-only agent credential of the connection's own, and this connection has none. Set an agent credential in this connection's AI access, or untick Expose to MCP clients.`;
}

/** Why a user's own connection is never read by Agent, Plan or MCP when its engine is read only beneath read roots. */
export function ownReadRootsSentence(engineLabel: string): string {
  return `${engineLabel} is read by Agent, Plan and MCP only beneath read roots an operator declares on a seed connection, so they cannot read a connection of your own on it.`;
}

/** Why MCP lists a user's ticked connection unavailable when its engine opens only with file access the caller lacks. */
export function ownMcpFileAccessSentence(engineLabel: string): string {
  return `${engineLabel} opens only with full file access, which Studio grants an admin alone, so your tokens cannot read this connection. Untick Expose to MCP clients in this connection's AI access.`;
}

/** The same, for an administrator whom only the server's setting denies that access. */
export function ownMcpAdministratorFileAccessSentence(engineLabel: string): string {
  return `${engineLabel} opens only with full file access, which this server gives an administrator only when its operator sets LIBREDB_ADMIN_FILE_ACCESS=full, so your tokens cannot read this connection. Untick Expose to MCP clients in this connection's AI access until then.`;
}

/** Why list_connections cannot list a user's own ticked connection: it alone does not fit one result. */
export function ownMcpTooLargeSentence(connectionId: string): string {
  return `The connection ${connectionId} cannot be listed within the 32 KiB result limit on its own. Shorten its name, environment or database in the connection dialog, or untick Expose to MCP clients in its AI access.`;
}

/**
 * What the connection dialog's AI access panel says while Agent, Plan and MCP may use a user's own connections: what
 * this server allows, and no read of this connection, which its engine's grants and its agent credential still decide.
 */
export const OWN_CONNECTIONS_AVAILABLE_SENTENCE =
  "This server lets Agent, Plan and MCP use your own connections, as far as each connection's engine allows. Tick Expose to MCP clients to offer this connection to your MCP tokens.";

/** What the AI access panel says, alone, of a connection from the operator's seed file. */
export const SEED_CONNECTION_AI_ACCESS_SENTENCE =
  "This connection comes from the operator's seed file, so its AI access is set there.";

/** What the AI access panel says of a seed connection that sends the values of columns, and of one that does not. */
export const SEED_COLUMN_VALUES_ON_SENTENCE =
  "With Can read data, the agent's model is sent the values of columns with few different values. Masked columns are left out.";
export const SEED_COLUMN_VALUES_OFF_SENTENCE =
  "The values of columns with few different values are not sent to the agent's model.";

/** Why no values of columns are sent on a connection that has them on: one sentence per reason. */
export const COLUMN_VALUES_RULES_UNREAD_SENTENCE =
  "No values are sent, because your masking rules could not be read from the server yet.";

export function columnValuesPatternSentence(rule: string): string {
  return `No values are sent, because your masking rule ${rule} is a pattern, and only plain column names can be left out.`;
}

export function columnValuesNameTooLongSentence(rule: string, most: number): string {
  return `No values are sent, because your masking rule ${rule} holds a column name longer than ${most} characters.`;
}

export function columnValuesTooManyNamesSentence(most: number): string {
  return `No values are sent, because your masking rules hold more than ${most} column names.`;
}

/** What the AI access panel says in place of the agent credential fields of an engine that takes none. */
export function ownNoAgentCredentialSentence(engineLabel: string): string {
  return `${engineLabel} takes no agent credential: any read of this connection runs under its own login, where ${engineLabel} accepts that login as read-only.`;
}

/**
 * What the AI access panel says of an engine a user's own connection can never use for an agent read or MCP, read
 * from its grants, one sentence per limit: no agent read, read only beneath read roots, offered to no MCP client.
 */
export function ownEngineLimitSentences(
  engineLabel: string,
  grants: Pick<EngineGrants, "agentExecution" | "readRootsRequired" | "exposable">,
): readonly string[] {
  return [
    ...(grants.agentExecution
      ? []
      : [`Studio runs no Agent or Plan read on ${engineLabel}, so Agent and Plan cannot read this connection.`]),
    ...(grants.readRootsRequired ? [ownReadRootsSentence(engineLabel)] : []),
    ...(grants.exposable
      ? []
      : [
          `LibreDB Studio does not offer ${engineLabel} to MCP clients, so Expose to MCP clients lets no token read this connection.`,
        ]),
  ];
}
