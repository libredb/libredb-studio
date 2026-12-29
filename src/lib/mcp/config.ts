/**
 * The MCP server's configuration (#246): four settings, read on every call from the environment and
 * then the settings saved on Admin, Settings (src/lib/settings/values.ts), so a changed value is seen by the next
 * request, the launcher's address, which counts while neither has one, and the governance and
 * Kubernetes access review holds, which keep MCP off in either mode whatever those settings say.
 *
 * A stored value that is not known is never replaced by a default: without the switch MCP is not
 * served, and without one of the others it is misconfigured.
 *
 * A problem names its variable and the rule it broke and never quotes the configured value: the
 * status endpoint shows problems to every signed-in user, and a URL can carry credentials in its
 * user info. The two channel values have no silent default. The URL is the audience every token
 * is bound to, and it must come from configuration, never from a request's Host, which under DNS
 * rebinding is the attacker's name.
 */
import { governanceEnabled } from "@/lib/governance/config";
import { authProviderSetting } from "@/lib/config/auth-provider";
import { accessReviewSwitch } from "@/lib/kubernetes-access/config";
import type { McpSettingName } from "@/lib/settings/definitions";
import { mcpAddress, type McpAddressFault, mcpSwitch } from "./setting-rules";
import { unknownSettingSentence } from "@/lib/settings/unknown";
import { readSetting, type SettingReading, type SettingSource, type UnknownReason } from "@/lib/settings/values";

export const MCP_ENABLED_ENV = "LIBREDB_MCP_ENABLED";
export const MCP_URL_ENV = "LIBREDB_MCP_URL";
export const MCP_TOKEN_LABEL_ENV = "LIBREDB_MCP_TOKEN_LABEL";
export const MCP_TOKEN_TTL_DAYS_ENV = "LIBREDB_MCP_TOKEN_TTL_DAYS";
export const MCP_TOKEN_TTL_DAYS_DEFAULT = 30;
export const MCP_TOKEN_TTL_DAYS_MAX = 365;
/** The methods src/app/api/mcp/route.ts serves; Next.js answers a HEAD with its GET. */
export const MCP_ROUTE_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD", "POST", "DELETE"]);

export const MCP_ENABLED_INVALID_MESSAGE =
  "LIBREDB_MCP_ENABLED has an unrecognized value; use true, on or 1 to enable MCP, or false, off or 0 to disable it";

const SWITCH_OFF_PROBLEM = `${MCP_ENABLED_ENV} is off: set it to true, on or 1 to enable MCP`;
const GOVERNANCE_HOLD_PROBLEM = `GOVERNANCE_SOURCE is set: this version of Studio does not run MCP under governance, so MCP stays off whatever ${MCP_ENABLED_ENV} says`;
const ACCESS_REVIEW_HOLD_PROBLEM = `KUBERNETES_ACCESS_REVIEW is on: this version of Studio does not run MCP under the Kubernetes access review, so MCP stays off whatever ${MCP_ENABLED_ENV} says`;
const SIGN_IN_MODE_HOLD_PROBLEM = `NEXT_PUBLIC_AUTH_PROVIDER is not local or oidc: this version of Studio does not run MCP with OpenShift sign-in, so MCP stays off whatever ${MCP_ENABLED_ENV} says`;
const URL_FIX = "set it to the address clients use, such as https://studio.example.com/api/mcp";
const ADDRESS_FAULTS: Readonly<Record<McpAddressFault, string>> = {
  unreadable: `is not an absolute URL: ${URL_FIX}`,
  scheme: "must use http or https",
  user: "must not carry a user name or password",
  query: "must not carry a query or a fragment",
  path: "must end in /api/mcp, with no trailing slash",
};

export type McpSwitchReading =
  | { readonly state: "on" }
  | { readonly state: "off" }
  | { readonly state: "invalid"; readonly raw: string }
  /** The stored switch is not known, so MCP stays off. */
  | { readonly state: "unknown"; readonly reason: UnknownReason };

/** What keeps MCP off whatever its settings say. */
export interface McpHold {
  readonly variable: "GOVERNANCE_SOURCE" | "KUBERNETES_ACCESS_REVIEW" | "NEXT_PUBLIC_AUTH_PROVIDER";
  readonly problem: string;
}

export interface McpRefusedSetting {
  readonly ok: false;
  readonly problem: string;
  /** The setting and the reason, where the stored value is not known. */
  readonly unknown?: { readonly name: McpSettingName; readonly reason: UnknownReason };
}

export type McpSetting<T> = { readonly ok: true; readonly value: T } | McpRefusedSetting;

export interface McpChannelStatus {
  /** `unknown` while the stored switch is not known: MCP is not served, and it is not known to be off. */
  readonly state: "off" | "unknown" | "misconfigured" | "ready";
  /** Set where MCP is misconfigured only because Studio could not read its store, which is nobody's to fix. */
  readonly isUnread?: true;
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
 */
function isMcpHeldByAccessReview(): boolean {
  return accessReviewSwitch() !== "off";
}

/**
 * Whether the sign-in mode holds MCP off: every one other than local and oidc does (openshift, and an unknown value,
 * which counts as it), because an MCP token cannot carry the user's cluster sign-in, which every request there is
 * reviewed with.
 */
function isMcpHeldBySignInMode(): boolean {
  const mode = authProviderSetting();
  return mode !== "local" && mode !== "oidc";
}

/** Everything that keeps MCP off whatever its switch says, each of which does so alone. */
export function mcpHolds(): readonly McpHold[] {
  const holds: McpHold[] = [];
  if (isMcpHeldByGovernance()) holds.push({ variable: "GOVERNANCE_SOURCE", problem: GOVERNANCE_HOLD_PROBLEM });
  // The holds name what is set: openshift mode runs the review whatever KUBERNETES_ACCESS_REVIEW says.
  if (isMcpHeldByAccessReview()) {
    holds.push({ variable: "KUBERNETES_ACCESS_REVIEW", problem: ACCESS_REVIEW_HOLD_PROBLEM });
  }
  if (isMcpHeldBySignInMode()) {
    holds.push({ variable: "NEXT_PUBLIC_AUTH_PROVIDER", problem: SIGN_IN_MODE_HOLD_PROBLEM });
  }
  return holds;
}

/** The first of them, which the status names, or null when nothing holds MCP. */
export function mcpHold(): McpHold | null {
  return mcpHolds()[0] ?? null;
}

function refused(problem: string): McpRefusedSetting {
  return { ok: false, problem };
}

function notKnown(name: McpSettingName, reason: UnknownReason): McpRefusedSetting {
  return { ok: false, problem: unknownSettingSentence(name, reason), unknown: { name, reason } };
}

/** What is wrong with `settings`: the problem of each, then one for all that are not known for the same reason. */
export function mcpProblems(settings: readonly McpSetting<unknown>[]): string[] {
  const problems: string[] = [];
  const unknown = new Map<UnknownReason, McpSettingName[]>();
  for (const setting of settings) {
    if (setting.ok) continue;
    if (setting.unknown === undefined) problems.push(setting.problem);
    else {
      const { name, reason } = setting.unknown;
      unknown.set(reason, [...(unknown.get(reason) ?? []), name]);
    }
  }
  return [...problems, ...[...unknown].map(([reason, names]) => unknownSettingSentence(names, reason))];
}

/** The text of a setting, "" where none is set, or the problem of a stored value that is not known. */
function settingText(name: McpSettingName, reading: SettingReading): McpSetting<string> {
  if (reading.from === "unknown") return notKnown(name, reading.reason);
  return { ok: true, value: reading.from === "default" ? "" : reading.text };
}

export function readMcpSwitch(source: SettingSource = readSetting): McpSwitchReading {
  if (mcpHold() !== null) return { state: "off" };
  const reading = source(MCP_ENABLED_ENV);
  if (reading.from === "unknown") return { state: "unknown", reason: reading.reason };
  const raw = reading.from === "default" ? "" : reading.text;
  const state = mcpSwitch(raw);
  return state === null ? { state: "invalid", raw } : { state };
}

/**
 * Whether the environment alone holds the address and the token label, usable or not; a blank value counts as none.
 * src/proxy.ts asks it to know whether it can decide a request itself, so it reads process.env and nothing else.
 */
export function mcpSetInEnvironment(): boolean {
  return [MCP_URL_ENV, MCP_TOKEN_LABEL_ENV].every((name) => (process.env[name] ?? "").trim() !== "");
}

export function readMcpUrl(source: SettingSource = readSetting): McpSetting<string> {
  const text = settingText(MCP_URL_ENV, source(MCP_URL_ENV));
  if (!text.ok) return text;
  const raw = text.value.trim();
  if (raw === "") return refused(`${MCP_URL_ENV} is not set: ${URL_FIX}`);
  const read = mcpAddress(raw);
  return "fault" in read ? refused(`${MCP_URL_ENV} ${ADDRESS_FAULTS[read.fault]}`) : { ok: true, value: read.address };
}

export function readMcpTokenLabel(source: SettingSource = readSetting): McpSetting<string> {
  const text = settingText(MCP_TOKEN_LABEL_ENV, source(MCP_TOKEN_LABEL_ENV));
  if (!text.ok) return text;
  const label = text.value.trim();
  if (label === "") {
    return refused(
      `${MCP_TOKEN_LABEL_ENV} is not set: set it to any value, and change it to revoke every MCP token at once`,
    );
  }
  return { ok: true, value: label };
}

export function readMcpTokenTtlDays(source: SettingSource = readSetting): McpSetting<number> {
  const text = settingText(MCP_TOKEN_TTL_DAYS_ENV, source(MCP_TOKEN_TTL_DAYS_ENV));
  if (!text.ok) return text;
  const raw = text.value.trim();
  if (raw === "") return { ok: true, value: MCP_TOKEN_TTL_DAYS_DEFAULT };
  const days = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isInteger(days) || days < 1 || days > MCP_TOKEN_TTL_DAYS_MAX) {
    return refused(`${MCP_TOKEN_TTL_DAYS_ENV} must be a whole number of days from 1 to ${MCP_TOKEN_TTL_DAYS_MAX}`);
  }
  return { ok: true, value: days };
}

function switchSetting(reading: McpSwitchReading): McpSetting<true> {
  if (reading.state === "on") return { ok: true, value: true };
  if (reading.state === "unknown") return notKnown(MCP_ENABLED_ENV, reading.reason);
  return refused(reading.state === "off" ? SWITCH_OFF_PROBLEM : MCP_ENABLED_INVALID_MESSAGE);
}

export function mcpChannelStatus(source: SettingSource = readSetting): McpChannelStatus {
  // Under the hold no setting enables MCP, so the hold is the one problem named, and no address is offered.
  const hold = mcpHold();
  if (hold !== null) return { state: "off", problems: [hold.problem], url: null, tokenTtlDays: null };
  const reading = readMcpSwitch(source);
  const url = readMcpUrl(source);
  const label = readMcpTokenLabel(source);
  const ttl = readMcpTokenTtlDays(source);
  const settings = [switchSetting(reading), url, label, ttl];
  const problems = mcpProblems(settings);
  const isWaiting = settings.every((setting) => setting.ok || setting.unknown?.reason === "unread");
  const notServed = reading.state === "off" || reading.state === "unknown";
  return {
    state: notServed ? reading.state : problems.length > 0 ? "misconfigured" : "ready",
    ...(reading.state === "on" && problems.length > 0 && isWaiting && { isUnread: true }),
    problems,
    url: url.ok ? url.value : null,
    tokenTtlDays: ttl.ok ? ttl.value : null,
  };
}
