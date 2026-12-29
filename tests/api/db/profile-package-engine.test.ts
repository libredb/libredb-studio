/**
 * `POST /api/db/profile` on an engine an admitted provider package serves, through the real `resolveServedConnection`,
 * the provider factory's real editor cache, the real profile reads (src/lib/api/profile-reads.ts) and the real host
 * core: the route opens the package's editor session once, quotes the names by Studio's own forms, and sends each
 * statement it composed exactly as composed, every row as its page, and the sample as the editor statement's bounded
 * page of five, a reserved word among the names quoted; a number, a binary and a NULL the package answers are written
 * as the profile renders them; a record that offers no column profile, and a catalog one does not offer, is refused
 * before any open; a package's failure is answered in the words its register row grants, through core's scrub, and one
 * that ends the profile answers its own status, logged once.
 *
 * The packages are written into a scratch providers directory and admitted by Studio's boot admission
 * (tests/helpers/package-session-fixture.ts); each function calls the hook a case sets. Only `@/lib/auth` is mocked;
 * the editor's open is wrapped to record what it was handed, calling the real function, the legacy provider's own
 * entry points reject by name, and the query events sink's recording is replaced to capture what the route hands it.
 * Nothing awaits a timer: the leaving case waits on a promise the package's open resolves when it starts. No file mode,
 * link, real path or line ending is read, and the fixture's paths are built with `path.join`, so the same step is
 * reached on Linux, macOS and Windows.
 */
// oxlint-disable no-await-in-loop -- each post runs after the one before, on one rate limiter cleared per post.
import { afterAll, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import { providerError } from "@libredb/provider-sdk/errors";
import { randomUUID } from "node:crypto";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { prepareHostPage } from "@/lib/db/host-paging";
import type { EngineRecord } from "@/lib/db/server-catalog";
import { logger } from "@/lib/logger";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { installHostCore } from "@/lib/provider-host/instance";
import type { QueryEventInput } from "@/lib/query-events/types";
import { parseResponseJSON } from "../../helpers/mock-next";
import { type EditableEngine, withHostPaging } from "../../helpers/package-catalog";
import {
  admitSessionPackages,
  declaredGrammarSha256,
  hooksKey,
  type SessionHooks,
  type SessionPackage,
  setHooks,
} from "../../helpers/package-session-fixture";
import { removeScratch, scratchDirectory } from "../../helpers/provider-artifacts";
import { bundledProviderError } from "../../helpers/bundled-provider-error";
import { HELD_EDITOR_LANGUAGES } from "@/lib/db/held-editor-languages";
import * as dialectRequests from "@/lib/provider-host/dialect-requests";
import { PACKAGE_REQUEST_DECLINED_SENTENCE } from "@/lib/provider-host/dialect-requests";
import { PackageFunctionError } from "@/lib/provider-host/package-functions";
import { PARITY_COLUMNS, PARITY_PATH, PARITY_PROFILE, parityExecute } from "../../helpers/profile-parity-fixture";

const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mock(async () => ({ role: "admin", username: "admin", iat: 1_700_000_000 })),
  readSession: mock(async () => ({
    kind: "authenticated",
    session: { role: "admin", username: "admin", iat: 1_700_000_000 },
  })),
}));

/*
 * The editor's opens, by the engine each was handed, around the real open; neither of the legacy provider's own entry
 * points is reached: each rejects by name.
 */
const opens: string[] = [];
const unreached = () => Promise.reject(new Error("the factory's getOrCreateProvider was reached"));
// Each real function is held before its module is mocked: a mocked module's namespace object answers the mock, so a
// delegate read through it would call itself.
const realFactory = { ...(await import("@/lib/db/factory")) };
const openEditorSession = realFactory.getOrCreateEditorSession;
mock.module("@/lib/db/factory", () => ({
  ...realFactory,
  getOrCreateProvider: unreached,
  getOrCreateEditorSession: (...args: Parameters<typeof openEditorSession>) => {
    opens.push(args[1].id);
    return openEditorSession(...args);
  },
}));

/*
 * The query events the route records, captured in place of the sink's recording. Governance is off in this file, where
 * the real recorder returns at once, so not handing the input on changes nothing a case reads.
 */
const recordedEvents: QueryEventInput[] = [];
const realSink = { ...(await import("@/lib/query-events/sink")) };
mock.module("@/lib/query-events/sink", () => ({
  ...realSink,
  recordQueryEvent: (input: QueryEventInput) => {
    recordedEvents.push(input);
  },
}));

const { POST } = await import("@/app/api/db/profile/route");
const { clearProviderCache } = await import("@/lib/db/factory");

/** An engine that states no paging: its session is sent the page. */
const SESSION = "acmepfsession";
/** The same, stating the paging Studio writes under a grammar its register row reviews, which grants its own words. */
const HOST = "acmepfhost";
/** The SDK's minimal manifest's engine, withholding its column profile. */
const MINIMAL = "acmepfminimal";
/** A JSON engine whose dialect row names its package's request functions, a count among them, and offers Profile. */
const DOCS = "acmepfdocs";

/** The names the documents engine's dialect row states for its request functions. */
const DOC_REQUESTS = Object.freeze({
  table: "treeClickRequest",
  select: "generateQueryRequest",
  count: "countRequest",
});

/**
 * An engine edit giving the engine Studio's held JSON editor language and a dialect row of its own that offers Profile
 * and Generate Count Query and names request functions, so its package's entry exports the three, each calling the hook
 * of its own name; it states no SQL text, SQL writing or migration DDL.
 */
const writesDocumentRequests = (engine: EditableEngine) => {
  const held = HELD_EDITOR_LANGUAGES.json;
  engine.editor = {
    ...engine.editor,
    dialect: {
      name: "acmepfdocs",
      offersColumnProfiling: true,
      offersCountQuery: true,
      withholdsSqlExport: true,
      requestFunctions: { ...DOC_REQUESTS },
    },
    language: { queryLanguage: "json", monacoId: "json", accent: held.accent },
  };
  for (const member of ["sqlText", "sqlWriting", "migrationDdl"]) {
    delete (engine as Record<string, unknown>)[member];
  }
};

/** An engine edit withholding the column profile its engine would otherwise be offered. */
const withholdsProfile = (engine: EditableEngine) => {
  (engine.editor as Record<string, unknown>).withholdsColumnProfile = true;
};
const HOST_PACKAGE: SessionPackage = {
  name: "acme-pf-host",
  engine: HOST,
  edit: withHostPaging(),
};

const providers = scratchDirectory("studio-profile-package-");
let engines: Map<string, EngineRecord>;

beforeAll(async () => {
  installHostCore(createHostCore(), "test");
  engines = await admitSessionPackages(
    providers,
    [
      { name: "acme-pf-session", engine: SESSION },
      HOST_PACKAGE,
      { name: "acme-pf-minimal", engine: MINIMAL, edit: withholdsProfile },
      { name: "acme-pf-docs", engine: DOCS, edit: writesDocumentRequests },
    ],
    { [HOST]: { grammarSha256: declaredGrammarSha256(HOST_PACKAGE), ownWords: "scrubbed" } },
  );
});
afterAll(async () => {
  await clearProviderCache();
  removeScratch(providers);
});

/** One call a package's hooks saw, by its name, with its arguments. */
interface SeenCall {
  readonly name: string;
  readonly args: unknown[];
}

/** A result source answering `rows` under `columns`, in batches no larger than the pump asks for. */
function source(rows: unknown[][], columns: readonly { name: string; type?: string }[]) {
  let at = 0;
  return {
    columns,
    next: (limit: { maxRows: number }) => {
      const batch = rows.slice(at, at + limit.maxRows);
      at += batch.length;
      return Promise.resolve({ rows: batch, done: at >= rows.length });
    },
    close: () => Promise.resolve(),
  };
}

/** An execute answer of `rows` under `columns`. */
function answerOf(columns: readonly { name: string; type?: string }[], rows: unknown[][]) {
  return Promise.resolve({ results: [source(rows, columns)], warnings: [], executionTimeMs: 2, pageApplied: false });
}

/**
 * What a small table of six rows answers each statement the profile composes: its row count, a column's measures, and
 * the sample, six rows of each sampled column; `fail` rejects a statement it names instead.
 */
function tableAnswer(fail?: (statement: string) => unknown) {
  return (_handle: unknown, request: unknown) => {
    const { statement } = request as { statement: string };
    const failure = fail?.(statement);
    if (failure !== undefined) return Promise.reject(failure);
    if (statement.startsWith("SELECT COUNT(*) AS total FROM")) return answerOf([{ name: "total" }], [[BigInt(6)]]);
    if (statement.startsWith("SELECT COUNT(*) AS total_count,") && statement.includes("COUNT(DISTINCT")) {
      return answerOf(
        [
          { name: "total_count" },
          { name: "non_null_count" },
          { name: "distinct_count" },
          { name: "min_value" },
          { name: "max_value" },
        ],
        [[BigInt(6), BigInt(5), BigInt(4), "a", "z"]],
      );
    }
    if (statement.startsWith("SELECT COUNT(*) AS total_count,")) {
      return answerOf([{ name: "total_count" }, { name: "non_null_count" }], [[BigInt(6), BigInt(5)]]);
    }
    if (statement.startsWith("SELECT MIN(")) {
      return answerOf([{ name: "min_value" }, { name: "max_value" }], [["a", "z"]]);
    }
    const columns = SAMPLED.map((name) => ({ name }));
    return answerOf(
      columns,
      Array.from({ length: 6 }, (_, row) => SAMPLED.map((name) => `${name}-${row}`)),
    );
  };
}

/** Hooks for `engine`'s package: its open answers a handle of its own, and its execute `execute`. */
function hooksFor(engine: string, execute: (...args: unknown[]) => Promise<unknown> = tableAnswer()) {
  const calls: SeenCall[] = [];
  const handles: unknown[] = [];
  const push =
    (name: string, answer: (...args: unknown[]) => unknown) =>
    (...args: unknown[]) => {
      calls.push({ name, args });
      return answer(...args);
    };
  setHooks(engine, {
    open: push("open", () => {
      const handle = { session: randomUUID() };
      handles.push(handle);
      return Promise.resolve({ handle });
    }),
    close: push("close", () => Promise.resolve()),
    health: push("health", () => Promise.resolve({})),
    execute: push("execute", execute),
  });
  return { calls, handles };
}

/** The names of the calls `calls` recorded. */
const names = (calls: readonly SeenCall[]) => calls.map(({ name }) => name);

/** The requests each execute of `calls` was sent. */
const requests = (calls: readonly SeenCall[]) =>
  calls.filter(({ name }) => name === "execute").map(({ args }) => args[1]);

/** A connection of `engine` with its own id and a generated secret. */
function connectionOf(engine: string): Record<string, unknown> {
  return { id: `conn-${randomUUID()}`, name: "Shelves", type: engine, host: "kv.local", password: randomUUID() };
}

/** The columns every profile here asks for: a plain name and one holding a double quote. */
const COLUMNS = ["id", 'we"ird'];
/** A column holding a backslash before a double quote and ending in one. */
const BACKSLASHED = 'back\\"slash\\';
/** The columns any sample here reads: the first five a profile asks for. */
const SAMPLED = [...COLUMNS, BACKSLASHED];
/** The table's address: a plain lower-case container and a name Studio's default rule quotes. */
const TABLE_PATH = ["s1", 'Th"ing'];
/** The table's path as Studio's default rule writes it. */
const QUOTED_PATH = 's1."Th""ing"';
/** Each column as Studio's default rule writes it, always quoted. */
const QUOTED_COLUMNS = ['"id"', '"we""ird"'];

/** The route's status and body for `body`, under `signal` when given. */
async function post(
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<{ status: number; body: Record<string, unknown> }> {
  clearRateLimitState();
  const response = await POST(
    new Request("http://localhost:3000/api/db/profile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      ...(signal === undefined ? {} : { signal }),
    }) as never,
  );
  return { status: response.status, body: await parseResponseJSON<Record<string, unknown>>(response) };
}

/** The statement of a column's combined measures, as the route composes it. */
const combined = (column: string) =>
  `SELECT COUNT(*) AS total_count, COUNT(${column}) AS non_null_count, COUNT(DISTINCT ${column}) AS distinct_count, MIN(${column}) AS min_value, MAX(${column}) AS max_value FROM ${QUOTED_PATH}`;

describe("POST /api/db/profile on an engine a provider package serves", () => {
  test("a package engine's profile reads are sent as composed, on its own session", async () => {
    const count = `SELECT COUNT(*) AS total FROM ${QUOTED_PATH}`;
    const sample = `SELECT ${QUOTED_COLUMNS.join(", ")} FROM ${QUOTED_PATH}`;
    const hostRecord = engines.get(HOST);
    if (hostRecord?.paging === null || hostRecord?.paging === undefined)
      throw new Error("the host engine pages nothing");
    // The page writer would bound the count were it a caller's statement; the route sends it as composed.
    expect(prepareHostPage(hostRecord.paging, count, { limit: 5 }).wasLimited).toBe(true);
    const sampleSent: Record<string, { statement: string; page: Record<string, unknown> }> = {
      [SESSION]: { statement: sample, page: { limit: 6, offset: 0 } },
      [HOST]: {
        statement: prepareHostPage(hostRecord.paging, sample, { limit: 6, unlimited: false }).query,
        page: { unlimited: true },
      },
    };
    expect(sampleSent[HOST]?.statement).not.toBe(sample);

    for (const engine of [SESSION, HOST]) {
      opens.length = 0;
      recordedEvents.length = 0;
      const seen = hooksFor(engine);
      const connection = connectionOf(engine);
      const { status, body } = await post({ connection, tablePath: TABLE_PATH, columns: COLUMNS });
      expect([engine, status]).toEqual([engine, 200]);

      // One editor open naming the engine, and every execute on the handle it answered.
      expect(opens).toEqual([engine]);
      expect(names(seen.calls)).toEqual(["open", "execute", "execute", "execute", "execute"]);
      expect(seen.handles).toHaveLength(1);
      for (const call of seen.calls.filter(({ name }) => name === "execute"))
        expect(call.args[0]).toBe(seen.handles[0]);

      // Each statement Studio composed is sent as composed, every row as its page, and nothing else.
      expect(requests(seen.calls)).toEqual([
        { statement: count, page: { unlimited: true } },
        ...QUOTED_COLUMNS.map((column) => ({ statement: combined(column), page: { unlimited: true } })),
        sampleSent[engine],
      ]);
      for (const request of requests(seen.calls)) {
        expect(Reflect.ownKeys(request as object).sort()).toEqual(["page", "statement"]);
      }

      // The figures from the bigint counts, and at most five sample values from six answered rows.
      expect(body).toEqual({
        tableName: 'Th"ing',
        totalRows: 6,
        columns: COLUMNS.map((name) => ({
          name,
          totalRows: 6,
          nullCount: 1,
          nullPercent: 17,
          distinctCount: 4,
          minValue: "a",
          maxValue: "z",
          sampleValues: [0, 1, 2, 3, 4].map((row) => `${name}-${row}`),
        })),
      });
      expect(
        recordedEvents.map(({ source: kind, connection: named, statement, statementType, status: ended }) => [
          kind,
          named.engine,
          statement,
          statementType,
          ended,
        ]),
      ).toEqual([["profile", engine, QUOTED_PATH, "SELECT", "success"]]);
    }

    // A column holding a backslash before a double quote, and ending in one, is sent as Studio's default rule writes
    // it: the quote doubled, each backslash as written, inside one quoted name.
    const backslashed = hooksFor(SESSION);
    const { status } = await post({ connection: connectionOf(SESSION), tablePath: TABLE_PATH, columns: [BACKSLASHED] });
    expect(status).toBe(200);
    const quoted = '"back\\""slash\\"';
    expect(requests(backslashed.calls)).toEqual([
      { statement: count, page: { unlimited: true } },
      { statement: combined(quoted), page: { unlimited: true } },
      { statement: `SELECT ${quoted} FROM ${QUOTED_PATH}`, page: { limit: 6, offset: 0 } },
    ]);
  });

  test("answers the parity fixture's profile, the one the providers entry's readObjectProfile answers for the same answers", async () => {
    hooksFor(SESSION, parityExecute);
    const { status, body } = await post({
      connection: connectionOf(SESSION),
      tablePath: PARITY_PATH,
      columns: PARITY_COLUMNS,
    });
    expect(status).toBe(200);
    expect(body as unknown).toEqual(PARITY_PROFILE);
  });

  test("a package engine whose record offers no column profile is refused by name before any open, and a catalog is refused one that offers it", async () => {
    const minimal = hooksFor(MINIMAL);
    const offered = hooksFor(SESSION);
    opens.length = 0;
    const refused = await post({ connection: connectionOf(MINIMAL), tablePath: TABLE_PATH, columns: COLUMNS });
    expect([refused.status, refused.body.code, refused.body.outcome, refused.body.error]).toEqual([
      400,
      "FACET_NOT_OFFERED",
      "not-sent",
      "This connection's engine offers no column profile in this LibreDB Studio, so Studio opened nothing.",
    ]);
    const catalog = await post({
      connection: connectionOf(SESSION),
      tablePath: TABLE_PATH,
      columns: COLUMNS,
      catalog: "other",
    });
    // A catalog on a connection that serves no catalog session, Studio's own refusal.
    expect([catalog.status, catalog.body.code, catalog.body.outcome, catalog.body.error]).toEqual([
      400,
      "CONFIG_ERROR",
      "not-sent",
      `This ${SESSION} connection runs every request in its own database and cannot run one in "other"`,
    ]);
    expect([opens, names(minimal.calls), names(offered.calls)]).toEqual([[], [], []]);
  });

  test("a package engine's refused measure is reported in Studio's sentence where no register row grants its words and in its own words through core's scrub where one does, and a failure that ends the profile answers its own status, logged once", async () => {
    const { providerError, directory } = await bundledProviderError();
    const marker = randomUUID();
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      const refusingDistinct = (words: string) =>
        tableAnswer((statement) =>
          statement.includes("COUNT(DISTINCT") ? providerError("query", { message: words }) : undefined,
        );
      const warningsOf = (body: Record<string, unknown>) =>
        (body.columns as { warnings?: string[] }[]).map((column) => column.warnings);

      // No register row grants the session-paged engine its words: Studio's sentence naming the code.
      hooksFor(SESSION, refusingDistinct(`no distinct here ${marker}`));
      const ungranted = await post({ connection: connectionOf(SESSION), tablePath: TABLE_PATH, columns: ["id"] });
      expect(ungranted.status).toBe(200);
      expect(warningsOf(ungranted.body)).toEqual([
        ["Distinct count: The provider package's execute failed (QUERY_ERROR); the server's log holds its words."],
      ]);
      expect(JSON.stringify(ungranted.body)).not.toContain(marker);

      // The host engine's row grants its words: the package's own, through core's scrub.
      hooksFor(HOST, refusingDistinct(`no distinct here ${marker}`));
      const granted = await post({ connection: connectionOf(HOST), tablePath: TABLE_PATH, columns: ["id"] });
      expect(warningsOf(granted.body)).toEqual([[`Distinct count: no distinct here ${marker}`]]);

      // A message holding the connection's generated password never reaches the answer.
      const connection = connectionOf(HOST);
      const secret = connection.password as string;
      hooksFor(HOST, refusingDistinct(`no distinct for ${secret}`));
      const scrubbed = await post({ connection, tablePath: TABLE_PATH, columns: ["id"] });
      expect(scrubbed.status).toBe(200);
      expect(JSON.stringify(scrubbed.body)).not.toContain(secret);
      expect(warningsOf(scrubbed.body)).toEqual([
        [
          "Distinct count: (Studio withheld this text because it contained a credential of this connection. A password that is also a word of the text, such as the user name, causes this too: choose one used nowhere else)",
        ],
      ]);

      // A timeout on the count ends the profile with its own status, logged once as the package's: the route writes no
      // second line of the answer, at any level.
      error.mockClear();
      warn.mockClear();
      hooksFor(
        HOST,
        tableAnswer((statement) =>
          statement.startsWith("SELECT COUNT(*) AS total FROM")
            ? providerError("timeout", { message: marker })
            : undefined,
        ),
      );
      const ended = await post({ connection: connectionOf(HOST), tablePath: TABLE_PATH, columns: ["id"] });
      expect([ended.status, ended.body.code]).toEqual([504, "TIMEOUT_ERROR"]);
      expect(error.mock.calls.map(([message]) => message)).toEqual(["A provider package's execute failed"]);
      expect(warn.mock.calls).toEqual([]);
    } finally {
      error.mockRestore();
      warn.mockRestore();
      removeScratch(directory);
    }
  });

  test("a fault a package places in a statement the profile composed is answered without the place, since the request holds no such text", async () => {
    const message = `no such relation ${randomUUID()}`;
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      hooksFor(
        HOST,
        tableAnswer((statement) =>
          statement.startsWith("SELECT COUNT(*) AS total FROM")
            ? providerError("query", { message, position: statement.length })
            : undefined,
        ),
      );
      const gone = await post({ connection: connectionOf(HOST), tablePath: TABLE_PATH, columns: ["id"] });
      expect([gone.status, gone.body.code, gone.body.error]).toEqual([400, "QUERY_ERROR", message]);
      expect(gone.body).not.toHaveProperty("details");
    } finally {
      error.mockRestore();
    }
  });

  test("a package engine's failed open answers a connection error not-sent, in Studio's sentence where no register row grants its words and in its own words where one does, sends nothing and is logged once", async () => {
    const marker = randomUUID();
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      const answers: Record<string, unknown>[] = [];
      for (const engine of [SESSION, HOST]) {
        error.mockClear();
        warn.mockClear();
        const calls: SeenCall[] = [];
        setHooks(engine, {
          open: (...args: unknown[]) => {
            calls.push({ name: "open", args });
            return Promise.reject(new Error(`open words ${marker}`));
          },
          close: () => Promise.resolve(),
          health: () => Promise.resolve({}),
          execute: (...args: unknown[]) => {
            calls.push({ name: "execute", args });
            return Promise.reject(new Error("the profile sent a statement"));
          },
        });
        const { status, body } = await post({
          connection: connectionOf(engine),
          tablePath: TABLE_PATH,
          columns: COLUMNS,
        });
        expect([engine, status, body.code, body.outcome]).toEqual([engine, 503, "CONNECTION_ERROR", "not-sent"]);
        answers.push(body);
        expect(names(calls)).toEqual(["open"]);
        // Logged once, as the package's open: the route writes no second line of the answer, at any level.
        expect([engine, error.mock.calls.map(([message]) => message)]).toEqual([
          engine,
          ["A provider package's open failed"],
        ]);
        expect([engine, warn.mock.calls]).toEqual([engine, []]);
      }
      // No register row grants the session-paged engine its words: Studio's sentence naming the code, never the words.
      expect(answers[0]?.error).toBe(
        "The provider package's open failed (INTERNAL_ERROR); the server's log holds its words.",
      );
      expect(JSON.stringify(answers[0])).not.toContain(marker);
      // The host engine's row grants its words: the package's own, through core's scrub.
      expect(answers[1]?.error).toBe(`open words ${marker}`);
    } finally {
      error.mockRestore();
      warn.mockRestore();
      hooksFor(SESSION);
      hooksFor(HOST);
    }
  });

  test("a request that leaves while a package engine's session opens answers 499 not-sent and sends nothing", async () => {
    const opening = Promise.withResolvers<void>();
    const held = Promise.withResolvers<unknown>();
    const calls: SeenCall[] = [];
    setHooks(SESSION, {
      open: (...args: unknown[]) => {
        calls.push({ name: "open", args });
        opening.resolve();
        return held.promise;
      },
      close: () => Promise.resolve(),
      health: () => Promise.resolve({}),
      execute: (...args: unknown[]) => {
        calls.push({ name: "execute", args });
        return Promise.reject(new Error("the profile sent a statement"));
      },
    });
    const controller = new AbortController();
    const answer = post(
      { connection: connectionOf(SESSION), tablePath: TABLE_PATH, columns: COLUMNS },
      controller.signal,
    );
    await opening.promise;
    controller.abort();
    const { status, body } = await answer;
    expect([status, body.code, body.outcome]).toEqual([499, "QUERY_CANCELLED", "not-sent"]);
    // The open goes on for the next request; it answers, and no statement was sent.
    held.resolve({ handle: { session: randomUUID() } });
    await held.promise;
    expect(names(calls)).toEqual(["open"]);
  });

  test("a package engine's number, binary and NULL answers are written as the profile renders them: a number as its digits, a binary min and max as hex and not as a serialized Buffer, a NULL sample as NULL", async () => {
    const binary = () => new Uint8Array([0xde, 0xad]);
    const measures = [
      { name: "total_count" },
      { name: "non_null_count" },
      { name: "distinct_count" },
      { name: "min_value" },
      { name: "max_value" },
    ];
    const answers = new Map<string, () => Promise<unknown>>([
      [`SELECT COUNT(*) AS total FROM ${QUOTED_PATH}`, () => answerOf([{ name: "total" }], [[200]])],
      [combined('"total"'), () => answerOf(measures, [[200, 200, 200, 2.5, 500]])],
      [combined('"payload"'), () => answerOf(measures, [[200, 200, 1, binary(), binary()]])],
      [
        `SELECT "total", "payload" FROM ${QUOTED_PATH}`,
        () =>
          answerOf(
            [{ name: "total" }, { name: "payload" }],
            [
              [2.5, binary()],
              [null, null],
            ],
          ),
      ],
    ]);
    hooksFor(SESSION, (_handle: unknown, request: unknown) => {
      const { statement } = request as { statement: string };
      const answer = answers.get(statement);
      if (answer === undefined) throw new Error(`no stated answer for ${statement}`);
      return answer();
    });
    try {
      const { status, body } = await post({
        connection: connectionOf(SESSION),
        tablePath: TABLE_PATH,
        columns: ["total", "payload"],
      });
      expect(status).toBe(200);
      expect(body.columns).toEqual([
        {
          name: "total",
          totalRows: 200,
          nullCount: 0,
          nullPercent: 0,
          distinctCount: 200,
          minValue: "2.5",
          maxValue: "500",
          sampleValues: ["2.5", "NULL"],
        },
        {
          name: "payload",
          totalRows: 200,
          nullCount: 0,
          nullPercent: 0,
          distinctCount: 1,
          minValue: "\\xdead",
          maxValue: "\\xdead",
          sampleValues: ["\\xdead", "NULL"],
        },
      ]);
    } finally {
      hooksFor(SESSION);
    }
  });

  // A lowercase reserved word passes the bare-name test, so it went into the statement unquoted and the engine read it
  // as a keyword: `COUNT(order)` is a syntax error (#2245).
  test("a column named after a reserved word is quoted in every statement the profile sends a package engine (#2245)", async () => {
    const seen = hooksFor(SESSION);
    const { status } = await post({ connection: connectionOf(SESSION), tablePath: TABLE_PATH, columns: ["order"] });
    expect(status).toBe(200);
    expect(requests(seen.calls)).toEqual([
      { statement: `SELECT COUNT(*) AS total FROM ${QUOTED_PATH}`, page: { unlimited: true } },
      { statement: combined('"order"'), page: { unlimited: true } },
      { statement: `SELECT "order" FROM ${QUOTED_PATH}`, page: { limit: 6, offset: 0 } },
    ]);
  });

  test("a collection of an engine whose package writes its requests is profiled over the documents its select request reads", async () => {
    const select = `read ${randomUUID()}`;
    const count = `count ${randomUUID()}`;
    const handed: unknown[][] = [];
    const documentColumns = [{ name: "_id" }, { name: "name" }, { name: "address" }, { name: "tags" }];
    const documents: unknown[][] = [
      [1, "ada", { city: "Oslo", geo: { lat: 59 } }, ["a"]],
      [2, null, { city: "Oslo" }, ["a"]],
      [3, "bob", "unknown", null],
      [4, "ada", { city: null }, ["b", "c"]],
    ];
    const seen = hooksFor(DOCS, (_handle, request) => {
      const { statement } = request as { statement: string };
      if (statement === select) return answerOf(documentColumns, documents);
      if (statement === count) return answerOf([{ name: "n" }], [[BigInt(1234)]]);
      return Promise.reject(new Error(`an unexpected statement: ${statement}`));
    });
    setHooks(DOCS, {
      ...((globalThis as Record<symbol, unknown>)[hooksKey(DOCS)] as SessionHooks),
      [DOC_REQUESTS.table]: () => {
        throw new Error("a profile never writes the tree click");
      },
      [DOC_REQUESTS.select]: (...args: unknown[]) => {
        handed.push(["select", ...args]);
        return select;
      },
      [DOC_REQUESTS.count]: (...args: unknown[]) => {
        handed.push(["count", ...args]);
        return count;
      },
    });
    recordedEvents.length = 0;
    const columns = ["name", "address.city", "address.geo.lat", "tags"];
    const { status, body } = await post({ connection: connectionOf(DOCS), tablePath: ["shop", "people"], columns });
    expect(status).toBe(200);

    // The package wrote the select from the path and the profiled fields' names, told how many documents the profile
    // samples, and the count from the path alone, each in the scope of an object the tree drew.
    const scope = { namesKey: false, readOnly: false };
    const named = columns.map((name) => ({ name, type: "" }));
    expect(handed).toEqual([
      ["select", ["shop", "people"], named, { ...scope, sampleSize: 1000 }],
      ["count", ["shop", "people"], [], scope],
    ]);
    // Each was sent exactly as written, every row as its page, and nothing else.
    expect(requests(seen.calls)).toEqual([
      { statement: select, page: { unlimited: true } },
      { statement: count, page: { unlimited: true } },
    ]);
    // Each field's figures over the documents read, a dotted field read by path, the total from the count.
    expect(body).toEqual({
      tableName: "people",
      totalRows: 1234,
      columns: [
        {
          name: "name",
          type: "string",
          totalRows: 1234,
          nullCount: 1,
          nullPercent: 25,
          distinctCount: 2,
          sampleValues: ["ada", "NULL", "bob", "ada"],
        },
        {
          name: "address.city",
          type: "string",
          totalRows: 1234,
          nullCount: 2,
          nullPercent: 50,
          distinctCount: 1,
          sampleValues: ["Oslo", "Oslo", "NULL"],
        },
        {
          name: "address.geo.lat",
          type: "number",
          totalRows: 1234,
          nullCount: 3,
          nullPercent: 75,
          distinctCount: 1,
          sampleValues: ["59"],
        },
        {
          name: "tags",
          type: "object",
          totalRows: 1234,
          nullCount: 1,
          nullPercent: 25,
          distinctCount: 2,
          sampleValues: ['["a"]', '["a"]', "NULL", '["b","c"]'],
        },
      ],
    });
    // The run is recorded with the select request as its statement.
    expect(
      recordedEvents.map(({ source: kind, statement, statementType }) => [kind, statement, statementType]),
    ).toEqual([["profile", select, "SELECT"]]);

    // A select function that declines the collection answers 422 in Studio's sentence, and nothing is sent.
    const declined = hooksFor(DOCS);
    setHooks(DOCS, {
      ...((globalThis as Record<symbol, unknown>)[hooksKey(DOCS)] as SessionHooks),
      [DOC_REQUESTS.select]: () => null,
      [DOC_REQUESTS.count]: () => count,
    });
    expect(await post({ connection: connectionOf(DOCS), tablePath: ["shop", "people"], columns })).toEqual({
      status: 422,
      body: { error: PACKAGE_REQUEST_DECLINED_SENTENCE },
    });
    expect(requests(declined.calls)).toEqual([]);
  });

  /** Hooks for the documents engine: its select function writes "read people", its count function is `count`, and its execute `execute`. */
  const documentHooks = (count: () => unknown, execute: (...args: unknown[]) => Promise<unknown>) => {
    const seen = hooksFor(DOCS, execute);
    setHooks(DOCS, {
      ...((globalThis as Record<symbol, unknown>)[hooksKey(DOCS)] as SessionHooks),
      [DOC_REQUESTS.select]: () => "read people",
      [DOC_REQUESTS.count]: count,
    });
    return seen;
  };

  test("a count function that throws answers 502 in Studio's sentence for the package's failure, logged once, and nothing is sent", async () => {
    const thrown = randomUUID();
    const seen = documentHooks(
      () => {
        throw new Error(thrown);
      },
      () => Promise.reject(new Error("nothing is sent")),
    );
    const error = spyOn(logger, "error").mockImplementation(() => {});
    try {
      const answer = await post({ connection: connectionOf(DOCS), tablePath: ["shop", "people"], columns: ["name"] });
      expect(answer).toEqual({
        status: 502,
        body: { error: new PackageFunctionError(DOCS, "/editor/dialect/requestFunctions/count", "threw").message },
      });
      expect(JSON.stringify(answer.body)).not.toContain(thrown);
      expect(error).toHaveBeenCalledTimes(1);
    } finally {
      error.mockRestore();
    }
    expect(requests(seen.calls)).toEqual([]);
  });

  test("a count request that answers no number ends the profile as a configuration error, after both requests were sent", async () => {
    const seen = documentHooks(
      () => "count people",
      (_handle, request) =>
        (request as { statement: string }).statement === "count people"
          ? answerOf([{ name: "n" }], [["many"]])
          : answerOf([{ name: "name" }], [["ada"]]),
    );
    const answer = await post({ connection: connectionOf(DOCS), tablePath: ["shop", "people"], columns: ["name"] });
    expect(answer.status).toBe(400);
    expect(answer.body.error).toBe("This engine's count request answered no number, so the profile has no total.");
    expect(requests(seen.calls)).toEqual([
      { statement: "read people", page: { unlimited: true } },
      { statement: "count people", page: { unlimited: true } },
    ]);
  });

  test("an error the request write raises that is neither a decline nor a package's failure is answered as it is thrown, a server error", async () => {
    const seen = documentHooks(
      () => "count people",
      () => Promise.reject(new Error("nothing is sent")),
    );
    const thrown = new Error(randomUUID());
    const write = spyOn(dialectRequests, "writePackageRequest").mockImplementation(() => {
      throw thrown;
    });
    const error = spyOn(logger, "error").mockImplementation(() => {});
    try {
      const answer = await post({ connection: connectionOf(DOCS), tablePath: ["shop", "people"], columns: ["name"] });
      expect(answer).toEqual({
        status: 500,
        body: { error: thrown.message, code: "INTERNAL_ERROR", statusCode: 500 },
      });
      expect(error).toHaveBeenCalledWith("Unhandled error", thrown, { route: "api/db/profile" });
    } finally {
      write.mockRestore();
      error.mockRestore();
    }
    expect(requests(seen.calls)).toEqual([]);
  });
});
