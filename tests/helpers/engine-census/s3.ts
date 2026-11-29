import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** s3's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  // No field beyond UNCONNECTED: the constructor validates nothing and opens nothing; the fields are read at connect,
  // which no census reaches.
  connection: unconnected("s3"),
  // Neither kind has columns: a bucket and an object are listed and their Source read, and neither declares
  // `hasColumns`.
  columnKinds: [],
  // Both kinds have a source, JSON under the declared language: a bucket's parts and an object's metadata
  // and preview, serialised by the provider.
  sourceDeclarations: ["bucket/json", "object/json"],
  implementsReadObjectSource: true,
  declaredKindCount: 2,
  keyBrowserKind: "object",
  // No container level at all: buckets are object rows, so no path shape is declared.
  containerPathShapes: "absent",
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  // One AWS CLI subset command per run; the console pages with --starting-token, never with LIMIT and OFFSET.
  resultPagination: false,
  // No test data: v1 sends no write.
  testDataOffered: false,
  readOnlyEnforcedBefore: true,
  agentCredentialRefusal: null,
  sendsStatementsToModel: false,
} satisfies EngineCensus;
