/**
 * Redis's confirmation reader refusing a second command: the Redis row of the case table in the shared test
 * tests/api/db/statement-analyze.test.ts ("C3, a second Redis command"), whose route harness reached Redis's reader only
 * because the governed connection was a Redis one. The text, the caret and the expected answer are kept; the assertion
 * is now made on the analysis the route answers (`analyzeStatement`) over Redis's own record and its provider's
 * capabilities, built without connecting as the route builds them. The rule over every engine stays in that file, held
 * on the stand-in record's confirmation reader: a refusal is answered 200 with its decision, and no provider connects.
 * Redis's switch removes tests/unit/db/redis/ whole and names this title in its case table.
 */
import { describe, expect, test } from "bun:test";
import { createDatabaseProvider } from "@/lib/db/factory";
import { servedEngineRecord } from "@/lib/db/server-catalog";
import { analyzeStatement } from "@/lib/editor/statement-analysis";
import { editorLanguageOf } from "@/lib/editor/tab-language";
import { readingOfRecord } from "@/lib/sql/dangerous-query";
import { censusConnection } from "../../../helpers/census-connection";

const REDIS_SECOND_COMMAND =
  'Line 2 holds a second command, which begins with "DEL": each line is one Redis command, and Studio runs one command per run. Select the line to run it, and the editor sends the selection. A command continues onto the next line only inside a quoted argument or an unfinished JSON command.';

describe("POST /api/db/statement/analyze under governance, on the connections granted to the caller", () => {
  test("C3: a second Redis command is refused by Redis's confirmation reader in its own sentence, with the whole text as its range", async () => {
    const capabilities = (await createDatabaseProvider(censusConnection("redis"))).getCapabilities();
    const text = "GET a\nDEL b";

    const analysis = analyzeStatement({
      text,
      selection: { start: 10, end: 10 },
      cursor: 10,
      reading: readingOfRecord(servedEngineRecord("redis")),
      capabilities,
      editorLanguage: editorLanguageOf(capabilities),
      connectionName: "orders-redis",
    });

    expect(analysis).toEqual({
      decision: "refuse",
      statement: text,
      range: { start: 0, end: 11 },
      refusal: REDIS_SECOND_COMMAND,
    });
  });
});
