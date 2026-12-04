/**
 * InfluxQL's editor language id is none the installed editor registers itself: describe "the installed editor's
 * language ids" > "no id the installed editor registers is influxql, so the InfluxQL language's tokens provider is the
 * one in charge (InfluxDB spec 6.7)", moved out of the shared test tests/isolated/monaco-language-ids.test.ts with its
 * title, describe path and comment kept, as PromQL's title was moved before Prometheus's switch. One input changed: the
 * basic, rich and core languages that file extracts from the installed editor are read here as the generated list of
 * the editor's own languages, which that file's "the generated list of the editor's own languages is every id the
 * served bundle registers" holds to the bundle's three places, and the control `sql` is read from the same list. The
 * rule over the other custom languages stays in that file on the Cypher and console titles. The pair's switch ports or
 * removes tests/unit/db/influxdb/ and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { INFLUXQL_LANGUAGE_ID } from "@/lib/db/providers/timeseries/influxdb/influxql-editor-syntax";
import { MONACO_OWN_LANGUAGES } from "@/lib/editor/monaco-languages.generated";

describe("the installed editor's language ids", () => {
  test("no id the installed editor registers is influxql, so the InfluxQL language's tokens provider is the one in charge (InfluxDB spec 6.7)", () => {
    // `registerInfluxqlLanguage` returns early when its id is already registered, as `registerCypherLanguage`
    // does. MEASURED on 0.57.0, 2026-10-04: `grep -rl -i influxql node_modules/monaco-editor/min` finds 0 files.
    // The control is an id the same list does hold.
    expect(INFLUXQL_LANGUAGE_ID).toBe("influxql");
    expect(MONACO_OWN_LANGUAGES).not.toContain(INFLUXQL_LANGUAGE_ID);
    expect(MONACO_OWN_LANGUAGES).toContain("sql");
  });
});
