/**
 * What the boot install of store mode decided for this process (./boot-install.ts): the set version it serves, if any,
 * and, when the desired set could not be installed, the explicit `install-failed` state: the digest that failed, each
 * rule and sentence, and what the replica serves instead, a lower set version found on disk or the bundled packages
 * alone. Never a silent state: every failure is logged once at error with all of it (`logInstallFailure`), and the
 * replica row says the same (./replica-report.ts).
 *
 * Boot admission refuses an adopted set whose lock it refuses as a whole as such a failure too (`refuseInstalledSet`,
 * read by src/lib/provider-host/boot.ts), and then admits the bundled directory alone.
 *
 * The outcome lives on `globalThis` under a registered symbol, since Next.js bundles the instrumentation apart from the
 * route handlers, which read it (`providerInstallOutcome`).
 */
import { logger } from "@/lib/logger";

/** One refusal of a failed install: Studio's rule id and its sentence. */
export interface InstallRefusalLine {
  readonly rule: string;
  readonly sentence: string;
}

/** A set version this process serves from the install directory. */
export interface ServedProviderSet {
  readonly version: number;
  readonly digest: string;
  readonly directory: string;
}

/** The desired set that could not be installed, and why. */
export interface ProviderInstallFailure {
  /** The desired set's digest, or null when the store could not be read. */
  readonly failedDigest: string | null;
  readonly refusals: readonly InstallRefusalLine[];
}

/** The boot install's outcome: the set served, null for the bundled packages alone, and the failure, if any. */
export interface ProviderInstallOutcome {
  /** When this process's boot install began, ISO-8601 UTC. */
  readonly bootedAt: string;
  readonly served: ServedProviderSet | null;
  readonly failure: ProviderInstallFailure | null;
}

const OUTCOME_KEY = Symbol.for("libredb-studio.provider-install-outcome");

type OutcomeHolder = { [OUTCOME_KEY]?: ProviderInstallOutcome };

/** Records `outcome` as this process's. */
export function recordProviderInstallOutcome(outcome: ProviderInstallOutcome): void {
  (globalThis as OutcomeHolder)[OUTCOME_KEY] = Object.freeze(outcome);
}

/** This process's outcome, or null when no boot install ran (off mode, or before it). */
export function providerInstallOutcome(): ProviderInstallOutcome | null {
  return (globalThis as OutcomeHolder)[OUTCOME_KEY] ?? null;
}

/** Test seam: forgets this process's outcome. */
export function forgetProviderInstallOutcome(): void {
  delete (globalThis as OutcomeHolder)[OUTCOME_KEY];
}

/** What a replica serves, in words: a set version or the bundled packages alone. */
export function servedSentence(served: ServedProviderSet | null): string {
  return served === null
    ? "the bundled provider packages alone"
    : `provider set version ${served.version} (${served.digest}) with the bundled provider packages`;
}

/** Logs `outcome`'s failure once at error: the digest that failed, each rule and sentence, and what is served instead. */
export function logInstallFailure(
  outcome: ProviderInstallOutcome & { readonly failure: ProviderInstallFailure },
): void {
  logger.error(
    `The desired provider set could not be installed, so this replica serves ${servedSentence(outcome.served)}`,
    undefined,
    {
      route: "provider-install",
      failedDigest: outcome.failure.failedDigest,
      refusals: outcome.failure.refusals.map(({ rule, sentence }) => `${rule}: ${sentence}`),
    },
  );
}

/**
 * Boot admission refused the lock of `directory`, the operator directory, as a whole, with `sentence`. When `directory`
 * is the set this process adopted, records and logs that as `install-directory-refused`, the bundled packages served
 * alone, and answers true, so admission goes on without it; otherwise answers false and changes nothing.
 */
export function refuseInstalledSet(directory: string | null, sentence: string): boolean {
  const outcome = providerInstallOutcome();
  if (outcome === null || outcome.served === null || outcome.served.directory !== directory) return false;
  const refused = {
    bootedAt: outcome.bootedAt,
    served: null,
    // A fallback refused keeps the desired set's failure before it: the digest that failed first, and every refusal.
    failure: {
      failedDigest: outcome.failure === null ? outcome.served.digest : outcome.failure.failedDigest,
      refusals: [
        ...(outcome.failure?.refusals ?? []),
        { rule: "install-directory-refused", sentence: `${directory}: ${sentence}` },
      ],
    },
  };
  recordProviderInstallOutcome(refused);
  logInstallFailure(refused);
  return true;
}
