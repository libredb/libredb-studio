/**
 * The provider install screen's answers (docs/PROVIDER_HOST.md, "Installing from the admin screen"), one function per
 * route under /api/admin/providers, each answering a status and a JSON body; the route files only guard the session and
 * the role. Every answer first checks the mode: off mode answers 409 with the reason the screen is
 * read-only (./screen-guard.ts), and a mutating route records that refusal as a `provider_set` audit event.
 *
 * - `catalogAnswer`: the newest catalog the installer verified (./screen-runs.ts), each row with whether the desired set
 *   holds it, at that version (`same`) or another (`other-version`).
 * - `planAnswer`: the candidate set of one action (./plan-set.ts) tried by the installer as a child; a trial that ran
 *   to its end, passed or refused, is stored as a plan expiring in 15 minutes, with `{ install, claims, removal }` as
 *   its report, and answered 201 with that report less each package's manifest bytes, each ungranted engine's stated
 *   claims and grant row (./grant-claims.ts), the restart cost (./restart-cost.ts) and, for a removal, the connections
 *   it leaves without an engine (./removal-warning.ts), null for a package Studio ships, whose engines stay. A trial
 *   that did not run to its end is answered and not stored, one the client cancelled by no longer waiting (the
 *   request's signal) included.
 * - `applyAnswer`: a stored plan applied by the store's compare and set as the next set version. A removal is applied
 *   only through DELETE with its plan (`removal` names the package), any other plan only through the apply route.
 * - `installStatus`: the `install` member of GET /api/admin/providers: off mode with its reason, or store mode with the
 *   desired version, the set this replica serves, its boot install's failure, whether the desired set names no package,
 *   and each package of it that Studio ships, with the version the set pins, the one Studio ships and whether Studio's
 *   is older. Of a newest version that cannot be read only the number is answered; the catalog and the rollout answer
 *   its rule.
 * - `rolloutAnswer`: the desired version, every replica's report with whether it reported in the last ten minutes and
 *   its failed install read from its row (./replica-report.ts), whether a recent replica that has not stopped still
 *   follows another version, and the history for revert. A copy follows no version where the newest one holds neither a
 *   package nor a choice, and where there is none. A stopped row is listed and never requires a restart; the restart
 *   cost counts the recent replicas that have not stopped.
 *
 * The stored set and the stored report are read strictly, as boot reads them: a set version or plan whose document is
 * not its digest's is refused with its rule, and a stored report the report reader refuses is raised. No answer or
 * audit event carries a grant's reason, a manifest, a path or a connection field beyond its id and name.
 */
import { logger } from "@/lib/logger";
import { emitAuditEvent } from "@/lib/audit";
import type { ProviderPackageState } from "@/lib/provider-host/package-states";
import {
  ProviderSetConflict,
  ProviderSetRowError,
  type ProviderSetVersionSummary,
  type ProviderSetConflictReason,
  type ProviderSetStore,
  type ProviderSetVersion,
  type StoredProviderPlan,
} from "@/lib/storage/types";
import type { ProviderInstallConfig } from "./boot-install";
import { isProviderPackageName } from "./document-forms";
import { reportClaims } from "./grant-claims";
import type { InstallerChildRequest, InstallerChildRun } from "./installer-child";
import { ADMISSION_MODULE, type InstallerProblem } from "./installer-files";
import { type ProviderInstallFailure, providerInstallConfig, providerInstallOutcome } from "./install-outcome";
import { compareVersions } from "./package-rules";
import { candidateSet, type Candidate, type PlanRequest, readPlanRequest } from "./plan-set";
import { removalWarning, type SeededConnection } from "./removal-warning";
import { replicaFailure } from "./replica-report";
import { type InstallReport, readInstallReport, type RunRefusal } from "./report";
import { RECENT_REPLICA_MS, type RestartFacts, restartCost } from "./restart-cost";
import { installUnavailable } from "./screen-guard";
import { type CatalogRead, readCatalog, runTrial } from "./screen-runs";
import { INSTALL_UNAVAILABLE_SENTENCES, type InstallUnavailableReason } from "./screen-sentences";
import type { SetVersionContent } from "./set";
import { readStoredSet, refusedPlace, type StoredSetRefusal } from "./stored-set";

/** How long a plan may be applied after it is made. */
const PLAN_LIFETIME_MS = 15 * 60 * 1000;
/** How long an expired plan is kept before a new plan's write purges it. */
const PLAN_PURGE_AFTER_MS = 24 * 60 * 60 * 1000;

const PLAN_ID = /^[0-9a-f]{32}$/;
const PACKAGE_PREFIX = "@libredb/provider-";

/** What the answers read and run; the routes pass the server's (./screen-dependencies.ts), a test its stand-ins. */
export interface ScreenDependencies {
  readonly store: () => Promise<ProviderSetStore>;
  readonly runInstaller: (request: InstallerChildRequest) => Promise<InstallerChildRun>;
  /** What keeps the installer from running, checked before each catalog read and trial (./installer-files.ts). */
  readonly installerProblem: (installer: string) => InstallerProblem | null;
  readonly now: () => Date;
  /** This replica's id, the name of its own directory under the install directory. */
  readonly replica: () => string;
  /** A new plan id, 32 lowercase hex characters. */
  readonly randomId: () => string;
  readonly packageStates: () => readonly ProviderPackageState[];
  /** The operator's seeded connections, available or not, by id, name and type. */
  readonly seeded: () => Promise<readonly SeededConnection[]>;
  /** The restart facts the process holds; the replica count, the install time and the package counts are the plan's. */
  readonly restartFacts: () => Omit<RestartFacts, "recentReplicas" | "installMs" | "packageCount" | "packagesAdded">;
}

/** A route's answer: its HTTP status and JSON body. */
export interface ScreenAnswer {
  readonly status: number;
  readonly body: unknown;
}

const refusal = (status: number, reason: string, error: string, extra: Record<string, unknown> = {}): ScreenAnswer => ({
  status,
  body: { error, reason, ...extra },
});

/** The checked config in store mode, or the off-mode answer. */
function screenConfig(): { readonly config: ProviderInstallConfig } | { readonly answer: ScreenAnswer } {
  const reason = installUnavailable();
  if (reason !== null) return { answer: refusal(409, reason, INSTALL_UNAVAILABLE_SENTENCES[reason]) };
  return { config: providerInstallConfig() as ProviderInstallConfig };
}

interface AuditFacts {
  readonly action: "plan" | "apply";
  readonly target: string;
  readonly user: string;
  readonly details?: string;
  readonly reason?:
    "provider_install_unavailable" | "provider_trial_refused" | "provider_plan_expired" | "provider_set_conflict";
}

function audit({ action, target, user, details, reason }: AuditFacts): void {
  emitAuditEvent({
    type: "provider_set",
    action,
    target,
    user,
    result: reason === undefined ? "success" : "failure",
    ...(details === undefined ? {} : { details }),
    ...(reason === undefined ? {} : { reason }),
  });
}

/** The 409 answer for a set the strict reader refuses: `what` and the first rule, and every refusal with its sentence. */
function refusedSet(what: string, refusals: readonly StoredSetRefusal[]): ScreenAnswer {
  const [first] = refusals as [StoredSetRefusal];
  return refusal(409, first.rule, `${what}: ${first.rule}.`, {
    refusals: refusals.map((each) => ({ ...each, sentence: `the document ${refusedPlace(each)}` })),
  });
}

/** A stored set version's set, or the 409 answer naming the rule the strict reader refused it under. */
function storedSet(row: Pick<ProviderSetVersion, "document" | "digest" | "version">): SetVersionContent | ScreenAnswer {
  const read = readStoredSet(row);
  if (!Array.isArray(read)) return read.set;
  return refusedSet(`Set version ${row.version} in the server store is refused`, read);
}

/**
 * The row `read` answers, or the 409 of a row this version of Studio does not understand (`ProviderSetRowError`), which
 * the start refuses under the same rule (./newest-set.ts).
 */
async function storedRow(
  read: () => Promise<ProviderSetVersion | null>,
): Promise<ProviderSetVersion | null | ScreenAnswer> {
  try {
    return await read();
  } catch (error) {
    if (!(error instanceof ProviderSetRowError)) throw error;
    return refusal(409, "set-row", `Set version ${error.version} in the server store is refused: set-row.`, {
      refusals: [{ rule: "set-row", sentence: error.message }],
    });
  }
}

/** The desired version and its set, null when the store holds none, or the answer refusing it. */
async function desiredSet(
  store: ProviderSetStore,
): Promise<{ version: number; set: SetVersionContent } | null | ScreenAnswer> {
  const row = await storedRow(() => store.readDesiredProviderSet());
  if (row === null || "status" in row) return row;
  const set = storedSet(row);
  return "status" in set ? set : { version: row.version, set };
}

/**
 * The directory of `installer`, cut at its last separator of either kind, so a Windows server's path is read too; null
 * for a directory that is the file system root, "/" or a drive's "C:\\": naming it would rewrite the start of every
 * absolute path, so the root is never named.
 */
function installerDirectory(installer: string): string | null {
  const directory = installer.slice(0, Math.max(installer.lastIndexOf("/"), installer.lastIndexOf("\\"), 0));
  return /^(?:[A-Za-z]:)?$/.test(directory) ? null : directory;
}

/**
 * `text`, Studio's installer text, with the install directory, the bundled directory, the grants file and the
 * installer's own directory named rather than spelled, since a sentence, a subject or an installer line may hold a path
 * of the server's file system. The installer's directory is named last, spelled with either separator, as a file URL
 * spells a Windows path, and only as the start of a path under it, so a directory that holds one of the others, or a
 * name that merely starts with it, is never named in its place.
 */
function withoutPaths(text: string, config: ProviderInstallConfig): string {
  const named = text
    .replaceAll(config.directory, "<install directory>")
    .replaceAll(config.bundledDirectory, "<bundled directory>");
  const granted = config.grantsFile === null ? named : named.replaceAll(config.grantsFile, "<grants file>");
  const directory = installerDirectory(config.installer);
  if (directory === null) return granted;
  let answered = granted;
  for (const spelled of new Set([directory, directory.replaceAll("\\", "/")])) {
    for (const separator of ["/", "\\"]) {
      answered = answered.replaceAll(`${spelled}${separator}`, `<installer directory>${separator}`);
    }
  }
  return answered;
}

/** A URL's user and password, `scheme://user:password@`, which a proxy setting can put in an installer line. */
const URL_USERINFO = /\b([A-Za-z][A-Za-z0-9+.-]*:\/\/)[^\s/@]+@/g;

/** The refusals as answered: each rule, and its subject and sentence without a path. */
function answeredRefusals(refusals: readonly RunRefusal[], config: ProviderInstallConfig) {
  return refusals.map(({ rule, subject, sentence }) => ({
    rule,
    subject: withoutPaths(subject, config),
    sentence: withoutPaths(sentence, config),
  }));
}

/**
 * A boot install's failure as the screen answers it: each refusal sentence with the server's paths named, since boot
 * admission's refusal of an installed set names its directory under the install directory.
 */
function answeredFailure(
  failure: ProviderInstallFailure | null,
  config: ProviderInstallConfig,
): ProviderInstallFailure | null {
  if (failure === null) return null;
  return {
    failedDigest: failure.failedDigest,
    refusals: failure.refusals.map(({ rule, sentence }) => ({ rule, sentence: withoutPaths(sentence, config) })),
  };
}

/** The 500 of an installer that cannot run, or null; the boot preflight refused it, so it changed since boot. */
function installerRefusal(config: ProviderInstallConfig, deps: ScreenDependencies): ScreenAnswer | null {
  const problem = deps.installerProblem(config.installer);
  if (problem === null) return null;
  return refusal(
    500,
    "installer-incomplete",
    problem === "not-a-file"
      ? "The provider installer cannot run: LIBREDB_PROVIDER_INSTALLER no longer names a file. Restore Studio's installer and restart Studio."
      : `The provider installer cannot run: ${ADMISSION_MODULE}, the module its child admission runs, is missing beside it. Restore Studio's installer with both modules and restart Studio.`,
  );
}

/** At most this many of the installer's last stderr lines are answered when a trial left no report. */
const INSTALLER_OUTPUT_LINES = 20;

/**
 * The installer's last stderr lines, empty ones dropped, server paths named as {@link withoutPaths} names them and a
 * URL's user and password redacted.
 */
function installerOutput(stderr: string, config: ProviderInstallConfig): string[] {
  return stderr
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "")
    .slice(-INSTALLER_OUTPUT_LINES)
    .map((line) => withoutPaths(line, config).replace(URL_USERINFO, "$1<redacted>@"));
}

/** The answer of a catalog the installer could not read. */
function catalogFailure(read: CatalogRead & { ok: false }, config: ProviderInstallConfig): ScreenAnswer {
  return refusal(read.status, read.reason, "The installer could not read the provider catalog.", {
    refusals: answeredRefusals(read.refusals, config),
  });
}

/** GET /api/admin/providers/catalog; see the module's docblock. */
export async function catalogAnswer(deps: ScreenDependencies): Promise<ScreenAnswer> {
  const mode = screenConfig();
  if ("answer" in mode) return mode.answer;
  const unrunnable = installerRefusal(mode.config, deps);
  if (unrunnable !== null) return unrunnable;
  const desired = await desiredSet(await deps.store());
  if (desired !== null && "status" in desired) return desired;
  const read = await readCatalog(mode.config, deps);
  if (!read.ok) return catalogFailure(read, mode.config);
  const held = desired?.set.packages ?? [];
  const rows = read.report.rows.map(({ name, version, row, installable, reasons }) => {
    const same = held.find((pkg) => pkg.name === name);
    return {
      name,
      version,
      engines: row.engines,
      unpackedSize: row.unpackedSize,
      native: row.native,
      stateDirectory: row.stateDirectory,
      withdrawn: row.withdrawn,
      installable,
      reasons: reasons.map(({ rule, sentence }) => ({ rule, sentence: withoutPaths(sentence, mode.config) })),
      inSet: same === undefined ? null : same.version === version ? "same" : "other-version",
    };
  });
  // A set package the catalog no longer lists still has to be removable, so it is answered beside the rows.
  const unlisted = held.flatMap(({ name, version }) => {
    if (read.report.rows.some((row) => row.name === name && row.version === version)) return [];
    const missing = read.report.rows.some((row) => row.name === name) ? "version" : "name";
    return [{ name, version, missing }];
  });
  return { status: 200, body: { catalog: read.report.catalog, readAt: read.readAt, rows, unlisted } };
}

/** The engines of `name@version`: the newest catalog's row, else what this replica's operator directory serves. */
function packageEngines(
  name: string,
  version: string,
  catalog: CatalogRead & { ok: true },
  deps: ScreenDependencies,
): readonly string[] | null {
  const row = catalog.report.rows.find((found) => found.name === name && found.version === version);
  if (row !== undefined) return row.row.engines;
  const state = deps
    .packageStates()
    .find((found) => found.directory === "operator" && found.name === name && found.version === version);
  return state === undefined ? null : state.engines;
}

/** The version of each package this replica's bundled directory holds, by name, as boot recorded it. */
function bundledVersions(deps: Pick<ScreenDependencies, "packageStates">): ReadonlyMap<string, string> {
  return new Map(
    deps
      .packageStates()
      .filter((state) => state.directory === "bundled")
      .map((state) => [state.name, state.version]),
  );
}

/** The removal warning of `candidate`, null for any other action and for a package of `bundledNames`. */
async function removalOf(
  candidate: Candidate,
  catalog: CatalogRead & { ok: true },
  store: ProviderSetStore,
  bundledNames: ReadonlySet<string>,
  deps: ScreenDependencies,
) {
  if (candidate.removed === null || bundledNames.has(candidate.removed.name)) return null;
  const engines = packageEngines(candidate.removed.name, candidate.removed.version, catalog, deps);
  if (engines === null) return { enginesKnown: false, engines: [], stored: [], unreadable: [], seeded: [] };
  const warning = removalWarning(engines, await store.listConnectionEngines(), await deps.seeded());
  return { enginesKnown: true, ...warning };
}

/**
 * The trial's report as the screen answers it, built from the fields the screen shows: never the scratch paths of the
 * set and its output, nor a package's manifest bytes, and each refusal without a path.
 */
function answeredReport(report: InstallReport, config: ProviderInstallConfig) {
  const { mode, outcome, setDigest, catalog, timing } = report;
  return {
    mode,
    outcome,
    setDigest,
    catalog,
    packages: report.packages.map((pkg) => ({
      name: pkg.name,
      version: pkg.version,
      integrity: pkg.integrity,
      outcome: pkg.outcome,
      bundledVersion: pkg.bundledVersion,
      engines: pkg.engines,
      unpackedSize: pkg.unpackedSize,
      native: pkg.native,
      stateDirectory: pkg.stateDirectory,
      ungrantedEngines: pkg.ungrantedEngines,
      lockDigest: pkg.lockDigest,
    })),
    refusals: answeredRefusals(report.refusals, config),
    timing,
  };
}

/** A set version's summary as answered, without its document. */
function summaryOf(row: ProviderSetVersion): ProviderSetVersionSummary {
  const { version, digest, author, action, subject, createdAt } = row;
  return { version, digest, author, action, subject, createdAt };
}

/** The older set a revert takes, null for another action, or the answer refusing it. */
async function revertSet(
  request: PlanRequest,
  store: ProviderSetStore,
): Promise<SetVersionContent | null | ScreenAnswer> {
  if (request.action !== "revert") return null;
  const row = await storedRow(() => store.readProviderSetVersion(request.toVersion));
  if (row === null) {
    return refusal(404, "version-missing", `The server store holds no set version ${request.toVersion}.`);
  }
  if ("status" in row) return row;
  return storedSet(row);
}

/** POST /api/admin/providers/plans; see the module's docblock. */
export async function planAnswer(
  body: unknown,
  user: string,
  deps: ScreenDependencies,
  signal?: AbortSignal,
): Promise<ScreenAnswer> {
  const mode = screenConfig();
  if ("answer" in mode) {
    audit({ action: "plan", target: "POST /api/admin/providers/plans", user, reason: "provider_install_unavailable" });
    return mode.answer;
  }
  const request = readPlanRequest(body);
  if (request === null) {
    return refusal(400, "invalid-body", "The body must be one install, remove or revert action, as API_DOCS states.");
  }
  const store = await deps.store();
  const desired = await desiredSet(store);
  if (desired !== null && "status" in desired) return desired;
  const revertTo = await revertSet(request, store);
  if (revertTo !== null && "status" in revertTo) return revertTo;
  const unrunnable = installerRefusal(mode.config, deps);
  if (unrunnable !== null) return unrunnable;
  const catalog = await readCatalog(mode.config, deps);
  if (!catalog.ok) return catalogFailure(catalog, mode.config);
  const bundledNames = new Set(bundledVersions(deps).keys());
  const candidate = candidateSet({
    request,
    desired,
    catalog: catalog.report,
    bundledNames,
    ...(revertTo === null ? {} : { revertTo }),
  });
  if ("status" in candidate) {
    const { status, reason, error, ...extra } = candidate;
    return refusal(status, reason, error, extra);
  }
  // Read back as the next start reads it, so no plan is made that it would refuse.
  const read = readStoredSet(candidate);
  if (Array.isArray(read)) return refusedSet("The next start would refuse the planned set", read);
  const removal = await removalOf(candidate, catalog, store, bundledNames, deps);
  const trial = await runTrial(mode.config, candidate.trial.document, deps, signal);
  if (trial.kind === "busy") {
    return refusal(409, "trial-running", "A trial is running on this replica; plan again once it has ended.");
  }
  if (trial.kind === "timeout") {
    return refusal(504, "trial-timeout", "The trial of the planned set did not end before its deadline.");
  }
  if (trial.kind === "cancelled") {
    return refusal(409, "trial-cancelled", "The trial was cancelled before it ended, so no plan was stored.");
  }
  if (trial.kind === "no-report") {
    const output = installerOutput(trial.stderr, mode.config);
    logger.error("The provider installer's trial left no report", undefined, {
      route: "provider-install-screen",
      ended: trial.ended,
      installerOutput: output,
    });
    return refusal(502, "trial-no-report", `The trial left no report Studio can read; it ended with ${trial.ended}.`, {
      installerOutput: output,
    });
  }
  const { report } = trial;
  if (report.outcome !== "would-write" && report.outcome !== "refused") {
    return refusal(502, `trial-${report.outcome}`, `The trial of the planned set did not finish: ${report.outcome}.`, {
      refusals: answeredRefusals(report.refusals, mode.config),
    });
  }
  const claims = reportClaims(report);
  const now = deps.now();
  const replicas = await store.listReplicas();
  const recentReplicas = replicas.filter(
    ({ state, seenAt }) => state !== "stopped" && now.getTime() - Date.parse(seenAt) <= RECENT_REPLICA_MS,
  ).length;
  const cost = restartCost({
    ...deps.restartFacts(),
    recentReplicas,
    installMs: report.timing.durationMs,
    packageCount: candidate.packageCount,
    packagesAdded: candidate.packagesAdded,
  });
  const plan: StoredProviderPlan = {
    id: deps.randomId(),
    baseVersion: desired?.version ?? 0,
    document: candidate.document,
    digest: candidate.digest,
    action: candidate.action,
    subject: candidate.subject,
    report: JSON.stringify({ install: report, claims, removal }),
    author: user,
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + PLAN_LIFETIME_MS).toISOString(),
  };
  await store.writeProviderPlan(plan, new Date(now.getTime() - PLAN_PURGE_AFTER_MS).toISOString());
  audit({
    action: "plan",
    target: plan.subject,
    user,
    details: `${plan.action} base ${plan.baseVersion} digest ${plan.digest}`,
    ...(report.outcome === "refused" ? { reason: "provider_trial_refused" as const } : {}),
  });
  const { id, baseVersion, action, subject, digest, expiresAt } = plan;
  return {
    status: 201,
    body: {
      plan: { id, baseVersion, action, subject, digest, author: user, expiresAt },
      report: answeredReport(report, mode.config),
      claims,
      restartCost: cost,
      removal,
    },
  };
}

const CONFLICT_ANSWERS: Readonly<
  Record<ProviderSetConflictReason, { status: number; error: string; audit: NonNullable<AuditFacts["reason"]> }>
> = {
  "plan-missing": { status: 404, error: "The server store holds no such plan.", audit: "provider_set_conflict" },
  "plan-expired": { status: 410, error: "The plan has expired; make it again.", audit: "provider_plan_expired" },
  "base-moved": {
    status: 409,
    error: "The desired set changed since the plan was made; make the plan again.",
    audit: "provider_set_conflict",
  },
};

/** The stored report's install report, which the report reader must admit. */
function storedInstallReport(plan: StoredProviderPlan): InstallReport {
  const install = (JSON.parse(plan.report) as { install?: unknown }).install;
  const report = readInstallReport(new TextEncoder().encode(JSON.stringify(install)));
  if (Array.isArray(report)) throw new Error(`The stored report of plan ${plan.id} is refused by the report reader`);
  return report;
}

/** Whether `plan` is the plan its route applies: a removal of `removal` through DELETE, any other plan through apply. */
function planMatches(plan: StoredProviderPlan, removal: string | null): boolean {
  if (removal === null) return plan.action !== "remove";
  return plan.action === "remove" && plan.subject.slice(0, plan.subject.lastIndexOf("@")) === removal;
}

/**
 * POST /api/admin/providers/plans/[id]/apply with `removal` null, and DELETE /api/admin/providers/packages/[name] with
 * `removal` the full package name; see the module's docblock.
 */
export async function applyAnswer(
  id: string,
  removal: string | null,
  user: string,
  route: string,
  deps: ScreenDependencies,
): Promise<ScreenAnswer> {
  const mode = screenConfig();
  if ("answer" in mode) {
    audit({ action: "apply", target: route, user, reason: "provider_install_unavailable" });
    return mode.answer;
  }
  const store = await deps.store();
  const plan = PLAN_ID.test(id) ? await store.readProviderPlan(id) : null;
  if (plan === null) {
    audit({ action: "apply", target: route, user, reason: "provider_set_conflict" });
    return refusal(404, "plan-missing", CONFLICT_ANSWERS["plan-missing"].error);
  }
  if (!planMatches(plan, removal)) {
    audit({ action: "apply", target: plan.subject, user, reason: "provider_set_conflict" });
    return refusal(
      409,
      "plan-mismatch",
      removal === null
        ? "A removal plan is applied by DELETE /api/admin/providers/packages/<name>?plan=<id>."
        : `The plan is not a removal of ${removal}.`,
    );
  }
  const now = deps.now().toISOString();
  if (plan.expiresAt <= now) {
    audit({ action: "apply", target: plan.subject, user, reason: "provider_plan_expired" });
    return refusal(410, "plan-expired", CONFLICT_ANSWERS["plan-expired"].error);
  }
  if (storedInstallReport(plan).outcome !== "would-write") {
    audit({ action: "apply", target: plan.subject, user, reason: "provider_trial_refused" });
    return refusal(409, "trial-refused", "The plan's trial refused its set, so it cannot be applied.");
  }
  const set = storedSet({ ...plan, version: 0 });
  if ("status" in set) return set;
  try {
    const row = await store.applyProviderPlan({ id, author: user, now });
    audit({ action: "apply", target: row.subject, user, details: `version ${row.version} digest ${row.digest}` });
    const { version, digest, action, subject, author, createdAt } = row;
    return { status: 200, body: { version, digest, action, subject, author, createdAt } };
  } catch (error) {
    if (!(error instanceof ProviderSetConflict)) throw error;
    const answer = CONFLICT_ANSWERS[error.reason];
    audit({ action: "apply", target: plan.subject, user, reason: answer.audit });
    return refusal(answer.status, error.reason, answer.error);
  }
}

/**
 * DELETE /api/admin/providers/packages/[name]?plan=<id>: `name` is the short name after `@libredb/provider-`, so the
 * segment holds no slash; a name no provider package has is 400 `invalid-name` and no plan 400 `plan-required`.
 */
export async function removalAnswer(
  name: string,
  url: string,
  user: string,
  deps: ScreenDependencies,
): Promise<ScreenAnswer> {
  const route = "DELETE /api/admin/providers/packages/[name]";
  const mode = screenConfig();
  if ("answer" in mode) {
    audit({ action: "apply", target: route, user, reason: "provider_install_unavailable" });
    return mode.answer;
  }
  const removal = `${PACKAGE_PREFIX}${name}`;
  if (!isProviderPackageName(removal)) return refusal(400, "invalid-name", "The name is no provider package's.");
  const plan = new URL(url).searchParams.get("plan");
  if (plan === null) return refusal(400, "plan-required", "A removal is applied from its plan: ?plan=<id>.");
  return applyAnswer(plan, removal, user, route, deps);
}

/**
 * Every version, newest first, and the numbers of those whose row this version of Studio does not understand: one such
 * row keeps nobody from the versions beside it. `newest` is the highest version, 0 for none.
 */
async function everyVersion(store: ProviderSetStore, newest: number) {
  try {
    return { versions: await store.listProviderSetVersions(), unreadableVersions: [] };
  } catch (error) {
    if (!(error instanceof ProviderSetRowError)) throw error;
    const history = await store.readProviderSetHistory(newest);
    return {
      versions: history.flatMap((line) => ("row" in line ? [summaryOf(line.row)] : [])),
      unreadableVersions: history.flatMap((line) => ("row" in line ? [] : [line.version])),
    };
  }
}

/** GET /api/admin/providers/rollout; see the module's docblock. */
export async function rolloutAnswer(deps: ScreenDependencies): Promise<ScreenAnswer> {
  const mode = screenConfig();
  if ("answer" in mode) return mode.answer;
  const store = await deps.store();
  const row = await storedRow(() => store.readDesiredProviderSet());
  if (row !== null && "status" in row) return row;
  let expected: string | null = null;
  if (row !== null) {
    const set = storedSet(row);
    if ("status" in set) return set;
    // The reader admitted the row, so its digest is its document's.
    expected = set.packages.length === 0 && set.choice === null ? null : row.digest;
  }
  const now = deps.now().getTime();
  // Each row's failure is read back from its detail, which is answered no further.
  const replicas = (await store.listReplicas()).map((replica) => ({
    replica: replica.replica,
    runningVersion: replica.runningVersion,
    runningDigest: replica.runningDigest,
    state: replica.state,
    failure: answeredFailure(replicaFailure(replica), mode.config),
    bootedAt: replica.bootedAt,
    seenAt: replica.seenAt,
    recent: now - Date.parse(replica.seenAt) <= RECENT_REPLICA_MS,
  }));
  const desired = row === null ? null : summaryOf(row);
  return {
    status: 200,
    body: {
      desired,
      replicas,
      restartRequired: replicas.some(
        (replica) => replica.recent && replica.state !== "stopped" && replica.runningDigest !== expected,
      ),
      ...(await everyVersion(store, row?.version ?? 0)),
    },
  };
}

/** A package of the desired set that Studio ships, so this replica serves Studio's own and installs none. */
export interface BundledInSet {
  readonly name: string;
  /** The version the set pins. */
  readonly setVersion: string;
  /** The version Studio ships. */
  readonly bundledVersion: string;
  readonly bundledIsOlder: boolean;
}

/** The `install` member of GET /api/admin/providers. */
export type InstallStatus =
  | { readonly mode: "off"; readonly unavailable: InstallUnavailableReason }
  | {
      readonly mode: "store";
      readonly desired: ProviderSetVersionSummary | null;
      /** The newest version where it cannot be read, its row or its document; `desired` is null then. */
      readonly unreadable?: number;
      readonly served: { readonly version: number; readonly digest: string } | null;
      readonly failure: ProviderInstallFailure | null;
      /** Whether the desired set names no package, so a boot installs nothing for it. */
      readonly desiredIsEmpty: boolean;
      readonly bundledInSet: readonly BundledInSet[];
    };

/** The newest version and what it holds, both null for none, or the number of one that cannot be read. */
async function newestVersion(
  store: ProviderSetStore,
): Promise<
  | { readonly row: ProviderSetVersion; readonly set: SetVersionContent }
  | { readonly row: null; readonly set: null; readonly unreadable?: number }
> {
  try {
    const row = await store.readDesiredProviderSet();
    if (row === null) return { row, set: null };
    const read = readStoredSet(row);
    return Array.isArray(read) ? { row: null, set: null, unreadable: row.version } : { row, set: read.set };
  } catch (error) {
    if (!(error instanceof ProviderSetRowError)) throw error;
    return { row: null, set: null, unreadable: error.version };
  }
}

/** The `install` member of GET /api/admin/providers; see the module's docblock. */
export async function installStatus(deps: Pick<ScreenDependencies, "store" | "packageStates">): Promise<InstallStatus> {
  const unavailable = installUnavailable();
  if (unavailable !== null) return { mode: "off", unavailable };
  const outcome = providerInstallOutcome();
  if (outcome === null)
    throw new Error("The install status was asked for before the boot install recorded its outcome");
  const { row, set, ...unreadable } = await newestVersion(await deps.store());
  const shipped = bundledVersions(deps);
  return {
    mode: "store",
    desired: row === null ? null : summaryOf(row),
    ...unreadable,
    served: outcome.served === null ? null : { version: outcome.served.version, digest: outcome.served.digest },
    failure: answeredFailure(outcome.failure, providerInstallConfig() as ProviderInstallConfig),
    desiredIsEmpty: set?.packages.length === 0,
    bundledInSet: (set?.packages ?? []).flatMap(({ name, version }) => {
      const bundledVersion = shipped.get(name);
      if (bundledVersion === undefined) return [];
      const bundledIsOlder = compareVersions(bundledVersion, version) < 0;
      return [{ name, setVersion: version, bundledVersion, bundledIsOlder }];
    }),
  };
}
