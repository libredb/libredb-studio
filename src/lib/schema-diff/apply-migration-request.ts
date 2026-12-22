"use client";

import { ASK_AS_RESULT, isRunConfirmationResult } from "@/lib/api/run-confirmation-result";
import { buildConnectionPayload } from "@/hooks/use-connection-payload";
import { appFetch } from "@/lib/config/base-path";
import { MigrationApplyError } from "@/lib/schema-diff/apply-migration";
import type { MigrationExecutionResult } from "@/lib/schema-diff/migration-execution-types";
import type { DatabaseConnection } from "@/lib/types";

/**
 * Executes a user-confirmed migration via `POST /api/db/schema-migration`: acquires a single-use HMAC confirmation
 * token with `"ask-as-result"` and immediately submits the bound migration for execution. Never retries automatically.
 */
export async function applySchemaMigrationRequest(params: {
  readonly connection: DatabaseConnection;
  readonly sql: string;
  readonly typedConfirmation?: string;
  readonly catalog?: string;
}): Promise<MigrationExecutionResult> {
  const { connection, sql, typedConfirmation, catalog } = params;
  const payload: Record<string, unknown> = {
    ...buildConnectionPayload(connection),
    sql,
    ...(catalog !== undefined ? { catalog } : {}),
  };

  const askResponse = await appFetch("/api/db/schema-migration", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...payload, confirmation: ASK_AS_RESULT }),
  });
  const askBody = (await askResponse.json().catch(() => ({}))) as {
    readonly error?: string;
    readonly outcome?: unknown;
    readonly confirmation?: { readonly token?: string };
  };

  if (!askResponse.ok) {
    throw new MigrationApplyError(
      askBody.error || `Migration confirmation request failed (${askResponse.status}).`,
      false,
    );
  }
  const token = isRunConfirmationResult(askBody) ? askBody.confirmation.token : askBody.confirmation?.token;
  if (typeof token !== "string" || token === "") {
    throw new MigrationApplyError("Server did not issue a valid migration confirmation token.", false);
  }

  let execResponse: Response;
  try {
    execResponse = await appFetch("/api/db/schema-migration", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...payload,
        confirmation: {
          token,
          ...(typedConfirmation !== undefined ? { typed: typedConfirmation } : {}),
        },
      }),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new MigrationApplyError(
      `Migration execution request did not complete cleanly (${message}). Inspect database state before retrying.`,
      true,
    );
  }

  const execBody = (await execResponse.json().catch(() => ({}))) as MigrationExecutionResult & {
    readonly error?: string;
  };
  if (!execResponse.ok) {
    const uncertain = execResponse.status >= 500;
    throw new MigrationApplyError(execBody.error || `Schema migration failed (${execResponse.status}).`, uncertain);
  }
  return execBody;
}
