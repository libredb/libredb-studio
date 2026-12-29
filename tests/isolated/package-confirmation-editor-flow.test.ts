/**
 * Studio's editor (`useQueryExecution`) running a statement of an engine whose confirmation reader is its package's
 * own, over the REAL run routes: the reader's verdict reaches the editor as the answer to the run's own request, so a
 * statement the reader refuses is refused before the person is asked anything, the safety dialog asks only about a
 * statement the reader names an operation of, and a statement it names none of runs with no dialog.
 *
 * The editor asks nothing itself for such an engine (`confirmationReadByServer`): every run is sent with
 * `confirmation: "ask-as-result"`, and the server's run gate answers 400 `STATEMENT_REFUSED` with the reader's
 * sentence, a 200 confirmation result with a token, or the run. So nothing the browser holds, its copy of the engine's catalog entry,
 * a Proceed no dialog asked for or a token minted for another statement, can admit what the gate refuses.
 *
 * Isolated because tests/hooks/use-query-execution.test.ts stubs `@/components/QuerySafetyDialog` process-wide, and
 * this file reads the real one. The package is written into a scratch providers directory and admitted by Studio's
 * boot admission (tests/helpers/package-session-fixture.ts); each of its functions calls the hook this file sets, its
 * confirmation reader among them, so a case reads every reader call, open and execute. `fetch` is routed to the real
 * `POST /api/db/query` handler with the rate limiter cleared per request, the browser's catalog is the real
 * `GET /api/engines` answer, and only `@/lib/auth` is mocked. The refusal sentence and the connection's secret are
 * generated at run time. No timer is awaited, and no file mode, link, line ending or path form is relied on.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { act, waitFor } from "@testing-library/react";
import type { ConfirmationReading } from "@libredb/provider-sdk/calls";
import type { ClientCatalog } from "@/lib/catalog/client-catalog";
import type { TypedConfirmation } from "@/lib/editor/statement-analysis";
import type { DatabaseConnection, QueryTab } from "@/lib/types";
import { renderHookWithEngineCatalog as renderHook } from "../helpers/engine-catalog";
import { mockToastError } from "../helpers/mock-sonner";
import { admittedManifest, declaredLanguageSha256 } from "../helpers/package-catalog";
import {
  admitSessionPackages,
  declaredGrammarSha256,
  type SessionPackage,
  setHooks,
} from "../helpers/package-session-fixture";
import {
  DROP_CONFIRMATION,
  namingConfirmationReader,
  PLANTED_CONFIRMATION_FUNCTION,
  PLANTED_CONFIRMATION_LANGUAGE,
} from "../helpers/planted-confirmation-readers";
import { removeScratch, scratchDirectory } from "../helpers/provider-artifacts";

const caller = { role: "admin", username: "admin", iat: 1_700_000_000 };
const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mock(async () => caller),
  readSession: mock(async () => ({ kind: "authenticated", session: caller })),
}));

const { ApiErrorCode } = await import("@/lib/api/error-codes");
const { clearRateLimitState } = await import("@/lib/api/rate-limit");
const { createHostCore } = await import("@/lib/provider-host/core/host-core");
const { installHostCore } = await import("@/lib/provider-host/instance");
const queryRoute = await import("@/app/api/db/query/route");
const enginesRoute = await import("@/app/api/engines/route");
const factory = await import("@/lib/db/factory");
const { storage } = await import("@/lib/storage");
const { useQueryExecution } = await import("@/hooks/use-query-execution");

/** The refusal sentence the planted reader answers for a text of more than one line, generated at run time. */
const SENTENCE = `Send one statement per run (${randomUUID()}).`;

/** A text the reader refuses, one it names `drop` of, and one it names no operation of. */
const REFUSED = "get a\nget b";
const ASKED = "drop items";
const ADMITTED = "get items";

/** The planted package: a language naming `drop`, deciding alone, its reader the package's own. */
const READER: SessionPackage = {
  name: "acme-editor-verdict",
  engine: "acmeeditorverdict",
  edit: (engine) => namingConfirmationReader(engine, DROP_CONFIRMATION),
};

/** Every call the package's hooks received, by name. */
const called: string[] = [];

/** The planted reader: a text of more than one line is refused, one starting with `drop` names `drop`. */
function confirmationReader(text: string): ConfirmationReading {
  if (text.includes("\n")) return { kind: "refusal", sentence: SENTENCE };
  return { kind: "operations", operations: text.startsWith("drop") ? ["drop"] : [] };
}

const providers = scratchDirectory("studio-package-confirmation-editor-");

/** The browser's catalog as `GET /api/engines` answers it once the package is admitted. */
let catalog: ClientCatalog;

beforeAll(async () => {
  installHostCore(createHostCore(), "test");
  const record = (name: string) => () => {
    called.push(name);
    return Promise.reject(new Error(`the run called ${name}`));
  };
  setHooks(READER.engine, {
    open: record("open"),
    close: record("close"),
    health: record("health"),
    execute: record("execute"),
    [PLANTED_CONFIRMATION_FUNCTION]: (...args: unknown[]) => {
      called.push("reader");
      return confirmationReader(args[0] as string);
    },
  });
  await admitSessionPackages(providers, [READER], {
    [READER.engine]: {
      grammarSha256: declaredGrammarSha256(READER),
      statementLanguage: PLANTED_CONFIRMATION_LANGUAGE,
      languageSha256: declaredLanguageSha256(admittedManifest(READER.engine, READER.edit)),
      decidesAlone: true,
      readsSqlText: false,
    },
  });
  const answer = await enginesRoute.GET(new Request("http://localhost:3000/api/engines") as never);
  catalog = (await answer.json()) as ClientCatalog;
});
afterAll(async () => {
  await factory.clearProviderCache();
  removeScratch(providers);
});

/** One request the editor sent and the real route's answer to it. */
interface Exchange {
  readonly path: string;
  readonly sql: unknown;
  readonly confirmation: unknown;
  /** The statement the safety dialog asked about when the request was sent. */
  readonly dialogAtRequest: string | null;
  readonly status: number;
  readonly body: Record<string, unknown>;
}

const exchanges: Exchange[] = [];
/** Every statement the safety dialog held across every render of the hook, in order. */
const dialogs: (string | null)[] = [];
const realFetch = globalThis.fetch;
let historySpy: ReturnType<typeof spyOn>;

beforeEach(() => {
  delete process.env.LIBREDB_RUN_CONFIRMATION;
  called.length = 0;
  exchanges.length = 0;
  dialogs.length = 0;
  mockToastError.mockClear();
  historySpy = spyOn(storage, "addToHistory").mockImplementation(() => {});
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost:3000");
    if (url.pathname !== "/api/db/query") throw new Error(`the editor requested ${url.pathname}, not a run`);
    const sent = JSON.parse(String(init?.body)) as Record<string, unknown>;
    const dialogAtRequest = dialogs.at(-1) ?? null;
    clearRateLimitState();
    const response = await queryRoute.POST(new Request(url, init) as never);
    const body = (await response.clone().json()) as Record<string, unknown>;
    exchanges.push({
      path: url.pathname,
      sql: sent.sql,
      confirmation: sent.confirmation,
      dialogAtRequest,
      status: response.status,
      body,
    });
    return response;
  }) as unknown as typeof fetch;
});
afterEach(() => {
  historySpy.mockRestore();
  globalThis.fetch = realFetch;
});

/** A connection of the planted engine, its own id and a generated secret, on `environment`. */
function connection(environment: "development" | "production" = "development"): DatabaseConnection {
  return {
    id: `conn-${randomUUID()}`,
    name: "Keys",
    type: READER.engine as DatabaseConnection["type"],
    host: "kv.local",
    password: randomUUID(),
    createdAt: new Date("2026-01-01T00:00:00Z"),
    environment,
  };
}

/** The editor's hook on `active`, its one tab held in a list the hook's updates write, rendered in `browserCatalog`. */
function mount(active: DatabaseConnection, browserCatalog: ClientCatalog = catalog) {
  const tabs: QueryTab[] = [{ id: "tab-1", name: "Query 1", query: "", result: null, isExecuting: false, type: "sql" }];
  const params = {
    activeConnection: active,
    metadata: null,
    tabs,
    activeTabId: "tab-1",
    currentTab: tabs[0],
    setTabs: (update: unknown) => {
      if (typeof update === "function") tabs.splice(0, tabs.length, ...(update as (p: QueryTab[]) => QueryTab[])(tabs));
    },
    transactionActive: false,
    playgroundMode: false,
    fetchSchema: async () => {},
    queryEditorRef: { current: null },
  };
  const { result } = renderHook(
    () => {
      const hook = useQueryExecution(params);
      dialogs.push(hook.safetyCheckQuery);
      return hook;
    },
    { catalog: browserCatalog },
  );
  return { result, tabs };
}

/** The package calls other than the reader's. */
function packageCalls(): string[] {
  return called.filter((name) => name !== "reader");
}

/** The token of the gate's confirmation result in `exchange`. */
function tokenOf(exchange: Exchange | undefined): string {
  const token = (exchange?.body.confirmation as { token?: unknown } | undefined)?.token;
  if (typeof token !== "string") throw new Error(`no confirmation token in ${JSON.stringify(exchange)}`);
  return token;
}

/** The refusal every refused run must end in: one 400 with the reader's sentence, nothing opened, no history. */
function expectRefusedByTheGate(exchange: Exchange | undefined, tab: QueryTab) {
  expect(exchange).toMatchObject({
    status: 400,
    body: { error: SENTENCE, code: ApiErrorCode.STATEMENT_REFUSED },
  });
  expect(packageCalls()).toEqual([]);
  expect(historySpy).not.toHaveBeenCalled();
  expect(tab.runError).toBe(SENTENCE);
  expect(tab.isExecuting).toBe(false);
}

describe("Studio's editor on a package reader's verdict, over the real run route", () => {
  test("a statement the package's reader refuses is refused by the run gate before the editor asks: one request, the reader's sentence, no dialog, no open and no history entry", async () => {
    const { result, tabs } = mount(connection());

    let ran: boolean | undefined;
    await act(async () => {
      ran = await result.current.executeQuery(REFUSED);
    });

    expect(ran).toBe(false);
    expect(exchanges.map(({ path, sql, confirmation }) => ({ path, sql, confirmation }))).toEqual([
      { path: "/api/db/query", sql: REFUSED, confirmation: "ask-as-result" },
    ]);
    expectRefusedByTheGate(exchanges[0], tabs[0]);
    expect(called).toEqual(["reader"]);
    expect(dialogs.every((dialog) => dialog === null)).toBe(true);
    expect(mockToastError).toHaveBeenCalledWith("Statement Refused", { description: SENTENCE });
  });

  test("a statement the reader asks about opens the dialog on the gate's confirmation result, and Proceed sends that token before the package is opened", async () => {
    const { result, tabs } = mount(connection());

    await act(async () => {
      await result.current.executeQuery(ASKED);
    });

    expect(exchanges).toHaveLength(1);
    expect(exchanges[0]).toMatchObject({
      sql: ASKED,
      confirmation: "ask-as-result",
      dialogAtRequest: null,
      status: 200,
      body: { outcome: "confirmation-required", confirmation: { typedConfirmation: null } },
    });
    expect(result.current.safetyCheckQuery).toBe(ASKED);
    expect(packageCalls()).toEqual([]);

    await act(async () => {
      result.current.forceExecuteQuery(ASKED);
    });
    await waitFor(() => expect(exchanges).toHaveLength(2));
    await waitFor(() => expect(tabs[0].isExecuting).toBe(false));

    expect(exchanges[1]).toMatchObject({ sql: ASKED, confirmation: { token: tokenOf(exchanges[0]) } });
    expect(packageCalls()).toEqual(["open"]);
    expect(result.current.safetyCheckQuery).toBeNull();
  });

  test("a statement the reader names no operation of is sent once and reaches the package with no dialog", async () => {
    const { result, tabs } = mount(connection());

    await act(async () => {
      await result.current.executeQuery(ADMITTED);
    });

    expect(exchanges.map(({ sql, confirmation }) => ({ sql, confirmation }))).toEqual([
      { sql: ADMITTED, confirmation: "ask-as-result" },
    ]);
    expect(packageCalls()).toEqual(["open"]);
    expect(dialogs.every((dialog) => dialog === null)).toBe(true);
    expect(tabs[0].isExecuting).toBe(false);
  });

  test("on a production connection the gate's confirmation result asks for the connection's name, and the run is sent again with the token and the name typed", async () => {
    const production = connection("production");
    const { result } = mount(production);

    let pending: Promise<boolean> = Promise.resolve(false);
    await act(async () => {
      pending = result.current.executeQuery(ASKED);
    });
    await waitFor(() => expect(result.current.safetyCheckQuery).toBe(ASKED));

    expect(exchanges).toHaveLength(1);
    expect(exchanges[0]).toMatchObject({ confirmation: "ask-as-result", dialogAtRequest: null, status: 200 });
    const typedAsk: TypedConfirmation = { type: "connection-name", expected: production.name, targets: [] };
    expect((exchanges[0].body.confirmation as Record<string, unknown>).typedConfirmation).toEqual(typedAsk);
    expect(result.current.safetyCheckTypedConfirmation).toEqual(typedAsk);
    expect(packageCalls()).toEqual([]);

    await act(async () => {
      result.current.forceExecuteQuery(ASKED, production.name);
    });
    expect(await pending).toBe(false);

    expect(exchanges).toHaveLength(2);
    expect(exchanges[1]).toMatchObject({
      sql: ASKED,
      confirmation: { token: tokenOf(exchanges[0]), typed: production.name },
    });
    expect(packageCalls()).toEqual(["open"]);
  });

  test("a browser verdict planted to admit never admits what the gate refuses or asks about: an edited catalog entry, Proceed with no dialog, and a token minted for another statement", async () => {
    // The browser's copy of the engine's entry edited to read no operation of any text, while the server's record keeps
    // the package's reader: this editor's own copy would admit every statement.
    const planted = structuredClone(catalog) as unknown as {
      engines: { id: string; client: { languageConfirmation: { confirmation: { reader: string } } } }[];
    };
    const entry = planted.engines.find((engine) => engine.id === READER.engine);
    if (entry === undefined) throw new Error("the planted engine is not in the browser's catalog");
    entry.client.languageConfirmation.confirmation.reader = "names-no-operation";
    const edited = mount(connection(), planted as unknown as ClientCatalog);

    await act(async () => {
      await edited.result.current.executeQuery(REFUSED);
    });
    expect(exchanges).toHaveLength(1);
    expectRefusedByTheGate(exchanges[0], edited.tabs[0]);

    await act(async () => {
      await edited.result.current.executeQuery(ASKED);
    });
    expect(exchanges[1]).toMatchObject({ sql: ASKED, status: 200, body: { outcome: "confirmation-required" } });
    expect(edited.result.current.safetyCheckQuery).toBe(ASKED);
    expect(packageCalls()).toEqual([]);

    // Proceed for a statement no dialog asked about, the path a forged confirmation takes.
    exchanges.length = 0;
    const forced = mount(connection());
    await act(async () => {
      forced.result.current.forceExecuteQuery(REFUSED);
    });
    await waitFor(() => expect(exchanges).toHaveLength(1));
    await waitFor(() => expect(forced.tabs[0].isExecuting).toBe(false));
    expectRefusedByTheGate(exchanges[0], forced.tabs[0]);

    // A token the gate minted for the statement it asked about, sent with the statement its reader refuses.
    exchanges.length = 0;
    const minted = mount(connection());
    await act(async () => {
      await minted.result.current.executeQuery(ASKED);
    });
    const token = tokenOf(exchanges[0]);
    await act(async () => {
      await minted.result.current.executeQuery(REFUSED, undefined, false, {
        skipSafety: true,
        confirmationToken: token,
      });
    });
    expect(exchanges).toHaveLength(2);
    expect(exchanges[1]).toMatchObject({ sql: REFUSED, confirmation: { token } });
    expectRefusedByTheGate(exchanges[1], minted.tabs[0]);
  });
});
