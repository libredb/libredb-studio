/**
 * A run's read allowance as Studio's host hands it on `ctx.readAllowance` (the SDK's `ReadAllowance`), for the
 * package's tests: what the run spent before the call, and every charge the package makes of it.
 *
 * Studio's own ledger and its refusal are Studio's, held by its own tests; the package never constructs that refusal.
 * A test that holds how the package passes a refusal on hands `refusal`, a function that builds an error of a class
 * the test file declares, and asserts on that very object.
 */
import type { ReadAllowance } from "@libredb/provider-sdk/calls";

export class TestReadAllowance implements ReadAllowance {
  /** Every charge the package made, in order, in units. */
  readonly charges: number[] = [];
  private spentSoFar: number;
  private readonly refusal: (() => Error) | undefined;

  constructor(options: { readonly spent?: number; readonly refusal?: () => Error } = {}) {
    this.spentSoFar = options.spent ?? 0;
    this.refusal = options.refusal;
  }

  spent(): number {
    return this.spentSoFar;
  }

  /** Records the charge, or throws the test's refusal and spends nothing, as the host's ledger refuses a whole charge. */
  charge(units: number): void {
    if (!Number.isInteger(units) || units <= 0)
      throw new RangeError(`A charge of ${units} is no positive whole number.`);
    if (this.refusal !== undefined) throw this.refusal();
    this.charges.push(units);
    this.spentSoFar += units;
  }
}
