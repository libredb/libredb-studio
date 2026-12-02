/**
 * Milvus's console requests read by the console grammar: Milvus's describe moved out of the shared test
 * tests/unit/db/console/corpus.test.ts, with its title, describe path, inputs and assertion kept, and the corpus read
 * and the tally it reads copied. The nine requests of tests/fixtures/vector/corpus/milvus-requests.json are read
 * against Milvus's own dialect and route table (`MILVUS_CONSOLE`, `MILVUS_ROUTES`). The grammar's rules over one
 * corpus, on Bun and Node, stay in the shared test on the stand-in dialects. Milvus's switch removes
 * tests/unit/db/milvus/ whole and names this title in its case table.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MILVUS_CONSOLE, MILVUS_ROUTES } from "@/lib/db/providers/vector/milvus/routes";
import { type CorpusCase, type CorpusTable, corpusOutcomes } from "../../../helpers/console-corpus";

const milvusRequests = (
  JSON.parse(
    readFileSync(
      join(import.meta.dir, "..", "..", "..", "fixtures", "vector", "corpus", "milvus-requests.json"),
      "utf8",
    ),
  ) as { requests: { name: string; text: string }[] }
).requests;

const TABLES: Readonly<Record<string, CorpusTable>> = { milvus: { spec: MILVUS_CONSOLE, routes: MILVUS_ROUTES } };

const CASES: readonly CorpusCase[] = milvusRequests.map((request) => ({
  name: `milvus/${request.name}`,
  table: "milvus",
  text: request.text,
  full: true,
}));

const inBun = corpusOutcomes(TABLES, CASES);
const tally = (prefix: string) => {
  const counts: Record<string, number> = {};
  for (const entry of inBun.filter((item) => item.name.startsWith(prefix)))
    counts[entry.verdict] = (counts[entry.verdict] ?? 0) + 1;
  return counts;
};

describe("the Milvus requests", () => {
  test("all nine are accepted", () => {
    expect(milvusRequests.length).toBe(9);
    expect(tally("milvus/")).toEqual({ accepted: 9 });
  });
});
