/**
 * The set a plan proposes (docs/PROVIDER_HOST.md, "Installing from the admin screen"): the body of
 * `POST /api/admin/providers/plans` read strictly, then the desired set changed by one action. Pure.
 *
 * - `{ action: "install", name, version, confirmDowngrade? }`: the version must be a row of the newest catalog the
 *   installer verified, else 400 `not-in-catalog`, and a row the installer would refuse here is 409 `not-installable`
 *   with its reasons. A name the set already holds at another version is recorded as `upgrade`.
 * - `{ action: "remove", name }`: any package the set holds, one Studio ships included. A name the set does not hold is
 *   409 `bundled` for a bundled package and 404 `not-in-set` for any other.
 * - `{ action: "revert", toVersion, confirmDowngrade? }`: the packages of that older set version, which the caller reads
 *   from the store (`revertTo`).
 *
 * Every candidate is sorted by name and pinned to the newest verified catalog, by its version and integrity, whatever
 * the action, since the installer reads the newest catalog on every run anyway. A package whose version is below the
 * desired set's of its name needs `confirmDowngrade`, else 409 `downgrade-unconfirmed` naming each, and the candidate
 * states `"downgrade": true` on it; no other package states it. Packages equal to the desired set's, by name and version,
 * are 409 `no-change`. A package of the set that Studio ships stays in every candidate until it is removed, and is counted
 * in none, since the installer leaves it out.
 *
 * Over a desired version that holds a choice of engines the candidate holds one too, its entries changed with the
 * packages: an installed or upgraded package is in use; a package that goes takes its entry with it, unless Studio ships
 * it, whose engines stay; one a revert brings back has the entry it had in that version, or is in use; every other entry
 * stays. A candidate that leaves nothing in use is 409 `choice-empty`. Over any other version it holds none. The trial
 * runs over `trial`, the candidate's packages without the choice, since the installer reads no choice; it always states
 * the catalog, which a version that holds a choice and no package does not.
 */
import type { ProviderSetAction } from "@/lib/storage/types";
import { isExactVersion, isJsonObject, isProviderPackageName } from "./document-forms";
import { compareVersions } from "./package-rules";
import type { CatalogPin, CatalogReport, CatalogRowReason } from "./report";
import {
  choiceDocument,
  type EngineEntry,
  installDocument,
  type ProviderSetPackage,
  type SetVersionContent,
  type WrittenDocument,
} from "./set";

export type PlanRequest =
  | { readonly action: "install"; readonly name: string; readonly version: string; readonly confirmDowngrade: boolean }
  | { readonly action: "remove"; readonly name: string }
  | { readonly action: "revert"; readonly toVersion: number; readonly confirmDowngrade: boolean };

/** A plan refused before any trial: its HTTP status, reason code and sentence. */
export interface PlanRefusal {
  readonly status: 400 | 404 | 409;
  readonly reason: string;
  readonly error: string;
  readonly reasons?: readonly CatalogRowReason[];
  readonly packages?: readonly string[];
}

/** The set a plan proposes, as the document the store keeps, its digest, and what it changes. */
export interface Candidate extends WrittenDocument {
  /** What the installer's trial reads: the same packages without a choice. */
  readonly trial: WrittenDocument;
  readonly action: ProviderSetAction;
  readonly subject: string;
  /** Packages the installer installs: every one but those Studio ships. */
  readonly packageCount: number;
  /** Packages of those whose name the desired set does not hold. */
  readonly packagesAdded: number;
  /** The package a removal drops. */
  readonly removed: { readonly name: string; readonly version: string } | null;
}

/** What a plan reads of a stored version: never its catalog, since every candidate pins the newest one. */
type PlannedOver = Omit<SetVersionContent, "catalog">;

export interface CandidateInput {
  readonly request: PlanRequest;
  readonly desired: { readonly version: number; readonly set: PlannedOver } | null;
  readonly catalog: CatalogReport & { readonly catalog: CatalogPin };
  readonly bundledNames: ReadonlySet<string>;
  /** The older set a revert takes its packages from. */
  readonly revertTo?: PlannedOver;
}

/** Whether `value` holds exactly the keys `required` and at most `optional` besides. */
function closed(value: Record<string, unknown>, required: readonly string[], optional: readonly string[]): boolean {
  const keys = Object.keys(value);
  return (
    required.every((key) => Object.hasOwn(value, key)) &&
    keys.every((key) => required.includes(key) || optional.includes(key))
  );
}

/** The confirmation `value` states: false when left out, null when it is not a boolean. */
function confirmation(value: Record<string, unknown>): boolean | null {
  if (!Object.hasOwn(value, "confirmDowngrade")) return false;
  return typeof value.confirmDowngrade === "boolean" ? value.confirmDowngrade : null;
}

/** The plan request `body` states, or null for any other value. */
export function readPlanRequest(body: unknown): PlanRequest | null {
  if (!isJsonObject(body)) return null;
  const confirmDowngrade = confirmation(body);
  if (body.action === "install" && closed(body, ["action", "name", "version"], ["confirmDowngrade"])) {
    const { name, version } = body;
    if (typeof name !== "string" || !isProviderPackageName(name)) return null;
    if (typeof version !== "string" || !isExactVersion(version) || confirmDowngrade === null) return null;
    return { action: "install", name, version, confirmDowngrade };
  }
  if (body.action === "remove" && closed(body, ["action", "name"], [])) {
    const { name } = body;
    return typeof name === "string" && isProviderPackageName(name) ? { action: "remove", name } : null;
  }
  if (body.action === "revert" && closed(body, ["action", "toVersion"], ["confirmDowngrade"])) {
    const { toVersion } = body;
    if (typeof toVersion !== "number" || !Number.isSafeInteger(toVersion) || toVersion < 1) return null;
    return confirmDowngrade === null ? null : { action: "revert", toVersion, confirmDowngrade };
  }
  return null;
}

/** The packages and action of the request, or its refusal. */
function changed(
  input: CandidateInput,
  current: readonly ProviderSetPackage[],
): { packages: ProviderSetPackage[]; action: ProviderSetAction; subject: string } | PlanRefusal {
  const { request } = input;
  if (request.action === "install") {
    const row = input.catalog.rows.find(({ name, version }) => name === request.name && version === request.version);
    const id = `${request.name}@${request.version}`;
    if (row === undefined) {
      return { status: 400, reason: "not-in-catalog", error: `${id} is no row of the newest verified catalog.` };
    }
    if (!row.installable) {
      return { status: 409, reason: "not-installable", error: `${id} cannot be installed here.`, reasons: row.reasons };
    }
    const held = current.some((pkg) => pkg.name === request.name);
    const added = { name: request.name, version: request.version, integrity: row.row.integrity, downgrade: false };
    return {
      packages: [...current.filter((pkg) => pkg.name !== request.name), added],
      action: held ? "upgrade" : "install",
      subject: id,
    };
  }
  if (request.action === "remove") {
    const held = current.find((pkg) => pkg.name === request.name);
    if (held === undefined && input.bundledNames.has(request.name)) {
      return { status: 409, reason: "bundled", error: `${request.name} is bundled with Studio and cannot be removed.` };
    }
    if (held === undefined) {
      return { status: 404, reason: "not-in-set", error: `The desired provider set holds no ${request.name}.` };
    }
    return {
      packages: current.filter((pkg) => pkg !== held),
      action: "remove",
      subject: `${held.name}@${held.version}`,
    };
  }
  return {
    packages: [...(input.revertTo as PlannedOver).packages],
    action: "revert",
    subject: `version ${request.toVersion}`,
  };
}

/** The entries of `choice`, the desired version's, once `packages` are the ones the set holds. */
function changedChoice(
  input: CandidateInput,
  choice: readonly EngineEntry[],
  current: readonly ProviderSetPackage[],
  packages: readonly ProviderSetPackage[],
): readonly EngineEntry[] {
  const { request } = input;
  const isIn = (list: readonly ProviderSetPackage[], name: string) => list.some((pkg) => pkg.name === name);
  const hasGone = (name: string) => isIn(current, name) && !isIn(packages, name) && !input.bundledNames.has(name);
  const entries = new Map(
    choice.filter((entry) => !hasGone(entry.package)).map((entry) => [entry.package, entry.inUse]),
  );
  if (request.action === "install") entries.set(request.name, true);
  for (const { name } of packages.filter((pkg) => request.action === "revert" && !isIn(current, pkg.name))) {
    entries.set(name, input.revertTo?.choice?.find((entry) => entry.package === name)?.inUse ?? true);
  }
  return [...entries].map(([name, inUse]) => ({ package: name, inUse }));
}

/** The candidate set of `input`, or the refusal; see the module's docblock. */
export function candidateSet(input: CandidateInput): Candidate | PlanRefusal {
  const current = input.desired?.set.packages ?? [];
  const result = changed(input, current);
  if ("status" in result) return result;
  const packages = [...result.packages].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const same = (pkg: ProviderSetPackage) =>
    current.some((held) => held.name === pkg.name && held.version === pkg.version);
  if (packages.length === current.length && packages.every(same)) {
    return { status: 409, reason: "no-change", error: "The plan holds the packages the desired provider set holds." };
  }
  const held = input.desired?.set.choice ?? null;
  const choice = held === null ? null : changedChoice(input, held, current, packages);
  if (choice !== null && !choice.some((entry) => entry.inUse)) {
    const then = input.request.action === "revert" ? `go back to ${result.subject}` : "remove this package";
    return {
      status: 409,
      reason: "choice-empty",
      error: `No other engine would be in use. Tick one under Engines and save, then ${then}.`,
    };
  }
  const lowered = packages
    .filter((pkg) => current.some((held) => held.name === pkg.name && compareVersions(pkg.version, held.version) < 0))
    .map((pkg) => pkg.name);
  const confirmed = input.request.action !== "remove" && input.request.confirmDowngrade;
  if (lowered.length > 0 && !confirmed) {
    return {
      status: 409,
      reason: "downgrade-unconfirmed",
      error: `The plan installs a lower version than the desired set holds of ${lowered.join(", ")}; confirm the downgrade to plan it.`,
      packages: lowered,
    };
  }
  const { catalog } = input.catalog;
  const planned = packages.map((pkg) => ({ ...pkg, downgrade: lowered.includes(pkg.name) }));
  const trial = installDocument({ catalog, packages: planned, choice: null });
  const stored =
    choice === null
      ? trial
      : choiceDocument({ catalog: planned.length === 0 ? null : catalog, packages: planned, choice });
  const installed = packages.filter((pkg) => !input.bundledNames.has(pkg.name));
  const removedPackage = input.request.action === "remove" ? current.find((pkg) => !packages.includes(pkg)) : undefined;
  return {
    ...stored,
    trial,
    action: result.action,
    subject: result.subject,
    packageCount: installed.length,
    packagesAdded: installed.filter((pkg) => !current.some((held) => held.name === pkg.name)).length,
    removed: removedPackage === undefined ? null : { name: removedPackage.name, version: removedPackage.version },
  };
}
