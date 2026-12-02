/**
 * Qdrant's row of the editor language registry: its lines split out of the shared test
 * tests/unit/editor/editor-language-registry.test.ts, whose titles "a console request formats through formatConsole
 * bound to its own dialect" (describe "the formatters") and "the rows whose census states a console carry their console
 * languages, and no other row carries one" (describe "the console field") keep the rule over every console row. Each
 * title here is new and names Qdrant; the inputs and assertions are the lines it held there. Qdrant's switch removes
 * tests/unit/db/qdrant/ whole and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { formatConsole } from "@/lib/db/console/format";
import { EDITOR_LANGUAGES, formatterForLanguage } from "@/lib/db/editor-language";
import { QDRANT_CONSOLE, QDRANT_ROUTES } from "@/lib/db/providers/vector/qdrant/routes";

describe("the formatters", () => {
  test("a Qdrant console request formats through formatConsole bound to Qdrant's dialect", () => {
    const qdrant = 'POST /collections/docs/points/scroll\n{"limit":1,"with_payload":true}';
    expect(formatterForLanguage("qdrant")?.(qdrant)).toBe(formatConsole(QDRANT_CONSOLE, qdrant));
  });
});

describe("the console field", () => {
  test("the qdrant row carries Qdrant's console dialect and routes", () => {
    expect(EDITOR_LANGUAGES.qdrant.console?.spec).toBe(QDRANT_CONSOLE);
    expect(EDITOR_LANGUAGES.qdrant.console?.routes).toBe(QDRANT_ROUTES);
  });
});
