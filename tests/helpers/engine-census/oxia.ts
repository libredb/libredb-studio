import { unconnectedWithoutUser } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** oxia's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  // UNCONNECTED without a user, which core refuses (SB3-1.3): the constructor validates nothing and opens nothing; the
  // fields are read at connect, which no census reaches.
  connection: unconnectedWithoutUser("oxia"),
  // No kind has columns (consistency ruling 24): a shard and a key are listed and their Source read, and neither
  // declares `hasColumns` (SB2-7.1).
  columnKinds: [],
  // Both kinds have a source, JSON under the declared language (DECISIONS O13): a shard's answer and a key's
  // record, serialised by the provider.
  sourceDeclarations: ["shard/json", "key/json"],
  implementsReadObjectSource: true,
  declaredKindCount: 2,
  keyBrowserKind: "key",
  containerPathShapes: "absent",
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  resultPagination: false,
  testDataOffered: false,
  readOnlyEnforcedBefore: true,
  agentCredentialRefusal:
    "a password field and no user field: the Oxia provider refuses any user, so a pair cannot open",
  sendsStatementsToModel: false,
} satisfies EngineCensus;
