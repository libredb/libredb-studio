/**
 * Milvus's row of the editor language registry: its lines split out of the shared test
 * tests/unit/editor/editor-language-registry.test.ts, whose titles "a console request formats through formatConsole
 * bound to its own dialect" (describe "the formatters") and the console rows' title of describe "the console field"
 * keep the rule over every console row. Each title here is new and names Milvus; the inputs and assertions are the
 * lines it held there. Milvus's switch removes tests/unit/db/milvus/ whole and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { formatConsole } from "@/lib/db/console/format";
import { EDITOR_LANGUAGES, formatterForLanguage } from "@/lib/db/editor-language";
import { MILVUS_CONSOLE, MILVUS_ROUTES } from "@/lib/db/providers/vector/milvus/routes";

describe("the formatters", () => {
  test("a Milvus console request formats through formatConsole bound to Milvus's dialect", () => {
    const milvus = 'POST /v2/vectordb/entities/query\n{"collectionName":"docs_int64","limit":10}';
    expect(formatterForLanguage("milvus")?.(milvus)).toBe(formatConsole(MILVUS_CONSOLE, milvus));
  });
});

describe("the console field", () => {
  test("the milvus row carries Milvus's console dialect and routes", () => {
    expect(EDITOR_LANGUAGES.milvus.console?.spec).toBe(MILVUS_CONSOLE);
    expect(EDITOR_LANGUAGES.milvus.console?.routes).toBe(MILVUS_ROUTES);
  });
});
