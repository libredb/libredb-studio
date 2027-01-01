import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_MASKING_CONFIG } from "@/lib/data-masking";
import {
  legacyRowIsAdmin,
  loadMaskingPolicyFile,
  MASKING_POLICY_MAX_BYTES,
  normalizeMaskingConfig,
  parseMaskingPolicyJson,
  validateMaskingConfig,
} from "@/lib/masking-policy-config";
import { verifyMaskingPolicyAtBoot } from "@/lib/config/masking-policy-preflight";

describe("validateMaskingConfig and normalizeMaskingConfig", () => {
  test("accepts DEFAULT_MASKING_CONFIG and minimal valid configs", () => {
    const full = validateMaskingConfig(DEFAULT_MASKING_CONFIG);
    expect(full.ok).toBe(true);
    if (full.ok) {
      expect(full.config.enabled).toBe(true);
      expect(full.config.patterns.length).toBe(DEFAULT_MASKING_CONFIG.patterns.length);
    }

    const minimal = validateMaskingConfig({
      enabled: false,
      roleSettings: { admin: { canToggle: false, canReveal: false } },
    });
    expect(minimal.ok).toBe(true);
    if (minimal.ok) {
      expect(minimal.config.enabled).toBe(false);
      expect(minimal.config.patterns.length).toBe(DEFAULT_MASKING_CONFIG.patterns.length);
      expect(minimal.config.roleSettings).toEqual({
        admin: { canToggle: false, canReveal: false },
        user: DEFAULT_MASKING_CONFIG.roleSettings.user,
      });
    }
  });

  test("preserves custom patterns and merges missing builtins while dropping removed builtin-* ids", () => {
    const normalized = normalizeMaskingConfig({
      enabled: true,
      patterns: [
        {
          id: "builtin-email",
          name: "Email",
          columnPatterns: ["email"],
          maskType: "email",
          enabled: false,
          isBuiltin: true,
        },
        {
          id: "builtin-obsolete",
          name: "Obsolete",
          columnPatterns: ["old"],
          maskType: "full",
          enabled: true,
          isBuiltin: true,
        },
        {
          id: "custom-tax",
          name: "Tax ID",
          columnPatterns: ["tax_id"],
          maskType: "custom",
          customMask: "[TAX]",
          enabled: true,
          isBuiltin: false,
        },
      ],
      roleSettings: {
        admin: { canToggle: true, canReveal: true },
        user: { canToggle: true, canReveal: false },
      },
    });

    expect(normalized.patterns.find((p) => p.id === "builtin-email")?.enabled).toBe(false);
    expect(normalized.patterns.find((p) => p.id === "builtin-obsolete")).toBeUndefined();
    expect(normalized.patterns.find((p) => p.id === "builtin-ssn")).toBeDefined();
    expect(normalized.patterns.find((p) => p.id === "custom-tax")?.customMask).toBe("[TAX]");
  });

  test.each([
    ["null", null, "must be an object"],
    ["array", [], "must be an object"],
    ["missing enabled", {}, "enabled must be a boolean"],
    ["patterns not array", { enabled: true, patterns: "bad" }, "patterns must be an array"],
    ["pattern not object", { enabled: true, patterns: [123] }, "patterns[0] must be an object"],
    ["empty pattern id", { enabled: true, patterns: [{ id: " " }] }, "patterns[0].id must be a non-empty string"],
    [
      "duplicate pattern id",
      {
        enabled: true,
        patterns: [
          { id: "dup", name: "A", columnPatterns: ["a"], maskType: "full", enabled: true },
          { id: "dup", name: "B", columnPatterns: ["b"], maskType: "full", enabled: true },
        ],
      },
      'duplicates "dup"',
    ],
    [
      "empty pattern name",
      { enabled: true, patterns: [{ id: "p1", name: "", columnPatterns: ["a"], maskType: "full", enabled: true }] },
      "patterns[0].name must be a non-empty string",
    ],
    [
      "empty columnPatterns",
      { enabled: true, patterns: [{ id: "p1", name: "A", columnPatterns: [], maskType: "full", enabled: true }] },
      "patterns[0].columnPatterns must be a non-empty array",
    ],
    [
      "empty columnPattern entry",
      { enabled: true, patterns: [{ id: "p1", name: "A", columnPatterns: [""], maskType: "full", enabled: true }] },
      "patterns[0].columnPatterns[0] must be a non-empty string",
    ],
    [
      "invalid maskType",
      { enabled: true, patterns: [{ id: "p1", name: "A", columnPatterns: ["a"], maskType: "bogus", enabled: true }] },
      "patterns[0].maskType must be one of",
    ],
    [
      "non-boolean pattern enabled",
      { enabled: true, patterns: [{ id: "p1", name: "A", columnPatterns: ["a"], maskType: "full", enabled: "yes" }] },
      "patterns[0].enabled must be a boolean",
    ],
    [
      "non-boolean isBuiltin",
      {
        enabled: true,
        patterns: [{ id: "p1", name: "A", columnPatterns: ["a"], maskType: "full", enabled: true, isBuiltin: 1 }],
      },
      "patterns[0].isBuiltin must be a boolean",
    ],
    [
      "non-string customMask",
      {
        enabled: true,
        patterns: [{ id: "p1", name: "A", columnPatterns: ["a"], maskType: "custom", enabled: true, customMask: 42 }],
      },
      "patterns[0].customMask must be a string",
    ],
    ["roleSettings not object", { enabled: true, roleSettings: [] }, "roleSettings must be an object"],
    [
      "admin role entry not object",
      { enabled: true, roleSettings: { admin: "bad" } },
      "roleSettings.admin must be an object",
    ],
    [
      "admin.canToggle not boolean",
      { enabled: true, roleSettings: { admin: { canToggle: "yes", canReveal: true } } },
      "roleSettings.admin.canToggle must be a boolean",
    ],
    [
      "admin.canReveal not boolean",
      { enabled: true, roleSettings: { admin: { canToggle: true, canReveal: 0 } } },
      "roleSettings.admin.canReveal must be a boolean",
    ],
    [
      "user.canToggle not boolean",
      { enabled: true, roleSettings: { user: { canToggle: 1, canReveal: false } } },
      "roleSettings.user.canToggle must be a boolean",
    ],
    [
      "user.canReveal not boolean",
      { enabled: true, roleSettings: { user: { canToggle: false, canReveal: "no" } } },
      "roleSettings.user.canReveal must be a boolean",
    ],
  ])("rejects invalid config (%s)", (_label, input, expected) => {
    const result = validateMaskingConfig(input);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain(expected);
    }
  });

  test("parseMaskingPolicyJson and legacyRowIsAdmin handle valid and malformed inputs", () => {
    expect(parseMaskingPolicyJson("{broken")).toBeNull();
    expect(parseMaskingPolicyJson(JSON.stringify({ enabled: "nope" }))).toBeNull();
    const ok = parseMaskingPolicyJson(JSON.stringify({ enabled: false }));
    expect(ok?.enabled).toBe(false);

    expect(legacyRowIsAdmin("admin")).toBe(true);
    expect(legacyRowIsAdmin("user")).toBe(false);
    expect(legacyRowIsAdmin(null)).toBeNull();
    expect(legacyRowIsAdmin(undefined)).toBeNull();
  });
});

describe("loadMaskingPolicyFile and verifyMaskingPolicyAtBoot", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "libredb-masking-policy-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test("returns absent when MASKING_POLICY_PATH is unset or blank", () => {
    expect(loadMaskingPolicyFile({})).toEqual({ kind: "absent" });
    expect(loadMaskingPolicyFile({ MASKING_POLICY_PATH: "   " })).toEqual({ kind: "absent" });
    expect(verifyMaskingPolicyAtBoot({})).toBe(true);
  });

  test("loads a valid YAML policy file", () => {
    const file = join(dir, "policy.yaml");
    writeFileSync(
      file,
      [
        "enabled: true",
        "roleSettings:",
        "  user:",
        "    canToggle: true",
        "    canReveal: true",
        "patterns:",
        "  - id: custom-tin",
        "    name: Tax ID",
        "    columnPatterns:",
        "      - tin",
        "      - tax_id",
        "    maskType: full",
        "    enabled: true",
      ].join("\n"),
      "utf8",
    );

    const result = loadMaskingPolicyFile({ MASKING_POLICY_PATH: file });
    expect(result.kind).toBe("loaded");
    if (result.kind === "loaded") {
      expect(result.path).toBe(file);
      expect(result.config.roleSettings.user).toEqual({ canToggle: true, canReveal: true });
      expect(result.config.roleSettings.admin).toEqual(DEFAULT_MASKING_CONFIG.roleSettings.admin);
      expect(result.config.patterns.some((p) => p.id === "custom-tin")).toBe(true);
      expect(result.config.patterns.some((p) => p.id === "builtin-email")).toBe(true);
    }
    expect(verifyMaskingPolicyAtBoot({ MASKING_POLICY_PATH: file })).toBe(true);
  });

  test("loads a valid JSON policy file", () => {
    const file = join(dir, "policy.json");
    writeFileSync(file, JSON.stringify({ enabled: false }), "utf8");

    const result = loadMaskingPolicyFile({ MASKING_POLICY_PATH: file });
    expect(result.kind).toBe("loaded");
    if (result.kind === "loaded") {
      expect(result.config.enabled).toBe(false);
    }
  });

  test("rejects missing file, directory, oversized file, invalid YAML, and invalid schema", () => {
    const missing = join(dir, "does-not-exist.yaml");
    expect(loadMaskingPolicyFile({ MASKING_POLICY_PATH: missing })).toMatchObject({
      kind: "invalid",
      path: missing,
    });

    expect(loadMaskingPolicyFile({ MASKING_POLICY_PATH: dir })).toEqual({
      kind: "invalid",
      path: dir,
      reason: "path is not a regular file",
    });

    const huge = join(dir, "huge.yaml");
    writeFileSync(huge, "a".repeat(MASKING_POLICY_MAX_BYTES + 1), "utf8");
    expect(loadMaskingPolicyFile({ MASKING_POLICY_PATH: huge })).toMatchObject({
      kind: "invalid",
      path: huge,
      reason: expect.stringContaining("exceeds maximum size"),
    });

    const badYaml = join(dir, "bad.yaml");
    writeFileSync(badYaml, "enabled: [unclosed", "utf8");
    expect(loadMaskingPolicyFile({ MASKING_POLICY_PATH: badYaml })).toMatchObject({
      kind: "invalid",
      path: badYaml,
      reason: expect.stringContaining("invalid YAML/JSON"),
    });

    const badSchema = join(dir, "bad-schema.json");
    writeFileSync(badSchema, JSON.stringify({ enabled: "not-a-bool" }), "utf8");
    expect(loadMaskingPolicyFile({ MASKING_POLICY_PATH: badSchema })).toEqual({
      kind: "invalid",
      path: badSchema,
      reason: "enabled must be a boolean",
    });
  });

  test("verifyMaskingPolicyAtBoot prints file path and problem and exits with 1 on invalid file", () => {
    const badFile = join(dir, "invalid.yaml");
    writeFileSync(badFile, JSON.stringify({ enabled: "yes" }), "utf8");

    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const exitSpy = spyOn(process, "exit").mockImplementation((() => undefined) as never);
    try {
      expect(verifyMaskingPolicyAtBoot({ MASKING_POLICY_PATH: badFile })).toBe(false);
      expect(exitSpy).toHaveBeenCalledWith(1);
      const output = errorSpy.mock.calls.flat().join("\n");
      expect(output).toContain("MASKING_POLICY_PATH");
      expect(output).toContain(badFile);
      expect(output).toContain("enabled must be a boolean");
    } finally {
      errorSpy.mockRestore();
      exitSpy.mockRestore();
    }
  });
});
