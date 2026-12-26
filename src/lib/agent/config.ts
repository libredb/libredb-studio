import { access, constants, mkdir, readFile, unlink, writeFile } from "fs/promises";
import * as path from "path";
import { governanceEnabled } from "@/lib/governance/config";
import { runtimeSetting } from "@/lib/governance/settings";
import { authProviderSetting } from "@/lib/config/auth-provider";
import { accessReviewEnabled, accessReviewSwitch } from "@/lib/kubernetes-access/config";
import {
  ACCESS_REVIEW_HOLD_SENTENCE,
  GOVERNANCE_HOLD_SENTENCE,
  SIGN_IN_MODE_HOLD_SENTENCE,
} from "@/lib/own-connections/sentences";
import { LLMConfigError } from "@/lib/llm/types";
import { resolveConfig, validateConfig, validContextWindow } from "@/lib/llm/utils/config";
import { unknownSettingSentence } from "@/lib/settings/unknown";
import { readSetting, type SettingReading, type SettingSource } from "@/lib/settings/values";
import { AGENT_MODEL_TURN_TIMEOUT_MS, AGENT_WORKFLOW_BUDGETS } from "./execution-policy";

/**
 * Server-side configuration for the agent runtime (#329, epic #325; availability
 * derived in #331 T5).
 *
 * Until T2 removed the NL2SQL and Autopilot panels, this module answered one
 * question — "did an operator set the flag" — and a deployment that never set it
 * still had AI. With those panels gone, `LIBREDB_AGENT_ENABLED` unset would have
 * meant **the product has no AI at all**, so the flag stopped being a feature
 * toggle and became the switch that decides whether Studio has an AI story. The
 * owner ratified deriving the answer instead
 * (github.com/libredb/libredb-studio/issues/331#issuecomment-5277689616).
 *
 * The agent is available when both of these hold, and it says which one does not:
 *
 *  - **A model is configured** — the same `LLM_*` configuration that used to power
 *    NL2SQL, resolved through `@/lib/llm`'s own `resolveConfig`/`validateConfig`
 *    rather than by reading its variables here. There is no second place to enter
 *    a key, so there must be no second reader of one either.
 *  - **The durable ledger has a writable path.** That one needs I/O, so it is not
 *    answered here — see `resolveAgentAvailability` below. It is checked for the
 *    `local` backend and deliberately NOT for `postgres`, where the only possible
 *    check is a connection attempt per page load; that carve-out is reported as
 *    one (`ledgerVerified`) rather than left to read as verified (B31).
 *
 * `LIBREDB_AGENT_ENABLED` survives as the **explicit off-switch**: its default is
 * now *auto*, and a negative value is the documented, supported way to have AI
 * configuration present and no agent. Its spelling and its negative values are
 * unchanged. An affirmative value is still accepted and still means "yes", but it
 * cannot conjure a model: deriving the answer is what keeps the surface from
 * appearing where it cannot work, and an override that renders a panel whose first
 * Start must fail would give that back.
 *
 * Governance mode holds the agent off before any of that is read: this version does
 * not run the agent under governance (`isAgentHeldByGovernance` below). The
 * cluster access review holds it off the same way (`readAgentEnableFlag`).
 *
 * An unrecognised backend is **refused**, not defaulted away. The storage factory
 * can safely fall back to `local` because every value it accepts is one of its
 * own; this variable is read by the workflow runtime itself, which treats any
 * value other than its own two keywords as a MODULE SPECIFIER it require()s. An
 * allowlist is therefore the control that stops a stray value from loading
 * arbitrary code into the server, and it is also what keeps the running backend
 * equal to one of the two ratified ones.
 *
 * The variables are read on every call, not captured at module load, so this module
 * sees exactly what the runtime sees. The switch, the conversation context and the turn
 * timeout may also be stored settings (`@/lib/settings/values`), which apply after the
 * environment and can change while the server runs.
 */

/**
 * Explicit off-switch for the whole agent panel. Absent means "derive the answer"
 * rather than "off" (#331 T5).
 */
export const AGENT_ENABLED_ENV = "LIBREDB_AGENT_ENABLED";

/** The off-switch for conversation context; see `isThreadContextEnabled`. */
export const AGENT_THREAD_CONTEXT_ENV = "LIBREDB_AGENT_THREAD_CONTEXT";

/**
 * Durable-execution backend selector. The name is the workflow runtime's own
 * variable — this module validates it rather than introducing a second one, so
 * there is exactly one value in play and no way for the two to disagree.
 */
export const AGENT_WORLD_TARGET_ENV = "WORKFLOW_TARGET_WORLD";

/**
 * How long ONE model call may take before the drive stops waiting for it.
 *
 * Lives here rather than beside the constant it overrides, because this module is the one
 * place in the agent tree that reads the environment — `tests/unit/agent-documentation.test.ts`
 * asserts exactly that, and it caught this read in the wrong file.
 */
const AGENT_TURN_TIMEOUT_ENV = "AGENT_MODEL_TURN_TIMEOUT_MS";

/** Exported like the other variable names this file owns, so a test names it rather than spelling it. */
export const AGENT_MODEL_TUNING_ENV = "AGENT_MODEL_TUNING_PATH";

/**
 * A file of measured per-model settings to layer over the ones Studio ships with, if any.
 *
 * This is how a model Studio has never measured gets settings somebody else measured: mount a
 * file, name it here, restart. No release, no code change, no settings screen — which is how
 * everything else in this product is configured.
 *
 * A path rather than a URL, deliberately. It works with no egress, it needs no cache and no
 * story about what a run should do while a fetch is in flight, and a file an operator put on
 * their own disk needs no provenance argument that a remote document would.
 *
 * Blank is the same as unset, because an empty variable is what a template renders when nobody
 * filled it in, and reading it as "load the file called ''" would turn an unconfigured install
 * into a warning on every boot. Whether the file parses is not decided here: see
 * `model-tuning/index.ts`, which ignores a document it cannot read and keeps the bundled one.
 *
 * Resolved to an absolute path, so a relative value is reported as the file that was actually
 * opened. The working directory is a different place in each way this ships — `/app` in the
 * container, wherever the user stood under `npx`, the checkout in development — so `models.json`
 * is really a question about which directory, and the answer belongs in the diagnosis rather than
 * in whoever is guessing. Resolved rather than refused: refusing would add a failure mode, and an
 * absolute path in the report says everything the refusal would have.
 */
export function agentModelTuningPath(): string | undefined {
  const raw = process.env[AGENT_MODEL_TUNING_ENV]?.trim();
  return raw === undefined || raw === "" ? undefined : path.resolve(raw);
}

/**
 * The configured per-turn ceiling, or the default when nothing usable was set or the
 * stored value is not known.
 *
 * Measured across 25 local Ollama models on six agent surfaces: NINE runs ended
 * `stopReason=model-timeout` with the model still working, six of them recorded as the
 * `no-report` shortfall. One was a reasoning model in PLAN mode — which holds no tools, so
 * thinking time is the only thing that can fail — cut 92 seconds into its first turn with a
 * zero-event ledger. Those runs are scored as having answered nothing, which is a fact about
 * the ceiling and not about the model.
 *
 * A value that is not a positive whole number is ignored rather than clamped or thrown on: a
 * mistyped variable must not end every turn instantly, which is worse than the value the
 * operator meant to set.
 *
 * What it IS bounded against is the workflow deadlines, which live in `execution-policy.ts`.
 * The import goes THIS way for a reason the build caught: `execution-policy.ts` is reachable
 * from the browser (`AgentPanel.tsx` -> `ConversationList.tsx`) and this module imports
 * `fs/promises`, so a read placed there would have pulled Node's filesystem into the client
 * bundle. The dependency has to point from the server-only module to the client-safe one.
 *
 * `AGENT_WORKFLOW_BUDGETS` guarantees every workflow can take at least two turns — an
 * invariant that file's own test asserts — so a ceiling past half the smallest deadline would
 * configure a run that cannot finish. Capped rather than obeyed into incoherence.
 */
export function agentModelTurnTimeoutMs(source: SettingSource = readSetting): number {
  const reading = source(AGENT_TURN_TIMEOUT_ENV);
  if (!("text" in reading)) return AGENT_MODEL_TURN_TIMEOUT_MS;
  const asked = Number(reading.text.trim());
  if (!Number.isSafeInteger(asked) || asked <= 0) return AGENT_MODEL_TURN_TIMEOUT_MS;
  const smallestDeadline = Math.min(...Object.values(AGENT_WORKFLOW_BUDGETS).map((budget) => budget.runDeadlineMs));
  return Math.min(asked, Math.floor(smallestDeadline / 2) - 1);
}

/**
 * Set by the hosted platform the runtime targets by default. Read here only to
 * refuse that implicit selection: with no explicit target the runtime would
 * pick its hosted world, which is not one of the two ratified backends.
 */
const HOSTED_DEPLOYMENT_ENV = "VERCEL_DEPLOYMENT_ID";

/**
 * Where the `local` backend keeps run state. Also the workflow runtime's own
 * variable, and read here for the same reason as the one above: introducing a
 * second name would let the directory this module probes differ from the one the
 * world actually builds. Note that `@workflow/world-local` captures it **once**
 * per process (its `config` is `once()`-wrapped) while this module re-reads it,
 * so a probe answered after the world was built describes the configured path,
 * not necessarily the running one.
 */
const AGENT_LOCAL_DATA_DIR_ENV = "WORKFLOW_LOCAL_DATA_DIR";

/** The SDK's own default, mirrored so the probe tests the directory it would pick. */
const LOCAL_DATA_DIR_DEFAULT = ".workflow-data";

/** How long a ledger probe's answer is reused before the directory is touched again. */
export const LEDGER_PROBE_TTL_MS = 5_000;

/** The two official modes. `local` is zero-config; `postgres` is multi-replica. */
export type AgentDurableBackend = "local" | "postgres";

/**
 * Allowlist of accepted `WORKFLOW_TARGET_WORLD` values, mapped onto the backend
 * they select. The keys are the exact strings the runtime itself recognises —
 * matching is case-sensitive and untrimmed on purpose, because the runtime
 * compares the raw value, so accepting a variant here would validate one thing
 * and run another.
 */
export const SANCTIONED_WORLD_TARGETS: Readonly<Record<string, AgentDurableBackend>> = Object.freeze({
  local: "local",
  "@workflow/world-postgres": "postgres",
});

/**
 * Why a durable backend was refused. Exported because `AgentUnavailableReason`
 * carries these codes through unchanged rather than flattening them.
 */
export type AgentConfigDenyCode = "UNSANCTIONED_WORLD_TARGET" | "IMPLICIT_HOSTED_WORLD";

/**
 * Raised when the agent runtime cannot be configured safely. This is an
 * operator error, and it is thrown lazily at call time rather than at module
 * load so a misconfiguration cannot take down unrelated imports.
 */
export class AgentConfigError extends Error {
  constructor(
    message: string,
    public readonly reasonCode: AgentConfigDenyCode,
  ) {
    super(message);
    this.name = "AgentConfigError";
    Object.setPrototypeOf(this, AgentConfigError.prototype);
  }
}

/** Resolved runtime configuration. Disabled carries no backend at all. */
export type AgentRuntimeConfig =
  { readonly enabled: false } | { readonly enabled: true; readonly backend: AgentDurableBackend };

/**
 * Why the agent is unavailable — **one code per operator action**, which is what
 * makes this the field an operator can filter on.
 *
 * The backend selector's own refusals keep their own codes rather than folding
 * into `LEDGER_UNAVAILABLE`. They are not ledger faults: `IMPLICIT_HOSTED_WORLD`
 * fires before anything is asked of a filesystem, and the fix for both is a
 * variable, not a disk. Sharing a code would send an operator to the wrong one.
 *
 * `LEDGER_INCOMPATIBLE` is separate from `LEDGER_UNAVAILABLE` for the same reason
 * (B30). `LEDGER_UNAVAILABLE` says the ledger PATH is not usable and the action is
 * a permission or a variable; `LEDGER_INCOMPATIBLE` says the path is fine and the
 * ledger already sitting there was written by something this release cannot read —
 * the action is removing or replacing one file. An operator sent to `chmod` by a
 * corrupt `version.txt` would find nothing wrong with the directory.
 *
 * `GOVERNANCE_HOLD` is separate from `OPERATOR_DISABLED` for the same reason:
 * governance mode holds the agent off whatever `LIBREDB_AGENT_ENABLED` says, so an
 * operator sent to that variable would find nothing there to change.
 * `ACCESS_REVIEW_HOLD` is the cluster access review's hold, kept apart from
 * governance's because the variable that lifts it is another one.
 *
 * `SETTINGS_UNKNOWN` is separate from `NO_MODEL_CONFIGURED` and `OPERATOR_DISABLED`: a
 * model may well be set up and the switch on, and Studio cannot tell, because it cannot
 * use a stored setting. An operator told that no model is set up would type one that is
 * already there.
 */
export type AgentUnavailableReason =
  | "GOVERNANCE_HOLD"
  | "ACCESS_REVIEW_HOLD"
  | "OPERATOR_DISABLED"
  | "NO_MODEL_CONFIGURED"
  | "SETTINGS_UNKNOWN"
  | "LEDGER_UNAVAILABLE"
  | "LEDGER_INCOMPATIBLE"
  | AgentConfigDenyCode;

/**
 * Whether the agent can run here, and if not, which condition failed. The detail
 * is the underlying message rather than a restatement of it, so the operator
 * reads what the check actually said.
 *
 * A green answer carries `ledgerVerified`, because the two backends are green for
 * different reasons and only one of them was tested. `true` means the ledger's own
 * writable-path check ran and passed; `false` means this answer is a **carve-out**
 * — the durable backend was accepted without being contacted (B31). Nothing is
 * allowed to report availability without saying which of the two it is.
 */
export type AgentAvailability =
  | { readonly available: true; readonly ledgerVerified: boolean }
  | { readonly available: false; readonly reason: AgentUnavailableReason; readonly detail: string };

// Affirmative/negative vocabulary copied from the AUTH_BOOTSTRAP convention in
// src/lib/auth-bootstrap.ts so operators meet one spelling of "on" per project.
const AFFIRMATIVE_VALUES = new Set(["on", "true", "1"]);
const NEGATIVE_VALUES = new Set(["off", "false", "0"]);

const ACCEPTED_TARGETS = Object.keys(SANCTIONED_WORLD_TARGETS).join(", ");

// Messages are built on one line each: bun's line coverage under-counts the
// continuation lines of multi-line string concatenation.
const unrecognizedFlagMessage = (raw: string): string =>
  `LibreDB Studio: unrecognized ${AGENT_ENABLED_ENV} value "${raw}"; it is ignored and the agent's availability is derived from the AI configuration (use "false" to switch the agent off)`;

// States only what this branch checked. It fires before the model configuration is
// read at all, so a server with the flag off and no key set was once told "even
// though a model is configured" — an assertion about something nobody looked at,
// pointing the reader at an LLM_API_KEY they never set.
const operatorDisabledMessage = (): string =>
  `${AGENT_ENABLED_ENV} is set to a negative value, so this server runs no agent whatever else is configured`;

// The runtime value answers before the variable is read, so it names the setting and not the variable.
const runtimeDisabledMessage = (): string =>
  "the runtime setting agent.enabled is false, so this server runs no agent whatever else is configured";

// The same rule: the hold answers before the off-switch and the model are read, so it names neither.
// The hold sentences live in src/lib/own-connections/sentences.ts, which says them for a user's own connections too.
const governanceHoldMessage = (): string => GOVERNANCE_HOLD_SENTENCE;

// The message names what is set: openshift mode runs the review whatever KUBERNETES_ACCESS_REVIEW says.
const accessReviewHoldMessage = (): string =>
  accessReviewSwitch() !== "off" ? ACCESS_REVIEW_HOLD_SENTENCE : SIGN_IN_MODE_HOLD_SENTENCE;

/** Every sign-in mode other than local and oidc holds the agent too: a run cannot carry the user's cluster sign-in. */
function heldBySignInMode(): boolean {
  const mode = authProviderSetting();
  return mode !== "local" && mode !== "oidc";
}

const ledgerUnwritableMessage = (directory: string, cause: string): string =>
  `the agent's durable ledger cannot be written at "${directory}" (${cause}); point ${AGENT_LOCAL_DATA_DIR_ENV} at a writable directory`;

const ledgerVersionUnreadableMessage = (file: string, cause: string): string =>
  `the agent's durable ledger keeps its version at "${file}" and it cannot be read (${cause}); point ${AGENT_LOCAL_DATA_DIR_ENV} at a readable directory or repair that file`;

const ledgerIncompatibleMessage = (file: string, found: string): string =>
  `the agent's durable ledger at "${file}" records a version this release cannot read (${found}); it was written by an incompatible @workflow/world-local, so point ${AGENT_LOCAL_DATA_DIR_ENV} at another directory, move this one aside or delete that file to start a fresh one`;

const ledgerSilentMessage = (directory: string, waitMs: number): string =>
  `the agent's durable ledger at "${directory}" did not answer within ${waitMs / 1000} seconds; check that the directory ${AGENT_LOCAL_DATA_DIR_ENV} names, and the volume it lies on, can be reached`;

const unsanctionedTargetMessage = (raw: string): string =>
  `LibreDB Studio: unsupported ${AGENT_WORLD_TARGET_ENV} value "${raw}"; the agent runtime accepts only: ${ACCEPTED_TARGETS}`;

const implicitHostedWorldMessage = (): string =>
  `LibreDB Studio: ${HOSTED_DEPLOYMENT_ENV} is set with no ${AGENT_WORLD_TARGET_ENV}; set it explicitly to one of: ${ACCEPTED_TARGETS}`;

const describeCause = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * Whether governance mode holds the agent off (docs/GOVERNANCE.md). This version
 * does not run the agent under governance: a run keeps no identity provider subject
 * to resolve its owner's grants by when it is driven. So with GOVERNANCE_SOURCE set
 * the agent is unavailable whatever the off-switch and the AI configuration say,
 * and every agent route answers as it does with the agent switched off, also where
 * the boot preflight that refuses LIBREDB_AGENT_ENABLED was bypassed. The
 * availability answer and the governance status both ask this one predicate, so
 * the release that runs the agent under governance lifts the hold here.
 */
export function isAgentHeldByGovernance(): boolean {
  return governanceEnabled();
}

/** Whether the cluster access review holds the agent off, or a sign-in mode that always runs it. */
function isAgentHeldByAccessReview(): boolean {
  return accessReviewEnabled() || heldBySignInMode();
}

/** What keeps the agent off whatever its switch says. */
export interface AgentHold {
  readonly variable: "GOVERNANCE_SOURCE" | "KUBERNETES_ACCESS_REVIEW" | "NEXT_PUBLIC_AUTH_PROVIDER";
  readonly problem: string;
}

/** Everything that keeps the agent off whatever its switch says, each of which does so alone. */
export function agentHolds(): readonly AgentHold[] {
  const holds: AgentHold[] = [];
  if (isAgentHeldByGovernance()) holds.push({ variable: "GOVERNANCE_SOURCE", problem: GOVERNANCE_HOLD_SENTENCE });
  // The holds name what is set: openshift mode runs the review whatever KUBERNETES_ACCESS_REVIEW says.
  if (accessReviewSwitch() !== "off") {
    holds.push({ variable: "KUBERNETES_ACCESS_REVIEW", problem: ACCESS_REVIEW_HOLD_SENTENCE });
  }
  if (heldBySignInMode()) holds.push({ variable: "NEXT_PUBLIC_AUTH_PROVIDER", problem: SIGN_IN_MODE_HOLD_SENTENCE });
  return holds;
}

/** The first of them, which the availability names, or null when nothing holds the agent. */
export function agentHold(): AgentHold | null {
  return agentHolds()[0] ?? null;
}

/**
 * The off-switch's two states, and the governance hold that wins over it. `auto`
 * covers absent, empty, affirmative and unrecognised alike: the pre-T5 rule was
 * that a typo must never silently enable the agent, and with a derived default the
 * same rule now also says a typo must never silently take the product's only AI
 * surface away. Landing on the default satisfies both, and the warning is what
 * makes the typo visible. `held` is off too, kept apart so the answer names the
 * hold rather than an off-switch nobody set, and it is decided before the variable
 * is read. `runtime-off` is the control plane's `agent.enabled` set to false, kept
 * apart for the same reason: the answer names the setting, not the variable.
 * `review-held` is the cluster access review's hold: a run keeps no groups record
 * to review the connections it opens with, so the agent stays off while the review is
 * on, decided before the variable is read, as governance's hold is. A stored value that
 * is not known is answered as it was read, since the agent then stays off with the
 * reason of the setting.
 */
function readAgentEnableFlag(
  source: SettingSource,
): "held" | "review-held" | "runtime-off" | "off" | "auto" | Extract<SettingReading, { from: "unknown" }> {
  if (isAgentHeldByGovernance()) return "held";
  if (isAgentHeldByAccessReview()) return "review-held";
  // A valid runtime value from the control plane wins over the variable (docs/GOVERNANCE.md#runtime-settings), and true
  // still needs a model. Only governance sets one, and governance holds the agent above, so in this version the value
  // has no effect.
  const runtime = runtimeSetting("agent.enabled");
  if (runtime !== undefined) return runtime ? "auto" : "runtime-off";
  const reading = source(AGENT_ENABLED_ENV);
  if (reading.from === "unknown") return reading;
  if (reading.from === "default") return "auto";

  const raw = reading.text;
  const normalized = raw.trim().toLowerCase();
  if (NEGATIVE_VALUES.has(normalized)) return "off";
  if (!AFFIRMATIVE_VALUES.has(normalized)) console.warn(unrecognizedFlagMessage(raw));
  return "auto";
}

/**
 * Whether the agent's switch is known to be off, which also ends a question that is being answered (./switches.ts).
 * It prints no line for a value nobody can use, since it is asked before every request of a run.
 */
export function isAgentSwitchedOff(source: SettingSource = readSetting): boolean {
  const runtime = runtimeSetting("agent.enabled");
  if (runtime !== undefined) return !runtime;
  const reading = source(AGENT_ENABLED_ENV);
  return "text" in reading && NEGATIVE_VALUES.has(reading.text.trim().toLowerCase());
}

/**
 * The half of the answer that needs no I/O: the off-switch and whether a model
 * configuration validates. Both `resolveConfig` and `validateConfig` are
 * synchronous and issue no request — the network check is a separate, cached
 * concern on the start path (`capability-gate.ts`).
 */
const unrecognizedThreadFlagMessage = (raw: string): string =>
  `LibreDB Studio: unrecognized ${AGENT_THREAD_CONTEXT_ENV} value "${raw}"; it is ignored and conversation context stays on (use "false" to switch it off)`;

/**
 * Whether a run may be told about the conversation it belongs to.
 *
 * Default ON with an explicit off-switch, shaped exactly like `LIBREDB_AGENT_ENABLED`
 * and for the same two-sided reason: a typo must not silently take a working surface
 * away, and it must not silently turn one on either. Landing on the default satisfies
 * both, and the warning is what makes the typo visible.
 *
 * Switched off, a run still OPENS, with no conversation, and the panel says so. The
 * setting decides what a run may be told, never whether a question may be asked; and
 * an operator who switches something off must not then hear silence, which is why
 * `GET /api/agent/config` reports it.
 *
 * A stored value that is not known is off: what an administrator may have switched off
 * is not sent to a model on a guess.
 */
export function isThreadContextEnabled(source: SettingSource = readSetting): boolean {
  const reading = source(AGENT_THREAD_CONTEXT_ENV);
  if (reading.from === "unknown") return false;
  if (reading.from === "default") return true;

  const raw = reading.text;
  const normalized = raw.trim().toLowerCase();
  if (NEGATIVE_VALUES.has(normalized)) return false;
  if (!AFFIRMATIVE_VALUES.has(normalized)) console.warn(unrecognizedThreadFlagMessage(raw));
  return true;
}

/** How often the resume sweep looks for runs a dead process left behind (B9). */
const AGENT_RESUME_SWEEP_INTERVAL_ENV = "LIBREDB_AGENT_RESUME_SWEEP_INTERVAL_MS";

/** How old a running run's last ledger activity must be before the sweep claims it (B9). */
const AGENT_STALE_RUN_AFTER_ENV = "LIBREDB_AGENT_STALE_RUN_AFTER_MS";

const DEFAULT_RESUME_SWEEP_INTERVAL_MS = 60_000;

/**
 * The default stale threshold: the longest run deadline any workflow admits,
 * plus the claim grace and a margin. A run still inside its own deadline is
 * therefore never swept; only one whose claim lapsed through a process death is.
 */
const DEFAULT_STALE_RUN_AFTER_MS =
  Math.max(...Object.values(AGENT_WORKFLOW_BUDGETS).map((budget) => budget.runDeadlineMs)) + 120_000;

/**
 * How often the resume sweep runs (B9). Defaults to once a minute. A value that
 * is not a positive whole number of milliseconds is ignored and the default
 * stands, the same two-sided rule every other knob here follows.
 */
export function agentResumeSweepIntervalMs(): number {
  const raw = process.env[AGENT_RESUME_SWEEP_INTERVAL_ENV];
  if (raw === undefined) return DEFAULT_RESUME_SWEEP_INTERVAL_MS;
  const asked = Number(raw.trim());
  if (!Number.isSafeInteger(asked) || asked <= 0) return DEFAULT_RESUME_SWEEP_INTERVAL_MS;
  return asked;
}

/**
 * How old a running run's last ledger activity must be before the sweep will
 * consider it abandoned (B9). Defaults to the longest run deadline plus the
 * claim grace and a margin. A value that is not a positive whole number of
 * milliseconds is ignored and the default stands.
 */
export function agentStaleRunAfterMs(): number {
  const raw = process.env[AGENT_STALE_RUN_AFTER_ENV];
  if (raw === undefined) return DEFAULT_STALE_RUN_AFTER_MS;
  const asked = Number(raw.trim());
  if (!Number.isSafeInteger(asked) || asked <= 0) return DEFAULT_STALE_RUN_AFTER_MS;
  return asked;
}

/**
 * The part of the agent's availability that needs no I/O, with its reason. A caller with more than one question asks
 * once: every call resolves the model's configuration, which prints a line for a provider Studio does not know.
 */
export function availabilityWithoutIO(source: SettingSource = readSetting): AgentAvailability {
  const flag = readAgentEnableFlag(source);
  if (typeof flag === "object") {
    const detail = unknownSettingSentence(AGENT_ENABLED_ENV, flag.reason);
    return { available: false, reason: "SETTINGS_UNKNOWN", detail };
  }
  if (flag === "held") {
    return { available: false, reason: "GOVERNANCE_HOLD", detail: governanceHoldMessage() };
  }
  if (flag === "review-held") {
    return { available: false, reason: "ACCESS_REVIEW_HOLD", detail: accessReviewHoldMessage() };
  }
  if (flag === "runtime-off") {
    return { available: false, reason: "OPERATOR_DISABLED", detail: runtimeDisabledMessage() };
  }
  if (flag === "off") {
    return { available: false, reason: "OPERATOR_DISABLED", detail: operatorDisabledMessage() };
  }

  try {
    const config = resolveConfig(undefined, source);
    validateConfig(config);
    validContextWindow(config);
  } catch (error) {
    const isUnknown = error instanceof LLMConfigError && error.reason === "settings_unknown";
    return {
      available: false,
      reason: isUnknown ? "SETTINGS_UNKNOWN" : "NO_MODEL_CONFIGURED",
      detail: describeCause(error),
    };
  }

  // `ledgerVerified: false` is the literal truth of this half: it asked nothing of
  // any ledger. `resolveAgentAvailability` replaces this answer with one that did.
  return { available: true, ledgerVerified: false };
}

/**
 * Whether the agent runtime is available on this server.
 *
 * **Deliberately synchronous**, and it therefore answers only the part that needs
 * no I/O. Every agent route asks for that part inside request handling (`agentOff`), and a
 * writable-path probe is inherently async, so making this async would have turned a
 * visibility question into a signature change across all of them. The ledger half is answered by
 * `resolveAgentAvailability`, which the config probe route awaits.
 *
 * The consequence, stated rather than hidden: a deployment with a model but an
 * unwritable ledger path answers `true` here, so its agent routes exist and a run
 * fails when the world is built — which is where a filesystem error can be
 * reported as itself. The panel still stays absent, because the browser asks the
 * probe route.
 */
export function isAgentRuntimeEnabled(source: SettingSource = readSetting): boolean {
  return availabilityWithoutIO(source).available;
}

/**
 * The reasons a setting can bring about in a running server, so a question can be under way while the agent is off for
 * one of them. Whatever ends a question works then too. A hold is decided by the environment at the start.
 */
const COMES_WHILE_RUNNING: ReadonlySet<AgentUnavailableReason> = new Set([
  "SETTINGS_UNKNOWN",
  "OPERATOR_DISABLED",
  "NO_MODEL_CONFIGURED",
]);

/** Whether a question that began may still have to be ended: always while the agent runs. */
export function mayHoldQuestions(availability: AgentAvailability): boolean {
  return availability.available || COMES_WHILE_RUNNING.has(availability.reason);
}

/**
 * The directory the `local` backend would keep run state in. Pure and
 * side-effect free so the resolution can be asserted without creating anything.
 */
export function resolveAgentLedgerDirectory(): string {
  const configured = process.env[AGENT_LOCAL_DATA_DIR_ENV]?.trim();
  // turbopackIgnore: an operator's path, not a project file; storageLocation (src/lib/data-dir.ts) says why.
  return path.resolve(/* turbopackIgnore: true */ configured || LOCAL_DATA_DIR_DEFAULT);
}

/**
 * Distinguishes one probe from the next **within a process**. `process.pid` alone
 * does not: it is constant for the process's whole lifetime, so two page loads
 * served concurrently would write and remove the *same* file — A writes, B writes,
 * A removes, and B's removal meets nothing and is reported as an unwritable
 * ledger on a server whose ledger is perfectly writable. `use-agent-capability`
 * probes once on mount and never retries, so that browser would have no panel for
 * the rest of the page session.
 */
let probeSequence = 0;

/**
 * The file upstream keeps its ledger version in, and the one version shape it accepts.
 *
 * `@workflow/world-local`'s `dist/init.js` reads this file inside `initDataDir` and
 * refuses in two steps: `parseVersionFile` trims the content, takes
 * `lastIndexOf("@")` and throws unless that index is greater than zero, then
 * `parseVersion` throws unless what follows the `@` matches
 * `/^(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/`. Both are mirrored below, deliberately and
 * exactly.
 *
 * **The accepted cost, stated rather than hidden:** this duplicates a contract that
 * belongs to another package and that upstream may change, which is the ground on
 * which widening the probe was rejected the first time. Two things make the trade
 * payable. The alternative is worse — the only upstream entry point that answers
 * this question is `initDataDir`, which WRITES `version.txt` as a side effect, so
 * calling it would turn a read-only visibility probe into one that initialises the
 * ledger on every page load. And the mirror is kept as narrow as an equality: no
 * version comparison, no package-name check, no repair. A change upstream therefore
 * shows up as this probe refusing a ledger the world would have accepted, a panel
 * that is absent and says exactly which file it read, rather than as a silent
 * divergence.
 */
const LEDGER_VERSION_FILENAME = "version.txt";
const UPSTREAM_LEDGER_VERSION_PATTERN = /^(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/;

/** How much of a corrupt file is quoted back to the operator. */
const LEDGER_VERSION_QUOTE_LIMIT = 120;

/**
 * The fifth step the write probe does not perform: whether an EXISTING ledger
 * version file is one this release can read (B30). Returns `null` when there is
 * nothing to refuse, and the refusal itself otherwise.
 *
 * **Read-only, and that is the whole design constraint.** It opens one file and
 * never creates, repairs or rewrites one — see the note above on why calling
 * upstream's own check was not an option.
 *
 * **An ABSENT file is green, not a refusal.** A fresh ledger has no version file,
 * and upstream's `readVersionFile` returns `null` on `ENOENT` and lets `initDataDir`
 * write the first one. Refusing here would make every first run report an
 * unavailable agent.
 *
 * A file that exists and cannot be READ is reported as `LEDGER_UNAVAILABLE`, not as
 * an incompatible one: upstream rethrows anything that is not `ENOENT`, nothing is
 * known about what the file says, and the operator action is the path — which is
 * what that code already names.
 *
 * A parseable version that DIFFERS from the running one is also green, deliberately.
 * `initDataDir` hands a mismatch to `upgradeVersion`, which logs and returns, so
 * such a ledger builds a world successfully; refusing it would take away a panel that
 * works, which is the same class of error as the one this check exists to fix.
 */
async function checkLedgerVersionFile(directory: string): Promise<AgentAvailability | null> {
  const versionFile = path.join(directory, LEDGER_VERSION_FILENAME);

  let content: string;
  try {
    content = await readFile(versionFile, "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    const detail = ledgerVersionUnreadableMessage(versionFile, describeCause(error));
    return { available: false, reason: "LEDGER_UNAVAILABLE", detail };
  }

  const incompatible = (): AgentAvailability => ({
    available: false,
    reason: "LEDGER_INCOMPATIBLE",
    detail: ledgerIncompatibleMessage(versionFile, JSON.stringify(content.slice(0, LEDGER_VERSION_QUOTE_LIMIT))),
  });

  const trimmed = content.trim();
  const lastAtIndex = trimmed.lastIndexOf("@");
  // Upstream's own bound: `<= 0` rejects both "no @ at all" (-1) and a leading @ with
  // no package name before it, so a scoped name's own @ cannot be read as the separator.
  if (lastAtIndex <= 0) return incompatible();
  if (!UPSTREAM_LEDGER_VERSION_PATTERN.test(trimmed.substring(lastAtIndex + 1))) return incompatible();

  return null;
}

/**
 * The same four steps `@workflow/world-local`'s own `ensureDataDir` performs —
 * create, read-check, write a probe file, remove it — rather than a cheaper
 * `access(W_OK)`, and including the two details upstream needs for concurrency:
 * the probe filename varies per call, and an `ENOENT` while removing it is not a
 * failure (upstream's comment names this exact race).
 *
 * **What a green answer promises, stated exactly:** the world's own `initDataDir`
 * will pass — its four `ensureDataDir` steps, and its fifth, the version file. That
 * fifth one is answered by `checkLedgerVersionFile` above, which READS an existing
 * `version.txt` and never writes one; an absent file stays green because that is the
 * case `initDataDir` itself initialises (B30).
 *
 * It still does not promise that a run SUCCEEDS. The world is built from a directory
 * that other processes share, so a ledger can be corrupted between this answer and
 * the Start that follows it; what a green answer rules out is a fault that was
 * already on disk when the panel rendered.
 */
async function runLedgerProbe(directory: string): Promise<AgentAvailability> {
  probeSequence += 1;
  const probeFile = path.join(directory, `.libredb-agent-write-probe-${process.pid}-${probeSequence}`);
  try {
    await mkdir(directory, { recursive: true });
    await access(directory, constants.R_OK);
    await writeFile(probeFile, "");
    // The write is the question this asked, and it was answered. A missing file at
    // cleanup means something else removed it first — a concurrent probe, a tmp
    // reaper — which says nothing about whether the directory is writable.
    await unlink(probeFile).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    // Only now, and only reading: the directory is known to exist, so an ENOENT here
    // is the version file's own absence rather than the directory's (B30).
    const incompatibleLedger = await checkLedgerVersionFile(directory);
    if (incompatibleLedger) return incompatibleLedger;
    return { available: true, ledgerVerified: true };
  } catch (error) {
    const detail = ledgerUnwritableMessage(directory, describeCause(error));
    return { available: false, reason: "LEDGER_UNAVAILABLE", detail };
  }
}

/**
 * The current probe for a directory: the promise while it runs, and the same
 * promise as the memoised answer once it has. Holding the PROMISE rather than the
 * resolved value is what makes the bound below true of concurrent callers and not
 * only of sequential ones.
 */
type LedgerProbeMemo = {
  readonly directory: string;
  readonly expiresAt: number;
  readonly answer: Promise<AgentAvailability>;
};

/** The last probe, held just long enough to bound what a caller can cost. */
let ledgerProbeMemo: LedgerProbeMemo | null = null;

/**
 * The probe, shared while it is in flight and its answer reused for
 * `LEDGER_PROBE_TTL_MS` afterwards.
 *
 * The route that reaches this requires a session but deliberately sits outside the
 * `ai` rate-limit bucket — metering a visibility probe there would spend a run's
 * budget on rendering a panel, and throttling it would make the panel vanish for a
 * user who reloads. That leaves a `mkdir` + write + unlink per authenticated
 * request, which a logged-in caller can issue in a loop. Memoising bounds the
 * filesystem work to once per interval per directory per process instead, and the
 * interval is short enough that an operator who fixes a permission sees the panel
 * appear without a restart.
 *
 * **The in-flight promise is shared, and that is what makes "once per interval"
 * true.** A memo written only after the probe resolved bounded nothing against a
 * burst: every request that arrived during the gap found no memo and ran its own
 * write and unlink. The earlier reason for not sharing — that de-duplicating
 * concurrent probes would hide the race the per-call filename exists for — expired
 * when that race was fixed rather than only tested: the filename varies per call and
 * cleanup tolerates `ENOENT`, so nothing about the protection depends on two callers
 * of THIS function overlapping. Two probes still reach one directory concurrently
 * from a second process on a shared volume, from a re-pointed variable, and in the
 * test that drives exactly that against a real filesystem.
 *
 * The memo is keyed by directory, so a re-pointed `WORKFLOW_LOCAL_DATA_DIR` is never
 * answered from the previous one's result. The TTL is stamped when the probe
 * RESOLVES, so a slow probe is never evicted while it is still in flight, and the
 * interval measures how stale an answer may be rather than how long one took.
 */
async function probeLedgerDirectory(directory: string): Promise<AgentAvailability> {
  const memo = ledgerProbeMemo;
  if (memo?.directory === directory && memo.expiresAt > Date.now()) return memo.answer;

  // Published before the first await returns to the event loop, so every caller that
  // arrives while this runs joins it instead of starting a second one. `Infinity`
  // holds it un-evictable until it resolves.
  const answer = runLedgerProbe(directory);
  ledgerProbeMemo = { directory, expiresAt: Number.POSITIVE_INFINITY, answer };

  const result = await answer;
  // Only if nothing else claimed the slot meanwhile: a probe of ANOTHER directory
  // that started while this one ran owns the memo now, and stamping this answer over
  // it would leave that one un-evictable at `Infinity` forever.
  if (ledgerProbeMemo?.answer === answer) {
    ledgerProbeMemo = { directory, expiresAt: Date.now() + LEDGER_PROBE_TTL_MS, answer };
  }
  return result;
}

/**
 * The whole answer, including the ledger. Never throws: the caller is the
 * visibility probe, and a refusal that escaped would become a 500 the operator
 * could not tell apart from "this server runs no agents".
 *
 * The ledger is probed only after the no-I/O half passes, so a Studio with no AI
 * configuration never creates a `.workflow-data` directory it will never use.
 */
export async function resolveAgentAvailability(): Promise<AgentAvailability> {
  const withoutIO = availabilityWithoutIO();
  if (!withoutIO.available) return withoutIO;

  let backend: AgentDurableBackend;
  try {
    backend = resolveAgentDurableBackend();
  } catch (error) {
    // `resolveAgentDurableBackend` throws nothing but `AgentConfigError` — it reads
    // two environment variables and consults a frozen allowlist — so its own reason
    // code is carried through rather than flattened. The cast is what avoids an
    // else-branch no input can reach; the two codes are pinned by tests.
    const { reasonCode, message } = error as AgentConfigError;
    return { available: false, reason: reasonCode, detail: message };
  }

  // **The documented carve-out (B31).** The multi-replica world's ledger is a database,
  // and the only way to test it is to open a connection — on every page load of a
  // logged-in user, from a route outside the rate-limit bucket. So this backend is
  // accepted WITHOUT being contacted, and the answer says so rather than reading like
  // the probed one: with an unreachable WORKFLOW_POSTGRES_URL the panel appears and
  // the first Start fails, which is the outcome deriving availability exists to
  // prevent, surviving here in a narrower case. A real readiness check is a separate
  // piece of work; what is NOT acceptable is leaving this reading as verified.
  if (backend === "postgres") return { available: true, ledgerVerified: false };

  return probeLedgerDirectory(resolveAgentLedgerDirectory());
}

/**
 * What is known without the ledger, for a caller that gave `resolveAgentAvailability` up after `waitMs`. Only the
 * `local` backend asks a directory, so it is that directory which did not answer.
 */
export function availabilityWhileLedgerIsSilent(waitMs: number): AgentAvailability {
  const withoutIO = availabilityWithoutIO();
  if (!withoutIO.available) return withoutIO;
  const detail = ledgerSilentMessage(resolveAgentLedgerDirectory(), waitMs);
  return { available: false, reason: "LEDGER_UNAVAILABLE", detail };
}

/**
 * The durable-execution backend to run on. Absent selects the zero-config local
 * backend; anything outside the allowlist is refused rather than defaulted.
 */
export function resolveAgentDurableBackend(): AgentDurableBackend {
  const raw = process.env[AGENT_WORLD_TARGET_ENV];

  if (!raw) {
    if (process.env[HOSTED_DEPLOYMENT_ENV]) {
      throw new AgentConfigError(implicitHostedWorldMessage(), "IMPLICIT_HOSTED_WORLD");
    }
    return "local";
  }

  // Own-property check, not a truthiness check on the lookup: the allowlist is
  // an object literal, so it also answers for every member of Object.prototype
  // ("constructor", "toString", ...) and a truthy inherited function would be
  // handed back as if it were a sanctioned backend.
  if (Object.hasOwn(SANCTIONED_WORLD_TARGETS, raw)) return SANCTIONED_WORLD_TARGETS[raw];

  throw new AgentConfigError(unsanctionedTargetMessage(raw), "UNSANCTIONED_WORLD_TARGET");
}

/**
 * The composed configuration. The backend is resolved only when the runtime is
 * enabled: while the agent is unavailable nothing builds a world, so refusing
 * over a variable no code path reads would take the server down for no gain.
 *
 * An unknown switch or setting of the model keeps the backend: nothing new starts then
 * (`agentOff`), but a drive has to reach the ledger to record how its run ended.
 * `toEndQuestions` keeps it also while the switch is known to be off or no model is
 * set up, for a caller that opens the ledger to end a run and starts nothing.
 */
export function getAgentRuntimeConfig(toEndQuestions = false): AgentRuntimeConfig {
  const availability = availabilityWithoutIO();
  const isOpen = toEndQuestions
    ? mayHoldQuestions(availability)
    : availability.available || availability.reason === "SETTINGS_UNKNOWN";
  if (!isOpen) return { enabled: false };
  return { enabled: true, backend: resolveAgentDurableBackend() };
}
