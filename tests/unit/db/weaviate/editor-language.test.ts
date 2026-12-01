/**
 * Weaviate's row of the editor language registry: its lines split out of the shared test
 * tests/unit/editor/editor-language-registry.test.ts, whose titles "a console request formats through formatConsole
 * bound to its own dialect" (describe "the formatters") and "the rows whose census states a console carry their console
 * languages, and no other row carries one" (describe "the console field") keep the rule over every console row. Each
 * title here is new and names Weaviate; the inputs and assertions are the lines it held there. Weaviate's switch
 * removes tests/unit/db/weaviate/ whole and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { formatConsole } from "@/lib/db/console/format";
import { EDITOR_LANGUAGES, formatterForLanguage } from "@/lib/db/editor-language";
import { WEAVIATE_CONSOLE, WEAVIATE_ROUTES } from "@/lib/languages/weaviateapi/routes";

describe("the formatters", () => {
  test("a Weaviate console request formats through formatConsole bound to Weaviate's dialect", () => {
    const weaviate = 'POST /v1/search/Article/bm25\n{"query":"vector","limit":5}';
    expect(formatterForLanguage("weaviate")?.(weaviate)).toBe(formatConsole(WEAVIATE_CONSOLE, weaviate));
  });
});

describe("the console field", () => {
  test("the weaviate row carries Weaviate's console dialect and routes", () => {
    expect(EDITOR_LANGUAGES.weaviate.console?.spec).toBe(WEAVIATE_CONSOLE);
    expect(EDITOR_LANGUAGES.weaviate.console?.routes).toBe(WEAVIATE_ROUTES);
  });
});
