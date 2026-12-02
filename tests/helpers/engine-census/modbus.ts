import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** modbus's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnected("modbus"),
  // No kind declares columns: a point is one value, and what a read answers is a row per point rather
  // than a shape the tree can show under the point itself (#1723).
  columnKinds: [],
  // No kind carries a document. A point's definition is the line the user wrote in their own register
  // map, which is not the device's and is already in front of them (#1723).
  sourceDeclarations: [],
  // No kind carries a definition text: a point is a line in the user's own register map, which is a
  // connection field rather than something the device publishes (#1723).
  implementsReadObjectSource: false,
  declaredKindCount: 4,
  keyBrowserKind: null,
  // A container is one unit id, written as the number the map holds: nothing is prefixed and nothing
  // is derived (#1723).
  containerPathShapes: "prefixes",
  // The same: the encoder can build four read requests and the identification request, and nothing else
  // (#1723).
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  // A read carries the protocol's own limits, 125 registers or 2000 bits, and the answer is the whole of
  // what was asked for: there is no page two to ask for (#1723).
  resultPagination: false,
  // The same, and structurally: there is no code here that can build a write (#1723).
  testDataOffered: false,
  readOnlyEnforcedBefore: true,
  agentCredentialRefusal: "no password field: Modbus TCP defines no authentication",
  sendsStatementsToModel: false,
  // No count statement: Modbus has no request that counts anything, and the tree's counts are the
  // register map's own, which the provider already holds (#1723).
  tableCount: null,
  // No migration dialect: a register's meaning is the device vendor's, and no client writes it (#1723).
  migrationColumnGrammar: null,
  foreignKeyGrammar: "engine-has-no-foreign-key",
  modifiedColumn: {
    reason:
      "A Modbus register has no column definition anywhere: the device holds 16-bit words and single bits with no name, no type and no unit, and what gives them meaning is the register map the user wrote, so there is nothing a client could change here.",
  },
  transactionWrapper: false, // one JSON read request, not SQL text (`readsSqlText: false`), and no table DDL to wrap (the module's `tableDdl: "refused"`)
  // One JSON read request, not SQL: no SQL grammar is established for it (#1723).
  grammarCoverage: "default",
  // A read request is JSON, not SQL text.
  sqlTextCoverage: false,
  // No kind declares a write of any sort, and the absence is structural: the encoder names four
  // read function codes and device identification, and there is no code that can build a write.
  // A point is also not a thing to edit - what names it is the user's own register map (#1723).
  editableKinds: [],
  // No cancel either, and for a reason of its own: a read is one exchange at a time on a
  // connection this provider does not hold open, and Modbus has no request that stops one in
  // flight - the five requests MB-S1 allows are four reads and the identification read (#1723).
  cancelsStatements: false,
  egressGuarded: true,
  resultPaginationCase: {},
  containerPathCaller: "src/lib/db/providers/industrial/modbus/index.ts",
  budgetSentenceFiles: [],
  createTable: null,
  scriptReadingClass: null,
  keyScan: false,
  keyScanLevels: false,
  sslPanelWithheld: false,
  objectModelVariants: { "server level": "same", "agent profile": "same" },
  agentDialect: null,
  inlineEditTypeNames: "shared words",
  exportStandsAlone: "none",
  namedFunctions: {},
  connectionStringToggle: false,
  agentBoundaryFiles: ["src/lib/db/providers/industrial/modbus/agent-read.ts"],
  driverErrorRow: null,
  opensLocalFile: false,
  connectionStringFlagDisagrees: false,
  consentDeadline: null,
  fileAccessPosture: null,
  endsOpenQueryTransaction: false,
  declaredUnreadFields: [],
  sshTunnelRefusal: null,
  exportNonFinite: null,
  unservedAgentOffers: [],
  declaresInlineRowEdit: false,
  exportHooks: [],
  exportDdlOverrides: {},
  exportBinaryLiteral: "binaryStandardHex",
  sqlWritingModules: [],
  refusedConnectionFields: null,
  credentialWarningKinds: null,
  consoleRefusal: null,
  editorLanguage: null,
  // The register row's exemption, `^address$`, was accepted for the one protected name it reaches: the column a read
  // answers is the PDU register number, not a postal address.
  maskingExemptReach: ["address"],
  // The sentence the seed-only refusal renders for the field, written out whole.
  seedOnlyRefusals: {
    registerMap:
      "registerMap is Modbus only: no other engine's provider reads it, so this connection would be listed as carrying it and would not. Remove registerMap from this connection.",
  },
  fieldRuleBaseOverrides: null,
  groundingWalkScope: null,
  maintenanceExtension: null,
  commitKeyword: "COMMIT",
  grammarFunctionModule: null,
  wireCompatibleComposeServices: {},
} satisfies EngineCensus;
