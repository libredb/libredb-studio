/**
 * Which variables of the environment keep a value saved on the page out of force, and what a person is told of it. Every
 * lock is here, those of the features that another setting holds off included, so whoever adds one finds its words.
 */
import { agentHolds } from "@/lib/agent/config";
import { EGRESS_VARIABLE } from "@/lib/db/egress-decision";
import { mcpHolds } from "@/lib/mcp/config";
import type { EditableSettingName } from "./definitions";
import { MODEL_KEY } from "./model-key";
import { variablesBefore } from "./stored-source";

const listed = new Intl.ListFormat("en-GB");

export interface Lock {
  readonly variable: string;
  /** What is so in the environment of the server, such as "KUBERNETES_ACCESS_REVIEW is on". */
  readonly words: string;
  /** What ends it, said of the variable, such as "off"; null where the variable has to be gone from the environment. */
  readonly endsOnce: string | null;
}

type HoldingVariable = ReturnType<typeof mcpHolds | typeof agentHolds>[number]["variable"];
type Words = readonly [is: string, endsOnce: string | null];

const SET: Words = ["set", null];
const ON: Words = ["on", "off"];

const HOLDING: Readonly<Record<HoldingVariable, Words>> = {
  GOVERNANCE_SOURCE: SET,
  KUBERNETES_ACCESS_REVIEW: ON,
  NEXT_PUBLIC_AUTH_PROVIDER: ["set to a sign-in mode other than local and oidc", "local or oidc"],
};

/** The switches a feature does not ask while something holds it off. */
const HOLDS: Partial<Record<EditableSettingName, () => readonly { readonly variable: HoldingVariable }[]>> = {
  LIBREDB_AGENT_ENABLED: agentHolds,
  // What holds the agent off keeps MCP off these connections too (src/lib/own-connections/availability.ts).
  LIBREDB_AI_ON_USER_CONNECTIONS: agentHolds,
  LIBREDB_MCP_ENABLED: mcpHolds,
};

/** Everything that keeps a stored value of `name` out of force, its own variable before any other. */
export function locksFor(name: EditableSettingName): readonly Lock[] {
  const before = variablesBefore(name).map((variable) => [variable, variable === EGRESS_VARIABLE ? ON : SET] as const);
  const holding = HOLDS[name]?.().map(({ variable }) => [variable, HOLDING[variable]] as const) ?? [];
  return [...before, ...holding].map(([variable, [is, endsOnce]]) => ({
    variable,
    words: `${variable} is ${is}`,
    endsOnce,
  }));
}

/** The first of them, or null. */
export function lockFor(name: EditableSettingName): Lock | null {
  return locksFor(name)[0] ?? null;
}

/** The variable that keeps a stored value of `name` out of force, or null. */
export function lockOf(name: EditableSettingName): string | null {
  return lockFor(name)?.variable ?? null;
}

/**
 * What has to be so before a stored value of `name` is used, to follow "It is used once", or null where no lock keeps it
 * out. It names every lock, and the variable of the model's key before that of the provider or the address, which say
 * where the key is used.
 */
export function usedOnce(name: EditableSettingName): string | null {
  const locks = locksFor(name);
  const toGo = locks.filter(({ endsOnce }) => endsOnce === null).map(({ variable }) => variable);
  const gone = toGo.toSorted((a, b) => Number(b === MODEL_KEY) - Number(a === MODEL_KEY));
  const parts = locks.flatMap(({ variable, endsOnce }) => (endsOnce === null ? [] : [`${variable} is ${endsOnce}`]));
  if (gone.length > 0)
    parts.unshift(`${listed.format(gone)} ${gone.length === 1 ? "is" : "are"} gone from the environment`);
  return parts.length === 0 ? null : listed.format(parts);
}
