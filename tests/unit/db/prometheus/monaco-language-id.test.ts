/**
 * PromQL's editor language id is none the installed editor registers itself: describe "the installed editor's language
 * ids" > "a language id this repository registers itself is not one the installed editor registers (#1085)", moved out
 * of the shared test tests/isolated/monaco-language-ids.test.ts with its title, describe path and comment kept, as
 * tests/unit/db/etcd/monaco-language-id.test.ts moved etcd's. One input changed: the basic and rich languages that file
 * extracts from the installed editor are read here as the generated list of the editor's own languages, which that
 * file's "the generated list of the editor's own languages is every id the served bundle registers" holds to the
 * bundle's three places, and the controls `lua` and `pgsql` are read from the same list. The rule over the other custom
 * languages stays in that file on the Cypher, InfluxQL and console titles. Prometheus's switch ports or removes
 * tests/unit/db/prometheus/ and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { PROMQL_LANGUAGE_ID } from "@/lib/db/providers/timeseries/prometheus/editor-syntax";
import { MONACO_OWN_LANGUAGES } from "@/lib/editor/monaco-languages.generated";

describe("the installed editor's language ids", () => {
  test("a language id this repository registers itself is not one the installed editor registers (#1085)", () => {
    // `registerPromqlLanguage` returns early when its id is already registered, and the basic
    // contribution registers every id it ships at load time, before any `beforeMount` runs. An id
    // the bundle already had would leave Monaco's own tokenizer in charge, or none, and nothing on
    // screen would say so. The control is an id the bundle does ship, read through the same set.
    expect(MONACO_OWN_LANGUAGES).not.toContain(PROMQL_LANGUAGE_ID);
    expect(MONACO_OWN_LANGUAGES).toContain("lua");
    expect(MONACO_OWN_LANGUAGES).toContain("pgsql");
  });
});
