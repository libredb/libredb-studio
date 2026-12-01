/**
 * The order the built-in samples are listed in (src/lib/seed/sample-order.ts): distribution data, not engine knowledge,
 * stated by distribution/sample-order.json, so no package orders itself and core names no engine to order them.
 *
 * The first case reads planted values; the second reads the committed file, the sample table and the manifests of the
 * packages distribution/bundled-providers.json lists.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { readSampleOrder, SAMPLE_ORDER_FILE, SampleOrderError } from "@/lib/seed/sample-order";
import { SAMPLE_ORDER, SAMPLES } from "@/lib/seed/samples";
import { bundledProviderPackages } from "../../../scripts/bundled-providers";

const REPOSITORY_ROOT = path.resolve(import.meta.dir, "..", "..", "..");

describe("the sample order", () => {
  test("the sample order is one list of distinct engine ids, and anything else is refused by name", () => {
    expect(readSampleOrder({ engines: ["acmeone", "acmetwo"] })).toEqual(["acmeone", "acmetwo"]);
    expect(readSampleOrder({ engines: [] })).toEqual([]);
    expect(Object.isFrozen(readSampleOrder({ engines: ["acmeone"] }))).toBe(true);

    const refusals: [unknown, string][] = [
      [null, "it is not an object"],
      [["acmeone"], "it is not an object"],
      [{}, "it holds no engines list"],
      [{ engines: "acmeone" }, "it holds no engines list"],
      [{ engines: [], order: [] }, 'it holds the member "order", which a sample order has not'],
      [{ engines: ["acmeone", 7] }, "the entry at 1 is not an engine id"],
      [{ engines: ["Acme"] }, "the entry at 0 is not an engine id"],
      [{ engines: ["acmeone", "acmetwo", "acmeone"] }, 'the engine "acmeone" is listed twice, at 0 and at 2'],
    ];
    for (const [value, why] of refusals) {
      expect(() => readSampleOrder(value)).toThrow(SampleOrderError);
      expect(() => readSampleOrder(value)).toThrow(
        `${SAMPLE_ORDER_FILE} is not a sample order: ${why}. It holds one member, engines, a list of distinct engine ids.`,
      );
    }
  });

  test("the committed sample order lists every row of the sample table in the table's order and every sample a bundled package's manifest states", () => {
    const committed = readSampleOrder(JSON.parse(readFileSync(path.join(REPOSITORY_ROOT, SAMPLE_ORDER_FILE), "utf8")));
    expect(SAMPLE_ORDER).toEqual(committed);

    const rows = [...SAMPLES.keys()];
    expect(committed.filter((engine) => rows.includes(engine as never))).toEqual(rows);

    const listed = bundledProviderPackages(REPOSITORY_ROOT);
    if (!listed.ok) throw new Error(listed.refusal);
    const declared = listed.packages.flatMap((directory) => {
      const manifest = JSON.parse(
        readFileSync(path.join(REPOSITORY_ROOT, ...directory.split("/"), "libredb-provider.json"), "utf8"),
      ) as { engines: { id: string; sample?: unknown }[] };
      return manifest.engines.filter(({ sample }) => sample !== undefined).map(({ id }) => id);
    });
    for (const engine of declared) expect(committed).toContain(engine);
  });
});
