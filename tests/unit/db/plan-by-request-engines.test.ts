/**
 * The two repository packages whose plan is asked by request (the execute request field `plan`): BigQuery's dry run and
 * Firestore's plan rows. Each record is offered its declared format, and the run gate, which a plan asked by request
 * must pass without asking where its engine does not state that it runs nothing it plans (`PLAN_BY_REQUEST_REFUSAL` in
 * src/lib/api/run-confirmation.ts), admits a read of each and asks about a write. BigQuery states it
 * (`PlanOffer.background`), so its Explain button and live estimate price a write too, as 1.3.0 did; Firestore does not.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import type { ServerCatalog } from "@/lib/db/server-catalog";
import { confirmationVerdict } from "@/lib/editor/statement-analysis";
import { planOfferOf } from "@/lib/plan/server-plan";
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
      expect(planOfferOf(record)?.asked).toBe("request");
      expect(planOfferOf(record)?.background).toBe(id === "bigquery");
      expect(confirmationVerdict(read, readingOfRecord(record), "orders", undefined).decision).toBe("run");
      expect(confirmationVerdict(write, readingOfRecord(record), "orders", undefined).decision).not.toBe("run");
    },
  );
});
