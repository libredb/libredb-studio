import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** prometheus's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnected("prometheus"),
  // One kind has columns: a metric, whose columns are its label names, then `timestamp` and
  // `value` (#1085 4.2). Rule groups, rules, scrape pools and targets describe none.
  columnKinds: ["metric"],
  // Every kind has a source, and every source is JSON the provider serialises from the API's own
  // answer, under the `rendered` origin (#1085 4.4).
  sourceDeclarations: [
    "metric/json",
    "rule_group/json",
    "recording_rule/json",
    "alerting_rule/json",
    "scrape_pool/json",
    "target/json",
  ],
  implementsReadObjectSource: true,
  declaredKindCount: 6,
  keyBrowserKind: null,
  containerPathShapes: "absent",
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  resultPagination: false,
  testDataOffered: false,
  readOnlyEnforcedBefore: true,
  agentCredentialRefusal: null,
  sendsStatementsToModel: true,
} satisfies EngineCensus;
