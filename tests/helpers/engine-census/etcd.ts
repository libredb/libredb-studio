import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** etcd's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  // No field beyond UNCONNECTED (#1089 3.1): the provider validates nothing in its constructor, so its
  // declarations answer for this connection whatever it holds.
  connection: unconnected("etcd"),
  // One kind has columns: a key-prefix group, whose columns are the fixed shape of a `get` row (#1089 4.2).
  // Keys, members, leases, users and roles describe none.
  columnKinds: ["prefix"],
  // Every kind but the key-prefix group has a source, JSON under the declared language (#1089 4.4): a key's
  // value and metadata, and a member's, a lease's, a user's and a role's answer, serialised by the provider.
  sourceDeclarations: ["key/json", "member/json", "lease/json", "user/json", "role/json"],
  implementsReadObjectSource: true,
  declaredKindCount: 6,
  keyBrowserKind: "key",
  containerPathShapes: "absent",
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  resultPagination: false,
  testDataOffered: false,
  readOnlyEnforcedBefore: true,
  agentCredentialRefusal: null,
  sendsStatementsToModel: false,
} satisfies EngineCensus;
