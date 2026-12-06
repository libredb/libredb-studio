/**
 * The two repository packages whose plan is asked by request (the execute request field `plan`): BigQuery's dry run and
 * Firestore's plan rows. Each record is offered its declared format, and the run gate, which a plan asked by request
 * must pass without asking (`PLAN_BY_REQUEST_REFUSAL` in src/lib/api/run-confirmation.ts), admits a read of each and
 * asks about a write, so the Explain button and BigQuery's live estimate reach a read, and never a statement the gate
 * would confirm or refuse.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { getExplainStrategy } from "@/lib/explain";
import type { ServerCatalog } from "@/lib/db/server-catalog";
import { confirmationVerdict } from "@/lib/editor/statement-analysis";
import { readingOfRecord } from "@/lib/sql/dangerous-query";
import { composedCapabilities } from "../../helpers/generator-engine";
import { servingCommittedPackagesWithFunctions } from "../../helpers/committed-package-catalog";

let catalog: ServerCatalog;
beforeAll(async () => {
  catalog = await servingCommittedPackagesWithFunctions("provider-bigquery", "provider-firestore");
});

describe("the repository engines planned by request", () => {
  test.each([
    ["bigquery", "SELECT name FROM sales.orders", "DELETE FROM sales.orders WHERE true"],
    ["firestore", 'db.collection("users").where("age", ">", 21)', 'db.collection("users").doc("a").delete()'],
  ])(
    "%s is offered its plan by request, and the run gate admits a read and never a write without asking",
    (id, read, write) => {
      const record = catalog.engines.get(id);
      if (record === undefined) throw new Error(`the catalog serves no ${id}`);
      const capabilities = composedCapabilities(record);
      expect(record.offers.explain).toBe(true);
      expect(capabilities.supportsExplain).toBe(true);
      expect(getExplainStrategy(capabilities.explainFormat)?.planByRequest).toBe(true);
      expect(confirmationVerdict(read, readingOfRecord(record), "orders", undefined).decision).toBe("run");
      expect(confirmationVerdict(write, readingOfRecord(record), "orders", undefined).decision).not.toBe("run");
    },
  );
});
