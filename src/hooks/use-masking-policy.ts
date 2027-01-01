"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { type MaskingConfig, loadMaskingConfig } from "@/lib/data-masking";
import { fetchMaskingPolicy } from "@/lib/masking-policy-client";

export interface UseMaskingPolicyResult {
  readonly policy: MaskingConfig;
  readonly ready: boolean;
  readonly refresh: () => Promise<void>;
}

/**
 * Fetches the deployment-wide masking policy from `GET /api/masking-policy` on mount,
 * whenever the browser tab becomes visible again, and on demand (e.g. before a query runs).
 *
 * `ready` stays false until a server response succeeds so fail-closed consumers (such as the
 * agent's column-values rule) know when the deployment policy has been loaded.
 */
export function useMaskingPolicy(): UseMaskingPolicyResult {
  const [policy, setPolicy] = useState<MaskingConfig>(() => loadMaskingConfig());
  const [ready, setReady] = useState(false);
  const mountedRef = useRef(true);

  const refresh = useCallback(async () => {
    try {
      const response = await fetchMaskingPolicy();
      if (!mountedRef.current) return;
      setPolicy(response.policy);
      setReady(true);
    } catch {
      // Keep the latest known policy (or defaults) and leave `ready` unchanged on transient failure
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const controller = new AbortController();

    void fetchMaskingPolicy(controller.signal)
      .then((response) => {
        if (!mountedRef.current) return;
        setPolicy(response.policy);
        setReady(true);
      })
      .catch(() => {
        // Ignore abort or transient fetch failures
      });

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void refresh();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      mountedRef.current = false;
      controller.abort();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [refresh]);

  return { policy, ready, refresh };
}
