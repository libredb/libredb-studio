/**
 * InfluxDB's and InfluxDB 3's credential warning rows: describe "the influxdb rows" moved out of the shared test
 * tests/unit/lib/db/credential-warnings.test.ts with its title, inputs and assertions kept. The rules over every row
 * stay in that file on the synthetic pair and no-secret entries and on the census of every declaring engine. The pair's
 * switch ports or removes tests/unit/db/influxdb/ and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { CREDENTIAL_WARNINGS } from "@/lib/db/credential-warnings";

describe("the influxdb rows", () => {
  test("influxdb and influxdb3 each declare one no-secret entry (InfluxDB spec E12)", () => {
    const record: Readonly<Record<string, readonly { readonly kind: string }[] | undefined>> = CREDENTIAL_WARNINGS;
    expect(record.influxdb?.map((entry) => entry.kind)).toEqual(["no-secret"]);
    expect(record.influxdb3?.map((entry) => entry.kind)).toEqual(["no-secret"]);
  });
});
