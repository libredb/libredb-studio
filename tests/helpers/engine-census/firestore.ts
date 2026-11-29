import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** firestore's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  // No field beyond UNCONNECTED: `census` is a well-formed project id, and the constructor reads no credential and
  // opens nothing; the credential is resolved at connect, which no census reaches.
  connection: unconnected("firestore"),
  // A collection's columns are `__name__` and the fields a 20-document sample shows; a document opens its Source tab.
  columnKinds: ["collection"],
  // The key-browser kind: a document opens in its Source tab as JSON (data, the REST document, its subcollections).
  sourceDeclarations: ["document/json"],
  implementsReadObjectSource: true,
  declaredKindCount: 2,
  keyBrowserKind: "document",
  // No container level at all: collections are object rows and deeper paths are Keys panel levels.
  containerPathShapes: "absent",
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  // One statement is one request, and its own `prepareQuery` hands the text on with `offset: 0`: a page is the
  // statement's own `.limit(n)` and `.startAfter(...)`, which the user writes (Firestore spec 3.4).
  resultPagination: false,
  testDataOffered: false,
  readOnlyEnforcedBefore: true,
  agentCredentialRefusal:
    "a password field and no user field: the service-account key is the whole credential, and a user is ignored",
  sendsStatementsToModel: false,
} satisfies EngineCensus;
