/**
 * Prometheus's wire-compatible relative: describe "wire-compatibility registry" > "VictoriaMetrics is a Prometheus
 * relative, recorded at the tier its gate-4 probe measured", moved out of the shared test
 * tests/unit/db/compatibility.test.ts with its title, describe path, inputs, assertions and comments kept. The rules
 * over every registry entry (a probed version, a known tier, a compose service) stay in that file. Prometheus's switch
 * ports or removes tests/unit/db/prometheus/ and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { compatibleEnginesFor, SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";

describe("wire-compatibility registry", () => {
  test("VictoriaMetrics is a Prometheus relative, recorded at the tier its gate-4 probe measured", () => {
    // Probed 2026-09-23 against `victoriametrics/victoria-metrics:v1.152.0`, a single node scraping
    // the compose fixture's targets, through `createDatabaseProvider({ type: "prometheus" })`, with
    // Prometheus 3.13.3 probed in the same pass as the baseline (#1085 section 7, #424 Phase 6). A
    // surface counted as answered only where it passed AND held data wherever Prometheus did, the
    // ScyllaDB rule, so an empty folder is not a folder that works, nor is a monitoring read or an
    // object count with a failed panel or count, and by that rule 20 of the 36 surfaces outside the
    // editor that the baseline answered answer here. The advertised 2.24.0 is in the probed version and in no caveat,
    // because the overview, the one panel that shows a version, fails there. The relative is
    // claimed for PromQL only: nothing written in MetricsQL, its own query language, was measured.
    expect(SHIPPED_DATABASE_TYPES).toContain("prometheus");
    const relatives = compatibleEnginesFor("prometheus");
    expect(relatives.map((engine) => engine.name)).toEqual(["VictoriaMetrics"]);
    const victoria = relatives[0];
    expect(victoria?.via).toBe("prometheus");
    expect(victoria?.tier).toBe("partial");
    expect(victoria?.probedVersion).toBe("VictoriaMetrics v1.152.0 (advertises Prometheus 2.24.0)");
    // One pin per caveat the probe earned, so a caveat cannot be dropped or reworded away silently.
    const caveats = victoria?.caveats.join(" ") ?? "";
    expect(caveats).toContain("unsupported path requested");
    expect(caveats).toContain("does not serve the path");
    // The Tables tab lists up to fifty there too, since the TSDB read sends topN beside limit.
    expect(caveats).not.toContain("its own top ten");
    expect(caveats).toContain("shows its type and help");
    expect(caveats).toContain("has no scrapeInterval or scrapeTimeout");
    expect(caveats).toContain("1970-01-01T00:00:00Z");
    expect(caveats).toContain("-vmalert.proxyURL");
    expect(caveats).toContain("empty vector");
    expect(caveats).toContain("31 points");
    expect(caveats).toContain("PromQL info");
    // A metadata entry, a target and the TSDB status each lack a member Prometheus sends, and each
    // is read without it, so the Tables tab, a metric's Source tab and the Targets folder answer.
    // The message shown for a path the server does not serve says so as the server's own answer, and
    // no longer offers a proxy, a login page or that server as its possible causes. None of those old
    // claims may come back.
    expect(caveats).toContain("rather than a server that cannot be reached");
    for (const resolved of [
      "among the causes it offers",
      "Tables tab of the monitoring dashboard fails",
      "Source tab fails",
      "Targets folder fails",
      "suggests a proxy or a login page",
      "expected text at",
      "expected an object at",
    ]) {
      expect(caveats).not.toContain(resolved);
    }
  });
});
