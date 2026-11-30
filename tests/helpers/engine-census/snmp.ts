import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** snmp's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnected("snmp"),
  // Both kinds: a table's columns are the ones its entry declares in the bundled MIB modules, and a
  // scalar group's are its scalars, read from the same modules with no request to the agent.
  columnKinds: ["scalars", "table"],
  // No kind declares `hasSource`. SNMP's objects are values read from a numbered tree, and
  // there is no text behind one for a Source tab to show.
  sourceDeclarations: [],
  // SNMP (#1721): every kind it declares answers values read from a numbered tree, and there is no
  // text behind one, so it declares no source-bearing kind at all.
  implementsReadObjectSource: false,
  declaredKindCount: 2,
  keyBrowserKind: null,
  containerPathShapes: "absent",
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  resultPagination: false,
  testDataOffered: false,
  readOnlyEnforcedBefore: true,
  agentCredentialRefusal:
    "a password field and no user field: the community is the whole credential, and a user is ignored",
  sendsStatementsToModel: false,
} satisfies EngineCensus;
