import { unconnectedWithoutUser } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** spark's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  // UNCONNECTED without a user, which core refuses: the constructor validates nothing and opens nothing; the host, the
  // token, the catalog and the namespace are read at connect, which no census reaches.
  connection: unconnectedWithoutUser("spark"),
  columnKinds: ["table", "view"],
  sourceDeclarations: ["table/sql", "view/sql"],
  implementsReadObjectSource: true,
  declaredKindCount: 3,
  keyBrowserKind: null,
  containerPathShapes: "exact",
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  resultPagination: false,
  testDataOffered: false,
  readOnlyEnforcedBefore: false,
  agentCredentialRefusal:
    "a password field and no user field: the Spark provider refuses any user, so a pair cannot open",
  sendsStatementsToModel: true,
} satisfies EngineCensus;
