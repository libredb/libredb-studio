/**
 * How the routes an editor runs its statements through answer rows (`rowAnswer` in src/lib/api/row-answer.ts): POST
 * /api/db/query, POST /api/db/multi-query and the `query` action of POST /api/db/transaction, for one statement and for
 * a script, on an engine an admitted provider package serves, through the real gate, run and host core. A large page
 * stands in the host's budget of the answers held as text until its client took it, and nothing of it is left there
 * once its client took all of it, stopped taking it or left while it was read, nor once its run failed.
 *
 * The package is written into a scratch providers directory and admitted by Studio's boot admission
 * (tests/helpers/package-session-fixture.ts); its execute answers one large result, pulled as the host asks for it.
 * Only `@/lib/auth` is mocked. Nothing awaits a timer: a request leaves from inside the package's own pull.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  BATCH_MAX_BYTES,
  type ExecuteAnswer,
  type ExecuteRequest,
  PAGE_MAX_BYTES,
  type ResultSource,
  rowsSource,
  type TransactionRequest,
} from "@libredb/provider-sdk/calls";
import { providerError } from "@libredb/provider-sdk/errors";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { logger } from "@/lib/logger";
import type { AnswerRoom } from "@/lib/provider-host/core/answer-budget";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { hostCore, installHostCore } from "@/lib/provider-host/instance";
import {
  admitSessionPackages,
  declaredGrammarSha256,
  type SessionPackage,
  setHooks,
} from "../../helpers/package-session-fixture";
import { removeScratch, scratchDirectory } from "../../helpers/provider-artifacts";

const caller = { role: "admin", username: "admin", iat: 1_700_000_000 };
const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mock(async () => caller),
  readSession: mock(async () => ({ kind: "authenticated", session: caller })),
}));

const query = await import("@/app/api/db/query/route");
const multiQuery = await import("@/app/api/db/multi-query/route");
const transaction = await import("@/app/api/db/transaction/route");
const factory = await import("@/lib/db/factory");

const PACKAGE: SessionPackage = {
  name: "acme-row-answers",
  engine: "acmerowanswers",
  offered: ["console.transaction", "console.endScope"],
};
const READ = "SELECT id, note FROM big";

/** A result of about 3 MB, of which the host reads a batch at a time. */
const COLUMNS = [{ name: "id" }, { name: "note" }];
const ROWS = Array.from({ length: 3_000 }, (_, id) => [id, `${id} `.padEnd(1_000, "x")]);
const RECORDS = ROWS.map(([id, note]) => ({ id, note }));

/** A way to the package: the route, and the body that takes it there. */
interface Ask {
  readonly by: string;
  readonly route: { readonly POST: (request: never) => Promise<Response> };
  readonly body: { readonly sql: string; readonly action?: string; readonly options?: { readonly limit: number } };
}

/** Every way a statement and a script reach the package. */
const ASKS: readonly Ask[] = [
  { by: "query", route: query, body: { sql: READ } },
  { by: "multi-query", route: multiQuery, body: { sql: `${READ}; ${READ}` } },
  { by: "transaction, a statement", route: transaction, body: { action: "query", sql: READ } },
  { by: "transaction, a script", route: transaction, body: { action: "query", sql: `${READ}; ${READ}` } },
];

/** What the package does at each pull of its result, handed the number of the pull within the statement. */
let atPull: (pull: number) => void = () => {};

/** What it does as the scope of a run ends. */
let atScopeEnd: () => void = () => {};

/** One row in place of the big result, which the package says takes `bytes`, and what reading it waits for. */
let largeRow: { readonly bytes: number; readonly read: () => Promise<void> } | undefined;

function largeResult({ bytes, read }: NonNullable<typeof largeRow>): ResultSource {
  let said = false;
  return {
    columns: COLUMNS,
    next: async () => {
      if (!said) {
        said = true;
        return { rows: [], done: false, nextRowBytes: bytes };
      }
      await read();
      return { rows: [[0, "large"]], done: true };
    },
    close: () => Promise.resolve(),
  };
}

function bigResult(): ResultSource {
  if (largeRow !== undefined) return largeResult(largeRow);
  const rows = rowsSource(COLUMNS, ROWS);
  let pull = 0;
  return {
    ...rows,
    next: async (limit) => {
      atPull((pull += 1));
      return rows.next(limit);
    },
  };
}

const providers = scratchDirectory("studio-row-answers-");

beforeAll(async () => {
  installHostCore(createHostCore(), "test");
  setHooks(PACKAGE.engine, {
    open: () => Promise.resolve({ handle: { state: "not-in-transaction" } }),
    close: () => Promise.resolve(),
    health: () => Promise.resolve({}),
    execute: (handle, request) => {
      const { state } = handle as { state: "in-transaction" };
      return Promise.resolve({
        results: [bigResult()],
        warnings: [],
        executionTimeMs: 1,
        pageApplied: false,
        ...((request as ExecuteRequest).transaction === true ? { sessionState: state } : {}),
      } satisfies ExecuteAnswer);
    },
    endScope: () => {
      atScopeEnd();
      return Promise.resolve({ openTransaction: "none" });
    },
    transaction: (handle, request) => {
      const session = handle as { state: string };
      const { action } = request as TransactionRequest;
      if (action === "begin") session.state = "in-transaction";
      return Promise.resolve({ sessionState: session.state, ...(action === "begin" ? { stateReported: true } : {}) });
    },
  });
  await admitSessionPackages(providers, [PACKAGE], {
    [PACKAGE.engine]: { grammarSha256: declaredGrammarSha256(PACKAGE) },
  });
});
afterAll(async () => {
  await factory.clearProviderCache();
  removeScratch(providers);
});
beforeEach(() => {
  atPull = () => {};
  atScopeEnd = () => {};
  largeRow = undefined;
});

/** What `ask`'s route answers for its body on a new connection, whose transaction it begins where the route needs one. */
async function answerOf(ask: Ask, signal = new AbortController().signal): Promise<Response> {
  const connection = { id: `conn-${randomUUID()}`, name: "Big", type: PACKAGE.engine, host: "db.local" };
  const post = (body: Record<string, unknown>, until?: AbortSignal) => {
    clearRateLimitState();
    const request = new Request("http://localhost:3000/api/db", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ connection, ...body }),
      ...(until === undefined ? {} : { signal: until }),
    });
    return ask.route.POST(request as never);
  };
  if (ask.route === transaction) expect((await post({ action: "begin" })).status).toBe(200);
  return post(ask.body, signal);
}

const held = () => hostCore().answerBudget.state().held;

describe("the rows a route answers", () => {
  test.each(ASKS)("$by: they are held until the client took them, and are the result's", async (ask) => {
    const response = await answerOf(ask);
    expect([response.status, response.headers.get("content-type")]).toEqual([200, "application/json"]);
    expect(held()).toBeGreaterThan(BATCH_MAX_BYTES);

    const answer = (await response.json()) as { rows: unknown; rowCount: number; statements?: { rows: unknown }[] };

    expect(answer.rows).toEqual(RECORDS);
    expect(answer.rowCount).toBe(ROWS.length);
    // A statement before a script's last answers the first rows, and the last its whole result, as it stands on its own.
    if (answer.statements !== undefined) {
      expect(answer.statements.map(({ rows }) => rows)).toEqual([RECORDS.slice(0, 500), RECORDS]);
    }
    expect(held()).toBe(0);
  });

  test.each(ASKS.filter(({ body }) => body.sql !== READ))(
    "$by: a script that finds no room for its next rows goes on without the ones before them, and says so",
    async (ask) => {
      // What other answers hold leaves room for one large page, which the script's first statement stands in the way of.
      const others = hostCore().answerBudget.hold(2 * PAGE_MAX_BYTES);
      try {
        const response = await answerOf({
          ...ask,
          body: { ...ask.body, options: { limit: ROWS.length } } as Ask["body"],
        });
        const answer = (await response.json()) as { rows: unknown; statements: Record<string, unknown>[] };

        expect(answer.rows).toEqual(RECORDS);
        expect(answer.statements.map(({ rows, rowCount }) => [(rows as unknown[]).length, rowCount])).toEqual([
          [0, ROWS.length],
          [ROWS.length, ROWS.length],
        ]);
        expect(answer.statements.map(({ warnings }) => (warnings as unknown[] | undefined)?.length)).toEqual([
          1,
          undefined,
        ]);
        expect(held()).toBe(2 * PAGE_MAX_BYTES);
      } finally {
        others.holds(0);
      }
    },
  );

  test.each(ASKS.filter(({ body }) => body.sql !== READ))(
    "$by: a script that has nothing left to run gives its rows to no page that waits",
    async (ask) => {
      const budget = hostCore().answerBudget;
      // Beside what other answers hold there is room for one large page, which the script's last statement takes.
      const others = budget.hold(2 * PAGE_MAX_BYTES);
      let statement = 0;
      let waiting: Promise<AnswerRoom> | undefined;
      atPull = (pull) => {
        if (pull === 1) statement += 1;
        if (statement === 2 && pull === 3) waiting = budget.take(new AbortController().signal);
      };
      try {
        const response = await answerOf(ask);
        expect(budget.state().waiting).toBe(1);
        const answer = (await response.json()) as { rows: unknown; statements: Record<string, unknown>[] };

        expect(answer.rows).toEqual(RECORDS);
        expect(answer.statements.map(({ rows, warnings }) => [(rows as unknown[]).length, warnings])).toEqual([
          [500, undefined],
          [ROWS.length, undefined],
        ]);
        // Once they were sent it has its room.
        (await waiting)?.holds(0);
        expect(held()).toBe(2 * PAGE_MAX_BYTES);
      } finally {
        others.holds(0);
      }
    },
  );

  test("a script whose scope is ending gives its rows to no page that waits either", async () => {
    const budget = hostCore().answerBudget;
    // Without the rows of the script's first statement there would be room for one more page.
    const others = budget.hold(2 * PAGE_MAX_BYTES - 4_000_000);
    let waiting: Promise<AnswerRoom> | undefined;
    atScopeEnd = () => {
      waiting = budget.take(new AbortController().signal);
    };
    try {
      const response = await answerOf({
        by: "multi-query",
        route: multiQuery,
        body: { sql: `${READ}; ${READ}`, options: { limit: ROWS.length } },
      });
      expect(budget.state().waiting).toBe(1);
      const answer = (await response.json()) as { statements: { rows: unknown }[] };

      expect(answer.statements.map(({ rows }) => rows)).toEqual([RECORDS, RECORDS]);
      (await waiting)?.holds(0);
    } finally {
      others.holds(0);
    }
  });

  test.each(ASKS)(
    "$by: a large row is on its way for one request at a time where it takes a page, and smaller ones at the same time",
    async (ask) => {
      const most = async (announced: number) => {
        let onTheirWay = 0;
        let peak = 0;
        // The package says so before it reads the row, and answers it some turns after the host asked for it.
        largeRow = {
          bytes: announced,
          read: async () => {
            peak = Math.max(peak, (onTheirWay += 1));
            for (let turn = 0; turn < 5; turn += 1) {
              // oxlint-disable-next-line no-await-in-loop -- the turns follow one another.
              await new Promise((resolve) => setImmediate(resolve));
            }
            onTheirWay -= 1;
          },
        };
        const answers = await Promise.all([1, 2, 3].map(() => answerOf(ask)));
        expect(await Promise.all(answers.map((answer) => answer.json()))).toEqual(
          answers.map(() => expect.objectContaining({ rows: [{ id: 0, note: "large" }] })),
        );
        return peak;
      };

      expect(await most(PAGE_MAX_BYTES)).toBe(1);
      expect(await most(PAGE_MAX_BYTES / 4)).toBe(3);
      expect([held(), hostCore().rowBudget.state().held]).toEqual([0, 0]);
    },
  );

  test.each(ASKS)("$by: a client that stops taking them leaves none held", async (ask) => {
    const reader = (await answerOf(ask)).body!.getReader();
    expect((await reader.read()).done).toBe(false);
    expect(held()).toBeGreaterThan(BATCH_MAX_BYTES);

    await reader.cancel();

    expect(held()).toBe(0);
  });

  test.each(ASKS)("$by: a request that leaves while they are read leaves none held", async (ask) => {
    const quiet = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const request = new AbortController();
      const holding: number[] = [];
      atPull = (pull) => {
        // Past the batch from which a page has its room.
        if (pull === 3) holding.push(held());
        if (pull === 3) request.abort();
      };

      await answerOf(ask, request.signal);

      expect(holding[0]).toBeGreaterThan(BATCH_MAX_BYTES);
      expect(held()).toBe(0);
    } finally {
      quiet.mockRestore();
    }
  });

  test.each(ASKS)("$by: a run that fails while they are read leaves none held", async (ask) => {
    const quiet = ["warn", "error"] as const;
    const spies = quiet.map((level) => spyOn(logger, level).mockImplementation(() => {}));
    try {
      const holding: number[] = [];
      atPull = (pull) => {
        if (pull < 3) return;
        holding.push(held());
        throw providerError("query", { message: "the connection was reset" });
      };

      const response = await answerOf(ask);
      const answer = await response.text();

      expect(holding.at(-1)).toBeGreaterThan(BATCH_MAX_BYTES);
      expect(held()).toBe(0);
      // Of the failed page nothing is answered; a script still answers the 500 rows of the statement before it.
      expect(answer.includes('"id":499,')).toBe(ask.body.sql !== READ);
      expect(answer).not.toContain('"id":500,');
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});
