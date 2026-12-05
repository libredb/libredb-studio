/**
 * Canonical Phase 1 operation descriptors (#328, epic #325; extended by #330 T3,
 * B27 and #414).
 *
 * Every operation is a read: the bounded read, plan inspection, plan execution and
 * table profiling on SQL; the curated operational reading and the provider's schema
 * read, which name no statement at all; the kubectl read and the two curated
 * cluster readings on Kubernetes; and the statement read of each other language.
 * The set was pinned at THREE
 * by epic #325 and reopened by #330 T3, which is why the profile carries that
 * reversal in its own comment rather than arriving as though the number had never
 * been a decision, and every operation added since carries its own reason the same
 * way. A language's statement read has an id of its own, so the SQL contract stays
 * what it was.
 *
 * Plan inspection and plan execution are DISTINCT descriptors whose
 * ids are derived from the explain seam's modes (`ExplainMode`,
 * src/lib/explain) — renaming a mode breaks these ids at compile time — and
 * the executing variant is default-denied because EXPLAIN ANALYZE runs the
 * statement (epic #325 product decision).
 */

import type { StatementLanguageData } from "@libredb/provider-sdk/manifest";
import { z } from "zod";
import type { ExplainMode } from "@/lib/explain";
import { OperationRegistry } from "./registry";
import { declaredLanguageReadDescriptor } from "./declared-language-read";
import { servedLanguageAdmission, servedLanguageData } from "./served-language-data";
import { libredbkvAgentReadInput } from "./libredbkv-admission";
import { agentPlanExecutionSqlInput, agentQueryReadSqlInput, agentReadSqlInput } from "./statement-guard";
import type { RegistrableOperationDescriptor } from "./types";

type ExplainOperationId = `sql.explain.${ExplainMode}`;
const PLAN_INSPECTION_ID: ExplainOperationId = "sql.explain.estimate";
const PLAN_EXECUTION_ID: ExplainOperationId = "sql.explain.analyze";

/**
 * Verification markers cite the boundary pinned by issue #328 / epic #325 and
 * implemented by this milestone's execution profiles: the database engine, not
 * a parser, rejects anything but a bounded read through the agent path.
 */
const BOUNDED_READ_BOUNDARY =
  "PostgreSQL: single statement inside BEGIN READ ONLY with transaction-local timeout, rolled back and released, " +
  "as a least-privilege role verified at open — the transaction alone does not stop server-side file access or " +
  "program execution (COPY TO PROGRAM), only the role does; " +
  "SQLite: separate read-only open governing the target file (no file creation), plus PRAGMA query_only " +
  "re-asserted and verified before every statement to refuse writes to other files (VACUUM INTO)";

export const sqlQueryReadDescriptor: RegistrableOperationDescriptor = {
  id: "sql.query.read",
  riskClass: 1,
  accessLevel: "data-read",
  requiredCapabilities: [],
  resourceCost: "heavy",
  supportsDryRun: false,
  requiresApproval: false,
  modelStatement: true,
  // The read input, plus the admission only a composed catalog read carries (`admitComposedStatement`).
  inputSchema: agentQueryReadSqlInput,
  verification: {
    reviewedBy: "issue #328 acceptance bar (epic #325 product decisions)",
    boundary: BOUNDED_READ_BOUNDARY,
    verifiedOn: "2026-08-10",
  },
};

/**
 * Estimating plan inspection.
 *
 * It requires NO provider capability, and that is a correction rather than a
 * relaxation. `supportsExplain` is the EDITOR's capability: it is what decides
 * whether the Explain button and tab are rendered and which strategy module in
 * `src/lib/explain` reads the result. The agent's plan path does not go through
 * any of that. `composed-sql.ts` says so in its own header: the editor's PostgreSQL
 * strategy is deliberately not reused here, because it is chosen by a capability the
 * editor's provider measures and can emit the EXECUTING form. The agent composes its
 * own estimating form per dialect, and
 * `composeEstimatingExplain` REFUSES a dialect it has not verified
 * (`UNSUPPORTED_DIALECT`) before this descriptor is ever resolved, so the real gate
 * was never this line.
 *
 * Keeping it here denied the one engine where the two facts differ: SQL Server has a
 * verified estimating plan for the agent (`SET SHOWPLAN_ALL`, which the read-only
 * profile already compiles for every statement it admits) and no editor Explain, so
 * `supportsExplain` is honestly false while `inspect_plan` is honestly available.
 * Measured before the change: a `query-optimization` run on SQL Server had
 * `inspect_plan` denied `CAPABILITY_UNSUPPORTED` and finished `unanswered` with
 * `no-plan-evidence`: the workflow could not complete on that engine at all.
 *
 * `sqlExplainAnalyzeDescriptor` below keeps the requirement, and the asymmetry is the
 * point: the executing form is the editor's own statement, run on the editor's terms.
 */
export const sqlExplainEstimateDescriptor: RegistrableOperationDescriptor = {
  id: PLAN_INSPECTION_ID,
  riskClass: 0,
  accessLevel: "metadata-read",
  requiredCapabilities: [],
  resourceCost: "light",
  supportsDryRun: false,
  requiresApproval: false,
  // The inspecting variant takes the read schema, so `EXPLAIN ANALYZE` smuggled
  // into a plan-inspection request is refused at the input stage rather than
  // becoming a plan execution that never asked for approval.
  inputSchema: agentReadSqlInput,
};

export const sqlExplainAnalyzeDescriptor: RegistrableOperationDescriptor = {
  id: PLAN_EXECUTION_ID,
  riskClass: 1,
  accessLevel: "data-read",
  requiredCapabilities: ["supportsExplain"],
  resourceCost: "heavy",
  supportsDryRun: false,
  // Default-denied: EXPLAIN ANALYZE executes the statement, so it can only
  // ever reach require-approval, never a plain allow (epic #325).
  requiresApproval: true,
  inputSchema: agentPlanExecutionSqlInput,
  verification: {
    reviewedBy: "issue #328 acceptance bar (epic #325 product decisions)",
    boundary: `Plan execution runs under the same database-native profile as bounded reads: ${BOUNDED_READ_BOUNDARY}`,
    verifiedOn: "2026-08-10",
  },
};

/**
 * Per-table profiling: a bounded read whose aggregates the server composes.
 *
 * A FOURTH descriptor, and that is a reversal of a product decision rather than an
 * oversight being corrected. Epic #325 pinned the canonical set at three, and
 * the backlog recorded profiling as deferred because of it; #330 T3
 * instructs that profiling reach the database "as new descriptors in
 * `descriptors.ts` at R0/R1", which is the owner reopening that decision.
 *
 * Why it is not simply `sql.query.read`, which it structurally resembles: a profile
 * aggregates over a whole table by design, and it is the one agent read aimed at
 * columns a deployment may consider personal. Its own id is what lets an operator
 * see profiling in the audit stream, and deny it, without also denying every read
 * the agent makes. The statement is still bounded by the same guard — this widens
 * what can be NAMED, never what can be run.
 */
export const sqlTableProfileDescriptor: RegistrableOperationDescriptor = {
  id: "sql.table.profile",
  riskClass: 1,
  accessLevel: "data-read",
  requiredCapabilities: [],
  resourceCost: "heavy",
  supportsDryRun: false,
  requiresApproval: false,
  // The same input contract as any bounded read: the composed aggregate has to
  // satisfy the statement guard exactly as a model-drafted read does.
  inputSchema: agentReadSqlInput,
  verification: {
    reviewedBy: "issue #330 T3 (epic #325 product decision, reversing the monitoring-tools deferral)",
    boundary: BOUNDED_READ_BOUNDARY,
    verifiedOn: "2026-08-12",
  },
};

/**
 * Which operational reading a curated call asks for.
 *
 * Named after what a DBA asks about rather than after the provider method that
 * answers, because the method is an implementation this layer may re-route and the
 * question is not. These are the vocabulary, and this operation's input contract
 * accepts all six; which of them an engine offers agent mode is Studio's grant of its
 * agent readings, its engine record's `grants.agentReadings`, and `inspect_operations` offers a run only those.
 */
export const CURATED_OPERATION_KINDS = [
  "sessions",
  "slow-queries",
  "table-stats",
  "index-stats",
  "storage",
  "health",
] as const;

export type CuratedOperationKind = (typeof CURATED_OPERATION_KINDS)[number];

/**
 * The input contract for a curated operational read.
 *
 * It cannot reuse `agentReadSqlInput`: there is no statement. A curated call names a
 * READING, and the server decides which provider method answers it — so the thing
 * validated here is the question, not a statement somebody could smuggle a side
 * effect into. `kind` is REQUIRED, unlike `inspect_schema`'s optional selector: that
 * field's absent case means "the inventory a bare inspection always meant", and this
 * operation has no history for an absent value to mean.
 *
 * Exported so the agent tool declares the SAME schema the descriptor validates
 * against. Two schemas for one contract is two things to keep equal, and the one
 * that drifted would be the one a model was refused by after being told otherwise.
 */
export const agentCuratedReadInput = z.strictObject({
  kind: z.enum(CURATED_OPERATION_KINDS),
  /** How many rows the reading may return. Passed to the engine where its method takes one, and applied to the rows either way. */
  limit: z.number().int().min(1).max(200).optional(),
  /** Narrows the table and index readings; ignored by the readings that have no schema dimension. */
  schema: z.string().min(1).optional(),
});

export type AgentCuratedReadInput = z.infer<typeof agentCuratedReadInput>;

const CURATED_OPERATION_READ_ID = "db.operations.read";

/**
 * The curated operational read: what the engine says about ITSELF.
 *
 * A FIFTH descriptor. The gap was an assessment that reported no monitor snapshot,
 * and what closing it needed was named there — "a metrics read needs a descriptor
 * shape for non-SQL reads" (#372). This is that shape: an input contract that carries
 * no statement at all.
 *
 * **R0/`metadata-read`, and that is a claim rather than a convenience.** R1 requires
 * a `RiskVerification` naming the mechanism that bounds the operation (the engine's
 * own read-only mechanism, or a Studio-enforced allowlist on the final request where
 * the engine has none), and a curated provider method has none to name: there is no
 * statement for a read-only transaction to bound. What bounds it instead is the
 * SHAPE of the call: the model supplies a kind out of a closed enum and two scalars,
 * the server chooses the method, and no model-authored text reaches an engine on this
 * path. The six readings are the engine's own operational views, which is metadata
 * about the server rather than the contents of user tables.
 *
 * The honest edge, stated rather than glossed: two of the readings carry TEXT that a
 * user wrote. `SlowQueryStats.query` and `ActiveSessionDetails.query` are statements,
 * and a statement can have literal values in it; `ActiveSessionDetails.user` is an
 * identity. That is inherent to the question "which queries are slow" and cannot be
 * redacted without answering a different question, so it is declared here and in
 * `docs/AGENT.md` instead. An operator who does not want it can deny this one
 * operation id in the audit stream without denying any other agent read — which is
 * the same argument the table-profile descriptor makes for having its own id.
 */
export const dbOperationsReadDescriptor: RegistrableOperationDescriptor = {
  id: CURATED_OPERATION_READ_ID,
  riskClass: 0,
  accessLevel: "metadata-read",
  requiredCapabilities: [],
  // Light in the sense the budget means it: one provider call, no statement the
  // engine has to plan. It is NOT free — `getActiveSessions` reads a live view — and
  // the row cap is applied by the projection, because these methods take no budget.
  resourceCost: "light",
  supportsDryRun: false,
  requiresApproval: false,
  inputSchema: agentCuratedReadInput,
};

/**
 * The provider's own schema inspection: the reading the sidebar already performs.
 *
 * A SIXTH descriptor, and it exists because grounding had to reach engines for which
 * no catalog statement is composed (#414). Until then a run's inventory came only
 * from `sql.query.read` statements the server wrote per dialect, which is why the set
 * served two engines. This one names the other way the product already reads a
 * schema — the provider's OBJECT SURFACE, walked by `readObjectInventoryForGrounding`
 * — so that reading can be audited, budgeted and cited exactly like a statement instead
 * of happening beside the pipeline. It named `provider.getSchema()` until #789 deleted
 * that method, and the descriptor did not move: what it governs is "the product reads
 * this database's schema without composing a statement", which is the same operation an
 * operator means to allow or deny.
 *
 * **R0/`metadata-read`, on `db.operations.read`'s own argument.** R1 requires a
 * `RiskVerification` naming the mechanism that bounds the operation (see
 * `RiskVerification.boundary`), and a provider call has no statement for a read-only
 * transaction to bound. What bounds this one is the SHAPE of the call, and here that
 * shape is as narrow as it gets: the input is EMPTY, the server chooses the method,
 * and no model-authored text reaches an engine on this path at all.
 *
 * **`heavy`, unlike the curated reading it is modelled on**, and that is a cost claim
 * rather than caution. One charge buys a WALK, not a call: a `listContainers` per
 * container level, a `countObjects` per container, then a `listObjects` and a
 * `describeObjects` per container-and-kind pair, up to the pair bound. On a many-schema
 * database that is tens of round trips for one budgeted statement, and on the document
 * engines `describeObjects` reads a sample of documents. A one-container engine answers
 * it in a handful of catalog queries, but the cost is declared for the expensive shape
 * rather than the cheapest one: calling it `light` would tell the budget that the single
 * charge this path makes is always the cheap kind.
 *
 * The honest edge, stated rather than glossed, as `db.operations.read` states its
 * own: on the document engines the FIELD NAMES in the resulting inventory are
 * inferred from a sample of the user's own documents (MongoDB samples 100 per
 * collection; Couchbase's `INFER` does the same server-side). No value is kept — but
 * the existence of a field is DERIVED FROM DATA, which is a different claim from
 * "read out of a catalog", and this is the only agent reading of which that is true.
 * An operator who does not want it can deny this one operation id in the audit stream
 * without denying any other agent read — the same argument the table-profile and
 * curated-read descriptors make for having ids of their own.
 */
export const dbSchemaReadDescriptor: RegistrableOperationDescriptor = {
  id: "db.schema.read",
  riskClass: 0,
  accessLevel: "metadata-read",
  // None: `listContainers`, `countObjects`, `listObjects` and `describeObjects` are all
  // declared on the `DatabaseProvider` interface for every engine, so there is no
  // capability whose absence would make this call impossible. The one absence that does
  // exist is a DECLARATION rather than a capability - an engine declaring no
  // `objectKinds` has nothing to answer - and `readObjectInventoryForGrounding` answers
  // that before anything is acquired, charged or audited.
  requiredCapabilities: [],
  resourceCost: "heavy",
  supportsDryRun: false,
  requiresApproval: false,
  // Empty, and strict: the server chooses the containers and the kinds from the
  // provider's own declaration, so there is no selector to validate.
  // `z.strictObject({})` refuses every key rather than ignoring unknown
  // ones, so a caller that believes it can narrow this reading is told it cannot
  // instead of being handed the whole schema silently.
  inputSchema: z.strictObject({}),
};

const LIBREDBKV_READ_BOUNDARY =
  "LibreDB: each statement opens the store file on a handle of its own through Studio's read-only file adapter " +
  "(libredb-read-only-file.ts), closed after it: the descriptor is opened for reading only and a missing file is " +
  "refused rather than created, the one call the engine writes through (the write-ahead log's append) refuses before " +
  "any write, and truncate and fsync change nothing, so no call on the handle can change the file; it takes no writer " +
  "lock, so it opens beside the editor's writer and reads what that writer has committed. The command reader admits " +
  "get, prefix and range on one line and refuses put and delete by name before the file is opened; a result past the " +
  "row or byte budget is refused, never truncated.";

/**
 * One LibreDB read command the model wrote, on a `libredb` connection.
 *
 * R1 on a boundary the engine's own file seam provides: LibreDB has no read-only mode of its own and no principal, so
 * what bounds the read is the handle, opened through a filesystem that cannot write. Its own id, and not a widened
 * `sql.query.read`, so the SQL contract and its audit action stay exactly what they were.
 */
const libredbkvQueryReadDescriptor: RegistrableOperationDescriptor = {
  id: "libredbkv.query.read",
  riskClass: 1,
  accessLevel: "data-read",
  requiredCapabilities: [],
  resourceCost: "heavy",
  supportsDryRun: false,
  requiresApproval: false,
  modelStatement: true,
  inputSchema: libredbkvAgentReadInput,
  verification: {
    reviewedBy: "LibreDB agent execution design review",
    boundary: LIBREDBKV_READ_BOUNDARY,
    verifiedOn: "2026-10-30",
  },
};

/** The descriptors of the operations Studio's own modules define. */
const MODULE_DESCRIPTORS: readonly RegistrableOperationDescriptor[] = Object.freeze([
  sqlQueryReadDescriptor,
  sqlExplainEstimateDescriptor,
  sqlExplainAnalyzeDescriptor,
  sqlTableProfileDescriptor,
  dbOperationsReadDescriptor,
  dbSchemaReadDescriptor,
  libredbkvQueryReadDescriptor,
]);

/** Each composition of `canonicalDescriptors`, by the served language data it was composed from. */
const SERVED_DESCRIPTORS = new WeakMap<
  readonly NonNullable<StatementLanguageData>[],
  readonly RegistrableOperationDescriptor[]
>();

/**
 * The canonical descriptors of the installed catalog: the module descriptors, then the read of each language the
 * installed catalog grants a served engine as data and states an agent part for (`servedLanguageData`), one generic
 * descriptor per language in catalog order; composed once per installed catalog.
 *
 * @throws {AgentLanguageCompositionOrderError} While boot has begun and not yet installed the server's engine catalog.
 * @throws {AgentLanguageCatalogBootUnfinishedError} After a boot that ended by an error before it installed the
 *   server's engine catalog.
 */
function canonicalDescriptors(): readonly RegistrableOperationDescriptor[] {
  const data = servedLanguageData();
  let descriptors = SERVED_DESCRIPTORS.get(data);
  if (descriptors === undefined) {
    descriptors = Object.freeze([
      ...MODULE_DESCRIPTORS,
      ...data.flatMap((language) =>
        language.agent === null
          ? []
          : [declaredLanguageReadDescriptor(language, servedLanguageAdmission(language.name))],
      ),
    ]);
    SERVED_DESCRIPTORS.set(data, descriptors);
  }
  return descriptors;
}

/**
 * Whether an operation is a bounded read of a statement the model wrote: data-read, carrying a model statement, and
 * never approval-gated. Derived from the registered descriptors rather than a list of ids, so a later language's
 * read is one by declaring it.
 *
 * @throws {AgentLanguageCompositionOrderError} While boot has begun and not yet installed the server's engine catalog.
 * @throws {AgentLanguageCatalogBootUnfinishedError} After a boot that ended by an error before it installed the
 *   server's engine catalog.
 */
export function isStatementReadOperation(id: string): boolean {
  return canonicalDescriptors().some(
    (descriptor) =>
      descriptor.id === id &&
      descriptor.accessLevel === "data-read" &&
      descriptor.modelStatement === true &&
      !descriptor.requiresApproval,
  );
}

/**
 * A registry holding every canonical descriptor of the installed catalog, new on every call.
 *
 * @throws {AgentLanguageCompositionOrderError} While boot has begun and not yet installed the server's engine catalog.
 * @throws {AgentLanguageCatalogBootUnfinishedError} After a boot that ended by an error before it installed the
 *   server's engine catalog.
 */
export function createCanonicalOperationRegistry(): OperationRegistry {
  const registry = new OperationRegistry();
  for (const descriptor of canonicalDescriptors()) registry.register(descriptor);
  return registry;
}
