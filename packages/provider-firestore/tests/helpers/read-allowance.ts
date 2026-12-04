/**
 * A run's read allowance as Studio's host hands it on `ctx.readAllowance` (the SDK's `ReadAllowance`), for the
 * package's tests: a limit, what the run spent before the call, and every charge the package makes of it.
 *
 * Studio's own ledger and its refusal are Studio's, held by its own tests; the package never constructs that refusal.
 * This stand-in refuses a charge past the limit whole, spending nothing, with `AllowanceRefusal`, a class of this file
 * and of no package module, so a test holds that the package passes the host's refusal on as the very object.
 */
import type { ReadAllowance } from "@libredb/provider-sdk/calls";

/** The stand-in's refusal of a charge past the limit: no class of the package. */
export class AllowanceRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AllowanceRefusal";
  }
}

export class TestReadAllowance implements ReadAllowance {
  /** Every charge the package made, in order, in units. */
  readonly charges: number[] = [];
  private spentSoFar: number;

  constructor(
    readonly limit: number,
    options: { readonly spent?: number } = {},
  ) {
    this.spentSoFar = options.spent ?? 0;
  }

  spent(): number {
    return this.spentSoFar;
  }

  /** Records the charge, or refuses it whole and spends nothing when it would pass the limit. */
  charge(units: number): void {
    if (!Number.isInteger(units) || units <= 0)
      throw new RangeError(`A charge of ${units} is no positive whole number.`);
    if (this.spentSoFar + units > this.limit)
      throw new AllowanceRefusal(`${units} billed reads asked, ${this.limit - this.spentSoFar} left`);
    this.charges.push(units);
    this.spentSoFar += units;
  }
}
