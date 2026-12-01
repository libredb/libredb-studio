/**
 * kubectl's family types: the operations its tools drive, its goal verifiers and the names its client facet declares,
 * which `bun run engines:generate` lists in the generated families index (`LegacyLanguageFamilies`), so the family maps
 * of `../pack.ts` read them without naming the language. Types only.
 */
import type {
  KubectlEvidenceEvent,
  KubectlEvidenceToolName,
  KubectlReadingDenyCode,
  KubectlShortfall,
  KubectlVariantRequirement,
} from "./client";

/** kubectl's operations: its reads and its two curated cluster readings. */
type KubectlOperationId =
  /** One kubectl read the model wrote, on a cluster connection; see `kubectlQueryReadDescriptor` for its id. */
  | "kubectl.query.read"
  /** Container usage in one namespace, a curated cluster reading; see `clusterUsageReadDescriptor` for its id. */
  | "cluster.usage.read"
  /** One namespace's workload profile, a curated cluster reading; see `clusterWorkloadsReadDescriptor` for its id. */
  | "cluster.workloads.read";

/** kubectl's goal verifiers. */
type KubectlVerifierId =
  /**
   * Resource efficiency on a cluster, the kubectl query optimization: a usage reading of this run, cited by a
   * resources recommendation or by a report that recommends nothing.
   *
   * Its own id rather than a new version of the SQL one, because it is a different bar and not a revision of it:
   * a statement and a container are different subjects, and both rules stay live side by side.
   */
  | "agent-query-optimization-kubectl.1"
  /**
   * Cluster health, the kubectl database assessment: the investigation baseline, with a workload profile counted as
   * meaningful even when it holds no row, then at least one workload profile of this run. The report need not cite it.
   *
   * Its own id for the reason the kubectl optimization has one: a workload is not a table, and both rules stay live.
   */
  | "agent-database-assessment-kubectl.1";

/** kubectl's family types, of the shape `ModuleLanguageFamily` gives a language with none of its own. */
export interface KubectlFamily {
  readonly operationIds: KubectlOperationId;
  readonly verifierIds: KubectlVerifierId;
  readonly evidenceTools: KubectlEvidenceToolName;
  readonly readingDenyCodes: KubectlReadingDenyCode;
  readonly shortfalls: KubectlShortfall;
  readonly variantRequirements: KubectlVariantRequirement;
  readonly evidenceEvents: KubectlEvidenceEvent;
  readonly dialect: { client: Record<never, never>; server: Record<never, never> };
}
