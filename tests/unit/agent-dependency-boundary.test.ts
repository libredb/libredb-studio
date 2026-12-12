import { describe, test, expect } from "bun:test";
import * as fs from "fs";
import * as path from "path";

/**
 * The agent runtime's dependency bright line, made mechanical.
 *
 * Two rules are pinned here, both from the milestone's ratified inputs:
 *
 *  1. The agent runtime reaches the standalone build but NOT the published
 *     package. `@libredb/studio` is consumed by libredb-platform; declaring the
 *     workflow runtime as a production dependency would push its whole tree
 *     onto every npm consumer for a capability Phase 1 does not expose there.
 *  2. Only the ratified packages are installed, at exactly the ratified
 *     versions. The owner ratified three first-party model providers on
 *     2026-08-11 (they resolve onto the protocol packages the pinned `ai`
 *     release already pulls, adding no new transitive tree); every other model
 *     provider is still refused, because one appearing here means an iteration
 *     made a supply-chain choice it was not authorised to make.
 */

interface PackageManifest {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

// Anchored to this file, not to process.cwd(): this read happens at module scope, so a runner
// that launched the file from anywhere but the repository root would kill it before a test ran.
const ROOT = path.resolve(import.meta.dir, "../..");

const manifest: PackageManifest = JSON.parse(
  fs.readFileSync(path.join(ROOT, "package.json"), "utf8"),
) as PackageManifest;

/**
 * Exact versions ratified by the owner when the runtime spike closed; `ai` was raised on 2026-10-19 and on 2026-12-12 with
 * the providers below, and `workflow` with its two worlds moved to 5.x on 2026-12-12, when the owner asked for it.
 */
const RATIFIED_RUNTIME: Readonly<Record<string, string>> = {
  ai: "7.1.5",
  workflow: "5.10.1",
  "@workflow/world-local": "5.6.6",
  "@workflow/world-postgres": "5.6.3",
};

/**
 * Exact versions of the three model providers the owner ratified separately, on
 * 2026-08-11, after planning had already run, and raised with `ai` on 2026-10-19
 * and on 2026-12-12, each time when the owner asked for the AI SDK upgrade. They sit on the same
 * `@ai-sdk/provider` + `@ai-sdk/provider-utils` pair the pinned `ai` release
 * resolves, which is the evidence the decision was taken on.
 */
const RATIFIED_MODEL_PROVIDERS: Readonly<Record<string, string>> = {
  "@ai-sdk/openai": "4.0.134",
  "@ai-sdk/google": "4.0.139",
  "@ai-sdk/anthropic": "4.0.120",
};

/** Every field npm installs on a consumer of the published package. */
const PUBLISHED_FIELDS: (keyof PackageManifest)[] = ["dependencies", "optionalDependencies", "peerDependencies"];

/**
 * AI-SDK packages that may legitimately be declared: the protocol/utility
 * packages the ratified `ai` release already resolves transitively, plus the
 * three ratified model providers. Anything else under the scope is an
 * unratified vendor model provider.
 */
const ALLOWED_AI_SDK_PACKAGES = new Set([
  "@ai-sdk/provider",
  "@ai-sdk/provider-utils",
  "@ai-sdk/gateway",
  ...Object.keys(RATIFIED_MODEL_PROVIDERS),
]);

/**
 * Vendor model-provider packages outside the `@ai-sdk` scope. Not exhaustive by
 * construction — the scope rule above catches the AI-SDK family — but it names
 * the ones a future task would most plausibly reach for.
 */
const REFUSED_VENDOR_PACKAGES = [
  "@anthropic-ai/sdk",
  "openai",
  "@mistralai/mistralai",
  "cohere-ai",
  "ollama",
  "@openrouter/ai-sdk-provider",
];

function declaredIn(field: keyof PackageManifest): Record<string, string> {
  return manifest[field] ?? {};
}

function allDeclaredNames(): string[] {
  return [
    ...Object.keys(declaredIn("dependencies")),
    ...Object.keys(declaredIn("devDependencies")),
    ...Object.keys(declaredIn("optionalDependencies")),
    ...Object.keys(declaredIn("peerDependencies")),
  ];
}

/** Every package this milestone installs; none of them may reach a consumer. */
const RATIFIED_NAMES = [...Object.keys(RATIFIED_RUNTIME), ...Object.keys(RATIFIED_MODEL_PROVIDERS)];

describe("agent runtime stays out of the published dependency set", () => {
  for (const field of PUBLISHED_FIELDS) {
    test(`${field} declares none of the agent runtime packages`, () => {
      const declared = Object.keys(declaredIn(field));
      for (const name of RATIFIED_NAMES) {
        expect(declared).not.toContain(name);
      }
    });
  }

  test("no @workflow-scoped package is declared in the published dependency set", () => {
    for (const field of PUBLISHED_FIELDS) {
      const workflowScoped = Object.keys(declaredIn(field)).filter((name) => name.startsWith("@workflow/"));
      expect(workflowScoped).toEqual([]);
    }
  });
});

describe("agent runtime is installed at the ratified versions", () => {
  const pins = [...Object.entries(RATIFIED_RUNTIME), ...Object.entries(RATIFIED_MODEL_PROVIDERS)];

  test.each(pins)("declares %s at exactly %s", (name, version) => {
    expect(declaredIn("devDependencies")[name]).toBe(version);
  });
});

describe("the knip ignore list stays bounded", () => {
  /**
   * knip fails the gate on a declared-but-unused dependency, and each ratified
   * package is installed before a source file imports it, so it is ignored
   * there until it is wired in. The list shrinks as the milestone lands:
   * `ai`, `@ai-sdk/openai` and `@ai-sdk/google` left it in T4 when the model
   * adapter began importing them; `workflow` and `@workflow/world-local` left it
   * in T7a, when the run ledger began resolving its durable backend through
   * `workflow/runtime` and the ledger suites began exercising the local world.
   * `@ai-sdk/anthropic` is still here because T5
   * deferred the Anthropic provider KIND rather than shipping it half-built: the
   * settings surface's `LLMProviderType` has no `anthropic` member, so adding one
   * would also owe `src/lib/llm/factory.ts` a chat provider (backlog B2).
   * `@workflow/world-postgres` is expected to stay, because the runtime
   * resolves it by module specifier from `WORKFLOW_TARGET_WORLD` and no static
   * import of it will ever exist. `ajv` is outside the agent runtime: no module
   * outside packages/ imports it, and it is declared because the library build
   * bundles the SDK, which does: src/lib/provider-host/admission-record.ts calls
   * its manifest validator (package.json's `//dependencies` note). It left the list while `scripts/isolation-ratchet.ts` imported it
   * (#2946) and came back when the ratchet's contract half left Studio (#3449).
   * Naming the survivors rather than the whole
   * ratified set is what stops a wired-in package from quietly returning to the
   * list, which would hide it from the unused-dependency check for good.
   */
  const ALLOWED_IGNORED_DEPENDENCIES = new Set(["tailwindcss", "@workflow/world-postgres", "@ai-sdk/anthropic", "ajv"]);

  test("ignores no dependency beyond tailwindcss, the ratified runtime and ajv", () => {
    const knip: { ignoreDependencies?: string[] } = JSON.parse(
      fs.readFileSync(path.join(ROOT, "knip.json"), "utf8"),
    ) as { ignoreDependencies?: string[] };
    // A subset assertion, deliberately: removing an entry once the run loop
    // imports the package is the desired direction of travel, and an equality
    // assertion would go red on exactly that and reward re-adding it.
    const unexpected = (knip.ignoreDependencies ?? []).filter((name) => !ALLOWED_IGNORED_DEPENDENCIES.has(name));
    expect(unexpected).toEqual([]);
  });
});

describe("no vendor model-provider package is installed", () => {
  test("declares no @ai-sdk model provider", () => {
    const vendorProviders = allDeclaredNames().filter(
      (name) => name.startsWith("@ai-sdk/") && !ALLOWED_AI_SDK_PACKAGES.has(name),
    );
    expect(vendorProviders).toEqual([]);
  });

  test.each(REFUSED_VENDOR_PACKAGES)("declares no %s", (name) => {
    expect(allDeclaredNames()).not.toContain(name);
  });
});
