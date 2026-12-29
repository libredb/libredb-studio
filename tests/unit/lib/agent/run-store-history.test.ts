import { afterEach, describe, expect, test } from "bun:test";
import type { LocalWorld } from "@workflow/world-local";
import { type AgentHistoryEntry, decodeHistoryCursor } from "@/lib/agent/history";
import { AgentRunStore } from "@/lib/agent/run-store";
import { AgentStateError } from "@/lib/agent/state-guard";
import { platformTimeoutMs } from "../../../helpers/platform-timeout";
import { ledgerFolder, localWorldAt, releaseLedgerFolders } from "../../../helpers/local-world";

/**
 * The history index over a REAL `@workflow/world-local`, for the same reason
 * `run-store.test.ts` runs against one: the properties under test are durability
 * properties. A mock world would prove the store calls what it calls; it would
 * not prove that a second store reads a history entry the first one wrote.
 */

/**
 * The time the listing over 10 000 entries is held to, and the kill bound the test and its
 * cleanup get.
 *
 * On linux-x64 this test runs in 0.47s and the whole file in 0.76s, so both are slack by
 * orders of magnitude and catch only a catastrophic regression. The Windows raise through
 * `platformTimeoutMs` and the Windows-sized kill bound were measured on the earlier ledger
 * runtime, which wrote one file per entry: there the file took 141.7s on windows-latest and
 * this test alone 128.6s (CI run 35242402285). The ledger is now rows in one SQLite file, and
 * no Windows run has measured it since, so both stay until one does; the kill bound is a
 * backstop, and the claim is what has to stay tight on the leg that runs in 0.47s.
 */
const LISTING_BUDGET_MS = platformTimeoutMs(120_000);

function freshDataDir(): string {
  const dir = ledgerFolder("agent-run-history-");
  return dir;
}

function storeAt(dataDir = freshDataDir()): { store: AgentRunStore; dataDir: string } {
  const world: LocalWorld = localWorldAt(dataDir);
  return { store: new AgentRunStore({ world }), dataDir };
}

function finish(overrides: Partial<AgentHistoryEntry> = {}): Omit<AgentHistoryEntry, "kind"> {
  return {
    atMs: 1_700_000_000_000,
    runId: "arun_1",
    sessionId: "ada",
    threadId: "arun_1",
    objective: "Why is checkout slow?",
    workflowType: "investigation",
    mode: "agent",
    connectionId: "seed:sales",
    createdAtMs: 1_699_999_000_000,
    status: "succeeded",
    answered: true,
    ...overrides,
  };
}

const OPENED = {
  mode: "agent",
  actor: { sessionId: "ada", role: "admin" },
  connectionId: "seed:sales",
  objective: "Why is checkout slow?",
} as const;

afterEach(async () => {
  expect(await releaseLedgerFolders()).toEqual([]);
});

describe("AgentRunStore — the history index", () => {
  test("records a finished run and lists it back as one conversation", async () => {
    const { store } = storeAt();

    await store.recordHistoryFinish(finish());
    const page = await store.listConversations("ada");

    expect(page.conversations).toHaveLength(1);
    expect(page.conversations[0]).toMatchObject({
      threadId: "arun_1",
      steps: [
        {
          runId: "arun_1",
          objective: "Why is checkout slow?",
          workflowType: "investigation",
          mode: "agent",
          status: "succeeded",
          answered: true,
          connectionId: "seed:sales",
        },
      ],
    });
    expect(page.nextCursor).toBeNull();
  });

  test("scopes the listing to the actor's session", async () => {
    const { store } = storeAt();

    await store.recordHistoryFinish(finish());
    const page = await store.listConversations("grace");

    expect(page.conversations).toEqual([]);
  });

  test("groups two steps of one thread into one conversation, oldest first", async () => {
    const { store } = storeAt();

    await store.recordHistoryFinish(finish({ runId: "arun_1", threadId: "arun_1", atMs: 1_000 }));
    await store.recordHistoryFinish(
      finish({
        runId: "arun_2",
        threadId: "arun_1",
        atMs: 2_000,
        objective: "And which table drives it?",
        status: "failed",
        answered: false,
      }),
    );

    const page = await store.listConversations("ada");
    expect(page.conversations).toHaveLength(1);
    expect(page.conversations[0]?.steps.map((step) => step.runId)).toEqual(["arun_1", "arun_2"]);
    expect(page.conversations[0]?.steps[1]).toMatchObject({ status: "failed", answered: false });
  });

  test("orders conversations newest first and pages with a cursor", async () => {
    const { store } = storeAt();

    for (const [n, atMs] of [
      [1, 1_000],
      [2, 2_000],
      [3, 3_000],
    ] as const) {
      await store.recordHistoryFinish(finish({ runId: `arun_${n}`, threadId: `arun_${n}`, atMs }));
    }

    const first = await store.listConversations("ada", { limit: 2 });
    expect(first.conversations.map((c) => c.threadId)).toEqual(["arun_3", "arun_2"]);
    expect(first.nextCursor).not.toBeNull();

    const cursor = decodeHistoryCursor(first.nextCursor as string);
    expect(cursor).not.toBeNull();
    const second = await store.listConversations("ada", { limit: 2, cursor: cursor ?? undefined });
    expect(second.conversations.map((c) => c.threadId)).toEqual(["arun_1"]);
    expect(second.nextCursor).toBeNull();
  });

  test("survives a second store over the same directory", async () => {
    const first = storeAt();
    await first.store.recordHistoryFinish(finish());

    const second = new AgentRunStore({ world: localWorldAt(first.dataDir) });
    const page = await second.listConversations("ada");

    expect(page.conversations).toHaveLength(1);
  });

  test("refuses to persist an index entry carrying a result payload", async () => {
    const { store } = storeAt();

    const hostile = { ...finish(), rows: [{ id: 1 }] } as unknown as Omit<AgentHistoryEntry, "kind">;

    let caught: unknown;
    try {
      await store.recordHistoryFinish(hostile);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(AgentStateError);
    expect((await store.listConversations("ada")).conversations).toEqual([]);
  });

  test("a missing history stream reads as an empty list, not an error (P0#7)", async () => {
    const { store } = storeAt();

    const page = await store.listConversations("nobody");

    expect(page.conversations).toEqual([]);
    expect(page.nextCursor).toBeNull();
  });

  test("scopes by the identity value, so the same user keeps their history across sessions (P0#8)", async () => {
    const { store } = storeAt();

    // The value is the USER identity, not the session: `AgentRunActor.sessionId`
    // is set to `session.username` by the start route, so a new JWT for the same
    // account carries the same value and reads the same stream. A different
    // identity — even a case difference — reads a different, empty stream.
    await store.recordHistoryFinish(finish({ sessionId: "koray" }));
    expect((await store.listConversations("koray")).conversations).toHaveLength(1);
    // A fresh session token for the same account is the same username, so it
    // still sees the history it wrote under a previous session.
    expect((await store.listConversations("koray")).conversations[0]?.steps[0]?.runId).toBe("arun_1");
    expect((await store.listConversations("KORAY")).conversations).toEqual([]);
  });

  test("N physical index writes fold into one logical step (P0#3 idempotency)", async () => {
    const { store } = storeAt();

    // Three physical appends of the same run id; the fold must show one step and
    // keep the FIRST entry's data, so a retried finish cannot rewrite the run.
    await store.recordHistoryFinish(finish({ runId: "arun_dup", threadId: "arun_dup", atMs: 1_000 }));
    await store.recordHistoryFinish(finish({ runId: "arun_dup", threadId: "arun_dup", atMs: 2_000, status: "failed" }));
    await store.recordHistoryFinish(
      finish({ runId: "arun_dup", threadId: "arun_dup", atMs: 3_000, status: "cancelled" }),
    );

    const page = await store.listConversations("ada");
    expect(page.conversations).toHaveLength(1);
    expect(page.conversations[0]?.steps).toHaveLength(1);
    expect(page.conversations[0]?.steps[0]).toMatchObject({
      runId: "arun_dup",
      status: "succeeded",
      updatedAtMs: 1_000,
    });
  });

  test("a crash between the ledger and the index leaves the run reopenable but unlisted (P0#6)", async () => {
    const first = storeAt();
    const record = await first.store.openRun({
      mode: "agent",
      actor: { sessionId: "ada", role: "admin" },
      connectionId: "seed:sales",
      objective: "Why is checkout slow?",
    });
    // The ledger records the ending, but the process died before the history
    // index append ran — the crash window between the two writes.
    await first.store.appendEvent(record.runId, {
      kind: "run-finished",
      atMs: 1_700_000_000_000,
      status: "succeeded",
    });

    // A restarted process reads the same files: the run is still the authority,
    // and the index has no entry for it. There is no rebuild, by design.
    const second = new AgentRunStore({
      world: localWorldAt(first.dataDir),
    });
    expect((await second.read(record.runId))?.record.status).toBe("succeeded");
    expect((await second.listConversations("ada")).conversations).toEqual([]);
  });

  test("100 concurrent index writes produce 100 distinct steps, no duplicates (P0#4)", async () => {
    const { store } = storeAt();

    await Promise.all(
      Array.from({ length: 100 }, (_, n) =>
        store.recordHistoryFinish(
          finish({ runId: `arun_${String(n).padStart(3, "0")}`, threadId: "arun_one_thread", atMs: 1_000 + n }),
        ),
      ),
    );

    const page = await store.listConversations("ada");
    expect(page.conversations).toHaveLength(1);
    const stepIds = page.conversations[0]?.steps.map((step) => step.runId) ?? [];
    expect(stepIds).toHaveLength(100);
    expect(new Set(stepIds).size).toBe(100);
  });

  test("lists 10 000 entries within a bounded time and keeps the retention cap (P1#11)", async () => {
    const { store } = storeAt();

    const writes: Promise<void>[] = [];
    for (let n = 0; n < 10_000; n += 1) {
      writes.push(
        store.recordHistoryFinish(
          finish({
            runId: `arun_${String(n).padStart(5, "0")}`,
            threadId: `arun_${String(n).padStart(5, "0")}`,
            atMs: n,
          }),
        ),
      );
      if (writes.length === 250) {
        await Promise.all(writes);
        writes.length = 0;
      }
    }
    await Promise.all(writes);

    const started = performance.now();
    // Ask for more than the retention cap, so the cap is the binding limit and
    // not the default page size: 10 000 entries fold into the newest 50.
    const page = await store.listConversations("ada", { limit: 100 });
    const elapsed = performance.now() - started;

    // The stream holds 10 000 lines; the fold parses them all and then applies
    // the retention cap, so the LISTING is bounded (50) even though the READ is
    // not — the listing cost is O(entries), which is the documented limit. The
    // store reads in 1 000-chunk pages (`STREAM_CHUNK_PAGE_SIZE`), so the read is
    // ten page queries rather than a hundred 100-chunk ones; the bound below
    // catches a catastrophic regression, not a fast path.
    expect(page.conversations).toHaveLength(50);
    expect(elapsed).toBeLessThan(LISTING_BUDGET_MS);
  }, 240_000);

  test("a run is indexed when it opens, before its ledger, and the finished list leaves it out until it ends", async () => {
    const { store } = storeAt();
    const { runId, createdAtMs } = await store.openRun(OPENED);

    const indexed = (await store.listIndexedConversations("ada", {})).conversations;
    expect(indexed).toEqual([
      {
        threadId: runId,
        steps: [expect.objectContaining({ runId, status: null, createdAtMs, updatedAtMs: createdAtMs })],
      },
    ]);
    // The list the panel shows is what it was: finished conversations only.
    expect((await store.listConversations("ada")).conversations).toEqual([]);

    await store.recordHistoryFinish(finish({ runId, threadId: runId, atMs: createdAtMs + 5 }));
    expect((await store.listConversations("ada")).conversations).toHaveLength(1);
    expect((await store.listIndexedConversations("ada", {})).conversations[0]?.steps).toEqual([
      expect.objectContaining({ runId, status: "succeeded", updatedAtMs: createdAtMs + 5 }),
    ]);
  });

  test("a run that continues a conversation is indexed under that conversation", async () => {
    const { store } = storeAt();
    const first = await store.openRun(OPENED);
    const second = await store.openRun({
      ...OPENED,
      thread: { threadId: first.runId, steps: [{ runId: first.runId, objective: "before" }], text: "" },
    });

    const conversation = await store.indexedConversation("ada", first.runId);
    expect(conversation?.steps.map(({ runId }) => runId)).toEqual([first.runId, second.runId]);
    expect(await store.indexedConversation("grace", first.runId)).toBeNull();
  });

  test("the database of a run is in both of its lines, and with its question", async () => {
    const { store } = storeAt();
    const { runId, createdAtMs } = await store.openRun({ ...OPENED, catalog: "sales" });
    const steps = async () => (await store.listIndexedConversations("ada", {})).conversations[0]?.steps;
    expect(await steps()).toEqual([expect.objectContaining({ runId, status: null, catalog: "sales" })]);
    await store.recordHistoryFinish(finish({ runId, threadId: runId, atMs: createdAtMs + 5, catalog: "sales" }));
    expect(await steps()).toEqual([expect.objectContaining({ status: "succeeded", catalog: "sales" })]);
    expect((await store.listConversations("ada")).conversations[0]?.steps[0]?.catalog).toBe("sales");
  });

  test("the conversations of one database are found behind any number of newer ones about another", async () => {
    const { store } = storeAt();
    const kept = (n: number, over: Partial<AgentHistoryEntry>) =>
      store.recordHistoryFinish(finish({ runId: `arun_${n}`, threadId: `arun_${n}`, atMs: n, ...over }));
    await kept(1, { catalog: "sales" });
    await kept(2, { catalog: "sales" });
    await kept(3, {});
    await kept(4, { connectionId: "seed:crm", catalog: "sales" });
    for (let n = 5; n < 65; n += 1) await kept(n, { catalog: "eu" });

    const sales = { connectionId: "seed:sales", catalog: "sales" };
    const of = async (options: Parameters<typeof store.listIndexedConversations>[1]) => {
      const { conversations, nextCursor } = await store.listIndexedConversations("ada", options);
      return { ids: conversations.map(({ threadId }) => threadId), nextCursor };
    };
    expect(await of({ of: { ...sales, others: false } })).toEqual({ ids: ["arun_2", "arun_1"], nextCursor: null });
    // One that names no database is about none of a server's, and only a connection that names none has it.
    expect((await of({ of: { connectionId: "seed:sales", others: false } })).ids).toEqual(["arun_3"]);

    const others = await of({ limit: 100, of: { ...sales, others: true } });
    expect(others.ids).toHaveLength(50);
    expect(others.ids[0]).toBe("arun_64");
    expect((await of({ limit: 100, of: { connectionId: "seed:sales", catalog: "eu", others: true } })).ids).toEqual([
      "arun_4",
      "arun_3",
      "arun_2",
      "arun_1",
    ]);

    const first = await of({ limit: 1, of: { ...sales, others: false } });
    expect(first.ids).toEqual(["arun_2"]);
    const cursor = decodeHistoryCursor(first.nextCursor as string) ?? undefined;
    expect(await of({ limit: 1, cursor, of: { ...sales, others: false } })).toEqual({
      ids: ["arun_1"],
      nextCursor: null,
    });
  });

  test("a run whose index entry cannot be written is not opened", async () => {
    const world = localWorldAt(freshDataDir());
    const failing = {
      streams: {
        write: async (runId: string, name: string, chunk: string | Uint8Array) => {
          if (name.startsWith("agent-history-")) throw new Error("the disk is full");
          await world.streams.write(runId, name, chunk);
        },
        getChunks: world.streams.getChunks.bind(world.streams),
        get: world.streams.get.bind(world.streams),
        close: world.streams.close.bind(world.streams),
      },
    };
    const store = new AgentRunStore({ world: failing });

    await expect(store.openRun({ ...OPENED, runId: "arun_full" })).rejects.toThrow("the disk is full");
    expect(await store.read("arun_full")).toBeNull();
  });

  test("a counted read answers what a whole read does, a capture's objects counted, over any chunk borders", async () => {
    const world = localWorldAt(freshDataDir());
    const store = new AgentRunStore({ world });
    const { runId } = await store.openRun({ ...OPENED, objective: "Sipariş tablosu neden yavaş? \u{1F600}" });
    const object = { name: "orders", kind: "table" };
    const captured = {
      kind: "event",
      event: { kind: "context-captured", atMs: 5, snapshot: { objects: [object, object, object] } },
    };
    // A backend may split a line anywhere, inside a character of several bytes too, so this one goes byte by byte.
    const said = { kind: "event", event: { kind: "closing-statement", atMs: 6, text: "Çok büyük \u{1F600}" } };
    await world.streams.write(runId, `agent-ledger-${runId}`, `${JSON.stringify(captured)}\n`);
    for (const byte of new TextEncoder().encode(`${JSON.stringify(said)}\n`)) {
      await world.streams.write(runId, `agent-ledger-${runId}`, Uint8Array.of(byte));
    }

    const whole = await store.read(runId);
    const counted = await store.readCounted(runId);
    expect(counted?.record.objective).toBe("Sipariş tablosu neden yavaş? \u{1F600}");
    expect(counted?.record.events[0]).toMatchObject({ snapshot: { objects: [], objectCount: 3 } });
    expect(counted?.record.events[1]).toEqual(whole?.record.events[1] as never);
    expect(counted?.record.events[1]).toMatchObject({ text: "Çok büyük \u{1F600}" });
    expect(await store.readCounted("arun_nobody")).toBeNull();
  });

  test("a counted read asks for at most 20 entries at a time", async () => {
    const world = localWorldAt(freshDataDir());
    const { runId } = await new AgentRunStore({ world }).openRun(OPENED);
    for (let at = 0; at < 44; at += 1) {
      const said = { kind: "event", event: { kind: "closing-statement", atMs: at, text: `${at}` } };
      await world.streams.write(runId, `agent-ledger-${runId}`, `${JSON.stringify(said)}\n`);
    }
    const asked: { readonly limit: number | undefined; readonly got: number }[] = [];
    const watched: typeof world = {
      ...world,
      streams: {
        ...world.streams,
        getChunks: async (...given) => {
          const page = await world.streams.getChunks(...given);
          asked.push({ limit: given[2]?.limit, got: page.data.length });
          return page;
        },
      },
    };
    const counted = await new AgentRunStore({ world: watched }).readCounted(runId);
    expect(counted?.record.events).toHaveLength(44);
    expect(asked).toEqual([
      { limit: 20, got: 20 },
      { limit: 20, got: 20 },
      { limit: 20, got: 5 },
    ]);
  });
});
