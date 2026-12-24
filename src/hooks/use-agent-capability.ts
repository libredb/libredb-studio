"use client";

import { appFetch } from "@/lib/config/base-path";
import { useEffect, useState } from "react";
import { logger } from "@/lib/logger";

/** Why an administrator is told that the agent is missing, with the server's own words. */
export interface MissingAgent {
  readonly cause: "model-not-set-up" | "settings-unknown";
  readonly details: string;
}

/** What this server says about the agent. */
export interface AgentCapability {
  readonly enabled: boolean;
  /** Null where the agent runs, and where it is off for a reason nobody is told. */
  readonly missing: MissingAgent | null;
}

const UNKNOWN: AgentCapability = Object.freeze({ enabled: false, missing: null });

/** The reasons of the server that an administrator is shown. */
const SHOWN_REASONS: ReadonlyMap<unknown, MissingAgent["cause"]> = new Map([
  ["NO_MODEL_CONFIGURED", "model-not-set-up"],
  ["SETTINGS_UNKNOWN", "settings-unknown"],
]);

/**
 * Discovers whether this server answers questions to the agent (#329 T10a).
 *
 * Everything that decides it is server-side only and the standalone pages are statically prerendered, so the answer has
 * to come from the running server rather than from the bundle. Everything that is not an explicit `enabled: true` is
 * off: a refusal, an unreachable server, a body of another shape. A server without a model, and one that does not know
 * its stored settings, are told apart, because an administrator is shown that (#3891); one that an operator switched off
 * is not.
 */
export function useAgentCapability(): AgentCapability {
  const [capability, setCapability] = useState(UNKNOWN);

  useEffect(() => {
    let cancelled = false;

    async function probe(): Promise<void> {
      try {
        const res = await appFetch("/api/agent/config");
        if (cancelled) return;
        if (!res.ok) return;
        const body = (await res.json()) as { enabled?: unknown; reason?: unknown; detail?: unknown };
        if (cancelled) return;
        const { enabled, reason, detail } = body;
        const cause = enabled === true ? undefined : SHOWN_REASONS.get(reason);
        setCapability({
          enabled: enabled === true,
          missing: cause !== undefined && typeof detail === "string" ? { cause, details: detail } : null,
        });
      } catch (error) {
        // Debug, not warn: a server without the route is the ordinary case for
        // every deployment that has not enabled the runtime.
        logger.debug("Agent capability probe failed; the agent surface stays hidden", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    void probe();
    return () => {
      cancelled = true;
    };
  }, []);

  return capability;
}
