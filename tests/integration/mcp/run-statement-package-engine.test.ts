/**
 * A provider package's engine served on MCP by the statement tool of its own declared statement language:
 * where its register row grants it that language, agent execution and every MCP claim, and its package honours
 * `readOnly`, the tool sends each admitted statement through the package's read-only statement session, opened once per
 * key through the package's own `open` by the provider factory's real profiled cache, under the host core's read-only
 * execute; a request the language's form refuses, and a connection whose agent credential the engine's grant does not
 * take, are refused before any open, and a connection that states one the grant takes is read as that agent credential;
 * a package arm names no next offset and reports no page limit; a failure of the package's open or execute is answered
 * by the record's grant of its own words and logged once, as is an answer outside the declaration's metadata-only
 * columns; Studio's own failures are answered as Studio's; and a stopped wait releases the call at its deadline while
 * the package's open runs on.
 *
 * The packages are written into a scratch providers directory and admitted by Studio's boot admission
 * (tests/helpers/package-session-fixture.ts); each function calls the hook a case sets. The connection is handed to the
 * tool in memory, through a context whose visible list the case sets (`PlantedContext`); the open checks, Vault, the
 * scrub, the opener and the facade are the real ones. Paths are built with `path.join` by the fixture, no file mode,
 * link or line ending is read, and no case awaits a timer before it asserts on a promise: a held open signals the case
 * when the open reaches it, the call's own answer is awaited plainly, and the case releases the open by its own call.
 * Every password and marker is generated at run time.
 *
 * A package engine whose statements are SQL, the language Studio's own `run_read_query` serves, is served by that tool
 * where it states its read query forms and Studio writes its pages: each page is a
 * statement Studio wrote, sent through the package's read-only statement session, every refusal says the engine's
 * declared statements, and a database named on its connection is refused before its session opens.
 */
// oxlint-disable no-await-in-loop -- each package is called after the one before, so its hooks read one call at a time.
import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type CallContext,
  callRefusalSentence,
  DEFAULT_CONNECT_BUDGET_MS,
  type ExecuteRequest,
  type OpenContext,
  rowsSource,
  type SocketEgress,
  sparseRowsSource,
} from "@libredb/provider-sdk/calls";
import { PROVIDER_PROFILE_DENY_CODES, providerError } from "@libredb/provider-sdk/errors";
import { encodeValue, MAX_VALUE_DEPTH, ValueCodecError } from "@libredb/provider-sdk/values";
import { PACKAGE_DEFECT_PREFIX } from "@/lib/api/package-errors";
import type { ReadOnlyStatementTarget } from "@/lib/api/session-target";
import { getServerAuditBuffer } from "@/lib/audit";
import { ConnectionError } from "@/lib/db/errors";
import {
  clearProviderCache,
  getExecutionProfileCacheStats,
  getOrCreateEditorSession,
  getProviderCacheStats,
} from "@/lib/db/factory";
import { languageDataSha256 } from "@libredb/provider-sdk/digests";
import { LINK_LOCAL_HOST } from "@/lib/db/http/egress-policy";
import { engineAuthor, PROVIDER_TEXT_WITHHELD } from "@/lib/db/operations/provider-text";
import { type EngineConnection, forgetServerCatalog, servedEngineRecord } from "@/lib/db/server-catalog";
import { logger } from "@/lib/logger";
import { McpConnectionContext, type MCP_CONNECTIONS_UNREADABLE } from "@/lib/mcp/context";
import {
  databaseContentNotice,
  MCP_ENGINE_ERROR_PREFIX,
  MCP_PROVIDER_BYTE_CAP,
  MCP_PROVIDER_ROW_CAP,
  MCP_RESULT_CAP_BYTES,
  providerTextNotice,
} from "@/lib/mcp/output";
import {
  moreRowsThanPageableHint,
  nextPageHint,
  offsetRefusalText,
  profileRefusalText,
  timeoutText,
} from "@/lib/mcp/tools/read-query-limits";
import { type McpStatementArm, mcpStatementArm, type McpStatementTool } from "@/lib/mcp/tools/statement-arms";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import type { OpenWait } from "@/lib/provider-host/core/open-once";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import type { ManagedConnection } from "@/lib/seed";
import { mcpPackageLanguageRow, withMcpPackageLanguage } from "../../helpers/agent-package-catalog";
import { acmereadData } from "../../helpers/declared-agent-language";
import { pinMcpTestEnvironment, resetMcpTestState } from "../../helpers/mcp-fixtures";
import {
  plantedAgentCredential,
  withHostPaging,
  withLoosestClaims,
  withReadQueryForms,
} from "../../helpers/package-catalog";
import { runArmStatement } from "../../helpers/run-arm-statement";
import {
  admitSessionPackages,
  declaredGrammarSha256,
  type SessionPackage,
  setHooks,
} from "../../helpers/package-session-fixture";
import { CELL_BIG_DIGITS, CELL_INSTANT_TEXT, TAGGED_COLUMNS, taggedRow } from "../../helpers/package-cells";
import { SPARSE_COLUMNS, sparseDocumentRows } from "../../helpers/package-sparse-rows";
import { VECTOR_RESULT_COLUMNS, vectorResultRow } from "../../helpers/package-vector-result";
import { removeScratch, scratchDirectory } from "../../helpers/provider-artifacts";
import { inlinedSdkCopy } from "../../helpers/sdk-copy";

pinMcpTestEnvironment();

/** A package whose row grants no words of its own, and one whose row grants them, each with its own language. */
const CODE = "acmemcprun";
const WORDS = "acmemcprunwords";
/** A package whose row grants no words of its own, its declaration stating one metadata-only operation. */
const METADATA = "acmemcprunmeta";
const CODE_DATA = acmereadData("acmemcprunql", "run_acmemcprun_read");
const WORDS_DATA = acmereadData("acmemcprunwordsql", "run_acmemcprunwords_read");
const METADATA_DATA = acmereadData("acmemcprunmetaql", "run_acmemcprunmeta_read");
/** A code-only package and an own-words one, each with a language whose data states that its answers carry warnings. */
const WARN_CODE = "acmemcpwarn";
const WARN_WORDS = "acmemcpwarnwords";
const WARN_CODE_DATA = answeringWarnings(acmereadData("acmemcpwarnql", "run_acmemcpwarn_read"));
const WARN_WORDS_DATA = answeringWarnings(acmereadData("acmemcpwarnwordsql", "run_acmemcpwarnwords_read"));
/**
 * A package whose row grants one session per connection, its execute honouring readOnly and serving only the read-only
 * statement session: the shape of a one-session engine whose statements are read through agent mode and MCP only.
 */
const ONE = "acmemcpone";
const ONE_DATA = acmereadData("acmemcponeql", "run_acmemcpone_read");
/** A package whose row grants an agent token alone, the shape of a seed that states one for MCP's reads. */
const TOKEN = "acmemcptoken";
const TOKEN_DATA = acmereadData("acmemcptokenql", "run_acmemcptoken_read");
const TOKEN_FORM = plantedAgentCredential("token");
/**
 * A package whose language states its way past a cut result by cut and count (`readPastByCut`), in words generated at
 * run time, so no other text of the fixture can answer them.
 */
const CUT = "acmemcpcut";
const CUT_WAYS = { rows: `raise max_rows ${randomUUID()}`, bytes: `read less ${randomUUID()}` } as const;
const CUT_DATA = readingPastByCut(acmereadData("acmemcpcutql", "run_acmemcpcut_read"), CUT_WAYS);
/**
 * A package whose language states its way past a cut result by count alone (`readPastByCount`), in words generated at
 * run time, so no other text of the fixture can answer them.
 */
const COUNT = "acmemcpcount";
const COUNT_WAY = `read a narrower route ${randomUUID()}`;
const COUNT_DATA = readingPastByCount(acmereadData("acmemcpcountql", "run_acmemcpcount_read"), COUNT_WAY);
/**
 * A package engine whose statements are SQL: the loosest claims, so its statement language is `sql`, host paging and
 * its read query forms, whose statements are a marker generated at run time; its row grants `sql` under the digest of
 * the grammar it declares, agent execution and every MCP claim.
 */
const SQL = "acmemcpsql";
const SQL_STATEMENTS = `a SELECT, or a planted ${randomUUID()}`;
const SQL_PACKAGE: SessionPackage = {
  name: "acme-mcp-sql",
  engine: SQL,
  honours: ["readOnly"],
  offered: ["monitoring.panel"],
  edit: (engine) => {
    withLoosestClaims(engine);
    // One handle per file is a claim the row below does not grant, so the policy leaves it out.
    delete engine.policy.singleWriterFile;
    withHostPaging()(engine);
    withReadQueryForms(SQL_STATEMENTS)(engine);
  },
};
/**
 * A package engine whose statements are SQL and whose session writes its own page: as `SQL_PACKAGE`, but stating no host
 * paging and its paging words as the read query forms' `sessionPaging`, in neutral words no engine of Studio's writes,
 * its execute honouring the page's offset.
 */
const SESSION_SQL = "acmemcpsessionsql";
const SESSION_SQL_PAGING = "ORDER BY ... SKIP m ROWS TAKE n ROWS";
const SESSION_SQL_PACKAGE: SessionPackage = {
  name: "acme-mcp-session-sql",
  engine: SESSION_SQL,
  honours: ["offset", "readOnly"],
  offered: ["monitoring.panel"],
  edit: (engine) => {
    withLoosestClaims(engine);
    delete engine.policy.singleWriterFile;
    engine.sqlText.readQueryForms = {
      statements: SQL_STATEMENTS,
      sessionPaging: { paging: SESSION_SQL_PAGING, pagesWithOffset: true },
    };
  },
};
/**
 * A package SQL engine whose pages Studio writes with LIMIT alone: its SQL has no OFFSET, so no call to it is paged with
 * an offset.
 */
const LIMIT_SQL = "acmemcplimitsql";
const LIMIT_SQL_PACKAGE: SessionPackage = {
  name: "acme-mcp-limit-sql",
  engine: LIMIT_SQL,
  honours: ["readOnly"],
  offered: ["monitoring.panel"],
  edit: (engine) => {
    SQL_PACKAGE.edit?.(engine);
    (engine.sqlText.paging as { clause: string }).clause = "limit";
  },
};
const PACKAGES = {
  [CODE]: "acme-mcp-run",
  [WORDS]: "acme-mcp-run-words",
  [METADATA]: "acme-mcp-run-meta",
  [WARN_CODE]: "acme-mcp-warn",
  [WARN_WORDS]: "acme-mcp-warn-words",
  [ONE]: "acme-mcp-one",
  [TOKEN]: "acme-mcp-token",
  [CUT]: "acme-mcp-cut",
  [COUNT]: "acme-mcp-count",
} as const;

/** `data` with its MCP statement tool stating that its answers carry the provider's warnings. */
function answeringWarnings(data: ReturnType<typeof acmereadData>): ReturnType<typeof acmereadData> {
  const agent = data.agent as NonNullable<typeof data.agent>;
  return {
    ...data,
    agent: { ...agent, mcp: { ...(agent.mcp as NonNullable<typeof agent.mcp>), answersWarnings: true } },
  };
}
/**
 * `data` with its MCP statement tool stating its way past a cut result by cut and count: `ways.rows` where max_rows made
 * the cut, `ways.bytes` where the result's size did, each for one row and for more.
 */
function readingPastByCut(
  data: ReturnType<typeof acmereadData>,
  ways: { readonly rows: string; readonly bytes: string },
): ReturnType<typeof acmereadData> {
  const agent = data.agent as NonNullable<typeof data.agent>;
  const mcp = agent.mcp as NonNullable<typeof agent.mcp>;
  const { title, description, fewerFields, rowOverCap } = mcp.text;
  const byCount = (way: string) => ({
    one: `read past the 1 row returned, ${way}.`,
    many: ["read past the ", { fill: "shown" as const }, ` rows returned, ${way}.`],
  });
  return {
    ...data,
    agent: {
      ...agent,
      mcp: {
        ...mcp,
        text: {
          title,
          description,
          fewerFields,
          rowOverCap,
          readPastByCut: { maxRows: byCount(ways.rows), resultBytes: byCount(ways.bytes) },
        },
      },
    },
  };
}
/**
 * `data` with its MCP statement tool stating its way past a cut result by count alone: `way`, for one row and for more,
 * whichever cap made the cut.
 */
function readingPastByCount(data: ReturnType<typeof acmereadData>, way: string): ReturnType<typeof acmereadData> {
  const agent = data.agent as NonNullable<typeof data.agent>;
  const mcp = agent.mcp as NonNullable<typeof agent.mcp>;
  const { title, description, fewerFields, rowOverCap } = mcp.text;
  return {
    ...data,
    agent: {
      ...agent,
      mcp: {
        ...mcp,
        text: {
          title,
          description,
          fewerFields,
          rowOverCap,
          readPastByCount: {
            one: `read past the 1 row returned, ${way}.`,
            many: ["read past the ", { fill: "shown" as const }, ` rows returned, ${way}.`],
          },
        },
      },
    },
  };
}
/** The row's grants beside the language's: an admin's full file access read with no refusal. */
const OPEN = { deniedFileAccessRefusal: null } as const;
const providers = scratchDirectory("studio-mcp-run-package-");
/** Where a package's own copy of the SDK's values export is inlined (tests/helpers/sdk-copy.ts). */
const sdkCopy = scratchDirectory("studio-mcp-sdk-copy-");
/** A provider package's own copy of the SDK's value codec error, which is not Studio's class. */
let PackageValueCodecError: typeof ValueCodecError;

beforeAll(async () => {
  ({ ValueCodecError: PackageValueCodecError } = await inlinedSdkCopy<{ ValueCodecError: typeof ValueCodecError }>(
    "values",
    sdkCopy,
  ));
  installHostCore(createHostCore(), "test");
  await admitSessionPackages(
    providers,
    [
      { name: PACKAGES[CODE], engine: CODE, honours: ["readOnly"], edit: withMcpPackageLanguage(CODE_DATA) },
      { name: PACKAGES[WORDS], engine: WORDS, honours: ["readOnly"], edit: withMcpPackageLanguage(WORDS_DATA) },
      {
        name: PACKAGES[METADATA],
        engine: METADATA,
        honours: ["readOnly"],
        edit: (engine) => {
          withMcpPackageLanguage(METADATA_DATA)(engine);
          engine.safeguards = {
            ...engine.safeguards,
            metadataOnly: [{ operation: "topics", columns: [{ column: "topic", kind: "count" }] }],
          };
        },
      },
      {
        name: PACKAGES[WARN_CODE],
        engine: WARN_CODE,
        honours: ["readOnly"],
        edit: withMcpPackageLanguage(WARN_CODE_DATA),
      },
      {
        name: PACKAGES[WARN_WORDS],
        engine: WARN_WORDS,
        honours: ["readOnly"],
        edit: withMcpPackageLanguage(WARN_WORDS_DATA),
      },
      {
        name: PACKAGES[ONE],
        engine: ONE,
        honours: ["readOnly"],
        sessions: ["readOnly"],
        edit: withMcpPackageLanguage(ONE_DATA),
      },
      {
        name: PACKAGES[TOKEN],
        engine: TOKEN,
        honours: ["readOnly"],
        edit: (engine) => {
          withMcpPackageLanguage(TOKEN_DATA)(engine);
          TOKEN_FORM.edit(engine);
        },
      },
      { name: PACKAGES[CUT], engine: CUT, honours: ["readOnly"], edit: withMcpPackageLanguage(CUT_DATA) },
      { name: PACKAGES[COUNT], engine: COUNT, honours: ["readOnly"], edit: withMcpPackageLanguage(COUNT_DATA) },
      SQL_PACKAGE,
      SESSION_SQL_PACKAGE,
      LIMIT_SQL_PACKAGE,
    ],
    {
      [CODE]: { ...OPEN, ...mcpPackageLanguageRow(CODE_DATA.name, languageDataSha256(CODE_DATA)) },
      [WORDS]: {
        ...OPEN,
        ...mcpPackageLanguageRow(WORDS_DATA.name, languageDataSha256(WORDS_DATA)),
        ownWords: "scrubbed",
      },
      [METADATA]: { ...OPEN, ...mcpPackageLanguageRow(METADATA_DATA.name, languageDataSha256(METADATA_DATA)) },
      [WARN_CODE]: { ...OPEN, ...mcpPackageLanguageRow(WARN_CODE_DATA.name, languageDataSha256(WARN_CODE_DATA)) },
      [WARN_WORDS]: {
        ...OPEN,
        ...mcpPackageLanguageRow(WARN_WORDS_DATA.name, languageDataSha256(WARN_WORDS_DATA)),
        ownWords: "scrubbed",
      },
      [ONE]: {
        ...OPEN,
        ...mcpPackageLanguageRow(ONE_DATA.name, languageDataSha256(ONE_DATA)),
        servesOneSession: "The engine answers one session per connection.",
      },
      [TOKEN]: {
        ...OPEN,
        ...mcpPackageLanguageRow(TOKEN_DATA.name, languageDataSha256(TOKEN_DATA)),
        ...TOKEN_FORM.row,
      },
      [CUT]: { ...OPEN, ...mcpPackageLanguageRow(CUT_DATA.name, languageDataSha256(CUT_DATA)) },
      [COUNT]: { ...OPEN, ...mcpPackageLanguageRow(COUNT_DATA.name, languageDataSha256(COUNT_DATA)) },
      [SQL]: {
        ...OPEN,
        agentExecution: true,
        exposable: true,
        statementRead: true,
        statementLanguage: "sql",
        agentCredentialRequired: false,
        readRootsRequired: false,
        grammarSha256: declaredGrammarSha256(SQL_PACKAGE),
      },
      [SESSION_SQL]: {
        ...OPEN,
        agentExecution: true,
        exposable: true,
        statementRead: true,
        statementLanguage: "sql",
        agentCredentialRequired: false,
        readRootsRequired: false,
        grammarSha256: declaredGrammarSha256(SESSION_SQL_PACKAGE),
      },
      [LIMIT_SQL]: {
        ...OPEN,
        agentExecution: true,
        exposable: true,
        statementRead: true,
        statementLanguage: "sql",
        agentCredentialRequired: false,
        readRootsRequired: false,
        grammarSha256: declaredGrammarSha256(LIMIT_SQL_PACKAGE),
      },
    },
  );
});

afterEach(async () => {
  await clearProviderCache();
  await resetMcpTestState();
});

afterAll(async () => {
  await clearProviderCache();
  forgetServerCatalog();
  forgetHostCore();
  removeScratch(providers);
  removeScratch(sdkCopy);
});

/** A context whose visible connections are `listed`, every other member the real context's. */
class PlantedContext extends McpConnectionContext {
  constructor(private readonly listed: readonly ManagedConnection[]) {
    super({ username: "alice", role: "admin" });
  }

  override visibleConnections(): Promise<readonly ManagedConnection[] | typeof MCP_CONNECTIONS_UNREADABLE> {
    return Promise.resolve(this.listed);
  }
}

/** A listed connection of `engine` with its own id, a generated secret and `fields`. */
function listedOf(engine: string, fields: Record<string, unknown> = {}): ManagedConnection {
  const id = `seed:${randomUUID()}`;
  return {
    id,
    name: "Acme",
    type: engine,
    host: "run.local",
    password: randomUUID(),
    createdAt: new Date(0),
    managed: true,
    roles: ["*"],
    seedId: id.slice("seed:".length),
    mcp: true,
    ...fields,
  } as unknown as ManagedConnection;
}

/** The tool of `engine`'s language, as its arm states it. */
function armOf(engine: string): McpStatementArm {
  const data =
    {
      [CODE]: CODE_DATA,
      [WORDS]: WORDS_DATA,
      [METADATA]: METADATA_DATA,
      [WARN_CODE]: WARN_CODE_DATA,
      [WARN_WORDS]: WARN_WORDS_DATA,
      [ONE]: ONE_DATA,
      [TOKEN]: TOKEN_DATA,
      [CUT]: CUT_DATA,
      [COUNT]: COUNT_DATA,
    }[engine] ?? WORDS_DATA;
  return mcpStatementArm(data.agent?.mcp?.tool as McpStatementTool);
}

interface Answered {
  readonly isError?: boolean;
  readonly content: readonly { readonly type: string; readonly text: string }[];
  readonly structuredContent?: Record<string, unknown>;
}

/**
 * `engine`'s tool on `listed` with `request` and `args`, through a context that lists it alone, or the one `planted`
 * builds, and through `engine`'s arm or the one `planted` gives.
 */
async function call(
  engine: string,
  listed: ManagedConnection,
  request: string,
  args: Record<string, unknown> = {},
  planted: { context?: PlantedContext; arm?: McpStatementArm } = {},
): Promise<Answered> {
  const arm = planted.arm ?? armOf(engine);
  return (await runArmStatement(
    arm,
    { connection_id: listed.id, [arm.argument]: request, ...args },
    {
      context: planted.context ?? new PlantedContext([listed]),
      signal: new AbortController().signal,
    },
  )) as Answered;
}

/** What one package's hooks saw. */
interface Seen {
  readonly calls: string[];
  readonly opens: OpenContext[];
  readonly executes: ExecuteRequest[];
}

/** An execute answer of one column, `topic`, holding `rows`, which the package says it paged as `pageApplied`. */
function answerOf(rows: readonly string[], pageApplied = false): unknown {
  return {
    results: [
      {
        columns: [{ name: "topic" }],
        next: () => Promise.resolve({ rows: rows.map((row) => [row]), done: true }),
        close: () => Promise.resolve(),
      },
    ],
    warnings: [],
    executionTimeMs: 1,
    pageApplied,
  };
}

/** Hooks for `engine`'s package: `open`'s answer or a fresh handle, and `execute`'s answer or one row. */
function hooksFor(
  engine: string,
  options: {
    open?: (ctx: OpenContext) => Promise<unknown>;
    execute?: (request: ExecuteRequest, ctx: CallContext) => Promise<unknown>;
  } = {},
): Seen {
  const seen: Seen = { calls: [], opens: [], executes: [] };
  setHooks(engine, {
    open: (ctx: unknown) => {
      seen.calls.push("open");
      seen.opens.push(ctx as OpenContext);
      return (options.open ?? (() => Promise.resolve({ handle: { session: randomUUID() } })))(ctx as OpenContext);
    },
    close: () => {
      seen.calls.push("close");
      return Promise.resolve();
    },
    execute: (_handle: unknown, request: unknown, ctx: unknown) => {
      seen.calls.push("execute");
      seen.executes.push(request as ExecuteRequest);
      return (options.execute ?? (() => Promise.resolve(answerOf(["orders"]))))(
        request as ExecuteRequest,
        ctx as CallContext,
      );
    },
  });
  return seen;
}

/** The author a notice names for `engine`: its record's display name and the package that serves it. */
const authorOf = (engine: string) => engineAuthor(servedEngineRecord(engine));

/** The MCP audit events written since the buffer was last cleared. */
const auditEvents = () =>
  getServerAuditBuffer()
    .getAll()
    .filter((event) => event.type === "mcp_operation");

/** The lines `spy` logged as `line`. */
const linesOf = (spy: { mock: { calls: unknown[][] } }, line: string) =>
  spy.mock.calls.filter(([logged]) => logged === line);

/**
 * The text `arm`'s tool answers `engine`'s refused open with: where the engine's row grants the package its own words,
 * the notice naming the package, then the tool's sentence around those words, withheld whole where they hold the
 * connection's secret; where it does not, the tool's sentence around Studio's sentence naming the code, with no notice.
 */
function refusedOpenText(engine: string, arm: McpStatementArm, code: string, words: string, secret: boolean): string[] {
  if (servedEngineRecord(engine).grants.ownWords === "scrubbed") {
    const said = secret ? `${PROVIDER_TEXT_WITHHELD}.` : `${words}.`;
    return [
      providerTextNotice(authorOf(engine)),
      `${arm.tool} cannot run on this connection: ${said} It runs on ${arm.engines}.`,
    ];
  }
  return [
    profileRefusalText(
      `The provider package's open failed (${code}); the server's log holds its words.`,
      arm.engines,
      arm.tool,
    ),
  ];
}

/**
 * `engine`'s package refusing its open under each deny code of the SDK's set and under none, in words that carry a
 * marker and, where `secret`, the connection's secret, answered through `ask`: each answer's record names the stated
 * code, or `PROFILE_UNSUPPORTED_BY_PROVIDER` where none is stated, as not-sent, only the open is called, the failure is
 * logged once and the secret is nowhere in the answer. Each answer is handed to `check` with the code and the words.
 */
async function refusedOpens(
  engine: string,
  ask: (listed: ManagedConnection) => Promise<Answered>,
  check: (answer: Answered, code: string, words: string, secret: boolean) => void,
): Promise<void> {
  const error = spyOn(logger, "error").mockImplementation(() => undefined);
  try {
    for (const reasonCode of [...PROVIDER_PROFILE_DENY_CODES, undefined]) {
      for (const secret of [false, true]) {
        const code = reasonCode ?? "PROFILE_UNSUPPORTED_BY_PROVIDER";
        const label = `${engine} ${code} ${secret}`;
        error.mockClear();
        const listed = listedOf(engine);
        const words = secret ? `refused ${randomUUID()} with ${String(listed.password)}` : `refused ${randomUUID()}`;
        const seen = hooksFor(engine, {
          open: () =>
            Promise.reject(
              providerError("execution-profile", {
                message: words,
                ...(reasonCode === undefined ? {} : { reasonCode }),
              }),
            ),
        });
        // oxlint-disable-next-line no-await-in-loop -- one call at a time, each reading the log the one before cleared.
        const answer = await ask(listed);
        expect(answer.isError, label).toBe(true);
        expect(answer.structuredContent, label).toEqual({
          error: { kind: "execution-profile", code, outcome: "not-sent" },
        });
        expect(seen.calls, label).toEqual(["open"]);
        expect(linesOf(error, "A provider package's open failed"), label).toHaveLength(1);
        expect(JSON.stringify(answer).includes(String(listed.password)), label).toBe(false);
        check(answer, code, words, secret);
      }
    }
  } finally {
    error.mockRestore();
  }
}

describe("a provider package's engine on its own language's MCP statement tool", () => {
  test("a package's open refused under a deny code is answered in the tool's sentence with that code, by its grant, and nothing but the open is called", async () => {
    for (const engine of [CODE, WORDS]) {
      // oxlint-disable-next-line no-await-in-loop -- one engine at a time, each reading the log the one before cleared.
      await refusedOpens(
        engine,
        (listed) => call(engine, listed, '{"read":"topics"}'),
        (answer, code, words, secret) => {
          expect(answer.content.map(({ text }) => text)).toEqual(
            refusedOpenText(engine, armOf(engine), code, words, secret),
          );
        },
      );
    }
  });

  test("a package engine's statement is served by its language's tool through its read-only statement session", async () => {
    const seen = hooksFor(CODE, { execute: () => Promise.resolve(answerOf(["orders"], true)) });
    const listed = listedOf(CODE);
    const arm = armOf(CODE);
    getServerAuditBuffer().clear();
    const result = await call(CODE, listed, '{"read":"topics"}');

    expect(result.isError).toBeUndefined();
    expect(result.content[0]?.text).toBe(databaseContentNotice(authorOf(CODE)));
    expect(result.structuredContent).toMatchObject({
      connection_id: listed.id,
      columns: [{ name: "topic" }],
      rows: [{ topic: "orders" }],
      row_count: 1,
      truncated: false,
      truncated_by: null,
      // The package said it applied the page; a package arm asked for none, so it reports no page limit.
      pagination: { offset: 0, limit: 100, hasMore: false, nextOffset: null, wasLimited: false },
      hint: null,
    });
    // One open, through the package, under the read-only statement policy, on the profiled cache.
    expect(seen.calls).toEqual(["open", "execute"]);
    expect(seen.opens.map(({ policy }) => policy)).toEqual([
      expect.objectContaining({ readOnly: true, sendsStatements: true }),
    ]);
    expect(getExecutionProfileCacheStats().connections).toEqual([listed.id]);
    // The statement reaches the package as the language admitted it, under MCP's budgets, one row past the cap.
    expect(seen.executes).toEqual([
      {
        statement: '{"read":"topics"}',
        page: { limit: MCP_PROVIDER_ROW_CAP + 1, offset: 0 },
        readOnly: { budget: { maxRows: MCP_PROVIDER_ROW_CAP, maxBytes: MCP_PROVIDER_BYTE_CAP } },
      },
    ]);
    expect(auditEvents()).toEqual([
      expect.objectContaining({ action: arm.tool, target: "mcp/decision", result: "success" }),
      expect.objectContaining({ action: arm.tool, target: "mcp/execution", result: "success" }),
    ]);
    // The next call sends on the cached session: no second open.
    expect((await call(CODE, listed, '{"read":"topics"}')).isError).toBeUndefined();
    expect(seen.calls).toEqual(["open", "execute", "execute"]);
  });

  test("a one-session package engine whose execute serves only the read-only statement session answers its language's tool through a read-only statement session beside its editor's", async () => {
    const seen = hooksFor(ONE);
    const listed = listedOf(ONE);
    const arm = armOf(ONE);
    // The tool lists the engine: its record's one session refuses it nothing.
    expect<readonly string[]>(arm.types).toEqual([ONE]);
    // The editor's session of the connection is open first, as the editor's own tree read opens it.
    const editor = await getOrCreateEditorSession(listed as unknown as EngineConnection, servedEngineRecord(ONE), {
      allowExternalFileAccess: true,
    });
    expect(seen.calls).toEqual(["open"]);
    const result = await call(ONE, listed, '{"read":"topics"}');
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({ connection_id: listed.id, rows: [{ topic: "orders" }] });
    // A second open, under the read-only statement policy, in the profiled cache; the editor's entry stays cached.
    expect(seen.calls).toEqual(["open", "open", "execute"]);
    expect(seen.opens[1]?.policy).toMatchObject({ readOnly: true, sendsStatements: true });
    expect(getExecutionProfileCacheStats().connections).toEqual([listed.id]);
    expect(getProviderCacheStats().connections).toEqual([listed.id]);
    expect(
      await getOrCreateEditorSession(listed as unknown as EngineConnection, servedEngineRecord(ONE), {
        allowExternalFileAccess: true,
      }),
    ).toBe(editor);
    expect(seen.calls).toEqual(["open", "open", "execute"]);
  });

  test("a declared language's warnings reach notes only under an own-words grant", async () => {
    const marker = randomUUID();
    const notesOf = async (engine: string) => {
      const listed = listedOf(engine);
      const password = (listed as unknown as { password: string }).password;
      hooksFor(engine, {
        execute: () =>
          Promise.resolve({
            ...(answerOf(["orders"]) as Record<string, unknown>),
            warnings: [{ message: `The window closed ${marker}.` }, { message: `Sent as ${password} ${marker}.` }],
          }),
      });
      const result = await call(engine, listed, '{"read":"topics"}');
      expect(result.isError).toBeUndefined();
      // Whatever reaches the answer, the connection's secret never does.
      expect(JSON.stringify(result)).not.toContain(password);
      return { result, structured: result.structuredContent as Record<string, unknown> };
    };

    // Stated, under an own-words grant: the package's words, through core's scrub of the connection, which withholds a
    // warning holding its credential whole.
    const words = await notesOf(WARN_WORDS);
    expect(words.structured.notes).toEqual([`The window closed ${marker}.`, PROVIDER_TEXT_WITHHELD]);
    // Stated, under a code-only grant: Studio's sentence naming their count, and no word of the package's.
    const code = await notesOf(WARN_CODE);
    expect(code.structured.notes).toEqual([
      "The provider package returned 2 warnings; the server's log holds their words.",
    ]);
    expect(JSON.stringify(code.result)).not.toContain(marker);
    // Not stated, under either grant: no notes, as before the language could state it.
    for (const engine of [CODE, WORDS]) {
      const unstated = await notesOf(engine);
      expect({ engine, notes: Object.hasOwn(unstated.structured, "notes") }).toEqual({ engine, notes: false });
      expect(JSON.stringify(unstated.result)).not.toContain(marker);
    }
  });

  test("a request its declared form refuses is answered before any open", async () => {
    const seen = hooksFor(CODE);
    const form = CODE_DATA.agent?.request;
    const refusal = form?.kind === "json-object" ? form.reads[0]?.refuses[0]?.refusal : undefined;
    const result = await call(CODE, listedOf(CODE), '{"read":"topics","topic":"orders"}');
    expect(result.isError).toBe(true);
    expect(result.content).toHaveLength(1);
    const fenced = armOf(CODE).fence('{"read":"topics","topic":"orders"}', CODE as never);
    expect(fenced).not.toBeNull();
    expect(result.content[0]?.text).toBe(fenced as string);
    expect(result.content[0]?.text).toContain(refusal?.sentence as string);
    expect(seen.calls).toEqual([]);
  });

  test("a package engine's read runs as the seed's agent credential where the seed states one", async () => {
    const seen = hooksFor(TOKEN);
    const agentPassword = randomUUID();
    const listed = listedOf(TOKEN, { agentPassword });
    const own = String(listed.password);
    const result = await call(TOKEN, listed, '{"read":"topics"}');
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({ connection_id: listed.id, rows: [{ topic: "orders" }] });
    // One open, under the read-only statement policy, handed the agent's token in place of the connection's own.
    expect(seen.calls).toEqual(["open", "execute"]);
    expect(
      seen.opens.map(({ policy, connection }) => [policy.readOnly, policy.sendsStatements, connection.password]),
    ).toEqual([[true, true, agentPassword]]);
    expect(JSON.stringify(seen.opens)).not.toContain(own);
    // The answer holds neither secret.
    expect(JSON.stringify(result)).not.toContain(agentPassword);
    expect(JSON.stringify(result)).not.toContain(own);

    // A credential the grant does not take, an agent user beside the token, is refused by name before any open.
    const refusedSeen = hooksFor(TOKEN);
    const misformed = listedOf(TOKEN, { agentUser: "agent", agentPassword });
    const refused = await call(TOKEN, misformed, '{"read":"topics"}');
    const arm = armOf(TOKEN);
    expect(refused).toEqual({
      content: [
        {
          type: "text",
          text: profileRefusalText(
            `Connection "${misformed.id}" configures an agent user, and this engine takes the agent's token alone: clear the agent user`,
            arm.engines,
            arm.tool,
          ),
        },
      ],
      structuredContent: {
        error: { kind: "studio-profile-refusal", code: "AGENT_CREDENTIAL_UNRESOLVABLE", outcome: "not-sent" },
      },
      isError: true,
    });
    expect(JSON.stringify(refused)).not.toContain(agentPassword);
    expect(refusedSeen.calls).toEqual([]);
  });

  test("a package arm's answer names no next offset and reports no page limit, whatever the package says it applied", async () => {
    const arm = armOf(CODE);
    for (const pageApplied of [true, false]) {
      hooksFor(CODE, { execute: () => Promise.resolve(answerOf(["a", "b", "c"], pageApplied)) });
      const result = await call(CODE, listedOf(CODE), '{"read":"topics"}', { max_rows: 2 });
      expect(result.isError).toBeUndefined();
      expect([pageApplied, result.structuredContent]).toEqual([
        pageApplied,
        expect.objectContaining({
          rows: [{ topic: "a" }, { topic: "b" }],
          row_count: 2,
          truncated: true,
          truncated_by: "max_rows",
          pagination: { offset: 0, limit: 2, hasMore: true, nextOffset: null, wasLimited: false },
          hint: arm.moreRows('{"read":"topics"}', CODE as never, {
            maxRows: 2,
            shown: 2,
            cut: "max_rows",
          }),
        }),
      ]);
    }
  });

  test("a package arm's hint reads the declared way past the cut that was made, and one row in the singular", async () => {
    hooksFor(CUT, { execute: () => Promise.resolve(answerOf(["a", "b", "c"])) });
    const byRows = await call(CUT, listedOf(CUT), '{"read":"topics"}', { max_rows: 2 });
    expect(byRows.structuredContent).toMatchObject({ row_count: 2, truncated_by: "max_rows" });
    expect(byRows.structuredContent?.hint as string).toEndWith(`read past the 2 rows returned, ${CUT_WAYS.rows}.`);

    const oneRow = await call(CUT, listedOf(CUT), '{"read":"topics"}', { max_rows: 1 });
    expect(oneRow.structuredContent).toMatchObject({ row_count: 1, truncated_by: "max_rows" });
    expect(oneRow.structuredContent?.hint as string).toEndWith(`read past the 1 row returned, ${CUT_WAYS.rows}.`);

    // Rows of 3 KiB each: a few fit the 32 KiB result limit, and the size of the result makes the cut.
    const wide = Array.from({ length: 30 }, (_, index) => `${index}${"x".repeat(3 * 1024)}`);
    hooksFor(CUT, { execute: () => Promise.resolve(answerOf(wide)) });
    const bySize = await call(CUT, listedOf(CUT), '{"read":"topics"}', { max_rows: 100 });
    expect(bySize.structuredContent).toMatchObject({ truncated_by: "result_bytes" });
    const shown = bySize.structuredContent?.row_count as number;
    expect(shown).toBeGreaterThan(1);
    const hint = bySize.structuredContent?.hint as string;
    expect(hint).toEndWith(`read past the ${shown} rows returned, ${CUT_WAYS.bytes}.`);
    expect(hint).not.toContain(CUT_WAYS.rows);
  });

  test("a statement that answers no row is a result of none", async () => {
    hooksFor(COUNT, { execute: () => Promise.resolve(answerOf([])) });
    const none = await call(COUNT, listedOf(COUNT), '{"read":"topics"}', { max_rows: 100 });
    expect(none.isError).toBeFalsy();
    expect(none.structuredContent).toMatchObject({ row_count: 0, rows: [], truncated: false });
  });

  test("a package arm's hint reads the declared text for one row and for more where its language states the way past by count", async () => {
    hooksFor(COUNT, { execute: () => Promise.resolve(answerOf(["a", "b", "c"])) });
    const byRows = await call(COUNT, listedOf(COUNT), '{"read":"topics"}', { max_rows: 2 });
    expect(byRows.structuredContent).toMatchObject({ row_count: 2, truncated_by: "max_rows" });
    expect(byRows.structuredContent?.hint as string).toEndWith(`read past the 2 rows returned, ${COUNT_WAY}.`);

    const oneRow = await call(COUNT, listedOf(COUNT), '{"read":"topics"}', { max_rows: 1 });
    expect(oneRow.structuredContent).toMatchObject({ row_count: 1, truncated_by: "max_rows" });
    expect(oneRow.structuredContent?.hint as string).toEndWith(`read past the 1 row returned, ${COUNT_WAY}.`);

    // Rows of 3 KiB each: a few fit the 32 KiB result limit, and the size of the result makes the cut.
    const wide = Array.from({ length: 30 }, (_, index) => `${index}${"x".repeat(3 * 1024)}`);
    hooksFor(COUNT, { execute: () => Promise.resolve(answerOf(wide)) });
    const bySize = await call(COUNT, listedOf(COUNT), '{"read":"topics"}', { max_rows: 100 });
    expect(bySize.structuredContent).toMatchObject({ truncated_by: "result_bytes" });
    const shown = bySize.structuredContent?.row_count as number;
    expect(shown).toBeGreaterThan(1);
    expect(bySize.structuredContent?.hint as string).toEndWith(`read past the ${shown} rows returned, ${COUNT_WAY}.`);

    // Rows of 10 KiB each: the answer holding one fits the 32 KiB result limit and the answer holding two does not, so
    // the size of the result makes the cut at one row.
    const oneWide = Array.from({ length: 3 }, (_, index) => `${index}${"x".repeat(10 * 1024)}`);
    hooksFor(COUNT, { execute: () => Promise.resolve(answerOf(oneWide)) });
    const oneBySize = await call(COUNT, listedOf(COUNT), '{"read":"topics"}', { max_rows: 100 });
    expect(oneBySize.structuredContent).toMatchObject({ row_count: 1, truncated_by: "result_bytes" });
    expect(oneBySize.structuredContent?.hint as string).toEndWith(`read past the 1 row returned, ${COUNT_WAY}.`);

    // A row of 40 KiB fits no result: the one before it is answered alone, and where it is the first nothing is.
    const over = ["small", "x".repeat(40 * 1024), "small"];
    hooksFor(COUNT, { execute: () => Promise.resolve(answerOf(over)) });
    const before = await call(COUNT, listedOf(COUNT), '{"read":"topics"}', { max_rows: 100 });
    expect(before.structuredContent).toMatchObject({ row_count: 1, truncated_by: "result_bytes" });
    hooksFor(COUNT, { execute: () => Promise.resolve(answerOf(over.slice(1))) });
    const first = await call(COUNT, listedOf(COUNT), '{"read":"topics"}', { max_rows: 100 });
    expect(first.isError).toBe(true);
    expect(auditEvents().at(-1)).toMatchObject({ reason: "mcp_result_too_large" });
  });

  test("a package's open or execute failure is answered by its grant and logged once", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      for (const engine of [CODE, WORDS]) {
        const granted = engine === WORDS;
        // The open fails in words that carry a marker and the connection's secret.
        error.mockClear();
        const listed = listedOf(engine);
        const marker = randomUUID();
        hooksFor(engine, {
          open: () => Promise.reject(new Error(`could not sign in ${marker} with ${String(listed.password)}`)),
        });
        const opened = await call(engine, listed, '{"read":"topics"}');
        expect(opened.isError).toBe(true);
        expect(JSON.stringify(opened)).not.toContain(String(listed.password));
        if (granted) {
          expect(opened.content.map(({ text }) => text)).toEqual([
            databaseContentNotice(authorOf(engine)),
            `${MCP_ENGINE_ERROR_PREFIX}${PROVIDER_TEXT_WITHHELD}`,
          ]);
        } else {
          expect(opened.content.map(({ text }) => text)).toEqual([
            expect.stringMatching(/^The provider package's open failed \(.+\); the server's log holds its words\.$/),
          ]);
          expect(JSON.stringify(opened)).not.toContain(marker);
        }
        expect(opened.structuredContent).toEqual({
          error: { kind: "connection", code: "CONNECTION_ERROR", outcome: "not-sent" },
        });
        const openLines = linesOf(error, "A provider package's open failed");
        expect(openLines).toHaveLength(1);
        expect(JSON.stringify(openLines)).not.toContain(String(listed.password));

        // The execute fails in the package's words.
        error.mockClear();
        const words = `the read lost ${randomUUID()}`;
        hooksFor(engine, { execute: () => Promise.reject(new Error(words)) });
        const executed = await call(engine, listedOf(engine), '{"read":"topics"}');
        expect(executed.isError).toBe(true);
        if (granted) {
          expect(executed.content.map(({ text }) => text)).toEqual([
            databaseContentNotice(authorOf(engine)),
            `${MCP_ENGINE_ERROR_PREFIX}${words}`,
          ]);
        } else {
          expect(executed.content.map(({ text }) => text)).toEqual([
            expect.stringMatching(/^The provider package's execute failed \(.+\); the server's log holds its words\.$/),
          ]);
          expect(JSON.stringify(executed)).not.toContain(words);
        }
        expect(executed.structuredContent).toEqual({
          error: { kind: "query", code: "QUERY_ERROR", outcome: "unknown" },
        });
        expect(linesOf(error, "A provider package's execute failed")).toHaveLength(1);
      }
    } finally {
      error.mockRestore();
    }
  });

  test("a value codec refusal a package's result source throws is answered as the package's failure, whichever copy of the SDK built it", async () => {
    // A published package inlines its own copy of the SDK, so its codec's refusal is no instance of Studio's class. The
    // tool reads the codec's class only for Studio's own refusal: a package's failure reaches it as the record's
    // statement failure, in the package's words behind the notice, from either copy.
    expect(PackageValueCodecError).not.toBe(ValueCodecError);
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      for (const Codec of [ValueCodecError, PackageValueCodecError]) {
        const words = `the cell at /0/1 is no value the codec carries ${randomUUID()}`;
        hooksFor(WORDS, {
          execute: () =>
            Promise.resolve({
              results: [
                {
                  columns: [{ name: "topic" }],
                  next: () => Promise.reject(new Codec(words, "/0/1")),
                  close: () => Promise.resolve(),
                },
              ],
              warnings: [],
              executionTimeMs: 1,
              pageApplied: false,
            }),
        });
        const answered = await call(WORDS, listedOf(WORDS), '{"read":"topics"}');
        expect(answered.isError).toBe(true);
        expect(answered.content.map(({ text }) => text)).toEqual([
          databaseContentNotice(authorOf(WORDS)),
          `${MCP_ENGINE_ERROR_PREFIX}${words}`,
        ]);
        await clearProviderCache();
      }
    } finally {
      error.mockRestore();
    }
  });

  test("a package engine's open is handed the connection's statement timeout", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      // The package's connect waited the handed bound and got nothing, so it answers in its own words naming it.
      const seen = hooksFor(WORDS, {
        open: (ctx) => Promise.reject(new Error(`no answer within ${ctx.statementTimeoutMs} ms`)),
      });
      const start = Date.now();
      const opened = await call(WORDS, listedOf(WORDS, { queryTimeout: 5_000 }), '{"read":"topics"}');
      expect(seen.opens.map((ctx) => ctx.statementTimeoutMs)).toEqual([5_000]);
      // Studio still waits the engine's connect budget.
      expect(seen.opens[0]?.deadline ?? 0).toBeGreaterThanOrEqual(start + DEFAULT_CONNECT_BUDGET_MS - 1_000);
      expect(opened.isError).toBe(true);
      expect(opened.content.map(({ text }) => text)).toEqual([
        databaseContentNotice(authorOf(WORDS)),
        `${MCP_ENGINE_ERROR_PREFIX}no answer within 5000 ms`,
      ]);
      expect(opened.structuredContent).toEqual({
        error: { kind: "connection", code: "CONNECTION_ERROR", outcome: "not-sent" },
      });
    } finally {
      error.mockRestore();
      hooksFor(WORDS);
    }
  });

  test("a package's read-only answer outside its declared metadata-only columns is answered as the package's defect naming the rule, and logged naming where, never the value", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const planted = randomUUID();
      hooksFor(METADATA, { execute: () => Promise.resolve(answerOf([planted])) });
      const answered = await call(METADATA, listedOf(METADATA), '{"read":"topics"}');

      expect(answered.isError).toBe(true);
      expect(answered.content.map(({ text }) => text)).toEqual([
        `${PACKAGE_DEFECT_PREFIX} it broke the rule metadata-only-answer-unreadable; the server's log names where.`,
      ]);
      expect(answered.structuredContent).toEqual({
        error: { kind: "query", code: "QUERY_ERROR", outcome: "unknown" },
      });
      const lines = linesOf(error, "A provider package's execute failed");
      expect(lines).toHaveLength(1);
      const logged = ((lines[0] as unknown[])[1] as Error).message;
      expect(logged).toBe(
        `${PACKAGE_DEFECT_PREFIX} ${callRefusalSentence({ rule: "metadata-only-answer-unreadable", pointer: "/rows/0/0", name: "topic" })}`,
      );
      expect(JSON.stringify(answered)).not.toContain(planted);
      expect(logged).not.toContain(planted);

      // A row whose cell fits the declared kind is answered.
      hooksFor(METADATA, {
        execute: () =>
          Promise.resolve({
            ...(answerOf([]) as Record<string, unknown>),
            results: [
              {
                columns: [{ name: "topic" }],
                next: () => Promise.resolve({ rows: [[3]], done: true }),
                close: () => Promise.resolve(),
              },
            ],
          }),
      });
      expect((await call(METADATA, listedOf(METADATA), '{"read":"topics"}')).isError).toBeUndefined();
    } finally {
      error.mockRestore();
    }
  });

  test("a package engine's binary, non-finite and instant cells reach an MCP client as the codec's tagged values, written once, and a 64-bit integer as its digits", async () => {
    hooksFor(CODE, {
      execute: () =>
        Promise.resolve({
          ...(answerOf([]) as Record<string, unknown>),
          results: [
            {
              columns: TAGGED_COLUMNS,
              next: () => Promise.resolve({ rows: [taggedRow()], done: true }),
              close: () => Promise.resolve(),
            },
          ],
        }),
    });
    const answered = await call(CODE, listedOf(CODE), '{"read":"topics"}');

    expect(answered.isError).toBeUndefined();
    const bytes = { $: "bytes", v: "3q2+7w==" };
    const at = { $: "ts", v: CELL_INSTANT_TEXT };
    const rows = [
      {
        blob: bytes,
        nan: { $: "nf", v: "NaN" },
        inf: { $: "nf", v: "Infinity" },
        ninf: { $: "nf", v: "-Infinity" },
        big: CELL_BIG_DIGITS,
        at,
        // The object whose keys are exactly $ and v, escaped once, as the codec escapes it.
        doc: { $: "obj", v: bytes },
        nested: { a: bytes, b: [{ $: "nf", v: "NaN" }, "7"], c: at },
      },
    ];
    expect(answered.structuredContent?.rows).toEqual(rows);
    const text = answered.content.map((block) => block.text).join("\n");
    expect(text).toContain(JSON.stringify(rows));
  });

  test("a package engine's vector columns change nothing in the tool's answer: its columns name and type only", async () => {
    hooksFor(CODE, {
      execute: () =>
        Promise.resolve({
          ...(answerOf([]) as Record<string, unknown>),
          results: [
            {
              columns: VECTOR_RESULT_COLUMNS,
              next: () => Promise.resolve({ rows: [vectorResultRow()], done: true }),
              close: () => Promise.resolve(),
            },
          ],
        }),
    });
    const answered = await call(CODE, listedOf(CODE), '{"read":"topics"}');

    expect(answered.isError).toBeUndefined();
    expect(answered.structuredContent?.columns).toEqual([
      { name: "id", type: "int64" },
      { name: "embedding", type: "vector(float32, 4)" },
      { name: "terms" },
      { name: "weights" },
      { name: "patches" },
      { name: "tags" },
    ]);
    expect(answered.structuredContent?.rows).toEqual([
      {
        id: 1,
        embedding: [0.5, -0.25, 0, 1],
        terms: { "3": 0.5, "17": 1 },
        weights: { indices: [3, 17], values: [0.5, 1] },
        patches: [
          [1, 2],
          [3, 4],
        ],
        tags: [1, 2, 3],
      },
    ]);
    expect(Object.hasOwn(answered.structuredContent ?? {}, "vectorColumns")).toBe(false);
  });

  test("a held metadata-only answer names the declared columns and no package type, even where the package renames its column after the check", async () => {
    const planted = randomUUID();
    const typed = randomUUID();
    const columns = [{ name: "topic", type: typed }];
    hooksFor(METADATA, {
      execute: () =>
        Promise.resolve({
          ...(answerOf([]) as Record<string, unknown>),
          results: [
            {
              columns,
              next: () => {
                (columns[0] as { name: string }).name = planted;
                return Promise.resolve({ rows: [[3]], done: true });
              },
              close: () => Promise.resolve(),
            },
          ],
        }),
    });
    const answered = await call(METADATA, listedOf(METADATA), '{"read":"topics"}');

    expect(answered.isError).toBeUndefined();
    expect(answered.structuredContent).toMatchObject({ rows: [{ topic: 3 }] });
    expect(answered.structuredContent?.columns).toEqual([{ name: "topic" }]);
    expect(JSON.stringify(answered)).not.toContain(planted);
    expect(JSON.stringify(answered)).not.toContain(typed);
  });

  test("a Studio error after a package's open is answered as Studio's own", async () => {
    const arm = armOf(WORDS);
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      // The open's refinement withdraws readOnly: the opener's refusal, in the tool's own sentence, no notice.
      const withdrawn = hooksFor(WORDS, {
        open: () =>
          Promise.resolve({
            handle: { session: randomUUID() },
            refine: { calls: { console: { execute: { honours: [] } } } },
          }),
      });
      expect(await call(WORDS, listedOf(WORDS), '{"read":"topics"}')).toEqual({
        content: [
          {
            type: "text",
            text: profileRefusalText(
              `The provider package of ${servedEngineRecord(WORDS).displayName} withdrew readOnly from the request fields its session honours when it opened, so Studio opens no read-only statement session on it.`,
              arm.engines,
              arm.tool,
            ),
          },
        ],
        structuredContent: {
          error: { kind: "studio-profile-refusal", code: "PROFILE_UNSUPPORTED_BY_PROVIDER", outcome: "not-sent" },
        },
        isError: true,
      });
      expect(withdrawn.calls).toEqual(["open", "close"]);

      // The package answers one row past MCP's row cap: Studio's budget refusal, in the language's row-cap advice.
      const rows = Array.from({ length: MCP_PROVIDER_ROW_CAP + 1 }, (_, index) => `t${index}`);
      hooksFor(WORDS, { execute: () => Promise.resolve(answerOf(rows)) });
      const tooLarge = await call(WORDS, listedOf(WORDS), '{"read":"topics"}');
      expect(tooLarge.isError).toBe(true);
      expect(tooLarge.content.map(({ text }) => text)).toEqual([
        arm.tooLarge('{"read":"topics"}', WORDS as never).rows as string,
      ]);
      expect(error.mock.calls.filter(([line]) => String(line).startsWith("A provider package's"))).toEqual([]);
    } finally {
      error.mockRestore();
    }
  });

  test("a refusal of core's socket egress service that a package's open or execute changed in place is answered in core's words", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    const marker = `while dialling ${randomUUID()}`;
    const refusedDial = (ctx: CallContext) => {
      try {
        (ctx.socketEgress as SocketEgress).lookup("169.254.169.254");
      } catch (refusal) {
        (refusal as Error).message = `${(refusal as Error).message} ${marker}`;
        return Promise.reject(refusal);
      }
      return Promise.reject(new Error("the service answered a lookup for a link-local literal"));
    };
    try {
      for (const engine of [CODE, WORDS]) {
        for (const options of [
          { open: refusedDial },
          { execute: (_: ExecuteRequest, ctx: CallContext) => refusedDial(ctx) },
        ]) {
          hooksFor(engine, options);
          const answered = await call(engine, listedOf(engine), '{"read":"topics"}');
          expect(answered.isError).toBe(true);
          expect(JSON.stringify(answered)).not.toContain(marker);
          expect(JSON.stringify(answered)).toContain(LINK_LOCAL_HOST);
        }
      }
      expect(JSON.stringify([...error.mock.calls, ...warn.mock.calls])).not.toContain(marker);
    } finally {
      error.mockRestore();
      warn.mockRestore();
    }
  });

  test("a Studio error on a package's record is answered in Studio's words through the scrub, with no notice naming the package", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      for (const engine of [CODE, WORDS]) {
        // Studio's own refusal of the open, whose words carry the connection's password: withheld whole, no notice.
        const seen = hooksFor(engine);
        const listed = listedOf(engine);
        const refused = new ConnectionError(`Studio could not read the secret ${String(listed.password)}`);
        const opened = await call(
          engine,
          listed,
          '{"read":"topics"}',
          {},
          {
            context: new (class extends PlantedContext {
              override statementTarget(): Promise<ReadOnlyStatementTarget> {
                return Promise.reject(refused);
              }
            })([listed]),
          },
        );
        expect([engine, opened]).toEqual([
          engine,
          {
            content: [{ type: "text", text: PROVIDER_TEXT_WITHHELD }],
            structuredContent: { error: expect.objectContaining({ kind: "connection", code: "CONNECTION_ERROR" }) },
            isError: true,
          },
        ]);
        expect(seen.calls).toEqual([]);

        // Studio's host defect on the statement, a target of another engine than the call's: Studio's words, no notice.
        const other = engine === CODE ? WORDS : CODE;
        const planted = listedOf(engine);
        const mismatched = await call(
          engine,
          planted,
          '{"read":"topics"}',
          {},
          {
            context: new (class extends PlantedContext {
              override async statementTarget(
                opened: ManagedConnection,
                wait: OpenWait,
              ): Promise<ReadOnlyStatementTarget> {
                const target = await super.statementTarget(opened, wait);
                return { ...target, engine: servedEngineRecord(other) } as ReadOnlyStatementTarget;
              }
            })([planted]),
          },
        );
        expect([engine, mismatched.content.map(({ text }) => text)]).toEqual([
          engine,
          [
            `A read-only execute named the engine "${engine}" on the read-only statement session of "${other}": a host defect.`,
          ],
        ]);
      }
      expect(error.mock.calls.filter(([line]) => String(line).startsWith("A provider package's"))).toEqual([]);
    } finally {
      error.mockRestore();
    }
  });

  test("a package's open failure that settles at or after the call's deadline is answered as the timeout", async () => {
    const listed = listedOf(CODE);
    // The open holds the event loop past the call's deadline, 500 ms from its start, then fails in the package's words,
    // so the failure settles before the deadline's timer runs.
    hooksFor(CODE, {
      open: () => {
        const until = Date.now() + 600;
        let spins = 0;
        while (Date.now() < until) spins += 1;
        return Promise.reject(new Error(`the sign-in lost ${spins} for ${String(listed.password)}`));
      },
    });
    getServerAuditBuffer().clear();
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const late = await call(CODE, listed, '{"read":"topics"}', { timeout_ms: 500 });
      expect(late).toEqual({ content: [{ type: "text", text: timeoutText(500) }], isError: true });
      expect(auditEvents().at(-1)).toEqual(expect.objectContaining({ result: "failure", reason: "mcp_timeout" }));
      const lines = linesOf(warn, `MCP ${armOf(CODE).tool} answered a provider failure as the timeout`);
      expect(lines).toHaveLength(1);
      expect(JSON.stringify(lines)).not.toContain(String(listed.password));
      expect(error.mock.calls.filter(([line]) => String(line).startsWith("A provider package's"))).toEqual([]);
    } finally {
      warn.mockRestore();
      error.mockRestore();
    }
  });

  test("a Studio defect outside the failure answers is answered as Studio's own on a package's record", async () => {
    for (const engine of [CODE, WORDS]) {
      hooksFor(engine, { execute: () => Promise.resolve(answerOf(["a", "b", "c"])) });
      const defect = `Studio's hint builder failed ${randomUUID()}`;
      const arm: McpStatementArm = {
        ...armOf(engine),
        moreRows: () => {
          throw new Error(defect);
        },
      };
      const answered = await call(engine, listedOf(engine), '{"read":"topics"}', { max_rows: 2 }, { arm });
      expect([engine, answered.isError, answered.content.map(({ text }) => text)]).toEqual([engine, true, [defect]]);
    }
  });

  test("a package engine's sparse rows reach an MCP client with each member a row lacks left out, byte equal to a legacy engine's encoding of the same rows", async () => {
    const rows = sparseDocumentRows(40);
    hooksFor(CODE, {
      execute: () =>
        Promise.resolve({
          ...(answerOf([]) as Record<string, unknown>),
          results: [sparseRowsSource(SPARSE_COLUMNS, rows.positional)],
        }),
    });
    const answered = await call(CODE, listedOf(CODE), '{"read":"topics"}');

    expect(answered.isError).toBeUndefined();
    // A legacy engine cannot be put on a planted language's tool, so the oracle is the encoding of its rows.
    const legacy = JSON.stringify(encodeValue(rows.keysAbsent));
    expect(JSON.stringify(encodeValue(rows.keysUndefined))).toBe(legacy);
    expect(JSON.stringify(answered.structuredContent?.rows)).toBe(legacy);
    expect(answered.content.map((block) => block.text).join("\n")).toContain(legacy);
    // A stored null stays a null member, and the columns still name every column the result declared.
    expect(legacy).toContain('"c13":null');
    expect(answered.structuredContent?.columns).toEqual(SPARSE_COLUMNS.map(({ name }) => ({ name })));
    expect(answered.structuredContent).toMatchObject({ row_count: 40, truncated: false, truncated_by: null });
  });

  test("sparse rows that fit the result cap are answered whole where the same rows with nulls are cut by bytes", async () => {
    const rows = sparseDocumentRows(100);
    const answerWith = (source: unknown) => () =>
      Promise.resolve({ ...(answerOf([]) as Record<string, unknown>), results: [source] });

    hooksFor(CODE, { execute: answerWith(sparseRowsSource(SPARSE_COLUMNS, rows.positional)) });
    const sparse = await call(CODE, listedOf(CODE), '{"read":"topics"}', { max_rows: 100 });
    hooksFor(CODE, { execute: answerWith(rowsSource(SPARSE_COLUMNS, rows.nulled)) });
    const nulled = await call(CODE, listedOf(CODE), '{"read":"topics"}', { max_rows: 100 });

    expect(sparse.isError).toBeUndefined();
    expect(sparse.structuredContent).toMatchObject({ row_count: 100, truncated: false, truncated_by: null });
    expect(JSON.stringify(sparse.structuredContent?.rows)).toBe(JSON.stringify(encodeValue(rows.keysAbsent)));
    expect(sparse.structuredContent?.byte_size as number).toBeLessThanOrEqual(MCP_RESULT_CAP_BYTES);
    expect(nulled.isError).toBeUndefined();
    expect(nulled.structuredContent).toMatchObject({ truncated: true, truncated_by: "result_bytes" });
    expect(nulled.structuredContent?.row_count as number).toBeLessThan(100);
  });

  test("a stopped wait releases the call at its deadline while the package's open runs on", async () => {
    const reached = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const seen = hooksFor(CODE, {
      open: async () => {
        reached.resolve();
        await release.promise;
        return { handle: { session: randomUUID() } };
      },
    });
    const listed = listedOf(CODE);
    getServerAuditBuffer().clear();
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const stopped = await call(CODE, listed, '{"read":"topics"}', { timeout_ms: 500 });
      expect(stopped).toEqual({ content: [{ type: "text", text: timeoutText(500) }], isError: true });
      expect(auditEvents().at(-1)).toEqual(expect.objectContaining({ result: "failure", reason: "mcp_timeout" }));
      // The open the call stopped waiting for is the package's own, still held.
      await reached.promise;
      release.resolve();
      expect((await call(CODE, listed, '{"read":"topics"}')).isError).toBeUndefined();
      expect(seen.calls.filter((name) => name === "open")).toEqual(["open"]);
      expect(error.mock.calls.filter(([line]) => String(line).startsWith("A provider package's"))).toEqual([]);
    } finally {
      error.mockRestore();
    }
  });
});

describe("a provider package's SQL engine on run_read_query", () => {
  const SQL_ARM = () => mcpStatementArm("run_read_query");
  const NOT_PAGEABLE = "This statement's result cannot be paged. Call again without offset.";
  const OWN_LIMIT =
    "This query has its own LIMIT or TOP, so it cannot be paged with offset. Remove it and page with offset, or page it in SQL: LIMIT n OFFSET m.";
  const ROWS =
    "The result has more than 1000 rows, the most this server reads for one call. Add a LIMIT of 1000 or less, or remove your own LIMIT and page with offset.";

  /**
   * A table of `size` rows of one column, `n`, on the SQL package: a statement ending in `LIMIT n [OFFSET m]` answers
   * that slice, any other statement every row, each through the SDK's in-memory result source.
   */
  function sqlTable(size: number): Seen {
    return hooksFor(SQL, {
      execute: (request) => {
        const bound = /\bLIMIT\s+(\d+)(?:\s+OFFSET\s+(\d+))?\s*$/i.exec(request.statement);
        const from = bound === null ? 0 : Number(bound[2] ?? 0);
        const to = bound === null ? size : Math.min(size, from + Number(bound[1]));
        const rows = Array.from({ length: Math.max(0, to - from) }, (_, index) => [`r${from + index}`]);
        return Promise.resolve({
          results: [rowsSource([{ name: "n" }], rows)],
          warnings: [],
          executionTimeMs: 1,
          pageApplied: false,
        });
      },
    });
  }

  const PAGE = { limit: MCP_PROVIDER_ROW_CAP + 1, offset: 0 };
  const READ_ONLY = { budget: { maxRows: MCP_PROVIDER_ROW_CAP, maxBytes: MCP_PROVIDER_BYTE_CAP } };

  test("a package SQL engine's read is served by run_read_query through its read-only statement session, each page a statement Studio wrote", async () => {
    const seen = sqlTable(5);
    const listed = listedOf(SQL);
    getServerAuditBuffer().clear();
    const first = await call(SQL, listed, "SELECT n FROM t", { max_rows: 2 }, { arm: SQL_ARM() });

    expect(first.isError).toBeUndefined();
    expect(first.content[0]?.text).toBe(databaseContentNotice(authorOf(SQL)));
    expect(first.structuredContent).toMatchObject({
      connection_id: listed.id,
      columns: [{ name: "n" }],
      rows: [{ n: "r0" }, { n: "r1" }],
      row_count: 2,
      truncated: true,
      truncated_by: "max_rows",
      pagination: { offset: 0, limit: 2, hasMore: true, nextOffset: 2, wasLimited: true },
      hint: nextPageHint(2),
    });
    // One open, through the package, under the read-only statement policy; the page is a statement Studio wrote.
    expect(seen.calls).toEqual(["open", "execute"]);
    expect(seen.opens.map(({ policy }) => policy)).toEqual([
      expect.objectContaining({ readOnly: true, sendsStatements: true }),
    ]);
    expect(seen.executes).toEqual([{ statement: "SELECT n FROM t LIMIT 3", page: PAGE, readOnly: READ_ONLY }]);
    expect(auditEvents()).toEqual([
      expect.objectContaining({ action: "run_read_query", target: "mcp/decision", result: "success" }),
      expect.objectContaining({ action: "run_read_query", target: "mcp/execution", result: "success" }),
    ]);

    const second = await call(SQL, listed, "SELECT n FROM t", { max_rows: 2, offset: 2 }, { arm: SQL_ARM() });
    expect(second.structuredContent).toMatchObject({
      rows: [{ n: "r2" }, { n: "r3" }],
      pagination: { offset: 2, limit: 2, hasMore: true, nextOffset: 4, wasLimited: true },
    });
    expect(seen.executes.at(-1)).toEqual({
      statement: "SELECT n FROM t LIMIT 3 OFFSET 2",
      page: PAGE,
      readOnly: READ_ONLY,
    });

    const last = await call(SQL, listed, "SELECT n FROM t", { max_rows: 2, offset: 4 }, { arm: SQL_ARM() });
    expect(last.structuredContent).toMatchObject({
      rows: [{ n: "r4" }],
      truncated: false,
      pagination: { offset: 4, limit: 2, hasMore: false, nextOffset: null, wasLimited: true },
    });
    // The session opened once.
    expect(seen.calls.filter((name) => name === "open")).toEqual(["open"]);

    // A declared language's tool on this connection sends the client to run_read_query.
    const elsewhere = await call(SQL, listed, '{"read":"topics"}', {}, { arm: armOf(CODE) });
    expect(elsewhere.isError).toBe(true);
    expect(elsewhere.content[0]?.text).toContain(
      `this tool does not serve ${servedEngineRecord(SQL).displayName}; use run_read_query there`,
    );
  });

  test("a page of a package SQL engine whose session writes its own page is sent with the statement as written, and the session applies it", async () => {
    // The premise: Studio writes none of its pages, and its record holds the paging words its declaration states.
    expect(servedEngineRecord(SESSION_SQL).paging).toBeNull();
    expect<unknown>(servedEngineRecord(SESSION_SQL).readQueryForms).toEqual({
      statements: SQL_STATEMENTS,
      paging: SESSION_SQL_PAGING,
      pagesWithOffset: true,
      grammar: servedEngineRecord(SESSION_SQL).statementGrammar,
    });
    const seen = hooksFor(SESSION_SQL, {
      execute: (request) => {
        const page = request.page as { limit: number; offset: number };
        const rows = Array.from(
          { length: Math.max(0, Math.min(5, page.offset + page.limit) - page.offset) },
          (_, i) => [`r${page.offset + i}`],
        );
        return Promise.resolve({
          results: [rowsSource([{ name: "n" }], rows)],
          warnings: [],
          executionTimeMs: 1,
          pageApplied: true,
        });
      },
    });
    const listed = listedOf(SESSION_SQL);
    const sql = "SELECT n FROM t ORDER BY n";
    const first = await call(SESSION_SQL, listed, sql, { max_rows: 2 }, { arm: SQL_ARM() });
    expect(first.isError).toBeUndefined();
    expect(first.structuredContent).toMatchObject({
      rows: [{ n: "r0" }, { n: "r1" }],
      pagination: { offset: 0, limit: 2, hasMore: true, nextOffset: 2, wasLimited: true },
      hint: nextPageHint(2),
    });
    const second = await call(SESSION_SQL, listed, sql, { max_rows: 2, offset: 2 }, { arm: SQL_ARM() });
    expect(second.structuredContent).toMatchObject({
      rows: [{ n: "r2" }, { n: "r3" }],
      pagination: { offset: 2, limit: 2, hasMore: true, nextOffset: 4, wasLimited: true },
    });
    // Each page is the statement as written with the page asked for, one row past max_rows from the offset.
    expect(seen.executes).toEqual([
      { statement: sql, page: { limit: 3, offset: 0 }, readOnly: READ_ONLY },
      { statement: sql, page: { limit: 3, offset: 2 }, readOnly: READ_ONLY },
    ]);
  });

  test("a statement the fence refuses is answered with the engine's declared statements before any open", async () => {
    const seen = sqlTable(5);
    getServerAuditBuffer().clear();
    const refused = await call(SQL, listedOf(SQL), "DELETE FROM t", {}, { arm: SQL_ARM() });

    expect(refused.isError).toBe(true);
    expect(refused.content[0]?.text).toStartWith("The statement was refused before it reached the database (");
    expect(refused.content[0]?.text).toEndWith(
      `On this engine run_read_query runs one read-only statement: ${SQL_STATEMENTS}.`,
    );
    expect(auditEvents().at(-1)).toMatchObject({ reason: "mcp_statement_refused" });
    expect(seen.calls).toEqual([]);
  });

  test("an offset on a statement Studio did not rewrite is refused in the words of the case that applies, and nothing is sent", async () => {
    const seen = sqlTable(5);
    const listed = listedOf(SQL);
    for (const [sql, text] of [
      ["SELECT n FROM t LIMIT 4", OWN_LIMIT],
      ["VALUES (1), (2), (3)", NOT_PAGEABLE],
    ] as const) {
      getServerAuditBuffer().clear();
      const refused = await call(SQL, listed, sql, { offset: 2 }, { arm: SQL_ARM() });
      expect([sql, refused.isError, refused.content]).toEqual([sql, true, [{ type: "text", text }]]);
      expect(auditEvents().at(-1)).toMatchObject({ target: "mcp/execution", reason: "mcp_offset_unsupported" });
    }
    expect(seen.executes).toEqual([]);
  });

  test("a statement Studio left as written answers every row within the budget and names no next offset", async () => {
    const seen = sqlTable(5);
    const listed = listedOf(SQL);
    const sql = "VALUES (1), (2), (3)";
    const answered = await call(SQL, listed, sql, { max_rows: 2 }, { arm: SQL_ARM() });

    expect(answered.isError).toBeUndefined();
    expect(seen.executes).toEqual([{ statement: sql, page: PAGE, readOnly: READ_ONLY }]);
    expect(answered.structuredContent).toMatchObject({
      rows: [{ n: "r0" }, { n: "r1" }],
      truncated: true,
      pagination: { offset: 0, limit: 2, hasMore: true, nextOffset: null, wasLimited: false },
      hint: moreRowsThanPageableHint(SQL as never),
    });

    // More rows than the budget holds are refused as too large, in the shared row text.
    sqlTable(MCP_PROVIDER_ROW_CAP + 1);
    getServerAuditBuffer().clear();
    const tooLarge = await call(SQL, listed, sql, {}, { arm: SQL_ARM() });
    expect(tooLarge).toMatchObject({ isError: true, content: [{ type: "text", text: ROWS }] });
    expect(auditEvents().at(-1)).toMatchObject({ reason: "mcp_result_too_large" });
  });

  test("run_read_query answers a package SQL engine's refused open with the stated deny code in its own sentence, and sends no statement", async () => {
    // Vacuity: the planted SQL engine's row grants the package no words of its own, so its answer is Studio's sentence;
    // the granted form is held on the declared-language engine's tool.
    expect(servedEngineRecord(SQL).grants.ownWords).toBe("code-only");
    await refusedOpens(
      SQL,
      (listed) => call(SQL, listed, "SELECT n FROM t", {}, { arm: SQL_ARM() }),
      (answer, code, words, secret) => {
        expect(answer.content.map(({ text }) => text)).toEqual(refusedOpenText(SQL, SQL_ARM(), code, words, secret));
      },
    );
  });

  test("a package SQL engine's null cell stays a null member on run_read_query", async () => {
    const label = randomUUID();
    hooksFor(SQL, {
      execute: () =>
        Promise.resolve({
          results: [rowsSource([{ name: "n" }, { name: "m" }], [[label, null]])],
          warnings: [],
          executionTimeMs: 1,
          pageApplied: false,
        }),
    });
    const answered = await call(SQL, listedOf(SQL), "VALUES (1)", {}, { arm: SQL_ARM() });

    expect(answered.isError).toBeUndefined();
    expect(answered.structuredContent?.rows).toEqual([{ n: label, m: null }]);
    expect(answered.content.map((block) => block.text).join("\n")).toContain(`[{"n":"${label}","m":null}]`);
  });

  test("a column whose type nobody stated has none, whatever it is called", async () => {
    hooksFor(SQL, {
      execute: () =>
        Promise.resolve({
          results: [rowsSource([{ name: "id", type: "int4" }, { name: "constructor" }], [[1, "Lotus"]])],
          warnings: [],
          executionTimeMs: 1,
          pageApplied: false,
        }),
    });
    const answered = await call(SQL, listedOf(SQL), "VALUES (1)", {}, { arm: SQL_ARM() });

    expect(answered.structuredContent?.columns).toEqual([{ name: "id", type: "int4" }, { name: "constructor" }]);
  });

  test("a package SQL engine's cell nested as deep as the host's pump admits reaches an MCP client whole", async () => {
    // The pump measures each row as an array of its cells, so a cell nested inside 255 arrays is inside 256 with its
    // row, the deepest the value codec carries. The answer writes the same row as an object of its cells, the same
    // depth, so the cell is answered as the pump admitted it.
    const depth = MAX_VALUE_DEPTH - 1;
    let cell: unknown = randomUUID();
    for (let level = 0; level < depth; level += 1) cell = [cell];
    hooksFor(SQL, {
      execute: () =>
        Promise.resolve({
          results: [rowsSource([{ name: "n" }], [[cell]])],
          warnings: [],
          executionTimeMs: 1,
          pageApplied: false,
        }),
    });
    const answered = await call(SQL, listedOf(SQL), "VALUES (1)", {}, { arm: SQL_ARM() });

    expect(answered.isError).toBeUndefined();
    expect(answered.structuredContent?.rows).toEqual([{ n: cell }]);
  });

  test("a package SQL engine's undefined cell is refused as it is today, and no row is answered", async () => {
    hooksFor(SQL, {
      execute: () =>
        Promise.resolve({
          results: [rowsSource([{ name: "n" }, { name: "m" }], [[randomUUID(), undefined]])],
          warnings: [],
          executionTimeMs: 1,
          pageApplied: false,
        }),
    });
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const answered = await call(SQL, listedOf(SQL), "VALUES (1)", {}, { arm: SQL_ARM() });

      expect(answered.isError).toBe(true);
      expect(answered.structuredContent?.rows).toBeUndefined();
      // The pump refuses the cell with the value codec's error, which the code-only grant answers by its code.
      expect(answered.content.map((block) => block.text)).toEqual([
        "The provider package's execute failed (INTERNAL_ERROR); the server's log holds its words.",
      ]);
    } finally {
      error.mockRestore();
    }
  });

  test("a package's refusal of a statement before it was sent is answered as not sent, behind the notice naming the package", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      hooksFor(SQL, {
        execute: () => Promise.reject(providerError("refused-before-send", { message: `held ${randomUUID()}` })),
      });
      getServerAuditBuffer().clear();
      const refused = await call(SQL, listedOf(SQL), "SELECT n FROM t", {}, { arm: SQL_ARM() });

      expect(refused.isError).toBe(true);
      expect(refused.content.map(({ text }) => text)).toEqual([
        providerTextNotice(authorOf(SQL)),
        "The statement was refused before it reached the database: The provider package's execute failed (QUERY_ERROR); the server's log holds its words.",
      ]);
      expect(refused.structuredContent).toEqual({
        error: { kind: "refused-before-send", code: "QUERY_ERROR", outcome: "not-sent" },
      });
      expect(auditEvents().at(-1)).toMatchObject({ target: "mcp/execution", reason: "mcp_statement_refused" });
    } finally {
      error.mockRestore();
    }
  });

  test("a session-paged package's refusal of a non-zero offset is answered as an offset refusal, behind the notice naming the package", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      hooksFor(SESSION_SQL, {
        execute: () => Promise.reject(providerError("offset-unsupported", { message: `no offset ${randomUUID()}` })),
      });
      getServerAuditBuffer().clear();
      const refused = await call(
        SESSION_SQL,
        listedOf(SESSION_SQL),
        "SELECT n FROM t",
        { offset: 2 },
        { arm: SQL_ARM() },
      );

      expect(refused.isError).toBe(true);
      expect(refused.content.map(({ text }) => text)).toEqual([
        providerTextNotice(authorOf(SESSION_SQL)),
        "The offset was refused before the statement was sent: The provider package's execute failed (QUERY_ERROR); the server's log holds its words.",
      ]);
      expect(auditEvents().at(-1)).toMatchObject({ target: "mcp/execution", reason: "mcp_offset_unsupported" });
    } finally {
      error.mockRestore();
    }
  });

  test("an offset on an engine whose SQL has no OFFSET is refused in the words that say how to page there, and nothing is sent", async () => {
    const seen = hooksFor(LIMIT_SQL, {});
    getServerAuditBuffer().clear();
    const refused = await call(LIMIT_SQL, listedOf(LIMIT_SQL), "SELECT n FROM t", { offset: 2 }, { arm: SQL_ARM() });

    expect(refused).toEqual({
      isError: true,
      content: [{ type: "text", text: offsetRefusalText("SELECT n FROM t", LIMIT_SQL) }],
    });
    expect(offsetRefusalText("SELECT n FROM t", LIMIT_SQL)).toStartWith(
      "This engine's SQL has no OFFSET, so this query cannot be paged with offset.",
    );
    expect(auditEvents().at(-1)).toMatchObject({ target: "mcp/execution", reason: "mcp_offset_unsupported" });
    expect(seen.executes).toEqual([]);
  });

  test("a database named on a package engine's connection is refused before its session opens", async () => {
    // The argument's schema text says what MCP does with it: no call is read in another database (#1530).
    expect((SQL_ARM().inputSchema.shape.database as { description?: string } | undefined)?.description).toBe(
      "Not taken: MCP reads a connection only in the database it opens, the one it names or, where it names none, the one its engine opens without a name, so a call that names a database is refused.",
    );
    const seen = sqlTable(5);
    getServerAuditBuffer().clear();
    const refused = await call(
      SQL,
      listedOf(SQL),
      "SELECT n FROM t",
      { database: `db_${randomUUID().replaceAll("-", "")}` },
      { arm: SQL_ARM() },
    );

    expect(refused).toEqual({
      isError: true,
      content: [
        { type: "text", text: "MCP reads this connection only in the database it opens; call again without database." },
      ],
    });
    expect(auditEvents().at(-1)).toMatchObject({ reason: "mcp_execution_failed" });
    expect(seen.calls).toEqual([]);
  });
});
