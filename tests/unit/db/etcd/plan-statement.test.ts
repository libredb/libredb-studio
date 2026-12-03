/**
 * etcd's plan statement case: describe "the drafted statement is read out of the closing prose" > "a command fenced as
 * etcd is the deliverable of an etcd run, and of no other engine's", moved out of the shared test
 * tests/unit/lib/agent/plan-statement.test.ts with its title, describe path, inputs, assertions and comment kept, and
 * the file-local `otherCodeEngine` it reads copied (it names etcd here as the subject it excludes). The rules over every
 * engine stay in that file: the other engines' fenced deliverables and "a command in a language that is no SQL is
 * declined the same way: the reader speaks SQL". etcd's switch removes tests/unit/db/etcd/ whole and names each title
 * here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { readPlanStatement } from "@/lib/agent/plan-draft";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { codeStatementLanguageRow } from "@/lib/db/destructive-commands";
import { servedEngineRecord } from "@/lib/db/server-catalog";
import type { DatabaseType } from "@/lib/types";
import { BUNDLED_FENCE_TAGS, bundledDraftConnection } from "../../../helpers/bundled-fence-tags";

/**
 * An engine other than etcd whose statements are a code language of Studio's and whose record holds a statement
 * grammar, read at run time so the etcd fence case is held by whichever such engine ships, throwing when none is left.
 */
function otherCodeEngine(): DatabaseType {
  const found = SHIPPED_DATABASE_TYPES.find(
    (type) =>
      type !== "etcd" && codeStatementLanguageRow(type) !== null && servedEngineRecord(type).statementGrammar !== null,
  );
  if (found === undefined)
    throw new Error("no shipped engine but etcd speaks a code language under a statement grammar");
  return found;
}

describe("the drafted statement is read out of the closing prose", () => {
  /*
    #1089. An etcd run fences its command as ```etcd, the connection's type-id, and that block is its
    deliverable; the shell tags a model might write instead name no engine (fence-tags.ts).
  */
  test("a command fenced as etcd is the deliverable of an etcd run, and of no other engine's", () => {
    const command = "get /app/config/ --prefix --limit=50";
    const etcd = ["```etcd", command, "```"].join("\n");

    expect(readPlanStatement(etcd, BUNDLED_FENCE_TAGS, bundledDraftConnection("etcd"))).toEqual({
      kind: "statement",
      sql: command,
      tag: "etcd",
    });
    expect(readPlanStatement(etcd, BUNDLED_FENCE_TAGS, bundledDraftConnection(otherCodeEngine()))).toEqual({
      kind: "absent",
    });
  });
});
