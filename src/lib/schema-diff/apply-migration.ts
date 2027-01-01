/**
 * What a person confirms before a migration is applied or dry run, read once from the generated SQL, the diff and the
 * panel's own read of the connection, and how the migration ended.
 *
 * The plan is what is confirmed AND what is sent: a dialog opened over it never sends a text it did not show. How the
 * migration runs is the server's to say, since it depends on the server the connection opens: the panel plans it from
 * what the engine declares, and the dialog shows it as the server answered (`asServerRuns`).
 */
import type { ClientEngine } from "@/lib/catalog/client-catalog";
import { declaredLevels } from "@/lib/db/object-kinds";
import { sqlTextOf } from "@/lib/db/sql-grammar";
import type { ProviderCapabilities } from "@/lib/db/types";
import { sandboxRefusal } from "@/lib/editor/sandbox-refusal";
import type {
  MigrationExecutionResult,
  MigrationStrategy,
  MigrationUnit,
} from "@/lib/schema-diff/migration-execution-types";
import { isTableDdlTarget } from "@/lib/schema-diff/migration-safety";
import { validateAndUnwrapMigrationWith } from "@/lib/schema-diff/migration-sql";
import type { SchemaDiff } from "@/lib/schema-diff/types";
import { countCodeStatements } from "@/lib/sql/statement-splitter";
import type { DatabaseConnection } from "@/lib/types";

/** The containers of one level a migration changes, under the engine's own word for the level. */
export interface MigrationPlace {
  readonly label: string;
  readonly names: readonly string[];
}

/** A generated migration as a person confirms it. */
export interface MigrationPlan {
  readonly sql: string;
  /** What is sent to the database one by one, in order, and what each of them is. */
  readonly units: readonly string[];
  readonly unit: MigrationUnit;
  readonly statementCount: number;
  readonly places: readonly MigrationPlace[];
  /** The database of a server-level connection the migration runs in. */
  readonly catalog?: string;
  /** Whether it runs in one transaction, so that a failure leaves nothing behind. */
  readonly transactional: boolean;
  /** Whether the SQL shows a BEGIN and a COMMIT that are not sent, because this engine's DDL cannot run in one. */
  readonly wrapperNotSent: boolean;
  /** Whether the migration is rolled back once it ran, so that it only says what applying it would do. */
  readonly dryRun?: true;
}

export type MigrationPlanOutcome =
  { readonly ok: true; readonly plan: MigrationPlan } | { readonly ok: false; readonly error: string };

/** How a confirmed migration ended. */
export type MigrationOutcome =
  | { readonly kind: "result"; readonly result: MigrationExecutionResult }
  /** Nothing was run. */
  | { readonly kind: "refused"; readonly message: string }
  /** The answer was lost, so it may have run. */
  | { readonly kind: "unknown"; readonly message: string };

/** A migration that was confirmed on a connection, and how it ended: null while it runs. */
export interface MigrationRun {
  readonly plan: MigrationPlan;
  readonly outcome: MigrationOutcome | null;
}

/**
 * What Schema Diff applies a migration through, and what it shows of the last one, for the open connection.
 *
 * Stated here and not beside the hook that makes it (`src/hooks/use-studio-migration.ts`), because the published
 * package's panel takes it as a prop and that hook's request leads to the server's modules.
 */
export interface MigrationControl {
  readonly run: MigrationRun | null;
  /** How many migrations may have changed this connection's schema: a new number means what was read of it is old. */
  readonly changes: number;
  /**
   * Asks the server how it runs `plan`, before the person confirms it, and answers the plan as it runs it: null where it
   * is refused, which `run` then says.
   */
  readonly ask: (plan: MigrationPlan) => Promise<MigrationPlan | null>;
  /** Runs a plan that `ask` answered. */
  readonly apply: (plan: MigrationPlan, typedConfirmation?: string) => void;
  readonly dismiss: () => void;
}

/** Whether the database may hold another schema than before `outcome`, so that what was read of it is out of date. */
export function mayHaveChangedSchema(outcome: MigrationOutcome): boolean {
  return outcome.kind === "unknown" || (outcome.kind === "result" && outcome.result.schemaRefreshRecommended);
}

/** `plan` as the server runs it: a wrapper the SQL shows is sent only with a migration that runs in one transaction. */
export function asServerRuns(plan: MigrationPlan, strategy: MigrationStrategy): MigrationPlan {
  const transactional = strategy === "transactional";
  return { ...plan, transactional, wrapperNotSent: !transactional && (plan.transactional || plan.wrapperNotSent) };
}

/**
 * Where a migration of `diff` runs, outermost first: the containers its tables' own paths name, level by level, and
 * what the connection opens with only where they name none.
 *
 * Never the connection's database alone. A connection can read, and so change, more databases than the one it opens
 * with: where one session reaches a whole server, a connection to its administrative database reads every other one.
 * And never its `database` beside a connection string: which of the two names the database a session opens is the
 * engine's own rule.
 */
function placesOf(
  connection: DatabaseConnection,
  capabilities: ProviderCapabilities,
  catalog: string | undefined,
  diff: SchemaDiff,
): MigrationPlace[] {
  const places = new Map<string, MigrationPlace>();
  const opened = catalog ?? (connection.connectionString ? undefined : connection.database);
  if (opened) places.set("Database", { label: "Database", names: [opened] });
  if (connection.schema) places.set("Schema", { label: "Schema", names: [connection.schema] });

  const containers = diff.tables.filter(isTableDdlTarget).map((table) => (table.path ?? []).slice(0, -1));
  const levels = declaredLevels(capabilities);
  levels.forEach((level, depth) => {
    // From the end: a table added to an empty reading is named by the inner levels alone, or by none.
    const named = containers.map((container) => container.at(depth - levels.length));
    const names = [...new Set(named)].filter((name) => name !== undefined);
    if (names.length === 0) return;
    places.delete(level.id === "catalog" ? "Database" : "Schema");
    places.set(level.label, { label: names.length === 1 ? level.label : level.labelPlural, names });
  });
  return [...places.values()];
}

/**
 * The plan of the generated migration `sql` of `diff` on `connection`, or why it cannot be applied.
 *
 * `capabilities` and `catalog` are what the panel's own read of the connection answered. How it runs is what the engine
 * declares, until the server has said (`determineMigrationStrategy` in src/lib/api/schema-migration.ts).
 */
export function planMigration(input: {
  readonly connection: DatabaseConnection;
  readonly engine: ClientEngine;
  readonly capabilities: ProviderCapabilities;
  readonly catalog?: string;
  readonly diff: SchemaDiff;
  readonly sql: string;
}): MigrationPlanOutcome {
  const { connection, engine, capabilities, catalog, diff, sql } = input;
  const innermost = declaredLevels(capabilities).at(-1);
  if (innermost !== undefined && diff.tables.some((table) => isTableDdlTarget(table) && table.path === undefined)) {
    const error = `The snapshot does not say which ${innermost.label.toLowerCase()} its tables are in. Take a new one to apply a migration.`;
    return { ok: false, error };
  }

  const ddl = engine.client.migrationDdl;
  const wrapper = ddl !== null && ddl.tableDdl === "written" ? ddl.transactionWrapper : null;
  const grammar = sqlTextOf(engine)?.grammar ?? null;
  const parsed = validateAndUnwrapMigrationWith(sql, grammar, wrapper);
  if (!parsed.ok) return parsed;

  const { innerSql, unit, units } = parsed.migration;
  const { supportsTransactions, implicitCommitStatements, implicitCommitExceptions } = capabilities;
  const transactional =
    wrapper !== null &&
    grammar !== null &&
    supportsTransactions === true &&
    sandboxRefusal(innerSql, grammar, implicitCommitStatements, implicitCommitExceptions) === undefined;
  return {
    ok: true,
    plan: {
      sql,
      units: units.map(({ sql: text }) => text),
      unit,
      statementCount: countCodeStatements(innerSql, grammar ?? undefined),
      places: placesOf(connection, capabilities, catalog, diff),
      ...(catalog === undefined ? {} : { catalog }),
      transactional,
      wrapperNotSent: wrapper !== null && !transactional,
    },
  };
}
