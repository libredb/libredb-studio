import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** netconf's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnected("netconf"),
  // first committed, which was a claim about `describeObject` rather than about the declaration
  // this census measures; see docs/providers/netconf.md section 6.3 for what each surface answers.
  columnKinds: ["node"],
  sourceDeclarations: ["node/plaintext", "key/xml"],
  implementsReadObjectSource: true,
  declaredKindCount: 2,
  keyBrowserKind: "key",
  // datastore and a module), which is the same shape the other absent engines are in.
  containerPathShapes: "absent",
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  resultPagination: false,
  testDataOffered: false,
  readOnlyEnforcedBefore: true,
  agentCredentialRefusal: null,
  sendsStatementsToModel: false,
} satisfies EngineCensus;
