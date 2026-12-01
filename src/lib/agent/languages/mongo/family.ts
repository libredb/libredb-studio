/**
 * MongoDB's family types: the operations its tools drive and its goal verifier, which `bun run engines:generate` lists
 * in the generated families index (`LegacyLanguageFamilies`), so the family maps of `../pack.ts` read them without
 * naming the language. Types only.
 */

/** MongoDB's operations. */
type MongoOperationId =
  /** One MongoDB command the model wrote, on its engine's connection; see `mongoQueryReadDescriptor` for its id. */
  | "mongo.query.read"
  /** A scoped MongoDB catalog read from the provider's own inventory; see `mongoSchemaReadDescriptor` for its id. */
  | "mongo.schema.read"
  /** The estimating plan of one MongoDB command; see `mongoPlanEstimateDescriptor` for its id. */
  | "mongo.plan.estimate"
  /** A MongoDB collection profile composed as an aggregation; see `mongoTableProfileDescriptor` for its id. */
  | "mongo.table.profile";

/** MongoDB's family types, of the shape `ModuleLanguageFamily` gives a language with none of its own. */
export interface MongoFamily {
  readonly operationIds: MongoOperationId;
  /**
   * The MongoDB query optimization, which has no `compare_plans`: an index recommendation citing a plan of this run,
   * as `.3`'s index arm, or a report citing a plan of this run and recommending nothing, because a command whose plan
   * already reaches its documents through an index needs no change. Under `.3` such a run was held until it
   * recommended something, and a live run on 2026-10-17 recommended the index its plan was already using.
   *
   * Its own id, as the kubectl rule has one: `.3` judged MongoDB runs before this existed. Such a run's header carries
   * no verifier, because `.3` is the SQL one and is never persisted, so it is read as the variant's verifier of the day
   * and judged by this rule as well.
   */
  readonly verifierIds: "agent-query-optimization-mongo.1";
  readonly evidenceTools: never;
  readonly readingDenyCodes: never;
  readonly shortfalls: never;
  readonly variantRequirements: never;
  readonly evidenceEvents: never;
  readonly dialect: { client: Record<never, never>; server: Record<never, never> };
}
