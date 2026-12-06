import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { ExecutionProfileError, UnknownProviderError } from "@/lib/db/errors";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { assertStatementsReviewed } from "@/lib/db/statement-review";
import { unknownTypeSentence } from "@/lib/db/type-id";
import type { DatabaseType } from "@/lib/types";
import { publishedServerCatalog } from "../../helpers/planted-client-catalog";
import { nonEmptySubjects } from "../../helpers/served-subjects";

/**
 * The one core assertion every agent and MCP statement gate reads: an engine whose record does not grant agent
 * execution (Studio's review record, each engine's row of the grant register) is refused by name, whatever its provider
 * implements. Both sets are read from the published catalog's records, never written here, so an engine added to either
 * side is measured without an edit to this file.
 */
const PUBLISHED = publishedServerCatalog();
const PUBLISHED_RECORDS = [...PUBLISHED.engines.values()];
const REVIEWED = nonEmptySubjects(
  "the published engines granted agent execution",
  PUBLISHED_RECORDS.filter(({ grants }) => grants.agentExecution).map(({ id }) => id),
);
const UNREVIEWED = nonEmptySubjects(
  "the published engines not granted agent execution",
  PUBLISHED_RECORDS.filter(({ grants }) => !grants.agentExecution).map(({ id }) => id),
);

/** Settles a call and answers what it threw, or `null`, so the refusal is asserted after it settles. */
function thrownBy(call: () => void): unknown {
  try {
    call();
    return null;
  } catch (error) {
    return error;
  }
}

describe("the review record of agent and MCP statements", () => {
  beforeAll(() => installServerCatalog(PUBLISHED));
  afterAll(forgetServerCatalog);

  test("admits every engine on the review record", () => {
    for (const type of REVIEWED)
      expect({ type, thrown: thrownBy(() => assertStatementsReviewed(type)) }).toEqual({ type, thrown: null });
  });

  test("refuses by name, with a deny code of its own, every published engine the record does not list", () => {
    for (const type of UNREVIEWED) {
      const error = thrownBy(() => assertStatementsReviewed(type));
      expect(error).toBeInstanceOf(ExecutionProfileError);
      expect((error as ExecutionProfileError).reasonCode).toBe("PROFILE_ENGINE_NOT_REVIEWED");
      expect((error as ExecutionProfileError).message).toBe(
        `Provider type "${type}" is not on the review record of engines that run agent and MCP statements, so no statement is sent on it, whatever its provider implements`,
      );
    }
  });

  test("refuses a string that is not a type id by name before the record is read", () => {
    const error = thrownBy(() => assertStatementsReviewed("acmefoo" as DatabaseType));
    expect(error).toBeInstanceOf(UnknownProviderError);
    expect((error as UnknownProviderError).message).toBe(unknownTypeSentence("acmefoo"));
    expect((error as UnknownProviderError).typeId).toBe("acmefoo");
  });
});
