import { agentLedgerDirectory } from "@/lib/data-dir";
import { describe, test, expect, beforeEach, afterEach, spyOn } from "bun:test";
import * as fs from "fs";
import * as fsPromises from "fs/promises";
import * as os from "os";
import * as path from "path";
import {
  AGENT_ENABLED_ENV,
  AGENT_THREAD_CONTEXT_ENV,
  AGENT_WORLD_TARGET_ENV,
  AgentConfigError,
  isThreadContextEnabled,
  getAgentRuntimeConfig,
  isAgentHeldByGovernance,
  isAgentRuntimeEnabled,
  isAgentSwitchedOff,
  LEDGER_PROBE_TTL_MS,
  resolveAgentAvailability,
  resolveAgentDurableBackend,
  SANCTIONED_WORLD_TARGETS,
} from "@/lib/agent/config";
import * as runtimeSettings from "@/lib/governance/settings";
import { validateSettings } from "@/lib/governance/settings";
import { recordGovernanceSnapshot, resetGovernanceState } from "@/lib/governance/state";
import { unknownSettingSentence } from "@/lib/settings/unknown";
import type { SettingSource } from "@/lib/settings/values";
import { grantedSnapshot } from "../../../helpers/governance/granted-snapshot";
import { NOTHING_FOR_THE_AGENT, useStoredSettings } from "../../../helpers/stored-settings";

/**
 * The LLM keys are in this list because availability is DERIVED from them since
 * #331 T5, and because `bun` loads a checkout's `.env` into `process.env`: a
 * developer machine with a real `LLM_API_KEY` would otherwise answer differently
 * from CI, which has none. Deleting them makes both machines start from "no model
 * configured" and say so.
 */
const ENV_KEYS = [
  AGENT_ENABLED_ENV,
  AGENT_WORLD_TARGET_ENV,
  "VERCEL_DEPLOYMENT_ID",
  "WORKFLOW_LOCAL_DATA_DIR",
  "LLM_PROVIDER",
  "LLM_API_KEY",
  "LLM_MODEL",
  "LLM_API_URL",
  "LLM_MODEL_EFFORT",
  "LLM_CONTEXT_WINDOW",
  AGENT_THREAD_CONTEXT_ENV,
  "GOVERNANCE_SOURCE",
  "KUBERNETES_ACCESS_REVIEW",
  "NEXT_PUBLIC_AUTH_PROVIDER",
] as const;

let originalEnv: Record<string, string | undefined>;
const scratchDirs: string[] = [];

/** A model configuration that validates without reaching anything. */
function configureModel(): void {
  process.env.LLM_PROVIDER = "gemini";
  process.env.LLM_API_KEY = "test-key";
}

/** A fresh, writable directory for the ledger probe to land in. */
function freshLedgerDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "libredb-agent-ledger-"));
  scratchDirs.push(dir);
  return dir;
}

beforeEach(() => {
  originalEnv = {};
  for (const key of ENV_KEYS) {
    originalEnv[key] = process.env[key];
    delete process.env[key];
  }
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (originalEnv[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnv[key];
  }
  while (scratchDirs.length > 0) {
    fs.rmSync(scratchDirs.pop() as string, { recursive: true, force: true });
  }
});

function captureRefusal(fn: () => unknown): AgentConfigError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(AgentConfigError);
    return error as AgentConfigError;
  }
  throw new Error("expected the configuration to be refused");
}

// ─── the derived answer, without I/O ────────────────────────────────────────

describe("isAgentRuntimeEnabled", () => {
  test("is on with a model configured and no flag set — the deliberate act of configuring a model is the opt-in", () => {
    configureModel();
    expect(isAgentRuntimeEnabled()).toBe(true);
  });

  test("is off with no model configured at all, so no surface appears where the first Start must fail", () => {
    expect(isAgentRuntimeEnabled()).toBe(false);
  });

  test.each(["false", "FALSE", "off", "OFF", "0", " 0 "])(
    "is off for the negative value %p even with a model configured — the documented off-switch",
    (value) => {
      configureModel();
      process.env[AGENT_ENABLED_ENV] = value;
      expect(isAgentRuntimeEnabled()).toBe(false);
    },
  );

  test.each(["true", "TRUE", "True", " true ", "on", "ON", "1"])(
    "accepts the affirmative value %p unchanged, case-insensitively and trimmed",
    (value) => {
      configureModel();
      process.env[AGENT_ENABLED_ENV] = value;
      expect(isAgentRuntimeEnabled()).toBe(true);
    },
  );

  test("an affirmative value cannot conjure a model, so it does not turn on a rail that cannot work", () => {
    process.env[AGENT_ENABLED_ENV] = "true";
    expect(isAgentRuntimeEnabled()).toBe(false);
  });

  test.each(["", "   "])("treats the empty value %p as absent", (value) => {
    configureModel();
    process.env[AGENT_ENABLED_ENV] = value;
    expect(isAgentRuntimeEnabled()).toBe(true);
  });

  test("an unrecognised value is ignored and warns, so a typo neither enables nor silently removes the AI", () => {
    // The pre-T5 rule was "a typo never silently enables it". Now that the default
    // is derived, the same rule points the other way: a typo must not be the thing
    // that takes the product's only AI surface away either. Both are satisfied by
    // landing on the default, which is what an unset variable does.
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      configureModel();
      process.env[AGENT_ENABLED_ENV] = "yes-please";
      expect(isAgentRuntimeEnabled()).toBe(true);
      expect(warn).toHaveBeenCalledTimes(1);
      const message = String(warn.mock.calls[0]?.[0]);
      expect(message).toContain(AGENT_ENABLED_ENV);
      expect(message).toContain("yes-please");
    } finally {
      warn.mockRestore();
    }
  });

  test("a recognised value does not warn", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      configureModel();
      process.env[AGENT_ENABLED_ENV] = "true";
      expect(isAgentRuntimeEnabled()).toBe(true);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  test("an Ollama provider with no key counts as configured, which is a network-free check's blind spot", () => {
    // `validateConfig` requires no key for ollama and defaults the URL to
    // localhost, so this answers "available" for a server that may not be
    // running. Pinned rather than fixed: the alternative is a network call on a
    // visibility probe, and the model is reached where a run actually starts.
    process.env.LLM_PROVIDER = "ollama";
    expect(isAgentRuntimeEnabled()).toBe(true);
  });
});

// ─── the composed answer, including the ledger ──────────────────────────────

describe("resolveAgentAvailability", () => {
  test("is available when a model is configured and the ledger path can be written", async () => {
    configureModel();
    const dataDir = freshLedgerDir();
    process.env.WORKFLOW_LOCAL_DATA_DIR = dataDir;

    expect(await resolveAgentAvailability()).toEqual({ available: true, ledgerVerified: true });
  });

  test("creates the ledger directory the way the world would, so a green answer means its own check passes", async () => {
    configureModel();
    const dataDir = path.join(freshLedgerDir(), "nested", "workflow");
    process.env.WORKFLOW_LOCAL_DATA_DIR = dataDir;

    expect(await resolveAgentAvailability()).toEqual({ available: true, ledgerVerified: true });
    expect(fs.existsSync(dataDir)).toBe(true);
    // The write probe cleans up after itself: a leftover file would end up in the
    // ledger directory the runtime lists.
    expect(fs.readdirSync(dataDir)).toEqual([]);
  });

  test("names the operator's off-switch when the flag is negative, rather than blaming the model or the disk", async () => {
    configureModel();
    process.env[AGENT_ENABLED_ENV] = "false";
    process.env.WORKFLOW_LOCAL_DATA_DIR = path.join(freshLedgerDir(), "unreachable");

    const availability = await resolveAgentAvailability();

    expect(availability.available).toBe(false);
    expect(availability).toMatchObject({ reason: "OPERATOR_DISABLED" });
    expect(String((availability as { detail: string }).detail)).toContain(AGENT_ENABLED_ENV);
    // The ledger was never probed: the operator said no, so nothing else is asked.
    expect(fs.existsSync(process.env.WORKFLOW_LOCAL_DATA_DIR)).toBe(false);
  });

  test("says the same true thing about the off-switch whether or not a model is configured", async () => {
    // The detail is the operator's whole diagnosis, and on a server with the flag
    // off and no key set it used to assert "even though a model is configured" —
    // a second fact this branch never checks, which sends the reader to look at an
    // LLM_API_KEY they never set. One message, true in both states.
    process.env[AGENT_ENABLED_ENV] = "false";
    const withoutModel = await resolveAgentAvailability();

    configureModel();
    const withModel = await resolveAgentAvailability();

    expect(withoutModel).toMatchObject({ available: false, reason: "OPERATOR_DISABLED" });
    const detail = String((withoutModel as { detail: string }).detail);
    expect(detail).toContain(AGENT_ENABLED_ENV);
    expect(detail).not.toMatch(/model is configured/i);
    expect(detail).toBe(String((withModel as { detail: string }).detail));
  });

  test("names the missing model, and creates no ledger directory for a deployment that has no AI at all", async () => {
    const dataDir = path.join(freshLedgerDir(), "workflow");
    process.env.WORKFLOW_LOCAL_DATA_DIR = dataDir;

    const availability = await resolveAgentAvailability();

    expect(availability).toMatchObject({ available: false, reason: "NO_MODEL_CONFIGURED" });
    expect(String((availability as { detail: string }).detail)).toContain("LLM_API_KEY");
    expect(fs.existsSync(dataDir)).toBe(false);
  });

  test("an unknown setting of the model is a reason of its own, and creates no ledger directory", async () => {
    const dataDir = path.join(freshLedgerDir(), "workflow");
    process.env.WORKFLOW_LOCAL_DATA_DIR = dataDir;
    configureModel();
    for (const name of ["LLM_MODEL", "LLM_CONTEXT_WINDOW"] as const) {
      const remove = useStoredSettings({ ...NOTHING_FOR_THE_AGENT, [name]: { unknown: "unread" } });
      try {
        const sentence = unknownSettingSentence(name, "unread");
        expect(await resolveAgentAvailability()).toEqual({
          available: false,
          reason: "SETTINGS_UNKNOWN",
          detail: sentence,
        });
        expect(isAgentRuntimeEnabled()).toBe(false);
      } finally {
        remove();
      }
    }
    expect(fs.existsSync(dataDir)).toBe(false);
  });

  test("a missing key stays a missing model where the stored settings are known", async () => {
    const remove = useStoredSettings(NOTHING_FOR_THE_AGENT);
    try {
      expect(await resolveAgentAvailability()).toMatchObject({ reason: "NO_MODEL_CONFIGURED" });
    } finally {
      remove();
    }
  });

  test("a stored switch that is not known keeps the agent off with that reason, whatever the model", async () => {
    const dataDir = path.join(freshLedgerDir(), "workflow");
    process.env.WORKFLOW_LOCAL_DATA_DIR = dataDir;
    for (const reason of ["unread", "refused", "invalid"] as const) {
      const remove = useStoredSettings({ ...NOTHING_FOR_THE_AGENT, LIBREDB_AGENT_ENABLED: { unknown: reason } });
      try {
        for (const withModel of [false, true]) {
          if (withModel) configureModel();
          else delete process.env.LLM_API_KEY;
          const sentence = unknownSettingSentence("LIBREDB_AGENT_ENABLED", reason);
          expect(await resolveAgentAvailability()).toEqual({
            available: false,
            reason: "SETTINGS_UNKNOWN",
            detail: sentence,
          });
          expect(isAgentRuntimeEnabled()).toBe(false);
          // A run that began can still be ended.
          expect(getAgentRuntimeConfig()).toEqual({ enabled: true, backend: "local" });
        }
        process.env[AGENT_ENABLED_ENV] = "true";
        expect(isAgentRuntimeEnabled()).toBe(true);
        delete process.env[AGENT_ENABLED_ENV];
      } finally {
        remove();
      }
    }
    expect(fs.existsSync(dataDir)).toBe(false);
  });

  test("a stored switch applies after the environment, and cannot stand in for a model", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    let remove = useStoredSettings({ ...NOTHING_FOR_THE_AGENT, LIBREDB_AGENT_ENABLED: "false" });
    try {
      configureModel();
      expect(await resolveAgentAvailability()).toMatchObject({
        reason: "OPERATOR_DISABLED",
        detail:
          "LIBREDB_AGENT_ENABLED is set to a negative value, so this server runs no agent whatever else is configured",
      });
      process.env[AGENT_ENABLED_ENV] = "on";
      expect(isAgentRuntimeEnabled()).toBe(true);
      process.env[AGENT_ENABLED_ENV] = " ";
      expect(isAgentRuntimeEnabled()).toBe(false);
      delete process.env[AGENT_ENABLED_ENV];
      remove();
      remove = useStoredSettings({ ...NOTHING_FOR_THE_AGENT, LIBREDB_AGENT_ENABLED: "true" });
      expect(isAgentRuntimeEnabled()).toBe(true);
      delete process.env.LLM_API_KEY;
      expect(await resolveAgentAvailability()).toMatchObject({ reason: "NO_MODEL_CONFIGURED" });
      expect(warn).not.toHaveBeenCalled();
    } finally {
      remove();
      warn.mockRestore();
    }
  });

  test("only a switch that is known to be off switches the agent off, and asking prints no line", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      for (const [stored, off] of [
        ["false", true],
        [" OFF ", true],
        ["true", false],
        ["fales", false],
        [null, false],
        [{ unknown: "refused" }, false],
      ] as const) {
        const remove = useStoredSettings({ ...NOTHING_FOR_THE_AGENT, LIBREDB_AGENT_ENABLED: stored });
        expect(isAgentSwitchedOff()).toBe(off);
        remove();
      }
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  test("a caller that only ends questions has the ledger while the agent is off, and not under a hold", () => {
    expect(getAgentRuntimeConfig()).toEqual({ enabled: false });
    expect(getAgentRuntimeConfig(true)).toEqual({ enabled: true, backend: "local" });
    configureModel();
    process.env[AGENT_ENABLED_ENV] = "false";
    expect(getAgentRuntimeConfig()).toEqual({ enabled: false });
    expect(getAgentRuntimeConfig(true)).toEqual({ enabled: true, backend: "local" });
    process.env.KUBERNETES_ACCESS_REVIEW = "true";
    try {
      expect(getAgentRuntimeConfig(true)).toEqual({ enabled: false });
    } finally {
      delete process.env.KUBERNETES_ACCESS_REVIEW;
    }
  });

  test("a source of its own is asked for the switch and for the model", () => {
    const texts: Partial<Record<string, string>> = { LLM_PROVIDER: "ollama", LIBREDB_AGENT_ENABLED: "true" };
    const draft: SettingSource = (name) => {
      const text = texts[name];
      return text === undefined ? { from: "default" } : { from: "store", text };
    };
    expect(isAgentRuntimeEnabled()).toBe(false);
    expect(isAgentRuntimeEnabled(draft)).toBe(true);
    texts.LIBREDB_AGENT_ENABLED = "false";
    expect(isAgentRuntimeEnabled(draft)).toBe(false);
  });

  test("the switch comes before an unknown setting", async () => {
    const remove = useStoredSettings("refused");
    try {
      process.env[AGENT_ENABLED_ENV] = "false";
      expect(await resolveAgentAvailability()).toMatchObject({ reason: "OPERATOR_DISABLED" });
    } finally {
      remove();
    }
  });

  test("the hold comes before an unknown setting", async () => {
    const remove = useStoredSettings("refused");
    process.env.KUBERNETES_ACCESS_REVIEW = "true";
    try {
      expect(await resolveAgentAvailability()).toMatchObject({ reason: "ACCESS_REVIEW_HOLD" });
    } finally {
      delete process.env.KUBERNETES_ACCESS_REVIEW;
      remove();
    }
  });

  test.each(["gemini", "openai", "ollama", "custom"])(
    "names LLM_CONTEXT_WINDOW and its value when it is no number of tokens, for %s",
    async (provider) => {
      process.env.LLM_PROVIDER = provider;
      process.env.LLM_API_KEY = "test-key";
      process.env.LLM_API_URL = "http://localhost:8000/v1";
      process.env.LLM_CONTEXT_WINDOW = "32k";

      expect(isAgentRuntimeEnabled()).toBe(false);
      expect(await resolveAgentAvailability()).toEqual({
        available: false,
        reason: "NO_MODEL_CONFIGURED",
        detail: 'LLM_CONTEXT_WINDOW is "32k". It must be a whole number of tokens above zero, such as 32768.',
      });
    },
  );

  test("names the ledger when its directory cannot be created, instead of offering a Start that must fail", async () => {
    configureModel();
    const blocker = path.join(freshLedgerDir(), "not-a-directory");
    fs.writeFileSync(blocker, "");
    process.env.WORKFLOW_LOCAL_DATA_DIR = path.join(blocker, "workflow");

    const availability = await resolveAgentAvailability();

    expect(availability).toMatchObject({ available: false, reason: "LEDGER_UNAVAILABLE" });
    expect(String((availability as { detail: string }).detail)).toContain("WORKFLOW_LOCAL_DATA_DIR");
  });

  test("reports an unsanctioned world target as itself rather than throwing out of the probe", async () => {
    // The route this feeds must not answer 500 on a misconfiguration: a 500 is
    // indistinguishable from "this server runs no agents", which is the state the
    // operator would be trying to diagnose.
    configureModel();
    process.env[AGENT_WORLD_TARGET_ENV] = "@workflow/world-turso";

    const availability = await resolveAgentAvailability();

    // The backend selector's own code, NOT LEDGER_UNAVAILABLE: the operator action
    // is fixing a variable, and a reason code that named the ledger would send them
    // to the disk instead.
    expect(availability).toMatchObject({ available: false, reason: "UNSANCTIONED_WORLD_TARGET" });
    expect(String((availability as { detail: string }).detail)).toContain(AGENT_WORLD_TARGET_ENV);
  });

  test("reports the implicit hosted world as a topology refusal, not as an unwritable ledger", async () => {
    // `VERCEL_DEPLOYMENT_ID` with no explicit target is a deployment-topology
    // refusal: nothing was asked of the filesystem, and nothing about the ledger is
    // known. Sharing LEDGER_UNAVAILABLE would make the one field an operator filters
    // on report a disk problem for a platform problem.
    configureModel();
    process.env.VERCEL_DEPLOYMENT_ID = "dpl_example";
    const dataDir = path.join(freshLedgerDir(), "never-created");
    process.env.WORKFLOW_LOCAL_DATA_DIR = dataDir;

    const availability = await resolveAgentAvailability();

    expect(availability).toMatchObject({ available: false, reason: "IMPLICIT_HOSTED_WORLD" });
    expect(String((availability as { detail: string }).detail)).toContain(AGENT_WORLD_TARGET_ENV);
    expect(fs.existsSync(dataDir)).toBe(false);
  });

  test("says the postgres ledger was NOT verified, rather than reporting it as a checked one (B31)", async () => {
    // The only way to test a database ledger is to open a connection, and this
    // answers on every page load of a logged-in user, so the connection is left to
    // where a world is actually built. What must not happen is this answer READING
    // like the local one: with an unreachable WORKFLOW_POSTGRES_URL the rail appears
    // and the first Start fails, which is the outcome deriving availability exists
    // to prevent. The carve-out is therefore stated in the answer itself, not only
    // in a comment.
    configureModel();
    process.env[AGENT_WORLD_TARGET_ENV] = "@workflow/world-postgres";
    const dataDir = path.join(freshLedgerDir(), "never-created");
    process.env.WORKFLOW_LOCAL_DATA_DIR = dataDir;

    expect(await resolveAgentAvailability()).toEqual({ available: true, ledgerVerified: false });
    expect(fs.existsSync(dataDir)).toBe(false);
  });
});

// ─── governance mode ────────────────────────────────────────────────────────

/**
 * Governance mode holds the agent off in this version (docs/GOVERNANCE.md), whatever the off-switch and the AI
 * configuration say. The boot preflight refuses LIBREDB_AGENT_ENABLED switched on; these hold for an environment
 * changed after boot, and the answer names the hold rather than an off-switch nobody set.
 */
describe("the governance hold", () => {
  test("is not in force without governance, so the derived answer stands", () => {
    configureModel();
    expect(isAgentHeldByGovernance()).toBe(false);
    process.env.GOVERNANCE_SOURCE = "";
    expect(isAgentHeldByGovernance()).toBe(false);
    expect(isAgentRuntimeEnabled()).toBe(true);
  });

  test.each(["postgres", "postgress"])(
    "GOVERNANCE_SOURCE=%p holds the agent off, an unknown value included",
    (value) => {
      process.env.GOVERNANCE_SOURCE = value;
      expect(isAgentHeldByGovernance()).toBe(true);
    },
  );

  test("under governance the agent answers off although an LLM is configured", async () => {
    configureModel();
    process.env[AGENT_ENABLED_ENV] = "true";
    process.env.GOVERNANCE_SOURCE = "postgres";
    const dataDir = path.join(freshLedgerDir(), "never-created");
    process.env.WORKFLOW_LOCAL_DATA_DIR = dataDir;

    expect(isAgentRuntimeEnabled()).toBe(false);
    expect(getAgentRuntimeConfig()).toEqual({ enabled: false });
    const availability = await resolveAgentAvailability();
    expect(availability).toEqual({
      available: false,
      reason: "GOVERNANCE_HOLD",
      detail:
        "GOVERNANCE_SOURCE is set: this version of Studio does not run the agent under governance, so this server runs no agent whatever else is configured",
    });
    // Nothing else is asked once the hold answers: no ledger is probed for an agent that cannot run.
    expect(fs.existsSync(dataDir)).toBe(false);
  });

  test("the hold answers before the off-switch is read, so a negative or unrecognised value changes nothing", async () => {
    process.env.GOVERNANCE_SOURCE = "postgres";
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      for (const value of ["false", "yes-please"]) {
        process.env[AGENT_ENABLED_ENV] = value;
        expect(await resolveAgentAvailability(), value).toMatchObject({ available: false, reason: "GOVERNANCE_HOLD" });
      }
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});

describe("the Kubernetes access review hold", () => {
  test("with the review on the agent answers off although an LLM is configured and the switch is on", async () => {
    configureModel();
    process.env[AGENT_ENABLED_ENV] = "true";
    process.env.KUBERNETES_ACCESS_REVIEW = "on";
    const dataDir = path.join(freshLedgerDir(), "never-created");
    process.env.WORKFLOW_LOCAL_DATA_DIR = dataDir;

    expect(isAgentRuntimeEnabled()).toBe(false);
    expect(await resolveAgentAvailability()).toEqual({
      available: false,
      reason: "ACCESS_REVIEW_HOLD",
      detail:
        "KUBERNETES_ACCESS_REVIEW is on: this version of Studio does not run the agent under the Kubernetes access review, so this server runs no agent whatever else is configured",
    });
    expect(fs.existsSync(dataDir)).toBe(false);
  });

  test("an unknown switch value holds it too, and governance's hold is named first when both are set", async () => {
    configureModel();
    process.env.KUBERNETES_ACCESS_REVIEW = "enabled";
    expect(await resolveAgentAvailability()).toMatchObject({ available: false, reason: "ACCESS_REVIEW_HOLD" });
    process.env.GOVERNANCE_SOURCE = "postgres";
    expect(await resolveAgentAvailability()).toMatchObject({ available: false, reason: "GOVERNANCE_HOLD" });
  });
});

describe("the openshift sign-in hold", () => {
  test.each(["openshift", "OpenShift"])(
    "NEXT_PUBLIC_AUTH_PROVIDER=%p holds the agent with its switch on",
    async (mode) => {
      configureModel();
      process.env[AGENT_ENABLED_ENV] = "true";
      process.env.NEXT_PUBLIC_AUTH_PROVIDER = mode;
      expect(isAgentRuntimeEnabled()).toBe(false);
      expect(await resolveAgentAvailability()).toEqual({
        available: false,
        reason: "ACCESS_REVIEW_HOLD",
        detail:
          "NEXT_PUBLIC_AUTH_PROVIDER is not local or oidc: this version of Studio does not run the agent with OpenShift sign-in, so this server runs no agent whatever else is configured",
      });
    },
  );

  test("the review's hold is named when the review is on as well", async () => {
    configureModel();
    process.env.NEXT_PUBLIC_AUTH_PROVIDER = "openshift";
    process.env.KUBERNETES_ACCESS_REVIEW = "on";
    const availability = await resolveAgentAvailability();
    expect(availability).toMatchObject({ available: false, reason: "ACCESS_REVIEW_HOLD" });
    expect((availability as { detail: string }).detail).toStartWith("KUBERNETES_ACCESS_REVIEW is on");
  });
});

// ─── the runtime setting agent.enabled ──────────────────────────────────────

/**
 * Under governance a control plane may set `agent.enabled` (docs/GOVERNANCE.md#runtime-settings). It feeds the
 * off-switch, after the v1 hold, so in this version it has no effect; the hold-free cases below stand in for the
 * release that lifts the hold, by answering the setting the store would answer then.
 */
describe("the runtime setting agent.enabled", () => {
  afterEach(() => {
    resetGovernanceState();
  });

  /** The settings store answering `value` for `agent.enabled` and nothing for any other key. */
  function runtimeAgentEnabled(value: boolean) {
    return spyOn(runtimeSettings, "runtimeSetting").mockImplementation(((key: string) =>
      key === "agent.enabled" ? value : undefined) as typeof runtimeSettings.runtimeSetting);
  }

  test("governance: agent.enabled=true in the snapshot leaves the agent off while the v1 hold stands", async () => {
    configureModel();
    process.env.GOVERNANCE_SOURCE = "postgres";
    recordGovernanceSnapshot({
      ...grantedSnapshot([], []),
      settings: validateSettings([{ key: "agent.enabled", value: true, updated_at: new Date() }], 1),
    });

    expect(runtimeSettings.runtimeSetting("agent.enabled")).toBe(true);
    expect(isAgentRuntimeEnabled()).toBe(false);
    expect(await resolveAgentAvailability()).toMatchObject({ available: false, reason: "GOVERNANCE_HOLD" });
  });

  test("without a hold, a runtime false switches the agent off although a model is configured and the flag is on", () => {
    configureModel();
    process.env[AGENT_ENABLED_ENV] = "true";
    const spy = runtimeAgentEnabled(false);
    try {
      expect(isAgentRuntimeEnabled()).toBe(false);
      expect(getAgentRuntimeConfig()).toEqual({ enabled: false });
    } finally {
      spy.mockRestore();
    }
  });

  test("without a hold, a runtime false is reported as the operator's switch and names the setting", async () => {
    const spy = runtimeAgentEnabled(false);
    try {
      expect(await resolveAgentAvailability()).toEqual({
        available: false,
        reason: "OPERATOR_DISABLED",
        detail: "the runtime setting agent.enabled is false, so this server runs no agent whatever else is configured",
      });
    } finally {
      spy.mockRestore();
    }
  });

  test("without a hold, a runtime true wins over a negative flag and still needs a configured model", () => {
    process.env[AGENT_ENABLED_ENV] = "false";
    const spy = runtimeAgentEnabled(true);
    try {
      expect(isAgentRuntimeEnabled()).toBe(false);
      configureModel();
      expect(isAgentRuntimeEnabled()).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });
});

// ─── the ledger's own version file (B30) ────────────────────────────────────

/**
 * The probe answers for `ensureDataDir`'s four steps, but the world calls
 * `initDataDir`, which runs a fifth: it reads an EXISTING `version.txt` and parses
 * it — `parseVersionFile` throws on content whose last `@` is not past the first
 * character, then `parseVersion` throws on anything that is not
 * `major.minor.patch[-prerelease]`. Every arm below writes a REAL file into a real
 * directory, because the thing under test is what is on disk.
 *
 * Two invariants hold the fix in place: an ABSENT file stays green — that case is
 * the world's to handle, and a fresh install has no file — and the probe writes
 * nothing, because the reason a widened probe was rejected before is that
 * upstream's own `initDataDir` creates `version.txt` as a side effect, which would
 * turn a read-only visibility probe into one that initialises the ledger on every
 * page load.
 */
describe("resolveAgentAvailability and the ledger version file (B30)", () => {
  /** A ledger directory holding exactly the given `version.txt` content. */
  function ledgerWithVersionFile(content: string): { dataDir: string; versionFile: string } {
    const dataDir = freshLedgerDir();
    const versionFile = path.join(dataDir, "version.txt");
    fs.writeFileSync(versionFile, content);
    process.env.WORKFLOW_LOCAL_DATA_DIR = dataDir;
    return { dataDir, versionFile };
  }

  test.each([
    ["an empty file, the truncation a killed writer leaves behind", ""],
    ["whitespace only", "   \n"],
    ["a package name with no version at all", "@workflow/world-local"],
    ["a leading @ and nothing before it, which upstream refuses too", "@4.0.1"],
  ])(
    "reports LEDGER_INCOMPATIBLE for a version.txt with %s, instead of a green answer whose Start fails later",
    async (_label, content) => {
      configureModel();
      const { versionFile } = ledgerWithVersionFile(content);

      const availability = await resolveAgentAvailability();

      // NOT LEDGER_UNAVAILABLE: the path is perfectly writable, and the operator
      // action is removing or replacing a file rather than fixing a permission.
      expect(availability).toMatchObject({ available: false, reason: "LEDGER_INCOMPATIBLE" });
      expect(String((availability as { detail: string }).detail)).toContain(versionFile);
      // Read-only: the probe must not have repaired what it refused.
      expect(fs.readFileSync(versionFile, "utf-8")).toBe(content);
    },
  );

  test.each([
    ["a version that is not major.minor.patch", "@workflow/world-local@bundled"],
    ["a two-part version", "@workflow/world-local@4.0"],
    ["a version with a non-numeric part", "@workflow/world-local@4.x.1"],
  ])(
    "reports LEDGER_INCOMPATIBLE for %s, matching the only shape upstream's parseVersion accepts",
    async (_label, content) => {
      configureModel();
      const { versionFile } = ledgerWithVersionFile(content);

      expect(await resolveAgentAvailability()).toMatchObject({
        available: false,
        reason: "LEDGER_INCOMPATIBLE",
      });
      expect(fs.readFileSync(versionFile, "utf-8")).toBe(content);
    },
  );

  test("stays GREEN with NO version.txt at all, because a fresh ledger is the world's to initialise", async () => {
    // The control that keeps every first run working. Without it the fix would make
    // a brand-new install — the overwhelmingly common case — report an unavailable
    // agent, and upstream's own `readVersionFile` returns null on ENOENT rather than
    // refusing.
    configureModel();
    const dataDir = freshLedgerDir();
    process.env.WORKFLOW_LOCAL_DATA_DIR = dataDir;

    expect(await resolveAgentAvailability()).toEqual({ available: true, ledgerVerified: true });
    // And the probe did NOT create one. This is the constraint that made widening the
    // probe unacceptable before, so it is asserted rather than assumed.
    expect(fs.existsSync(path.join(dataDir, "version.txt"))).toBe(false);
    expect(fs.readdirSync(dataDir)).toEqual([]);
  });

  test.each([
    ["a release version", "@workflow/world-local@4.0.1"],
    ["a prerelease, which upstream's regex accepts", "@workflow/world-local@4.0.1-beta.20"],
    ["surrounding whitespace, which upstream trims", "  @workflow/world-local@4.0.1\n"],
  ])("stays green for %s, and leaves the file byte-for-byte alone", async (_label, content) => {
    configureModel();
    const { dataDir, versionFile } = ledgerWithVersionFile(content);

    expect(await resolveAgentAvailability()).toEqual({ available: true, ledgerVerified: true });
    expect(fs.readFileSync(versionFile, "utf-8")).toBe(content);
    // Nothing but the file the test wrote: no probe file, no rewritten version.
    expect(fs.readdirSync(dataDir)).toEqual(["version.txt"]);
  });

  test("stays green for a version that differs from the running one, because upstream's upgrade path accepts it", async () => {
    // Deliberately NOT a refusal. `initDataDir` compares versions and calls
    // `upgradeVersion`, which logs and returns — a parseable older or newer version
    // builds a world successfully. Refusing it here would take away a rail that
    // works, which is the mirror image of the bug this entry is about.
    configureModel();
    ledgerWithVersionFile("@workflow/world-local@1.0.0");

    expect(await resolveAgentAvailability()).toEqual({ available: true, ledgerVerified: true });
  });

  test("reports LEDGER_UNAVAILABLE when an existing version.txt cannot be read at all", async () => {
    // A file that exists and is unreadable is a filesystem-access fault, not an
    // incompatible ledger: upstream's `readVersionFile` rethrows anything that is not
    // ENOENT, and the operator action is fixing the path — the same action
    // LEDGER_UNAVAILABLE already names.
    configureModel();
    const dataDir = freshLedgerDir();
    // A directory where the file belongs: reading it fails with EISDIR on every
    // platform this runs on, without depending on running as an unprivileged user.
    fs.mkdirSync(path.join(dataDir, "version.txt"));
    process.env.WORKFLOW_LOCAL_DATA_DIR = dataDir;

    const availability = await resolveAgentAvailability();

    expect(availability).toMatchObject({ available: false, reason: "LEDGER_UNAVAILABLE" });
    expect(String((availability as { detail: string }).detail)).toContain("version.txt");
  });
});

// ─── two probes at once ─────────────────────────────────────────────────────

describe("resolveAgentAvailability under concurrency", () => {
  test("two probes that reach the same directory at once both stay available, and neither removes the other's file", async () => {
    configureModel();
    const dataDir = freshLedgerDir();
    // The two probes reach ONE physical directory under two different names, which
    // is what keeps this a genuine filesystem race now that concurrent callers
    // naming the same directory share a single in-flight probe. The same collision
    // arrives from a second server process on a shared volume, and from an operator
    // re-pointing WORKFLOW_LOCAL_DATA_DIR while a probe is in flight — neither of
    // which the memo can de-duplicate.
    const alias = path.join(freshLedgerDir(), "alias");
    // "junction", not the default: fs.symlinkSync with no type creates a FILE symlink on Windows
    // even when the target is a directory, and any symlink there needs a privilege a normal shell
    // does not hold. A junction is a directory link that needs none and reaches the same inode,
    // which is the whole point of the alias here. Ignored on POSIX, where the type is not used.
    fs.symlinkSync(dataDir, alias, "junction");

    // Hold both probes at the point where each has written its file and neither has
    // removed it. A probe filename that is constant for the process lifetime cannot
    // survive that interleaving: both write the SAME path, the first cleanup removes
    // it, and the second meets ENOENT and reports LEDGER_UNAVAILABLE on a perfectly
    // writable ledger. `use-agent-capability` probes once on mount with no retry, so
    // that browser has no rail for the whole page session.
    let written = 0;
    let releaseBoth: () => void = () => {};
    const bothWrote = new Promise<void>((resolve) => {
      releaseBoth = resolve;
    });
    const writeSpy = spyOn(fsPromises, "writeFile").mockImplementation(async (file) => {
      fs.writeFileSync(file as string, "");
      written += 1;
      if (written === 2) releaseBoth();
      await bothWrote;
    });

    try {
      // The variable is read synchronously when each call starts, so switching it
      // between the two starts is what puts both in flight against one directory.
      process.env.WORKFLOW_LOCAL_DATA_DIR = dataDir;
      const first = resolveAgentAvailability();
      process.env.WORKFLOW_LOCAL_DATA_DIR = alias;
      const second = resolveAgentAvailability();
      const answers = await Promise.all([first, second]);

      expect(answers).toEqual([
        { available: true, ledgerVerified: true },
        { available: true, ledgerVerified: true },
      ]);
      const probeFiles = writeSpy.mock.calls.map((call) => path.basename(String(call[0])));
      expect(new Set(probeFiles).size).toBe(2);
    } finally {
      writeSpy.mockRestore();
    }

    expect(fs.readdirSync(dataDir)).toEqual([]);
  });

  test("an ENOENT while removing the probe file is not a ledger fault", async () => {
    // Upstream's own `ensureDataDir` swallows exactly this, and names the reason: a
    // concurrent actor may already have removed the file. The write succeeded, which
    // is the question the probe asked.
    configureModel();
    process.env.WORKFLOW_LOCAL_DATA_DIR = freshLedgerDir();
    const unlinkSpy = spyOn(fsPromises, "unlink").mockImplementation(async () => {
      throw Object.assign(new Error("ENOENT: no such file or directory, unlink"), { code: "ENOENT" });
    });

    try {
      expect(await resolveAgentAvailability()).toEqual({ available: true, ledgerVerified: true });
    } finally {
      unlinkSpy.mockRestore();
    }
  });

  test("a cleanup failure that is not ENOENT is still reported, so a read-only ledger is not hidden", async () => {
    configureModel();
    process.env.WORKFLOW_LOCAL_DATA_DIR = freshLedgerDir();
    const unlinkSpy = spyOn(fsPromises, "unlink").mockImplementation(async () => {
      throw Object.assign(new Error("EPERM: operation not permitted, unlink"), { code: "EPERM" });
    });

    try {
      const availability = await resolveAgentAvailability();
      expect(availability).toMatchObject({ available: false, reason: "LEDGER_UNAVAILABLE" });
      expect(String((availability as { detail: string }).detail)).toContain("EPERM");
    } finally {
      unlinkSpy.mockRestore();
    }
  });
});

// ─── what the probe costs a server ──────────────────────────────────────────

describe("the ledger probe's cost", () => {
  test("answers a repeat probe from memory, so a logged-in caller cannot drive a write per request", async () => {
    // The route this feeds sits outside the `ai` rate-limit bucket on purpose — a
    // metered visibility probe would spend a run's budget on rendering a panel, and
    // a throttled one would make the rail vanish for a user who reloads. The memo is
    // what bounds the filesystem work instead.
    configureModel();
    process.env.WORKFLOW_LOCAL_DATA_DIR = freshLedgerDir();
    const writeSpy = spyOn(fsPromises, "writeFile");

    try {
      expect(await resolveAgentAvailability()).toEqual({ available: true, ledgerVerified: true });
      expect(await resolveAgentAvailability()).toEqual({ available: true, ledgerVerified: true });
      expect(await resolveAgentAvailability()).toEqual({ available: true, ledgerVerified: true });
      expect(writeSpy).toHaveBeenCalledTimes(1);
    } finally {
      writeSpy.mockRestore();
    }
  });

  test("a burst that arrives while the first probe is still in flight writes once, not once per request", async () => {
    // The bound the comment claimed and the code did not keep: the memo was written
    // only after the probe RESOLVED, so every request that arrived during that gap
    // performed its own mkdir + write + unlink. On a route deliberately outside the
    // `ai` rate-limit bucket, that is a filesystem write per authenticated request
    // for as long as a caller keeps them in flight.
    configureModel();
    process.env.WORKFLOW_LOCAL_DATA_DIR = freshLedgerDir();
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const writeSpy = spyOn(fsPromises, "writeFile").mockImplementation(async (file) => {
      fs.writeFileSync(file as string, "");
      await held;
    });

    try {
      const burst = Promise.all(Array.from({ length: 8 }, () => resolveAgentAvailability()));
      release();
      const answers = await burst;

      expect(answers.every((answer) => answer.available)).toBe(true);
      expect(writeSpy).toHaveBeenCalledTimes(1);
    } finally {
      writeSpy.mockRestore();
    }
  });

  test("re-probes once the interval has passed, so a permission an operator fixed is picked up", async () => {
    configureModel();
    process.env.WORKFLOW_LOCAL_DATA_DIR = freshLedgerDir();
    const start = Date.now();
    const clock = spyOn(Date, "now").mockReturnValue(start);
    const writeSpy = spyOn(fsPromises, "writeFile");

    try {
      await resolveAgentAvailability();
      clock.mockReturnValue(start + LEDGER_PROBE_TTL_MS + 1);
      await resolveAgentAvailability();
      expect(writeSpy).toHaveBeenCalledTimes(2);
    } finally {
      writeSpy.mockRestore();
      clock.mockRestore();
    }
  });

  test("never answers one directory from another directory's memo", async () => {
    configureModel();
    process.env.WORKFLOW_LOCAL_DATA_DIR = freshLedgerDir();
    expect(await resolveAgentAvailability()).toEqual({ available: true, ledgerVerified: true });

    const blocker = path.join(freshLedgerDir(), "not-a-directory");
    fs.writeFileSync(blocker, "");
    process.env.WORKFLOW_LOCAL_DATA_DIR = path.join(blocker, "workflow");

    expect(await resolveAgentAvailability()).toMatchObject({ available: false, reason: "LEDGER_UNAVAILABLE" });
  });
});

// ─── where the ledger lands ─────────────────────────────────────────────────

describe("agentLedgerDirectory", () => {
  test("resolves the configured directory to an absolute path", () => {
    const dataDir = freshLedgerDir();
    process.env.WORKFLOW_LOCAL_DATA_DIR = dataDir;
    expect(agentLedgerDirectory()).toBe(path.resolve(dataDir));
  });

  test.each([undefined, "", "   "])(
    "falls back to the SDK's own default for %p, so the probe tests the directory the world would build",
    (value) => {
      if (value !== undefined) process.env.WORKFLOW_LOCAL_DATA_DIR = value;
      expect(agentLedgerDirectory()).toBe(path.resolve(".workflow-data"));
    },
  );
});

// ─── the durable backend ────────────────────────────────────────────────────

describe("resolveAgentDurableBackend", () => {
  test("defaults to the zero-config local backend when the variable is absent", () => {
    expect(resolveAgentDurableBackend()).toBe("local");
  });

  test("defaults to the local backend when the variable is empty", () => {
    process.env[AGENT_WORLD_TARGET_ENV] = "";
    expect(resolveAgentDurableBackend()).toBe("local");
  });

  test("maps every sanctioned target onto its backend", () => {
    for (const [target, backend] of Object.entries(SANCTIONED_WORLD_TARGETS)) {
      process.env[AGENT_WORLD_TARGET_ENV] = target;
      expect(resolveAgentDurableBackend()).toBe(backend);
    }
  });

  test("exposes exactly the two official modes and no third one", () => {
    expect(Object.keys(SANCTIONED_WORLD_TARGETS).sort()).toEqual(["@workflow/world-postgres", "local"]);
  });

  test("refuses an unrecognised value instead of falling back to the default", () => {
    process.env[AGENT_WORLD_TARGET_ENV] = "sqlite";
    const error = captureRefusal(() => resolveAgentDurableBackend());
    expect(error.reasonCode).toBe("UNSANCTIONED_WORLD_TARGET");
    expect(error.message).toContain(AGENT_WORLD_TARGET_ENV);
    expect(error.message).toContain("sqlite");
    expect(error.message).toContain("@workflow/world-postgres");
  });

  test("refuses a mixed-case spelling of a sanctioned target", () => {
    // The runtime compares this variable exactly (a non-'local' value is treated
    // as a module specifier), so accepting "LOCAL" here would let our validation
    // drift away from the world the runtime actually builds.
    process.env[AGENT_WORLD_TARGET_ENV] = "LOCAL";
    expect(captureRefusal(() => resolveAgentDurableBackend()).reasonCode).toBe("UNSANCTIONED_WORLD_TARGET");
  });

  test("refuses the hosted world the runtime would otherwise select", () => {
    process.env[AGENT_WORLD_TARGET_ENV] = "vercel";
    expect(captureRefusal(() => resolveAgentDurableBackend()).reasonCode).toBe("UNSANCTIONED_WORLD_TARGET");
  });

  test("refuses an arbitrary module specifier", () => {
    // Unvalidated, this variable is a module specifier the runtime require()s,
    // so the allowlist is what stops a stray value from loading arbitrary code.
    process.env[AGENT_WORLD_TARGET_ENV] = "../../evil-world.js";
    expect(captureRefusal(() => resolveAgentDurableBackend()).reasonCode).toBe("UNSANCTIONED_WORLD_TARGET");
  });

  test.each(["constructor", "__proto__", "toString", "valueOf", "hasOwnProperty"])(
    "refuses the inherited object-prototype member %p",
    (value) => {
      // An allowlist held in an object literal answers for every member of
      // Object.prototype too, so a lookup that trusts truthiness would accept
      // these and hand back a function typed as a backend.
      process.env[AGENT_WORLD_TARGET_ENV] = value;
      expect(captureRefusal(() => resolveAgentDurableBackend()).reasonCode).toBe("UNSANCTIONED_WORLD_TARGET");
    },
  );

  test("refuses the runtime's implicit hosted world instead of reporting local", () => {
    // With no explicit target on a hosted deployment the runtime picks its own
    // hosted world, which is neither of the two ratified backends. Reporting
    // "local" here would describe a backend that is not the one running.
    process.env.VERCEL_DEPLOYMENT_ID = "dpl_example";
    const error = captureRefusal(() => resolveAgentDurableBackend());
    expect(error.reasonCode).toBe("IMPLICIT_HOSTED_WORLD");
    expect(error.message).toContain(AGENT_WORLD_TARGET_ENV);
  });

  test("accepts an explicit sanctioned target on a hosted deployment", () => {
    process.env.VERCEL_DEPLOYMENT_ID = "dpl_example";
    process.env[AGENT_WORLD_TARGET_ENV] = "local";
    expect(resolveAgentDurableBackend()).toBe("local");
  });

  test("is an AgentConfigError with a stable name and prototype chain", () => {
    process.env[AGENT_WORLD_TARGET_ENV] = "nope";
    const error = captureRefusal(() => resolveAgentDurableBackend());
    expect(error.name).toBe("AgentConfigError");
    expect(error instanceof AgentConfigError).toBe(true);
    expect(error instanceof Error).toBe(true);
  });
});

// ─── the composed configuration ─────────────────────────────────────────────

describe("getAgentRuntimeConfig", () => {
  test("reports disabled with no backend at all when the operator switched it off", () => {
    configureModel();
    process.env[AGENT_ENABLED_ENV] = "false";
    const config = getAgentRuntimeConfig();
    expect(config.enabled).toBe(false);
    expect(config).not.toHaveProperty("backend");
  });

  test("reports disabled when no model is configured, so nothing builds a world for an AI-less server", () => {
    expect(getAgentRuntimeConfig()).toEqual({ enabled: false });
  });

  test("keeps the backend while a setting of the model is unknown, so a run that began can be ended", () => {
    const remove = useStoredSettings("refused");
    try {
      expect(getAgentRuntimeConfig()).toEqual({ enabled: true, backend: "local" });
      process.env[AGENT_ENABLED_ENV] = "false";
      expect(getAgentRuntimeConfig()).toEqual({ enabled: false });
    } finally {
      remove();
    }
  });

  test("reports the local backend when a model is configured and no backend is", () => {
    configureModel();
    expect(getAgentRuntimeConfig()).toEqual({ enabled: true, backend: "local" });
  });

  test("reports the postgres backend when the opt-in target is configured", () => {
    configureModel();
    process.env[AGENT_WORLD_TARGET_ENV] = "@workflow/world-postgres";
    expect(getAgentRuntimeConfig()).toEqual({ enabled: true, backend: "postgres" });
  });

  test("refuses to report a configuration when enabled with an unsanctioned target", () => {
    configureModel();
    process.env[AGENT_WORLD_TARGET_ENV] = "redis";
    expect(captureRefusal(() => getAgentRuntimeConfig()).reasonCode).toBe("UNSANCTIONED_WORLD_TARGET");
  });

  test("does not refuse over an unsanctioned target while the agent is off", () => {
    // Nothing builds a world while the agent is off, so refusing here would take
    // the whole server down over a variable no code path reads.
    process.env[AGENT_ENABLED_ENV] = "false";
    process.env[AGENT_WORLD_TARGET_ENV] = "redis";
    expect(getAgentRuntimeConfig()).toEqual({ enabled: false });
  });
});

// ─── operator documentation ─────────────────────────────────────────────────

describe(".env.example", () => {
  // Anchored to this file rather than to process.cwd(), so the read is correct whoever launches it.
  const envExample = fs.readFileSync(path.resolve(import.meta.dir, "../../../..", ".env.example"), "utf8");

  test.each([AGENT_ENABLED_ENV, AGENT_WORLD_TARGET_ENV])("documents %s", (key) => {
    expect(envExample).toContain(key);
  });

  test("documents both sanctioned world targets so the allowlist is copy-pasteable", () => {
    for (const target of Object.keys(SANCTIONED_WORLD_TARGETS)) {
      expect(envExample).toContain(target);
    }
  });

  test("documents the LLM_* keys as what decides whether the agent exists", () => {
    // The variable no longer carries that decision on its own, so the file that
    // an operator reads has to say where the decision moved to.
    const agentSection = envExample.split("Agent Runtime")[1] ?? "";
    expect(agentSection).toContain("LLM_API_KEY");
  });
});

/**
 * The conversation off-switch, shaped like `LIBREDB_AGENT_ENABLED` and for the same
 * two-sided reason: a typo must neither take a working surface away nor turn one on.
 */
describe("isThreadContextEnabled", () => {
  test("conversation context is on when nothing is configured", () => {
    expect(isThreadContextEnabled()).toBe(true);
  });

  test.each([["false"], ["off"], ["0"], ["FALSE"], ["  Off  "]])("%s switches it off", (raw) => {
    process.env[AGENT_THREAD_CONTEXT_ENV] = raw;

    expect(isThreadContextEnabled()).toBe(false);
  });

  test.each([["true"], ["on"], ["1"]])("%s is accepted and means the default", (raw) => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    process.env[AGENT_THREAD_CONTEXT_ENV] = raw;

    expect(isThreadContextEnabled()).toBe(true);
    // Affirmative is not a typo, so it must not be reported as one.
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  test("an empty value is the same as saying nothing", () => {
    process.env[AGENT_THREAD_CONTEXT_ENV] = "   ";

    expect(isThreadContextEnabled()).toBe(true);
  });

  test("a stored value applies after the environment, and an unknown one switches it off", () => {
    for (const [stored, on] of [
      ["true", true],
      ["false", false],
      [null, true],
      [{ unknown: "unread" }, false],
      [{ unknown: "refused" }, false],
      [{ unknown: "invalid" }, false],
    ] as const) {
      const remove = useStoredSettings({ LIBREDB_AGENT_THREAD_CONTEXT: stored });
      try {
        delete process.env[AGENT_THREAD_CONTEXT_ENV];
        expect(isThreadContextEnabled(), JSON.stringify(stored)).toBe(on);
        process.env[AGENT_THREAD_CONTEXT_ENV] = on ? "off" : "on";
        expect(isThreadContextEnabled(), JSON.stringify(stored)).toBe(!on);
      } finally {
        remove();
      }
    }
    // A source of its own answers for the environment too.
    expect(isThreadContextEnabled(() => ({ from: "store", text: "false" }))).toBe(false);
  });

  test("an unrecognised value is ignored and REPORTED, so a typo cannot silently disable it", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    process.env[AGENT_THREAD_CONTEXT_ENV] = "yes-please";

    expect(isThreadContextEnabled()).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain("yes-please");
    warn.mockRestore();
  });
});
