import { describe, expect, test } from "bun:test";
import { splitMaskedColumns } from "@/lib/db/masking-exemption";
import { DEFAULT_MASKING_CONFIG } from "@/lib/data-masking";

/**
 * THE DEFECT THIS FILE HOLDS: a result column whose NAME a built-in rule protects, but which an
 * engine's record says carries no personal data, was drawn by the grid as `********`.
 *
 * `builtin-address` matches a column by NAME, so a column called `address` that holds a register
 * number reads as a postal address and is starred out, the one value the request was about. The
 * exemption an engine's record grants (`maskingExemptColumns`) takes that column out of the
 * masked set; `splitMaskedColumns` is the one place the grid asks.
 *
 * WHY THIS LAYER AND NOT THE PROVIDER'S. Masking happens in the browser; the provider hands back
 * the raw column. So no integration test or live check can hold this fact: there is nothing
 * wrong at that layer to hold. This is the layer where the decision is made.
 *
 * The columns and the declaration here are planted: an engine's own read, answered by its real
 * provider, lives in that engine's own test files.
 */

/** The columns a planted read answers: one a built-in rule protects by name, and one no rule names. */
const FIELDS: readonly string[] = ["address", "value"];

/** The declaration a planted engine's record grants for its `address` column, with the reason the header shows. */
const DECLARED = Object.freeze({
  column: "^address$",
  reason: "The register number this read answered for, not a postal address.",
});

describe("a declared masking exemption in the grid", () => {
  test("a declared exemption leaves its column open", () => {
    const { masked, exempt } = splitMaskedColumns(FIELDS, DEFAULT_MASKING_CONFIG, DECLARED);

    expect({ masked: masked.has("address"), exempt: exempt.get("address") }).toEqual({
      masked: false,
      exempt: DECLARED.reason,
    });
  });

  /**
   * THE REJECTED FIX, held shut.
   *
   * The cheap way to stop a register number being starred out is to take `address` out of the
   * Address rule. It would work for the exempting engine and it would quietly stop masking a real
   * `customers.address` on every other connection, and the cost of that is not measurable in
   * this repository, because what the rule protects is in the user's own schema.
   *
   * So this case passes no declaration: it asks what the rules do when no engine has spoken, and
   * the answer must still be "masked". It is not a canary for the exemption (the case above is),
   * it is the guard on the door the exemption was built to avoid.
   */
  test("with no declaration the same column is still masked", () => {
    const { masked, exempt } = splitMaskedColumns(FIELDS, DEFAULT_MASKING_CONFIG, undefined);

    expect({ masked: masked.has("address"), exempt: exempt.size }).toEqual({ masked: true, exempt: 0 });
  });

  test("it exempts, it never adds: a column the declaration does not name stays masked", () => {
    // A result that happened to carry another column the rules protect is still masked: the declaration takes the
    // engine's own column out, it does not open the engine up.
    const { masked, exempt } = splitMaskedColumns([...FIELDS, "email"], DEFAULT_MASKING_CONFIG, DECLARED);

    expect({ email: masked.has("email"), exemptEmail: exempt.has("email") }).toEqual({
      email: true,
      exemptEmail: false,
    });
  });
});
