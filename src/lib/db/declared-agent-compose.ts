/**
 * The one composer of an engine's agent segment: the statement language agent mode sends, the overlay by which agent
 * mode composes on the engine and the overlay's dialect, each composed at its none where the admitted declaration
 * leaves it out, so a reader takes the composed form and never reads an authored member a declaration may leave out.
 * Its readers are the claim requests (`projectClaimRequests` in ./engine-catalog/projection) and the granted overlay
 * and dialect (./granted-dialect); the dialect's own members are composed by `composedDialect` in
 * src/lib/agent/package-dialect.ts, which is handed the dialect this module composes.
 *
 * Each default is read from the SDK's table of absent readings (`absentReading`), never written here. Leaf module: it
 * imports the SDK's leaf table of absent readings and the SDK's generated types, a type only.
 */
import { absentReading } from "@libredb/provider-sdk/absent-readings";
import type { AgentOverlay, EngineDeclaration, SqlDialect } from "@libredb/provider-sdk/manifest";

/** An agent overlay as its readers take it: its dialect composed, null where the overlay states none. */
export interface ComposedAgentOverlay {
  readonly dialect: SqlDialect | null;
  readonly planning?: AgentOverlay["planning"];
}

/**
 * An engine's agent segment as its readers take it, each member required: the statement language agent mode sends,
 * null where the engine speaks none, and its overlay, null where it states none.
 */
export interface ComposedAgent {
  readonly statementLanguage: string | null;
  readonly overlay: ComposedAgentOverlay | null;
}

/**
 * `agent`, an admitted declaration's agent segment, or undefined where the declaration leaves it out, composed: an
 * absent segment, an absent statement language, an absent overlay and an absent dialect each read at its absent
 * reading, and a stated overlay's planning carried as stated, by omission where it states none.
 */
export function composeAgent(agent: EngineDeclaration["agent"]): ComposedAgent {
  const overlay = agent?.overlay;
  return {
    statementLanguage: agent?.statementLanguage ?? absentReading("engines[].agent.statementLanguage"),
    overlay:
      overlay === undefined
        ? absentReading("engines[].agent.overlay")
        : {
            dialect: overlay.dialect ?? absentReading("engines[].agent.overlay.dialect"),
            ...(overlay.planning === undefined ? {} : { planning: overlay.planning }),
          },
  };
}
