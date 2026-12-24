/**
 * Which variable of the environment keeps a value saved on the page out of force, and what a person is told of it. Every
 * lock is here, those of the features that another setting holds off included, so whoever adds one finds its words.
 */
import { agentHold } from "@/lib/agent/config";
import { EGRESS_VARIABLE } from "@/lib/db/egress-decision";
import { mcpHold } from "@/lib/mcp/config";
import type { EditableSettingName } from "./definitions";
import { guardHoldsAddresses } from "./stored-source";
import { lockedBy } from "./values";

export interface Lock {
  readonly variable: string;
  /** What is so in the environment of the server, such as "KUBERNETES_ACCESS_REVIEW is on". */
  readonly words: string;
}

type HoldingVariable = NonNullable<ReturnType<typeof mcpHold> | ReturnType<typeof agentHold>>["variable"];

const HOLDING: Readonly<Record<HoldingVariable, string>> = {
  GOVERNANCE_SOURCE: "set",
  KUBERNETES_ACCESS_REVIEW: "on",
  NEXT_PUBLIC_AUTH_PROVIDER: "set to a sign-in mode other than local and oidc",
};

/** The switches a feature does not ask while something holds it off. */
const HOLDS: Partial<Record<EditableSettingName, () => { readonly variable: HoldingVariable } | null>> = {
  LIBREDB_AGENT_ENABLED: agentHold,
  LIBREDB_MCP_ENABLED: mcpHold,
};

/** What keeps a stored value of `name` out of force, its own variable before any other, or null. */
export function lockFor(name: EditableSettingName): Lock | null {
  const set = lockedBy(name);
  if (set !== null) return { variable: set, words: `${set} is set` };
  if (name === "LLM_API_URL" && guardHoldsAddresses()) {
    return { variable: EGRESS_VARIABLE, words: `${EGRESS_VARIABLE} is on` };
  }
  const variable = HOLDS[name]?.()?.variable;
  return variable === undefined ? null : { variable, words: `${variable} is ${HOLDING[variable]}` };
}

/** The variable that keeps a stored value of `name` out of force, or null. */
export function lockOf(name: EditableSettingName): string | null {
  return lockFor(name)?.variable ?? null;
}
