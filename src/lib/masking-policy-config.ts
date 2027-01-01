/**
 * Validation, normalization, and file loading for the deployment-wide display masking policy (#2573).
 *
 * Used by:
 * - Boot preflight (`src/lib/config/masking-policy-preflight.ts`) to fail fast on an invalid `MASKING_POLICY_PATH`
 * - Server policy service (`src/lib/masking-policy-service.ts`) for local mode, initial seeding, and PUT validation
 * - First-boot migration of legacy per-admin `masking_config` rows
 */

import { closeSync, fstatSync, openSync, readFileSync } from "node:fs";
import { parseYamlDocument } from "@/lib/yaml/parse";
import {
  ALL_MASK_TYPES,
  DEFAULT_MASKING_CONFIG,
  type MaskingConfig,
  type MaskingPattern,
  type MaskType,
} from "@/lib/data-masking";

const VALID_MASK_TYPES = new Set<string>(ALL_MASK_TYPES);

const ALLOWED_TOP_KEYS = new Set(["enabled", "patterns", "roleSettings"]);
const ALLOWED_PATTERN_KEYS = new Set([
  "id",
  "name",
  "columnPatterns",
  "maskType",
  "enabled",
  "isBuiltin",
  "customMask",
]);
const ALLOWED_ROLE_SETTINGS_KEYS = new Set(["admin", "user"]);
const ALLOWED_ROLE_ENTRY_KEYS = new Set(["canToggle", "canReveal"]);

/** Maximum byte size accepted for a masking policy file or PUT payload (256 KiB). */
export const MASKING_POLICY_MAX_BYTES = 256 * 1024;

/** Thrown when an existing `storage_meta` masking policy row cannot be parsed or validated. */
export class StoredMaskingPolicyError extends Error {
  constructor(reason: string) {
    super(`Stored masking policy is unreadable: ${reason}`);
    this.name = "StoredMaskingPolicyError";
  }
}

export type MaskingPolicyValidation =
  { readonly ok: true; readonly config: MaskingConfig } | { readonly ok: false; readonly error: string };

export type MaskingPolicyFileResult =
  | { readonly kind: "absent" }
  | { readonly kind: "loaded"; readonly path: string; readonly config: MaskingConfig }
  | { readonly kind: "invalid"; readonly path: string; readonly reason: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function findUnknownKey(record: Record<string, unknown>, allowed: ReadonlySet<string>): string | null {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) return key;
  }
  return null;
}

function validateRoleEntry(
  raw: unknown,
  roleName: "admin" | "user",
): { ok: true; value: { canToggle: boolean; canReveal: boolean } } | { ok: false; error: string } {
  if (!isRecord(raw)) {
    return { ok: false, error: `roleSettings.${roleName} must be an object` };
  }
  const unknownKey = findUnknownKey(raw, ALLOWED_ROLE_ENTRY_KEYS);
  if (unknownKey !== null) {
    return { ok: false, error: `Unknown key "${unknownKey}" in roleSettings.${roleName}` };
  }
  if (typeof raw.canToggle !== "boolean") {
    return { ok: false, error: `roleSettings.${roleName}.canToggle must be a boolean` };
  }
  if (typeof raw.canReveal !== "boolean") {
    return { ok: false, error: `roleSettings.${roleName}.canReveal must be a boolean` };
  }
  return { ok: true, value: { canToggle: raw.canToggle, canReveal: raw.canReveal } };
}

function validatePattern(
  raw: unknown,
  index: number,
  seenIds: Set<string>,
): { ok: true; value: MaskingPattern } | { ok: false; error: string } {
  const prefix = `patterns[${index}]`;
  if (!isRecord(raw)) {
    return { ok: false, error: `${prefix} must be an object` };
  }
  const unknownKey = findUnknownKey(raw, ALLOWED_PATTERN_KEYS);
  if (unknownKey !== null) {
    return { ok: false, error: `Unknown key "${unknownKey}" in ${prefix}` };
  }
  if (typeof raw.id !== "string" || raw.id.trim() === "") {
    return { ok: false, error: `${prefix}.id must be a non-empty string` };
  }
  const id = raw.id.trim();
  if (seenIds.has(id)) {
    return { ok: false, error: `${prefix}.id duplicates "${id}"` };
  }
  seenIds.add(id);

  if (typeof raw.name !== "string" || raw.name.trim() === "") {
    return { ok: false, error: `${prefix}.name must be a non-empty string` };
  }
  if (!Array.isArray(raw.columnPatterns) || raw.columnPatterns.length === 0) {
    return { ok: false, error: `${prefix}.columnPatterns must be a non-empty array of strings` };
  }
  const columnPatterns: string[] = [];
  for (let i = 0; i < raw.columnPatterns.length; i++) {
    const entry = raw.columnPatterns[i];
    if (typeof entry !== "string" || entry.trim() === "") {
      return { ok: false, error: `${prefix}.columnPatterns[${i}] must be a non-empty string` };
    }
    columnPatterns.push(entry.trim());
  }
  if (typeof raw.maskType !== "string" || !VALID_MASK_TYPES.has(raw.maskType)) {
    return { ok: false, error: `${prefix}.maskType must be one of: ${ALL_MASK_TYPES.join(", ")}` };
  }
  if (typeof raw.enabled !== "boolean") {
    return { ok: false, error: `${prefix}.enabled must be a boolean` };
  }
  const isBuiltin = raw.isBuiltin === undefined ? false : raw.isBuiltin;
  if (typeof isBuiltin !== "boolean") {
    return { ok: false, error: `${prefix}.isBuiltin must be a boolean` };
  }
  if (raw.customMask !== undefined && typeof raw.customMask !== "string") {
    return { ok: false, error: `${prefix}.customMask must be a string` };
  }

  const pattern: MaskingPattern = {
    id,
    name: raw.name.trim(),
    columnPatterns,
    maskType: raw.maskType as MaskType,
    enabled: raw.enabled,
    isBuiltin,
    ...(raw.customMask !== undefined ? { customMask: raw.customMask } : {}),
  };
  return { ok: true, value: pattern };
}

/**
 * Merge stored or loaded masking config with current built-in patterns so newly added
 * built-ins appear without overwriting existing pattern toggles or custom patterns.
 */
export function normalizeMaskingConfig(config: MaskingConfig): MaskingConfig {
  const builtinIds = new Set(DEFAULT_MASKING_CONFIG.patterns.filter((p) => p.isBuiltin).map((p) => p.id));
  const patterns: MaskingPattern[] = [];
  for (const p of config.patterns) {
    if (!p.isBuiltin || builtinIds.has(p.id) || !p.id.startsWith("builtin-")) {
      patterns.push({
        ...p,
        columnPatterns: [...p.columnPatterns],
      });
    }
  }

  const storedIds = new Set(patterns.map((p) => p.id));
  for (const defaultPattern of DEFAULT_MASKING_CONFIG.patterns) {
    if (defaultPattern.isBuiltin && !storedIds.has(defaultPattern.id)) {
      patterns.push({
        ...defaultPattern,
        columnPatterns: [...defaultPattern.columnPatterns],
      });
    }
  }

  return {
    enabled: config.enabled,
    patterns,
    roleSettings: {
      admin: { ...config.roleSettings.admin },
      user: { ...config.roleSettings.user },
    },
  };
}

/**
 * Validate an untrusted masking policy object (from YAML/JSON file, API payload, or legacy storage).
 * Optional `patterns` and `roleSettings` default to `DEFAULT_MASKING_CONFIG` when omitted.
 */
export function validateMaskingConfig(raw: unknown): MaskingPolicyValidation {
  if (!isRecord(raw)) {
    return { ok: false, error: "Masking policy must be an object" };
  }
  const unknownTopKey = findUnknownKey(raw, ALLOWED_TOP_KEYS);
  if (unknownTopKey !== null) {
    return { ok: false, error: `Unknown key "${unknownTopKey}" in masking policy` };
  }
  if (typeof raw.enabled !== "boolean") {
    return { ok: false, error: "enabled must be a boolean" };
  }

  let patterns: MaskingPattern[];
  if (raw.patterns === undefined) {
    patterns = DEFAULT_MASKING_CONFIG.patterns.map((p) => ({ ...p, columnPatterns: [...p.columnPatterns] }));
  } else {
    if (!Array.isArray(raw.patterns)) {
      return { ok: false, error: "patterns must be an array" };
    }
    const seenIds = new Set<string>();
    patterns = [];
    for (let i = 0; i < raw.patterns.length; i++) {
      const checked = validatePattern(raw.patterns[i], i, seenIds);
      if (!checked.ok) return checked;
      patterns.push(checked.value);
    }
  }

  let roleSettings = {
    admin: { ...DEFAULT_MASKING_CONFIG.roleSettings.admin },
    user: { ...DEFAULT_MASKING_CONFIG.roleSettings.user },
  };
  if (raw.roleSettings !== undefined) {
    if (!isRecord(raw.roleSettings)) {
      return { ok: false, error: "roleSettings must be an object" };
    }
    const unknownRoleKey = findUnknownKey(raw.roleSettings, ALLOWED_ROLE_SETTINGS_KEYS);
    if (unknownRoleKey !== null) {
      return { ok: false, error: `Unknown key "${unknownRoleKey}" in roleSettings` };
    }
    const admin =
      raw.roleSettings.admin === undefined
        ? { ok: true as const, value: roleSettings.admin }
        : validateRoleEntry(raw.roleSettings.admin, "admin");
    if (!admin.ok) return admin;

    const user =
      raw.roleSettings.user === undefined
        ? { ok: true as const, value: roleSettings.user }
        : validateRoleEntry(raw.roleSettings.user, "user");
    if (!user.ok) return user;

    roleSettings = { admin: admin.value, user: user.value };
  }

  return {
    ok: true,
    config: normalizeMaskingConfig({
      enabled: raw.enabled,
      patterns,
      roleSettings,
    }),
  };
}

/**
 * Parse and validate a JSON masking policy string from `storage_meta` or legacy `user_storage`.
 * Returns null if the JSON is malformed or does not match the policy schema.
 */
export function parseMaskingPolicyJson(raw: string): MaskingConfig | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const result = validateMaskingConfig(parsed);
  return result.ok ? result.config : null;
}

/**
 * Parse and validate a persisted `storage_meta` masking policy row, throwing
 * `StoredMaskingPolicyError` instead of returning null when the stored row is corrupt.
 */
export function parseStoredMaskingPolicyJson(raw: string): MaskingConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new StoredMaskingPolicyError(`invalid JSON (${detail})`);
  }
  const result = validateMaskingConfig(parsed);
  if (!result.ok) {
    throw new StoredMaskingPolicyError(result.error);
  }
  return result.config;
}

/**
 * Map a `LEFT JOIN accounts` role value to `LegacyMaskingConfigRow.isAdmin`.
 */
export function legacyRowIsAdmin(role: string | null | undefined): boolean | null {
  if (role === null || role === undefined) return null;
  return role === "admin";
}

interface BootPolicyCache {
  readonly configuredPath: string;
  readonly result: MaskingPolicyFileResult;
}

const BOOT_POLICY_CACHE_KEY = Symbol.for("libredb.maskingPolicyBootFile");

type BootPolicyGlobal = { [BOOT_POLICY_CACHE_KEY]?: BootPolicyCache };

/** Store the boot-time `MASKING_POLICY_PATH` load result so requests do not re-read the file. */
export function recordBootMaskingPolicyFile(configuredPath: string, result: MaskingPolicyFileResult): void {
  (globalThis as BootPolicyGlobal)[BOOT_POLICY_CACHE_KEY] = { configuredPath, result };
}

/** Reset the cached boot-time masking policy file (for tests). */
export function resetBootMaskingPolicyFile(): void {
  delete (globalThis as BootPolicyGlobal)[BOOT_POLICY_CACHE_KEY];
}

/**
 * Return the masking policy file loaded once at boot when reading from `process.env`.
 * When `env` is a custom object (tests), loads directly from `env`.
 */
export function getBootMaskingPolicyFile(
  env: Readonly<Record<string, string | undefined>> = process.env,
): MaskingPolicyFileResult {
  if (env !== process.env) {
    return loadMaskingPolicyFile(env);
  }
  const configuredPath = env.MASKING_POLICY_PATH?.trim() ?? "";
  const cached = (globalThis as BootPolicyGlobal)[BOOT_POLICY_CACHE_KEY];
  if (cached !== undefined && cached.configuredPath === configuredPath) {
    return cached.result;
  }
  const result = loadMaskingPolicyFile(env);
  recordBootMaskingPolicyFile(configuredPath, result);
  return result;
}

/**
 * Load and validate the masking policy file named by `MASKING_POLICY_PATH` (YAML or JSON).
 */
export function loadMaskingPolicyFile(
  env: Readonly<Record<string, string | undefined>> = process.env,
): MaskingPolicyFileResult {
  const configured = env.MASKING_POLICY_PATH?.trim();
  if (!configured) return { kind: "absent" };

  let rawText: string;
  let fd: number | null = null;
  try {
    // turbopackIgnore: an operator's path, not a project file; storageLocation (src/lib/data-dir.ts) says why.
    fd = openSync(/* turbopackIgnore: true */ configured, "r");
    const stats = fstatSync(fd);
    if (!stats.isFile()) {
      return { kind: "invalid", path: configured, reason: "path is not a regular file" };
    }
    if (stats.size > MASKING_POLICY_MAX_BYTES) {
      return {
        kind: "invalid",
        path: configured,
        reason: `file exceeds maximum size of ${MASKING_POLICY_MAX_BYTES} bytes`,
      };
    }
    rawText = readFileSync(/* turbopackIgnore: true */ fd, "utf8");
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { kind: "invalid", path: configured, reason: `cannot read file (${detail})` };
  } finally {
    if (fd !== null) closeSync(fd);
  }

  const doc = parseYamlDocument(rawText);
  const yamlProblem = doc.errors[0] ?? doc.warnings[0];
  if (yamlProblem !== undefined) {
    return { kind: "invalid", path: configured, reason: `invalid YAML/JSON (${yamlProblem.message})` };
  }

  let parsed: unknown;
  try {
    parsed = doc.toJS();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { kind: "invalid", path: configured, reason: `invalid YAML/JSON (${detail})` };
  }

  const validated = validateMaskingConfig(parsed);
  if (!validated.ok) {
    return { kind: "invalid", path: configured, reason: validated.error };
  }

  return { kind: "loaded", path: configured, config: validated.config };
}
