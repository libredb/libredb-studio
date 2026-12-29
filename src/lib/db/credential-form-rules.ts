/**
 * The form rules of an agent credential (`agentUser`, `agentPassword`) against its engine's grant of the agent
 * credential claim, as structured refusals: one function the seed loader words today (`refuseInvalidAgentCredential`
 * in src/lib/seed/types.ts) and every other reader can word for its own surface, so no two readers hold the rules
 * apart. A refusal names the rule and the field, never a value.
 *
 * Named without a leading `agent`: the seed types reach it, the published package's declarations reach those, and
 * tests/unit/agent-package-boundary.test.ts counts every path segment that starts with `agent` as an agent module.
 *
 * Pure and browser-safe: it imports a type and the credential warning readers, which import nothing. What is a
 * reference is the caller's predicate, since resolving one is the server's: a reference is unknown here, so a rule
 * that compares values skips it.
 */
import type { SeedAgentCredential } from "@/lib/db/connection-fields";
import { type CredentialWarning, publishedDefaultPairWarningIn } from "@/lib/db/credential-warnings";

/** The two fields of an agent credential, in the order a refusal names them. */
export const AGENT_FIELDS = ["agentUser", "agentPassword"] as const;

export type AgentCredentialRule =
  | "takes-none"
  | "secret-alone"
  | "half-pair"
  | "beside-connection-string"
  | "superseded"
  | "own-user"
  | "published-default"
  | "secret-beside-user";

export interface AgentCredentialRefusal {
  readonly rule: AgentCredentialRule;
  readonly field: "agentUser" | "agentPassword" | "connectionString";
  /** The other field of the pair; `half-pair` only. */
  readonly missing?: "agentUser" | "agentPassword";
  /** The field the engine signs in with in preference to the agent credential; `superseded` only. */
  readonly superseding?: string;
  /** The engine's sentence for the published default pair; `published-default` only. */
  readonly warning?: string;
}

export interface AgentCredentialEngineFacts {
  /** The engine's grant of the agent credential claim, or null where the engine takes none. */
  readonly credential: SeedAgentCredential | null;
  /** Called only by the rules that read the engine's connection facts, as the seed refinement reads them today. */
  readonly connection: () => {
    readonly fields: readonly string[];
    readonly credentialWarnings: readonly CredentialWarning[];
  };
}

export type AgentCredentialFields = Readonly<Record<string, unknown>> & {
  readonly user?: string;
  readonly connectionString?: string;
  readonly agentUser?: string;
  readonly agentPassword?: string;
};

/** Set, as the factory's form check reads a field: an empty string counts as absent. */
const isSet = (value: string | undefined): value is string => value !== undefined && value !== "";

/**
 * The refusals of `conn`'s agent credential under its engine's `facts`, in the order the seed loader adds them, or
 * none when `conn` sets no agent field. `isReference` tells a value resolution replaces from one shown as it is.
 */
export function agentCredentialRefusals(
  conn: AgentCredentialFields,
  facts: AgentCredentialEngineFacts,
  isReference: (value: string) => boolean,
): readonly AgentCredentialRefusal[] {
  const isLiteral = (value: string | undefined): value is string => isSet(value) && !isReference(value);
  const present = AGENT_FIELDS.filter((field) => conn[field] !== undefined);
  if (present.length === 0) return [];
  const row = facts.credential;
  if (row === null) return present.map((field) => ({ rule: "takes-none", field }));
  const refusals: AgentCredentialRefusal[] = [];
  if (row.form === "secret" && conn.agentUser !== undefined) {
    refusals.push({ rule: "secret-alone", field: "agentUser" });
  }
  const set = AGENT_FIELDS.filter((field) => isSet(conn[field]));
  if (row.form !== "secret" && set.length === 1) {
    const [field] = set;
    refusals.push({ rule: "half-pair", field, missing: field === "agentUser" ? "agentPassword" : "agentUser" });
  }
  if (conn.connectionString !== undefined) {
    refusals.push({ rule: "beside-connection-string", field: "connectionString" });
  }
  const superseding = row.supersededBy.find((field) => conn[field] !== undefined);
  if (superseding !== undefined) {
    refusals.push({ rule: "superseded", field: present[0], superseding });
  }
  if (
    row.form === "dedicated-pair" &&
    isLiteral(conn.agentUser) &&
    isLiteral(conn.user) &&
    conn.agentUser.trim().toLowerCase() === conn.user.trim().toLowerCase()
  ) {
    refusals.push({ rule: "own-user", field: "agentUser" });
  }
  if (row.form !== "secret" && isLiteral(conn.agentUser) && isLiteral(conn.agentPassword)) {
    const warning = publishedDefaultPairWarningIn(facts.connection().credentialWarnings, {
      user: conn.agentUser,
      password: conn.agentPassword,
    });
    if (warning !== undefined) refusals.push({ rule: "published-default", field: "agentPassword", warning });
  }
  if (
    row.form === "secret" &&
    isSet(conn.agentPassword) &&
    isLiteral(conn.user) &&
    facts.connection().fields.includes("user")
  ) {
    refusals.push({ rule: "secret-beside-user", field: "agentPassword" });
  }
  return refusals;
}
