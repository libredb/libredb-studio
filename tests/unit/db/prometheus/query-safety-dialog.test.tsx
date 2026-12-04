/**
 * PromQL under the confirmation gate: the block "PromQL is never read as SQL (#1085, section 2)" of describe
 * "isDangerousQuery" in the shared test tests/components/QuerySafetyDialog.test.tsx, its two tables moved whole with
 * their titles, describe path, inputs, assertions and comments kept, so each printed title is the one it had. The block
 * reads only the gate by type, the generators and the provider's own capabilities, so no dialog harness is copied. The
 * rule over every engine whose text is not SQL, that its row reads the text and the dialect-less SQL reading of the
 * same text still asks, stays in that file on the InfluxQL block of the same describe. Prometheus's switch ports or
 * removes tests/unit/db/prometheus/ and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { PrometheusProvider } from "@/lib/db/providers/timeseries/prometheus/index";
import { generateSelectQuery, generateTableQuery } from "@/lib/query-generators";
import { isDangerousQuery } from "../../../helpers/browser-gate-by-type";
import { generatorEngine } from "../../../helpers/generator-engine";

describe("isDangerousQuery", () => {
  // ── PromQL is never read as SQL (#1085, section 2) ───────────────────────
  //
  // A PromQL expression can start with a metric name, and the name is the server's data: a
  // recording rule or an exporter may legally call a metric `update`, `delete` or `drop`.
  // Read as SQL, the selector the tree runs for such a metric was a DELETE or an UPDATE, so
  // the dialog asked, and sent the text for AI analysis, before an expression whose only
  // destination is the provider's query endpoint, which cannot write. The capabilities are
  // the provider's own, so the text below is exactly what a click in the tree and "Generate
  // Query" put in the editor. Each negative is paired with the dialect-less SQL reading of
  // the same text, the grammar prometheus text used to be read under, which must still ask.

  const prometheusCapabilities = new PrometheusProvider({
    id: "prometheus-gate",
    name: "Prometheus",
    type: "prometheus",
    host: "localhost",
    createdAt: new Date(0),
  }).getCapabilities();

  test.each<[string]>([
    ["update"],
    ["delete"],
    ["drop"],
    ["alter"],
    ["truncate"],
    ["grant"],
    ["revoke"],
    ["Update"],
    ["DROP"],
  ])("does not prompt when the tree runs a metric named %s on prometheus", (name) => {
    const click = generateTableQuery([name], generatorEngine("prometheus"), prometheusCapabilities);
    const buffer = generateSelectQuery([name], [], generatorEngine("prometheus"), prometheusCapabilities);
    // The premise: the click runs the bare name, and both texts read as a write under SQL.
    expect(click).toBe(name);
    expect(isDangerousQuery(click)).toBe(true);
    expect(isDangerousQuery(buffer)).toBe(true);

    expect(isDangerousQuery(click, "prometheus")).toBe(false);
    expect(isDangerousQuery(buffer, "prometheus")).toBe(false);
  });

  test.each<[string, string]>([
    ["a selector with a matcher", 'delete{job="x"}'],
    ["a recording-rule name", "drop:rate5m"],
    ["a selector with an offset", "update offset 5m"],
    ["arithmetic on such a metric", "delete / 2"],
    ["label names that spell UPDATE ... SET", 'x{update="a", set="b"}'],
    ["a grouping by the same two labels", "sum by (update, set) (x)"],
  ])("does not prompt for %s on prometheus", (_label, query) => {
    expect(isDangerousQuery(query)).toBe(true);
    expect(isDangerousQuery(query, "prometheus")).toBe(false);
  });
});
