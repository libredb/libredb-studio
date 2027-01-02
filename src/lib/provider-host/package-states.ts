/**
 * The state of each provider package boot admission read, admitted, not in use or refused, as an administrator reads it
 * (`GET /api/admin/providers`). Boot (./boot) records it once it installed the server's engine catalog.
 *
 * A state names the package only by what its lock entry gives: its name, version and engine ids, the digest its
 * lock entry pins and its lock entry's source, `local` or `registry`. Every other member is Studio's own: the directory, the state, the refusal's code and rule, both
 * members of Studio's closed lists (./provider-refusals), never the refusal's sentence or any other text of it, the
 * grant source boot's one grant rule decides by the directory, the names of the grant members a package engine's
 * grants loosen, never a value, the packages Studio's own file reserves one of its engine ids for (./reserved-engines),
 * and whether the package's verified listing holds a native addon, never a path. So no value read from a package's files
 * is in a state. Nor is which engines of an admitted package are in use: ./engine-choice holds that.
 *
 * The record lives in a global under a registered symbol, as ./package-directories keeps its own, so every bundled
 * copy of this module in one process, the instrumentation's and a route's, reads the one record. The module imports
 * nothing at run time.
 */

import type { ReservedEngine } from "./reserved-engines";

/** The grant members one engine's grants loosen, by name. */
export interface LoosenedEngineClaims {
  readonly engine: string;
  readonly claims: readonly string[];
}

/** One provider package boot admission read, and what became of it. */
export interface ProviderPackageState {
  /** The providers directory its lock is the lock of: Studio's bundled one or the operator's. */
  readonly directory: "bundled" | "operator";
  /** Its lock entry's name. */
  readonly name: string;
  /** Its lock entry's version. */
  readonly version: string;
  /** Its lock entry's engine ids, sorted. */
  readonly engines: readonly string[];
  /** The digest its lock entry pins, which the lock's read verified; null for a package the lock's read refused. */
  readonly digest: string | null;
  /** What became of it: `not-in-use` is a package that was checked and not imported, since none of its engines is in use. */
  readonly state: "admitted" | "not-in-use" | "refused";
  /** The code and rule it was refused with; null for any other package. */
  readonly refusal: { readonly code: string; readonly rule: string } | null;
  /** Its lock entry's source: `local`, or `registry` for a package the provider installer fetched and verified. */
  readonly source: "local" | "registry";
  /** Where its engines' grants come from: a bundled package's manifest, or an operator package's lock entry. */
  readonly grantSource: "manifest" | "lock";
  /** Each engine of an admitted package whose grants loosen a claim, with the members they loosen; empty otherwise. */
  readonly loosenedClaims: readonly LoosenedEngineClaims[];
  /**
   * Each engine id an admitted package of the operator's directory serves that is reserved for another package and that
   * its lock entry does not hand to it, with the packages it is reserved for; empty otherwise.
   */
  readonly reservedWithoutLine: readonly ReservedEngine[];
  /** Whether its verified listing holds a native addon, a `.node` file; null for a package the lock's read refused. */
  readonly nativeAddon: boolean | null;
}

const STATES_KEY = Symbol.for("libredb-studio.provider-package-states");

type StatesHolder = { [STATES_KEY]?: readonly ProviderPackageState[] };

/** Records the states of the packages boot admission read, frozen, replacing an earlier record. */
export function recordProviderPackageStates(states: readonly ProviderPackageState[]): void {
  (globalThis as StatesHolder)[STATES_KEY] = Object.freeze(
    states.map((state) =>
      Object.freeze({
        ...state,
        engines: Object.freeze([...state.engines]),
        refusal: state.refusal === null ? null : Object.freeze({ ...state.refusal }),
        loosenedClaims: Object.freeze(
          state.loosenedClaims.map(({ engine, claims }) =>
            Object.freeze({ engine, claims: Object.freeze([...claims]) }),
          ),
        ),
        reservedWithoutLine: Object.freeze(
          state.reservedWithoutLine.map(({ engine, reservedFor }) =>
            Object.freeze({ engine, reservedFor: Object.freeze([...reservedFor]) }),
          ),
        ),
      }),
    ),
  );
}

/**
 * The states boot admission recorded in this process.
 *
 * @throws {Error} When no boot recorded them: a process that ran no boot admission, or one whose boot did not install
 *   its catalog.
 */
export function providerPackageStates(): readonly ProviderPackageState[] {
  const recorded = (globalThis as StatesHolder)[STATES_KEY];
  if (recorded === undefined) {
    throw new Error("No boot admission recorded the provider packages' states in this process");
  }
  return recorded;
}

/** Test seam: forgets the record, as a new process would; a process never calls it. */
export function forgetProviderPackageStates(): void {
  delete (globalThis as StatesHolder)[STATES_KEY];
}
