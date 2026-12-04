/**
 * The address policy is proven on the Databend provider's own connect path: the Databend entry of
 * `tests/unit/db/http/egress-policy-providers.test.ts`, the census docs/SECURITY.md row 0.6 links, builds this provider.
 * The row states core's transports only, so this test holds that the census keeps building the provider.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "../../../..");
const EGRESS_TEST = "tests/unit/db/http/egress-policy-providers.test.ts";

describe("the egress row", () => {
  test("the address policy census builds the Databend provider", () => {
    const source = readFileSync(path.join(ROOT, EGRESS_TEST), "utf8");
    expect(source).toContain('["Databend", "databend", DatabendProvider]');
  });
});
