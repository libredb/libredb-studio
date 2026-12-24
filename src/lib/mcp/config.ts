/**
 * The MCP server's configuration (#246): four variables, read from process.env on every call, as
 * src/lib/agent/config.ts reads its own, so a changed value is seen by the next request, the
 * launcher's address, which counts while LIBREDB_MCP_URL is not set, and the
 * governance and Kubernetes access review holds, which keep MCP off in either mode whatever those
 * variables say.
 *
 * A problem names its variable and the rule it broke and never quotes the configured value: the
 * status endpoint shows problems to every signed-in user, and a URL can carry credentials in its
 * user info. The two channel values have no silent default. The URL is the audience every token
 * is bound to, and it must come from configuration, never from a request's Host, which under DNS
 * rebinding is the attacker's name.
 */
import { governanceEnabled } from "@/lib/governance/config";
import { authProviderSetting } from "@/lib/config/auth-provider";
import { accessReviewEnabled, accessReviewSwitch } from "@/lib/kubernetes-access/config";

export const MCP_PATH = "/api/mcp";
export const MCP_ENABLED_ENV = "LIBREDB_MCP_ENABLED";
export const MCP_URL_ENV = "LIBREDB_MCP_URL";
/**
 * The variable the npx launcher states the MCP address of its start in; Studio's own, not an operator setting. The
 * launcher holds a copy of the name (bin/lib/launcher-utils.mjs), which tests/unit/launcher-utils.test.ts holds equal.
 */
export const MCP_DEFAULT_URL_ENV = "LIBREDB_MCP_DEFAULT_URL";
export const MCP_TOKEN_LABEL_ENV = "LIBREDB_MCP_TOKEN_LABEL";
export const MCP_TOKEN_TTL_DAYS_ENV = "LIBREDB_MCP_TOKEN_TTL_DAYS";
export const MCP_TOKEN_TTL_DAYS_DEFAULT = 30;
export const MCP_TOKEN_TTL_DAYS_MAX = 365;
/** The methods src/app/api/mcp/route.ts serves; Next.js answers a HEAD with its GET. */
export const MCP_ROUTE_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD", "POST", "DELETE"]);

export const MCP_ENABLED_INVALID_MESSAGE =
  "LIBREDB_MCP_ENABLED has an unrecognized value; use true, on or 1 to enable MCP, or false, off or 0 to disable it";

/** The spellings of src/lib/security/config.ts; an empty value is off too. */
const ON_VALUES = new Set(["true", "on", "1"]);
const OFF_VALUES = new Set(["false", "off", "0", ""]);

const SWITCH_OFF_PROBLEM = `${MCP_ENABLED_ENV} is off: set it to true, on or 1 to enable MCP`;
const GOVERNANCE_HOLD_PROBLEM = `GOVERNANCE_SOURCE is set: this version of Studio does not run MCP under governance, so MCP stays off whatever ${MCP_ENABLED_ENV} says`;
const ACCESS_REVIEW_HOLD_PROBLEM = `KUBERNETES_ACCESS_REVIEW is on: this version of Studio does not run MCP under the Kubernetes access review, so MCP stays off whatever ${MCP_ENABLED_ENV} says`;
const SIGN_IN_MODE_HOLD_PROBLEM = `NEXT_PUBLIC_AUTH_PROVIDER is not local or oidc: this version of Studio does not run MCP with OpenShift sign-in, so MCP stays off whatever ${MCP_ENABLED_ENV} says`;
const URL_FIX = "set it to the address clients use, such as https://studio.example.com/api/mcp";

export type McpSwitchReading =
  { readonly state: "on" } | { readonly state: "off" } | { readonly state: "invalid"; readonly raw: string };

export type McpSetting<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly problem: string };

export interface McpChannelStatus {
  readonly state: "off" | "misconfigured" | "ready";
  readonly problems: readonly string[];
  readonly url: string | null;
  readonly tokenTtlDays: number | null;
}

export class McpConfigError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(problems.join("; "));
    this.name = "McpConfigError";
  }
}

/**
 * Whether governance mode holds MCP off (docs/GOVERNANCE.md). This version does not run MCP under
 * governance: nothing resolves a token owner's grants yet. So with
 * GOVERNANCE_SOURCE set the switch answers off, the endpoint answers 404 and no token is minted,
 * also where the boot preflight that refuses LIBREDB_MCP_ENABLED was bypassed. The switch and the
 * governance status both ask this one predicate, so the release that runs MCP under governance
 * lifts the hold here.
 */
export function isMcpHeldByGovernance(): boolean {
  return governanceEnabled();
}

/**
 * Whether the Kubernetes access review holds MCP off (docs/SEED_CONNECTIONS.md, "Kubernetes access review"). An MCP
 * token carries no groups record, so no review could decide what its tools open; the hold answers off before the
 * switch is read, as governance's does, also where the boot preflight that refuses LIBREDB_MCP_ENABLED was bypassed.
 * It holds in every sign-in mode other than local and oidc as well (openshift, and an unknown value, which counts as
 * it): an MCP token cannot carry the user's cluster sign-in, which every request there is reviewed with.
 */
function isMcpHeldByAccessReview(): boolean {
  return accessReviewEnabled() || heldBySignInMode();
}

function heldBySignInMode(): boolean {
  const mode = authProviderSetting();
  return mode !== "local" && mode !== "oidc";
}

export function readMcpSwitch(): McpSwitchReading {
  if (isMcpHeldByGovernance() || isMcpHeldByAccessReview()) return { state: "off" };
  const raw = process.env[MCP_ENABLED_ENV] ?? "";
  const value = raw.trim().toLowerCase();
  if (OFF_VALUES.has(value)) return { state: "off" };
  if (ON_VALUES.has(value)) return { state: "on" };
  return { state: "invalid", raw };
}

/**
 * Whether the environment alone holds the address and the token label, usable or not; a blank value counts as none.
 * src/proxy.ts asks it to know whether it can decide a request itself, so it reads process.env and nothing else.
 */
export function mcpSetInEnvironment(): boolean {
  return [MCP_URL_ENV, MCP_TOKEN_LABEL_ENV].every((name) => (process.env[name] ?? "").trim() !== "");
}

function refused(problem: string): { readonly ok: false; readonly problem: string } {
  return { ok: false, problem };
}

/** The address the launcher gave, or null when it gave none or a blank one. */
export function launcherMcpUrl(): string | null {
  return process.env[MCP_DEFAULT_URL_ENV]?.trim() || null;
}

export function readMcpUrl(): McpSetting<string> {
  // Only an address that is not set is replaced: an unusable one is refused by name below.
  const raw = process.env[MCP_URL_ENV]?.trim() || launcherMcpUrl();
  if (raw === null) return refused(`${MCP_URL_ENV} is not set: ${URL_FIX}`);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return refused(`${MCP_URL_ENV} is not an absolute URL: ${URL_FIX}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return refused(`${MCP_URL_ENV} must use http or https`);
  if (url.username !== "" || url.password !== "")
    return refused(`${MCP_URL_ENV} must not carry a user name or password`);
  if (url.search !== "" || url.hash !== "" || raw.includes("?") || raw.includes("#")) {
    return refused(`${MCP_URL_ENV} must not carry a query or a fragment`);
  }
  if (!url.pathname.endsWith(MCP_PATH)) return refused(`${MCP_URL_ENV} must end in /api/mcp, with no trailing slash`);
  return { ok: true, value: `${url.origin}${url.pathname}` };
}

export function readMcpTokenLabel(): McpSetting<string> {
  const label = (process.env[MCP_TOKEN_LABEL_ENV] ?? "").trim();
  if (label === "") {
    return refused(
      `${MCP_TOKEN_LABEL_ENV} is not set: set it to any value, and change it to revoke every MCP token at once`,
    );
  }
  return { ok: true, value: label };
}

export function readMcpTokenTtlDays(): McpSetting<number> {
  const raw = (process.env[MCP_TOKEN_TTL_DAYS_ENV] ?? "").trim();
  if (raw === "") return { ok: true, value: MCP_TOKEN_TTL_DAYS_DEFAULT };
  const days = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isInteger(days) || days < 1 || days > MCP_TOKEN_TTL_DAYS_MAX) {
    return refused(`${MCP_TOKEN_TTL_DAYS_ENV} must be a whole number of days from 1 to ${MCP_TOKEN_TTL_DAYS_MAX}`);
  }
  return { ok: true, value: days };
}

/** Why MCP stays off whatever its switch says, or null when nothing holds it. */
export function mcpHoldProblem(): string | null {
  if (isMcpHeldByGovernance()) return GOVERNANCE_HOLD_PROBLEM;
  if (!isMcpHeldByAccessReview()) return null;
  // The problem names what is set: openshift mode runs the review whatever KUBERNETES_ACCESS_REVIEW says.
  return accessReviewSwitch() !== "off" ? ACCESS_REVIEW_HOLD_PROBLEM : SIGN_IN_MODE_HOLD_PROBLEM;
}

export function mcpChannelStatus(): McpChannelStatus {
  // Under the hold no setting enables MCP, so the hold is the one problem named, and no address is offered.
  const hold = mcpHoldProblem();
  if (hold !== null) return { state: "off", problems: [hold], url: null, tokenTtlDays: null };
  const reading = readMcpSwitch();
  const url = readMcpUrl();
  const label = readMcpTokenLabel();
  const ttl = readMcpTokenTtlDays();
  const switchProblems =
    reading.state === "off" ? [SWITCH_OFF_PROBLEM] : reading.state === "invalid" ? [MCP_ENABLED_INVALID_MESSAGE] : [];
  const problems = [
    ...switchProblems,
    ...[url, label, ttl].flatMap((setting) => (setting.ok ? [] : [setting.problem])),
  ];
  return {
    state: reading.state === "off" ? "off" : problems.length > 0 ? "misconfigured" : "ready",
    problems,
    url: url.ok ? url.value : null,
    tokenTtlDays: ttl.ok ? ttl.value : null,
  };
}
