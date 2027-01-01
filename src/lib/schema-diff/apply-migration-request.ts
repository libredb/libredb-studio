import { buildConnectionPayload } from "@/hooks/use-connection-payload";
import { ASK_AS_RESULT, isRunConfirmationResult } from "@/lib/api/run-confirmation-result";
import { appFetch } from "@/lib/config/base-path";
import { asServerRuns, type MigrationOutcome, type MigrationPlan } from "@/lib/schema-diff/apply-migration";
import type { MigrationExecutionResult } from "@/lib/schema-diff/migration-execution-types";
import type { DatabaseConnection } from "@/lib/types";

/** What the route answered, or why no answer of its own was read. */
type Answer = { readonly status: number; readonly body: Record<string, unknown> } | { readonly lost: string };

async function post(body: Record<string, unknown>): Promise<Answer> {
  let response: Response;
  try {
    response = await appFetch("/api/db/schema-migration", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch (error) {
    return { lost: error instanceof Error ? error.message : String(error) };
  }
  // A proxy in between answers with a page of its own.
  const answered: unknown = await response.json().catch(() => null);
  if (typeof answered !== "object" || answered === null) return { lost: unexplained(response.status) };
  return { status: response.status, body: answered as Record<string, unknown> };
}

const unexplained = (status: number) => `Studio's server answered ${status} without saying why.`;

function sentenceOf({ status, body }: { readonly status: number; readonly body: Record<string, unknown> }): string {
  return typeof body.error === "string" ? body.error : unexplained(status);
}

function isMigrationResult(body: object): body is MigrationExecutionResult {
  const { status, appliedStatements } = body as Partial<MigrationExecutionResult>;
  return typeof status === "string" && Array.isArray(appliedStatements);
}

/** The request of `plan` on `connection`, without its confirmation. */
function requestOf(connection: DatabaseConnection, plan: MigrationPlan): Record<string, unknown> {
  const [outermost] = plan.places;
  return {
    ...buildConnectionPayload(connection),
    sql: plan.sql,
    ...(plan.dryRun === undefined ? {} : { mode: "dry-run" }),
    ...(plan.catalog === undefined ? {} : { catalog: plan.catalog }),
    // What the audit events name as the migration's target.
    ...(outermost === undefined ? {} : { container: outermost.names.join(", ") }),
  };
}

type Refusal = Extract<MigrationOutcome, { readonly kind: "refused" }>;

/** What the server asks a confirmation for: the plan as it runs it, and the token that confirms that. */
export interface MigrationAsk {
  readonly kind: "asks";
  readonly plan: MigrationPlan;
  readonly token: string;
}

/** Asks the server how it runs `plan`. Nothing of it is run, and the answer never rejects. */
export async function askSchemaMigration(
  connection: DatabaseConnection,
  plan: MigrationPlan,
): Promise<MigrationAsk | Refusal> {
  const asked = await post({ ...requestOf(connection, plan), confirmation: ASK_AS_RESULT });
  if ("lost" in asked) return { kind: "refused", message: asked.lost };
  if (!isRunConfirmationResult(asked.body)) return { kind: "refused", message: sentenceOf(asked) };
  const { confirmation, strategy } = asked.body;
  if (strategy !== "transactional" && strategy !== "sequential") {
    // A server of an older release, which would also apply a migration it was asked to dry run.
    return { kind: "refused", message: "Studio's server did not say how it would run the migration." };
  }
  return { kind: "asks", plan: asServerRuns(plan, strategy), token: confirmation.token };
}

/**
 * Runs a plan a person confirmed: asks the server for a token once more, since they may have read the confirmation for
 * longer than one lives, then sends the same migration with it. Never rejects, and never sends a migration twice.
 *
 * A failure of the first request, a refusal, and a failure the server says came before the migration started
 * (`outcome: "not-sent"`) are `refused`: nothing was run. Any other failure of the second may have come after it.
 */
export async function applySchemaMigrationRequest(params: {
  readonly connection: DatabaseConnection;
  readonly plan: MigrationPlan;
  readonly typedConfirmation?: string;
}): Promise<MigrationOutcome> {
  const { connection, plan, typedConfirmation } = params;
  const asked = await askSchemaMigration(connection, plan);
  if (asked.kind === "refused") return asked;
  if (asked.plan.transactional !== plan.transactional) {
    return { kind: "refused", message: "The database no longer runs this migration the way it was confirmed." };
  }

  const { token } = asked;
  const confirmation = typedConfirmation === undefined ? { token } : { token, typed: typedConfirmation };
  const answer = await post({ ...requestOf(connection, plan), confirmation });
  if ("lost" in answer) return { kind: "unknown", message: answer.lost };
  if (isMigrationResult(answer.body)) return { kind: "result", result: answer.body };
  const { outcome } = answer.body;
  const refusal = answer.status >= 400 && answer.status < 500 && outcome === undefined;
  return { kind: refusal || outcome === "not-sent" ? "refused" : "unknown", message: sentenceOf(answer) };
}
