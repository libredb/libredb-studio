/**
 * Prometheus's fence tags: describe "fenceTagEngine" > "promql names prometheus, the agent's name for the PromQL language
 * Prometheus runs" and "promql is a language tag that still names one engine, because one type-id runs PromQL", moved
 * out of the shared test tests/unit/lib/sql/fence-tags.test.ts with their titles, describe path, inputs, assertions and
 * comments kept. The rules over every engine's fence tags stay in that file: each legacy engine's id names itself, and a
 * language tag one type-id runs names that engine on the Cypher and InfluxQL titles. Prometheus's switch ports or
 * removes tests/unit/db/prometheus/ and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { fenceTagEngine, isQueryFenceTag } from "@/lib/sql/fence-tags";
import { BUNDLED_FENCE_TAGS } from "../../../helpers/bundled-fence-tags";

describe("fenceTagEngine", () => {
  test("promql names prometheus, the agent's name for the PromQL language Prometheus runs", () => {
    expect(fenceTagEngine("promql", BUNDLED_FENCE_TAGS)).toBe("prometheus");
    expect(isQueryFenceTag("promql", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("prometheus", BUNDLED_FENCE_TAGS)).toBe("prometheus");
  });

  test("promql is a language tag that still names one engine, because one type-id runs PromQL", () => {
    // An alias names the type-id a block's text runs on, not a product: `mariadb` names `mysql`.
    // Every PromQL server this product reaches, VictoriaMetrics
    // included, connects through `prometheus` (#1085), so a ```promql block on any other
    // connection was written for another engine. Naming none would let it pass there as the run's
    // deliverable, the `mysql`-on-PostgreSQL case `fenceTagEngine` exists to catch.
    expect(fenceTagEngine("promql", BUNDLED_FENCE_TAGS)).toBe("prometheus");
    // Naming an engine does not stop the block holding a query, so the editor is still offered it.
    expect(isQueryFenceTag("promql", BUNDLED_FENCE_TAGS)).toBe(true);
    // The control: the canonical tag names the same engine, so the two spellings cannot disagree.
    expect(isQueryFenceTag("prometheus", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("prometheus", BUNDLED_FENCE_TAGS)).toBe("prometheus");
  });
});
