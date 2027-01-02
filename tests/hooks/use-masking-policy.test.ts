import "../setup-dom";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { mockGlobalFetch, restoreGlobalFetch } from "../helpers/mock-fetch";
import {
  DEFAULT_MASKING_CONFIG,
  loadMaskingConfig,
  resetCachedMaskingPolicy,
  type MaskingConfig,
} from "@/lib/data-masking";
import { fetchMaskingPolicy, updateMaskingPolicy } from "@/lib/masking-policy-client";
import { useMaskingPolicy } from "@/hooks/use-masking-policy";

const DISABLED_POLICY: MaskingConfig = {
  ...DEFAULT_MASKING_CONFIG,
  enabled: false,
};

describe("masking-policy-client and useMaskingPolicy", () => {
  beforeEach(() => {
    resetCachedMaskingPolicy();
  });

  afterEach(() => {
    cleanup();
    restoreGlobalFetch();
    resetCachedMaskingPolicy();
  });

  test("fetchMaskingPolicy and updateMaskingPolicy update the cached deployment policy", async () => {
    mockGlobalFetch({
      "/api/masking-policy": async (req) => {
        if (req.method === "PUT") {
          const body = (await req.json()) as { policy: MaskingConfig };
          return { ok: true, json: { policy: body.policy, writable: true, source: "server" } };
        }
        return { ok: true, json: { policy: DISABLED_POLICY, writable: true, source: "server" } };
      },
    });

    const fetched = await fetchMaskingPolicy();
    expect(fetched.policy.enabled).toBe(false);
    expect(loadMaskingConfig().enabled).toBe(false);

    const updated = await updateMaskingPolicy(DEFAULT_MASKING_CONFIG);
    expect(updated.policy.enabled).toBe(true);
    expect(loadMaskingConfig().enabled).toBe(true);
  });

  test("fetchMaskingPolicy and updateMaskingPolicy surface server error messages and status fallbacks", async () => {
    mockGlobalFetch({
      "/api/masking-policy": { ok: false, status: 403, json: { error: "Admin access required." } },
    });
    await expect(fetchMaskingPolicy()).rejects.toThrow("Admin access required.");
    await expect(updateMaskingPolicy(DEFAULT_MASKING_CONFIG)).rejects.toThrow("Admin access required.");

    mockGlobalFetch({
      "/api/masking-policy": { ok: false, status: 500, text: "plain error" },
    });
    await expect(fetchMaskingPolicy()).rejects.toThrow("Failed to load masking policy (500)");
    await expect(updateMaskingPolicy(DEFAULT_MASKING_CONFIG)).rejects.toThrow("Failed to save masking policy (500)");

    mockGlobalFetch({
      "/api/masking-policy": { ok: true, json: {} },
    });
    await expect(fetchMaskingPolicy()).rejects.toThrow("Invalid masking policy response");
    await expect(updateMaskingPolicy(DEFAULT_MASKING_CONFIG)).rejects.toThrow("Invalid masking policy response");
  });

  test("useMaskingPolicy loads on mount, refreshes on visibilitychange, and supports manual refresh", async () => {
    let enabled = false;
    mockGlobalFetch({
      "/api/masking-policy": () => ({
        ok: true,
        json: { policy: { ...DEFAULT_MASKING_CONFIG, enabled }, writable: true, source: "server" },
      }),
    });

    const { result } = renderHook(() => useMaskingPolicy());
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.policy.enabled).toBe(false);

    // Policy changes on server; manual refresh picks it up
    enabled = true;
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.policy.enabled).toBe(true);

    // Visibility change triggers refresh
    enabled = false;
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() => expect(result.current.policy.enabled).toBe(false));
  });

  test("useMaskingPolicy reports failed=true on failed first read and clears it after the next good read", async () => {
    let ok = false;
    mockGlobalFetch({
      "/api/masking-policy": () =>
        ok
          ? { ok: true, json: { policy: DISABLED_POLICY, writable: true, source: "server" } }
          : { ok: false, status: 500, json: { error: "corrupt policy" } },
    });

    const { result } = renderHook(() => useMaskingPolicy());
    await waitFor(() => expect(result.current.failed).toBe(true));
    expect(result.current.ready).toBe(false);
    expect(result.current.policy.enabled).toBe(DEFAULT_MASKING_CONFIG.enabled);

    // Still failed on another failed refresh
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.failed).toBe(true);
    expect(result.current.ready).toBe(false);

    // Next good read clears failed and sets ready
    ok = true;
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.failed).toBe(false);
    expect(result.current.ready).toBe(true);
    expect(result.current.policy.enabled).toBe(false);
  });
});
