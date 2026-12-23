"use client";

import { appFetch } from "@/lib/config/base-path";
import { useEffect, useState } from "react";
import { logger } from "@/lib/logger";

/** What this server says about the agent. */
export interface AgentCapability {
  readonly enabled: boolean;
  /** Why no model is set up, in the server's words, where that is what is missing. Null for every other answer. */
  readonly noModel: string | null;
}

const UNKNOWN: AgentCapability = Object.freeze({ enabled: false, noModel: null });

/**
 * Discovers whether this server answers questions to the agent (#329 T10a).
 *
 * Everything that decides it is server-side only and the standalone pages are statically prerendered, so the answer has
 * to come from the running server rather than from the bundle. Everything that is not an explicit `enabled: true` is
 * off: a refusal, an unreachable server, a body of another shape. A server without a model is told apart, because an
 * administrator is shown that (#3891); one that an operator switched off is not.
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
        setCapability({
          enabled: enabled === true,
          noModel: enabled !== true && reason === "NO_MODEL_CONFIGURED" && typeof detail === "string" ? detail : null,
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
