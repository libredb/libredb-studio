/**
 * Client-side API helpers for the deployment-wide display masking policy (#2573).
 */

import { appFetch } from "@/lib/config/base-path";
import { type MaskingConfig, type MaskingPolicyResponse, setCachedMaskingPolicy } from "@/lib/data-masking";

export async function fetchMaskingPolicy(signal?: AbortSignal): Promise<MaskingPolicyResponse> {
  const response = await appFetch("/api/masking-policy", {
    cache: "no-store",
    signal,
  });
  if (!response.ok) {
    let message = `Failed to load masking policy (${response.status})`;
    try {
      const body = (await response.json()) as { error?: string };
      if (typeof body.error === "string" && body.error) message = body.error;
    } catch {
      // Keep status-based fallback message
    }
    throw new Error(message);
  }
  const data = (await response.json()) as Partial<MaskingPolicyResponse> | null;
  if (!data || typeof data !== "object" || !data.policy || typeof data.policy !== "object") {
    throw new Error("Invalid masking policy response");
  }
  const validated = data as MaskingPolicyResponse;
  setCachedMaskingPolicy(validated.policy);
  return validated;
}

export async function updateMaskingPolicy(policy: MaskingConfig): Promise<MaskingPolicyResponse> {
  const response = await appFetch("/api/masking-policy", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ policy }),
  });
  if (!response.ok) {
    let message = `Failed to save masking policy (${response.status})`;
    try {
      const body = (await response.json()) as { error?: string };
      if (typeof body.error === "string" && body.error) message = body.error;
    } catch {
      // Keep status-based fallback message
    }
    throw new Error(message);
  }
  const data = (await response.json()) as Partial<MaskingPolicyResponse> | null;
  if (!data || typeof data !== "object" || !data.policy || typeof data.policy !== "object") {
    throw new Error("Invalid masking policy response");
  }
  const validated = data as MaskingPolicyResponse;
  setCachedMaskingPolicy(validated.policy);
  return validated;
}
