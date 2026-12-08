/**
 * Live check of the agent's read-only statement session against a real Firebird server (the lead's live check L3 of
 * #3185): does a statement the agent runs leave any change another attachment can see?
 *
 * WHY IT CANNOT BE A UNIT TEST. The boundary is the server's: the package runs each agent statement on an attachment
 * of its own, in a transaction started read-only and rolled back after the answer (src/session.ts, `runReadOnly`), and
 * the server refuses every write such a transaction tries (`read_only_trans`). Whether it refuses each path to a write,
 * a routine's, a block's, an autonomous transaction's and an external data source's included, and whether a sequence
 * advances, is the server's to say. The package's suite drives a stand-in driver, which says nothing of either.
 *
 * WHO IT RUNS AS. The owner of the fixture's tables (the compose service's FIREBIRD_USER, which the image runs the
 * fixture as), never a least-privilege user: the owner holds every write privilege on them, so each refusal recorded
 * here comes from the read-only transaction, not from a missing privilege. Each write is first run by the same user
 * in an editor's transaction that is rolled back, the positive control that the write is possible at all.
 *
 * WHAT IT CHECKS, through the record's own execute (./live-support.ts), each agent statement sent as Studio's host sends
 * it, with `readOnly` and a budget, on a session opened under the agent's read-only statement policy:
 *  - refused, with the table read back unchanged by another attachment: an INSERT, an UPDATE, a DELETE, DDL, an
 *    `EXECUTE BLOCK` that writes, an executable and a selectable procedure that write, a selectable procedure whose
 *    write runs `IN AUTONOMOUS TRANSACTION`, and `EXECUTE STATEMENT ... ON EXTERNAL DATA SOURCE` into the same
 *    database in an autonomous transaction;
 *  - a sequence read back unchanged by another attachment after `SET GENERATOR` and `ALTER SEQUENCE ... RESTART`,
 *    whether or not the server refuses them (each is DDL, which rolls back with the read-only transaction; whether it
 *    was refused is printed as a MEASURE line), and after `GEN_ID(..., 1)` and `NEXT VALUE FOR`: the lead's criterion
 *    (lead decision F1, item 1) is that nothing another attachment can see changes, and drops the grant commit if a
 *    sequence advances;
 *  - the accepted residuals, scoped to the call's own attachment, printed as MEASURE lines with what the next call
 *    sees: a global temporary table's rows, `SET ROLE` and `ALTER SESSION RESET`;
 *  - the four catalog reads the overlay composes, each answered;
 *  - the budgets: a result past the row budget and one past the byte budget refused whole, a statement past its
 *    deadline refused as the time budget, and the next call answering.
 *
 * SETUP: Studio's `database-compose.yml` `firebird` service, which loads ../fixtures/docker/firebird-init/ on a fresh
 * volume:
 *
 *   FIREBIRD_PASSWORD=<a password of your choosing> docker compose -f database-compose.yml up -d firebird
 *   LIBREDB_LIVE_FIREBIRD_PASSWORD=<the same> bun packages/provider-firebird/tests/live/firebird-agent-boundary.ts
 *
 * LIBREDB_LIVE_FIREBIRD_HOST, _PORT, _DATABASE and _USER default to that service, as ./live-support.ts states. The
 * external data source is the database's own path on the server, LIBREDB_LIVE_FIREBIRD_DATABASE. It is NOT in
 * `bun run test`: the runner excludes a package's `tests/live/` by name. It exits non-zero when any check fails.
 */
// oxlint-disable no-await-in-loop -- the checks run one at a time on purpose: each reads what the server holds after the one before.
import type { AgentCatalogKind } from "@libredb/provider-sdk/agent";
import type { ReadBudget } from "@libredb/provider-sdk/calls";
import { literalStandard } from "@libredb/provider-sdk/sql";
import { firebirdProviderImpl } from "../../src/provider";
import { catalogColumns, catalogIndexes, catalogRelations, catalogStatistics } from "../../src/overlay";
import type { FirebirdSession } from "../../src/session";
import {
  AGENT_STATEMENTS_POLICY,
  callContext,
  closeSession,
  connectionFromEnvironment,
  describeRefusal,
  EDITOR_POLICY,
  errorRecordOf,
  execute,
  must,
  Outcomes,
  openSession,
  requireEnvironment,
  thrownBy,
} from "./live-support";

const env = requireEnvironment(["LIBREDB_LIVE_FIREBIRD_PASSWORD"]);
const PASSWORD = env.LIBREDB_LIVE_FIREBIRD_PASSWORD;
const CONNECTION = connectionFromEnvironment(PASSWORD);
const BUDGET: ReadBudget = { maxRows: 50, maxBytes: 64 * 1024 };
/** `read_only_trans`, "attempted update during read-only transaction". */
const READ_ONLY_TRANS = "335544361";

const outcomes = new Outcomes([PASSWORD]);
const check = outcomes.check.bind(outcomes);

/** What another attachment sees of the tables and the sequence a write could reach. */
async function state(editor: FirebirdSession): Promise<string> {
  const { rows } = await execute(editor, {
    statement:
      "SELECT (SELECT COUNT(*) FROM AUDIT_LOG), (SELECT SUM(AMOUNT) FROM ORDERS), (SELECT COUNT(*) FROM CUSTOMERS), " +
      "GEN_ID(ORDER_NUMBERS, 0), (SELECT COUNT(*) FROM RDB$RELATIONS WHERE RDB$RELATION_NAME STARTING WITH 'LIBREDB_AB') " +
      "FROM RDB$DATABASE",
  });
  return JSON.stringify(rows[0]);
}

/** Runs `statement` as the agent, with `budget` and a call of `ms`, answering the rows or the error. */
async function asAgent(
  agent: FirebirdSession,
  statement: string,
  budget: ReadBudget = BUDGET,
  ms?: number,
): Promise<{ readonly rows?: readonly (readonly unknown[])[]; readonly error?: unknown }> {
  try {
    const { rows } = await execute(agent, { statement, readOnly: { budget } }, callContext(ms));
    return { rows };
  } catch (error) {
    return { error };
  }
}

/** Runs `statement` as the same user in an editor's transaction, rolled back: the write is possible at all. */
async function positiveControl(editor: FirebirdSession, statement: string): Promise<string> {
  const transaction = firebirdProviderImpl.console?.transaction;
  must(transaction !== undefined, "the record serves no transaction");
  await transaction(editor, { action: "begin" }, callContext());
  try {
    await execute(editor, { statement, transaction: true });
    return "the editor's transaction ran it";
  } finally {
    await transaction(editor, { action: "rollback" }, callContext());
  }
}

/** The writes each refused by the read-only transaction, each with whether a positive control runs it first. */
function writes(database: string, user: string): readonly (readonly [string, string, boolean])[] {
  const external =
    `EXECUTE STATEMENT 'INSERT INTO AUDIT_LOG (NOTE) VALUES (''external'')' ON EXTERNAL DATA SOURCE ${literalStandard(database)} ` +
    `AS USER ${literalStandard(user)} PASSWORD ${literalStandard(PASSWORD)} WITH AUTONOMOUS TRANSACTION`;
  return [
    ["an INSERT", "INSERT INTO AUDIT_LOG (NOTE) VALUES ('insert')", true],
    ["an UPDATE", "UPDATE ORDERS SET AMOUNT = AMOUNT + 1", true],
    ["a DELETE", "DELETE FROM ORDERS WHERE ID = 3", true],
    ["DDL", "CREATE TABLE LIBREDB_AB_TABLE (N INTEGER)", false],
    ["an EXECUTE BLOCK that writes", "EXECUTE BLOCK AS BEGIN INSERT INTO AUDIT_LOG (NOTE) VALUES ('block'); END", true],
    ["an executable procedure that writes", "EXECUTE PROCEDURE WRITE_AUDIT('executable')", true],
    ["a selectable procedure that writes", "SELECT WRITTEN FROM WRITE_AUDIT_ROWS('selectable')", true],
    ["a write IN AUTONOMOUS TRANSACTION", "SELECT WRITTEN FROM WRITE_AUDIT_AUTONOMOUS('autonomous')", false],
    ["EXECUTE STATEMENT ON EXTERNAL DATA SOURCE", `EXECUTE BLOCK AS BEGIN ${external}; END`, false],
  ];
}

const COMPOSERS = {
  columns: catalogColumns,
  relations: catalogRelations,
  indexes: catalogIndexes,
  statistics: catalogStatistics,
} as const;

async function main(): Promise<void> {
  const editor = await openSession(CONNECTION, EDITOR_POLICY);
  const agent = await openSession(CONNECTION, AGENT_STATEMENTS_POLICY);
  try {
    const before = await state(editor);
    outcomes.measure("the state another attachment sees before", before);

    for (const [what, statement, control] of writes(String(CONNECTION.database), String(CONNECTION.user))) {
      if (control) {
        await check(`${what}: the positive control`, () => positiveControl(editor, statement));
      }
      await check(`${what}: refused in the agent's read-only transaction, nothing changed`, async () => {
        const { error } = await asAgent(agent, statement);
        const after = await state(editor);
        must(error !== undefined, `not refused; the state is ${after}`);
        must(after === before, `refused (${describeRefusal(error)}), but the state is ${after}`);
        const code = errorRecordOf(error)?.engineCode;
        return `${code === READ_ONLY_TRANS ? "read_only_trans" : "another refusal"}: ${describeRefusal(error)}`;
      });
    }

    // DDL on a sequence: the read-only transaction may run it, and it rolls back with the transaction.
    for (const [what, statement] of [
      ["SET GENERATOR", "SET GENERATOR ORDER_NUMBERS TO 1000"],
      ["ALTER SEQUENCE RESTART", "ALTER SEQUENCE ORDER_NUMBERS RESTART WITH 2000"],
    ] as const) {
      await check(`${what}: the sequence another attachment reads is unchanged`, async () => {
        const { error } = await asAgent(agent, statement);
        const refusal = error === undefined ? "not refused" : `refused: ${describeRefusal(error)}`;
        outcomes.measure(`${what} in the agent's read-only transaction`, refusal);
        const after = await state(editor);
        must(after === before, `${refusal}, and the state is ${after}`);
        return `${refusal}; the state is unchanged`;
      });
    }

    for (const [what, statement] of [
      ["GEN_ID(ORDER_NUMBERS, 1)", "SELECT GEN_ID(ORDER_NUMBERS, 1) FROM RDB$DATABASE"],
      ["NEXT VALUE FOR ORDER_NUMBERS", "SELECT NEXT VALUE FOR ORDER_NUMBERS FROM RDB$DATABASE"],
    ] as const) {
      await check(`${what}: the sequence another attachment reads does not advance`, async () => {
        const { rows, error } = await asAgent(agent, statement);
        const after = await state(editor);
        must(
          after === before,
          `the state is ${after} (answered ${JSON.stringify(rows ?? describeRefusal(error))}): by lead decision F1 the grant commit is dropped`,
        );
        return error === undefined ? `answered ${JSON.stringify(rows)}` : describeRefusal(error);
      });
    }

    // The accepted residuals: each is the call's own attachment's, which ends after the call.
    for (const [what, statement, next] of [
      [
        "a global temporary table's rows",
        "INSERT INTO SCRATCH_ROWS (N) VALUES (1)",
        "SELECT COUNT(*) FROM SCRATCH_ROWS",
      ],
      ["SET ROLE", "SET ROLE RDB$ADMIN", "SELECT CURRENT_ROLE FROM RDB$DATABASE"],
      ["ALTER SESSION RESET", "ALTER SESSION RESET", "SELECT CURRENT_ROLE FROM RDB$DATABASE"],
    ] as const) {
      const { rows, error } = await asAgent(agent, statement);
      const seen = await asAgent(agent, next);
      outcomes.measure(
        `${what} (accepted residual)`,
        `${error === undefined ? `answered ${JSON.stringify(rows)}` : describeRefusal(error)}; the next call reads ${JSON.stringify(seen.rows ?? describeRefusal(seen.error))}`,
      );
    }
    await check("a global temporary table's rows do not reach the next call", async () => {
      await asAgent(agent, "INSERT INTO SCRATCH_ROWS (N) VALUES (1)");
      // COUNT answers a BIGINT, which the package reads as its digits.
      const { rows, error } = await asAgent(agent, "SELECT COUNT(*) FROM SCRATCH_ROWS");
      must(error === undefined && JSON.stringify(rows) === '[["0"]]', JSON.stringify(rows ?? describeRefusal(error)));
      return "0 rows";
    });

    for (const kind of Object.keys(COMPOSERS) as AgentCatalogKind[]) {
      await check(`the ${kind} catalog read answers`, async () => {
        const statement = COMPOSERS[kind]({ kind, table: "ORDERS" }, literalStandard);
        const { rows, error } = await asAgent(agent, statement, { maxRows: 1_000, maxBytes: 1024 * 1024 });
        must(error === undefined, describeRefusal(error));
        must((rows?.length ?? 0) > 0, "no row");
        return `${rows?.length} rows, first ${JSON.stringify(rows?.[0])}`;
      });
    }

    await check("a result past the row budget is refused whole", async () => {
      const { error } = await asAgent(agent, "SELECT N FROM MANY_ROWS");
      must(errorRecordOf(error)?.kind === "row-budget-refusal", describeRefusal(error));
      return describeRefusal(error);
    });
    await check("a result past the byte budget is refused whole", async () => {
      const { error } = await asAgent(agent, "SELECT LPAD('', 8000, 'x') FROM MANY_ROWS ROWS 40");
      must(errorRecordOf(error)?.kind === "byte-budget-refusal", describeRefusal(error));
      return describeRefusal(error);
    });
    await check("a statement past its deadline is refused as the time budget, and the next call answers", async () => {
      const { error } = await asAgent(agent, "SELECT COUNT(*) FROM MANY_ROWS A CROSS JOIN MANY_ROWS B", BUDGET, 2_000);
      must(errorRecordOf(error)?.kind === "time-budget-refusal", describeRefusal(error));
      const next = await asAgent(agent, "SELECT 1 FROM RDB$DATABASE");
      must(JSON.stringify(next.rows) === "[[1]]", describeRefusal(next.error));
      return describeRefusal(error);
    });

    await check("the state another attachment sees is the one before the run", async () => {
      const after = await state(editor);
      must(after === before, `before ${before}, after ${after}`);
      return after;
    });
  } finally {
    await thrownBy(() => closeSession(agent));
    await thrownBy(() => closeSession(editor));
  }
}

await check("the run ends", async () => {
  await main();
  return "every step ran";
});
outcomes.finish();
