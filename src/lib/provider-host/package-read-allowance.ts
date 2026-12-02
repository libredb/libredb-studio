/**
 * The billed-read allowance service a provider package's read-only execute is handed (`CallContext.readAllowance` of
 * `@libredb/provider-sdk/calls`), and the host's record of the refusals it raised.
 *
 * The service stands over the run's or the call's own ledger, `RunReadAllowance` in src/lib/db/read-allowance.ts, the one
 * a legacy provider is handed in its budget: `spent()` answers the ledger's figure, and `charge(units)` charges the
 * ledger under one fixed Studio phrase, `PACKAGE_READ_LABEL`, so the refusal's sentence is wholly core's and no package
 * text reaches it. A refusal the ledger raises is core's `ReadAllowanceExceededError`, which no package may construct
 * or raise as a kind; the service records it here by identity, with the sentence the ledger raised it with, and rethrows
 * the same object to the package, which passes it on unchanged. The package holds that object and may change its
 * members in place, so Studio answers a recorded refusal from this record (`studioFailureAnswer` in
 * src/lib/api/package-errors.ts), never from the object's members as they stand when it is answered, as it answers a
 * refusal of the socket egress service (./socket-egress-refusals.ts). Any other throw of the ledger, the `RangeError` of
 * units that are no positive whole number, passes unrecorded and is the package's own failure. The record holds each
 * object weakly, so a refusal nothing holds any more leaves it.
 */
import type { ReadAllowance } from "@libredb/provider-sdk/calls";
import { ReadAllowanceExceededError } from "@/lib/db/errors";
import type { RunReadAllowance } from "@/lib/db/read-allowance";

/** The words a package's charge is named by in the ledger's refusal: Studio's own, never the package's. */
const PACKAGE_READ_LABEL = "the provider package's read";

const raised = new WeakMap<object, string>();

/** Records `refusal`, raised by the ledger for a package's charge, with the sentence it holds now. */
function recordReadAllowanceRefusal(refusal: ReadAllowanceExceededError): void {
  raised.set(refusal, refusal.message);
}

/** The service over `ledger` a provider package's read-only execute is handed; see the module docblock. */
export function packageReadAllowance(ledger: RunReadAllowance): ReadAllowance {
  return Object.freeze({
    spent: () => ledger.spent(),
    charge(units: number): void {
      try {
        ledger.charge(units, PACKAGE_READ_LABEL);
      } catch (error) {
        if (error instanceof ReadAllowanceExceededError) recordReadAllowanceRefusal(error);
        throw error;
      }
    },
  });
}

/**
 * The answer of `error` where it is a refusal the service raised for a package's charge (`packageReadAllowance`): a
 * fresh `ReadAllowanceExceededError` in the sentence the ledger raised it with, not-sent by its class; `undefined` for
 * any other value.
 */
export function recordedReadAllowanceRefusal(error: unknown): ReadAllowanceExceededError | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const sentence = raised.get(error);
  if (sentence === undefined) return undefined;
  return new ReadAllowanceExceededError(sentence);
}
