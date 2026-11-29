import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** snowflake's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  // Sign-in is a programmatic access token, so the shared password is the token: a key-pair row without a key is
  // refused by core before the build. The constructor validates nothing and opens nothing; the account, the token and
  // the role are read at connect, which no census reaches.
  connection: { ...unconnected("snowflake"), authMethod: "pat" },
  // Ten kinds, columns on tables and views only, the two describe reads.
  columnKinds: ["table", "view"],
  // Every kind but a stage has a definition, in SQL: a view's text, and GET_DDL for the rest.
  sourceDeclarations: [
    "table/sql",
    "view/sql",
    "stream/sql",
    "task/sql",
    "sequence/sql",
    "file-format/sql",
    "pipe/sql",
    "function/sql",
    "procedure/sql",
  ],
  implementsReadObjectSource: true,
  declaredKindCount: 10,
  keyBrowserKind: null,
  // Two levels, the database and the schema, each path exactly as deep.
  containerPathShapes: "exact",
  // No operation: a kill would reach other users' statements from a shared connection.
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  // Off by decision, not by its prepareQuery: see DECLINED in tests/unit/db/result-pagination-capability.test.ts.
  resultPagination: false,
  // No test data: it would write on the warehouse, outside v1.
  testDataOffered: false,
  readOnlyEnforcedBefore: false,
  agentCredentialRefusal:
    "a user and a password, but the key-pair sign-in ignores the password and every statement runs as the connection's role, so the pair narrows no privilege",
  sendsStatementsToModel: true,
} satisfies EngineCensus;
