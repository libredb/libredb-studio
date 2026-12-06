import { describe, expect, test } from "bun:test";
import { executionUiFor } from "@/lib/db/execution-ui";
import { NO_CONNECTION_EXECUTION_UI } from "@/lib/db/execution-ui/no-connection";
import { OUTSIDE_THE_UNION, refusalOf, refusalThrownBy } from "../../../helpers/outside-the-union";

describe("execution UI registry census", () => {
  // The census of the legacy execution UI rows (one row per legacy engine, each its admitted declaration's commit
  // keyword and consent deadline read from the generated record, pairwise distinct, and each the commit keyword and
  // consent deadline its census module states) read the legacy engines, and left when LibreDB, the last of them, moved
  // into its provider package (#3182): the generated record holds no row, and M18a deletes it (backlog PP398). A package
  // engine's execution UI is its record's, read from its admitted manifest.

  test("executionUiFor answers no connection with its own spec", () => {
    expect(executionUiFor(undefined)).toBe(NO_CONNECTION_EXECUTION_UI);
    expect(NO_CONNECTION_EXECUTION_UI).toEqual({ commitKeyword: "COMMIT", consentDeadline: null });
    // Its type id half read a legacy engine's row, which no engine has since #3182 (PP398).
  });

  test.each(OUTSIDE_THE_UNION)("executionUiFor refuses %s by name", (_label, value) => {
    expect(refusalThrownBy(() => executionUiFor(value as string))).toEqual(refusalOf(value));
  });
});
