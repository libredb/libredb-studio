/**
 * Firebird's maintenance (src/maintenance.ts) over a stand-in reader: `analyze` recomputes the selectivity of each
 * index of one table with `SET STATISTICS INDEX`, and `kill` ends one attachment by deleting its row from
 * `MON$ATTACHMENTS`. Each target is checked against the catalog or the monitoring tables before anything is changed,
 * so a name no table holds, an attachment the user cannot see, the engine's own worker and the reading attachment
 * itself are each refused by name, and nothing is sent after the check.
 */
import { describe, expect, test } from "bun:test";
import { ConfigError, QueryError } from "../../src/errors";
import {
  ATTACHMENT_STATEMENT,
  END_ATTACHMENT_STATEMENT,
  runMaintenance,
  setStatisticsStatement,
  TABLE_INDEXES_STATEMENT,
} from "../../src/maintenance";
import type { CatalogReader } from "../../src/objects";

interface Read {
  readonly statement: string;
  readonly params: readonly unknown[];
}

/**
 * A reader answering each statement's rows from `answers`, recording every read; a statement not named answers no
 * row, as a statement that changes something does.
 */
function reader(answers: ReadonlyMap<string, Record<string, unknown>[]>): { read: CatalogReader; reads: Read[] } {
  const reads: Read[] = [];
  return {
    reads,
    read: async (statement, params) => {
      reads.push({ statement, params });
      return answers.get(statement) ?? [];
    },
  };
}

/** What `work` rejected with, or a failure of the test when it settled. */
async function rejected(work: Promise<unknown>): Promise<unknown> {
  try {
    await work;
  } catch (error) {
    return error;
  }
  throw new Error("Nothing was raised.");
}

/** A name as the catalog holds it: a CHAR(63), padded with spaces. */
function padded(name: string): string {
  return name.padEnd(63, " ");
}

describe("analyze", () => {
  test("each index of the table has its statistics set, one statement each, its name quoted", async () => {
    const { read, reads } = reader(
      new Map([
        [
          TABLE_INDEXES_STATEMENT,
          [
            { TABLE_NAME: padded("ORDERS"), INDEX_NAME: padded("RDB$PRIMARY4") },
            { TABLE_NAME: padded("ORDERS"), INDEX_NAME: padded('By "Date"') },
          ],
        ],
      ]),
    );
    const answer = await runMaintenance(read, { operation: "analyze", target: "ORDERS" });
    expect(reads.map((one) => [one.statement, one.params])).toEqual([
      [TABLE_INDEXES_STATEMENT, ["ORDERS"]],
      ['SET STATISTICS INDEX "RDB$PRIMARY4"', []],
      ['SET STATISTICS INDEX "By ""Date"""', []],
    ]);
    expect(answer).toMatchObject({ success: true, message: "Set the statistics of 2 indexes of ORDERS." });
    expect(typeof answer.executionTime).toBe("number");
    expect(setStatisticsStatement('By "Date"')).toBe('SET STATISTICS INDEX "By ""Date"""');
  });

  test("a table with no index is answered as such, and nothing is sent", async () => {
    const { read, reads } = reader(
      new Map([[TABLE_INDEXES_STATEMENT, [{ TABLE_NAME: padded("LOG"), INDEX_NAME: null }]]]),
    );
    const answer = await runMaintenance(read, { operation: "analyze", target: "LOG" });
    expect(answer).toMatchObject({ success: true, message: "LOG has no index, so no statistics were set." });
    expect(reads).toHaveLength(1);
  });

  test("a name no table of the user's holds is refused by name, and nothing is sent", async () => {
    const { read, reads } = reader(new Map());
    const error = await rejected(runMaintenance(read, { operation: "analyze", target: "MISSING" }));
    expect(error).toBeInstanceOf(QueryError);
    expect((error as Error).message).toContain("MISSING");
    expect(reads.map((one) => one.statement)).toEqual([TABLE_INDEXES_STATEMENT]);
  });

  test("an analyze with no table, or one naming a container, is refused before anything is read", async () => {
    const { read, reads } = reader(new Map());
    expect(await rejected(runMaintenance(read, { operation: "analyze" }))).toBeInstanceOf(ConfigError);
    const contained = await rejected(runMaintenance(read, { operation: "analyze", target: "T", container: "PUBLIC" }));
    expect(contained).toBeInstanceOf(ConfigError);
    expect((contained as Error).message).toContain("PUBLIC");
    expect(reads).toEqual([]);
  });
});

describe("kill", () => {
  test("an attachment the user can see is ended by deleting its row", async () => {
    const { read, reads } = reader(new Map([[ATTACHMENT_STATEMENT, [{ SYSTEM_FLAG: 0, OWN: 0 }]]]));
    const answer = await runMaintenance(read, { operation: "kill", target: "41" });
    expect(reads.map((one) => [one.statement, one.params])).toEqual([
      [ATTACHMENT_STATEMENT, ["41"]],
      [END_ATTACHMENT_STATEMENT, ["41"]],
    ]);
    expect(answer).toMatchObject({
      success: true,
      message: "Ended attachment 41; Firebird rolls back its open transactions.",
    });
  });

  test("a target that is no attachment id is refused before anything is read", async () => {
    const { read, reads } = reader(new Map());
    for (const target of ["", "4.1", "-1", "41; DELETE", "0x29"]) {
      // oxlint-disable-next-line no-await-in-loop -- one target at a time, each refused alone.
      expect(await rejected(runMaintenance(read, { operation: "kill", target }))).toBeInstanceOf(ConfigError);
    }
    expect(await rejected(runMaintenance(read, { operation: "kill" }))).toBeInstanceOf(ConfigError);
    expect(reads).toEqual([]);
  });

  test("an attachment the user cannot see, the engine's own worker and the reading attachment are refused", async () => {
    const unseen = reader(new Map());
    const unseenError = await rejected(runMaintenance(unseen.read, { operation: "kill", target: "77" }));
    expect((unseenError as Error).message).toContain("77");
    const worker = reader(new Map([[ATTACHMENT_STATEMENT, [{ SYSTEM_FLAG: 1, OWN: 0 }]]]));
    const workerError = await rejected(runMaintenance(worker.read, { operation: "kill", target: "3" }));
    const own = reader(new Map([[ATTACHMENT_STATEMENT, [{ SYSTEM_FLAG: 0, OWN: 1 }]]]));
    const ownError = await rejected(runMaintenance(own.read, { operation: "kill", target: "42" }));
    for (const [error, check] of [
      [unseenError, unseen],
      [workerError, worker],
      [ownError, own],
    ] as const) {
      expect(error).toBeInstanceOf(QueryError);
      expect(check.reads.map((one) => one.statement)).toEqual([ATTACHMENT_STATEMENT]);
    }
  });

  test("the delete itself leaves the engine's workers and its own attachment alone", () => {
    expect(END_ATTACHMENT_STATEMENT).toContain("CURRENT_CONNECTION");
    expect(END_ATTACHMENT_STATEMENT).toContain("MON$SYSTEM_FLAG");
  });
});

test("an operation Firebird does not list is refused by name", async () => {
  const { read, reads } = reader(new Map());
  const error = await rejected(runMaintenance(read, { operation: "vacuum", target: "T" }));
  expect(error).toBeInstanceOf(QueryError);
  expect((error as Error).message).toContain("vacuum");
  expect(reads).toEqual([]);
});
