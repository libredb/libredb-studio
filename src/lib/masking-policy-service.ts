/**
 * Server-side deployment-wide masking policy service (#2573).
 *
 * - Server storage providers: store one policy in `storage_meta`
 *   (`masking_policy`). On first boot / first read, migrates legacy per-admin `masking_config`
 *   rows from `user_storage` (adopting a single admin row, or falling back to `MASKING_POLICY_PATH`
 *   / built-in defaults with a warning when multiple admin rows exist). When `MASKING_POLICY_PATH`
 *   is set on a fresh server store, it seeds the initial policy once.
 * - Zero-config (`local`): read-only policy loaded from `MASKING_POLICY_PATH` when set, or
 *   `DEFAULT_MASKING_CONFIG` otherwise.
 */

import { DEFAULT_MASKING_CONFIG, type MaskingConfig, type MaskingPolicyResponse } from "@/lib/data-masking";
import { logger } from "@/lib/logger";
import {
  getBootMaskingPolicyFile,
  normalizeMaskingConfig,
  parseMaskingPolicyJson,
  validateMaskingConfig,
} from "@/lib/masking-policy-config";
import { getStorageProvider, isServerStorageEnabled } from "@/lib/storage/factory";
import type { LegacyMaskingConfigRow, MaskingPolicyInitDecision, MaskingPolicyStore } from "@/lib/storage/types";

const LOCAL_READ_ONLY_ERROR =
  "Masking policy is read-only in local storage mode. Configure MASKING_POLICY_PATH or enable a server STORAGE_PROVIDER.";

/**
 * Pure migration / initial-value decision over any legacy per-user `masking_config` rows.
 *
 * Rules (#2573):
 * - Ignore rows belonging to known non-admin accounts (`isAdmin === false`).
 * - Ignore corrupted rows that do not parse as a valid masking policy.
 * - If exactly one admin candidate row exists, adopt it as the deployment policy.
 * - If two or more admin candidate rows exist, do not merge them: start from `filePolicy ?? DEFAULT_MASKING_CONFIG`
 *   and report `unmergedAdminCount` so the caller logs a warning for admin review.
 * - If zero admin candidate rows exist, seed from `filePolicy` (when set) or `DEFAULT_MASKING_CONFIG`.
 */
export function decideInitialMaskingPolicy(
  legacyRows: readonly LegacyMaskingConfigRow[],
  fileSeed?: { readonly path: string; readonly config: MaskingConfig },
): MaskingPolicyInitDecision {
  const candidates: { readonly userId: string; readonly config: MaskingConfig }[] = [];
  for (const row of legacyRows) {
    if (row.isAdmin === false) continue;
    const parsed = parseMaskingPolicyJson(row.data);
    if (parsed) candidates.push({ userId: row.userId, config: parsed });
  }

  if (candidates.length === 1) {
    // The old toolbar toggle saved into the same `masking_config` row, so an admin who toggled
    // masking off for their own view would otherwise disable it for everyone on upgrade.
    // Adopt their patterns and roleSettings, but keep masking enabled deployment-wide.
    return {
      policy: { ...candidates[0].config, enabled: true },
      adoptedFrom: candidates[0].userId,
    };
  }

  const basePolicy = fileSeed ? fileSeed.config : normalizeMaskingConfig(DEFAULT_MASKING_CONFIG);

  if (candidates.length > 1) {
    return {
      policy: basePolicy,
      unmergedAdminCount: candidates.length,
    };
  }

  if (fileSeed) {
    return {
      policy: fileSeed.config,
      seededFromFile: fileSeed.path,
    };
  }

  return { policy: basePolicy };
}

/**
 * Ensure the server store holds a deployment-wide masking policy, running the one-time legacy
 * migration or `MASKING_POLICY_PATH` initial seed when no policy has been persisted yet.
 */
export async function ensureServerMaskingPolicy(
  store: MaskingPolicyStore,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<MaskingConfig> {
  const existing = await store.getMaskingPolicy();
  if (existing !== null) return existing;

  const fileResult = getBootMaskingPolicyFile(env);
  if (fileResult.kind === "invalid") {
    throw new Error(`Invalid MASKING_POLICY_PATH (${fileResult.path}): ${fileResult.reason}`);
  }
  const fileSeed = fileResult.kind === "loaded" ? { path: fileResult.path, config: fileResult.config } : undefined;

  const init = await store.initializeMaskingPolicy((legacyRows) => decideInitialMaskingPolicy(legacyRows, fileSeed));
  if (init.outcome === "existing") return init.policy;

  const { decision } = init;
  if (decision.adoptedFrom !== undefined) {
    logger.info("Adopted legacy admin masking_config as deployment masking policy", {
      userId: decision.adoptedFrom,
    });
  } else if (decision.unmergedAdminCount !== undefined) {
    logger.warn(
      "Multiple legacy admin masking_config rows found; starting deployment masking policy from defaults without merging — review Admin > Security > Data Masking",
      { count: decision.unmergedAdminCount },
    );
  } else if (decision.seededFromFile !== undefined) {
    logger.info("Seeded initial deployment masking policy from MASKING_POLICY_PATH", {
      path: decision.seededFromFile,
    });
  }

  return decision.policy;
}

/**
 * Read the deployment-wide masking policy for `GET /api/masking-policy`.
 * Only admin callers receive `filePath` when the policy comes from `MASKING_POLICY_PATH`.
 */
export async function readMaskingPolicy(
  sessionRole: string | undefined,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<MaskingPolicyResponse> {
  const provider = await getStorageProvider();
  if (provider !== null) {
    const policy = await ensureServerMaskingPolicy(provider, env);
    return { policy, writable: true, source: "server" };
  }

  const fileResult = getBootMaskingPolicyFile(env);
  if (fileResult.kind === "invalid") {
    throw new Error(`Invalid MASKING_POLICY_PATH (${fileResult.path}): ${fileResult.reason}`);
  }
  if (fileResult.kind === "loaded") {
    return {
      policy: fileResult.config,
      writable: false,
      source: "file",
      ...(sessionRole === "admin" ? { filePath: fileResult.path } : {}),
    };
  }
  return {
    policy: normalizeMaskingConfig(DEFAULT_MASKING_CONFIG),
    writable: false,
    source: "default",
  };
}

export type WriteMaskingPolicyResult =
  | { readonly ok: true; readonly response: MaskingPolicyResponse }
  | { readonly ok: false; readonly status: 400 | 409; readonly error: string };

/**
 * Validate and persist a new deployment-wide masking policy for `PUT /api/masking-policy`.
 */
export async function writeMaskingPolicy(rawPolicy: unknown): Promise<WriteMaskingPolicyResult> {
  const provider = await getStorageProvider();
  if (provider === null) {
    return { ok: false, status: 409, error: LOCAL_READ_ONLY_ERROR };
  }

  const validated = validateMaskingConfig(rawPolicy);
  if (!validated.ok) {
    return { ok: false, status: 400, error: validated.error };
  }

  await provider.setMaskingPolicy(validated.config);
  return {
    ok: true,
    response: { policy: validated.config, writable: true, source: "server" },
  };
}

/**
 * Best-effort first-boot initialization in server storage mode (called from `src/instrumentation.ts`).
 * Does not block or fail boot if the external store is temporarily unavailable; the first request retries.
 */
export async function startMaskingPolicyInit(
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<void> {
  if (!isServerStorageEnabled()) return;
  try {
    const provider = await getStorageProvider();
    if (provider !== null) {
      await ensureServerMaskingPolicy(provider, env);
    }
  } catch (error) {
    logger.warn("Initial masking policy check at boot deferred to first request", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
