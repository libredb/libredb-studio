/**
 * The published library's embedded workspace (`useQueryAdapter`) running a statement of an engine whose confirmation
 * reader is its package's own, over the REAL library: the host's verdict is `readStatementVerdict` of the library's
 * admission and the host's run is the library's own session-backed provider, so a statement the reader refuses is
 * refused before any dialog and before the host's run, the safety dialog asks only about a statement the reader names
 * an operation of, with its typed ask, and a statement it names none of runs with no dialog.
 *
 * The verdict is advice to the workspace about what to ask: a verdict planted to run a statement the package's session
 * refuses ends as the host's error on the tab. With no verdict the workspace keeps one click on every statement.
 *
 * Isolated because the library's composition root installs the process's provider host core (no test core is
 * installed here, since a second root is refused) and its admission installs the process's server catalog. The package
 * is the session fixture's (tests/helpers/package-session-fixture.ts), written into a scratch directory and handed to
 * `libraryAdmission` as a composed row, its register row stated in its own manifest; each of its functions calls the
 * hook this file sets, its confirmation reader among them, so a case reads every reader call, open, execute and close.
 * The browser's catalog is the admitted catalog's client copy, parsed back from its canonical text as `fetch` hands it
 * to the page. The refusal sentence is generated at run time. No timer is awaited, and no file mode, link, line ending
 * or path form is relied on.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { act } from "@testing-library/react";
import type { ConfirmationReading } from "@libredb/provider-sdk/calls";
import type { ClientCatalog } from "@/lib/catalog/client-catalog";
import { clientCatalogOf } from "@/lib/catalog/client-catalog-of";
import { canonicalJsonText } from "@/lib/db/canonical-json";
import { clearProviderCache } from "@/lib/db/factory";
import { forgetServerCatalog, servedEngines, unavailableEngines } from "@/lib/db/server-catalog";
import type { StatementVerdict } from "@/lib/editor/statement-analysis";
import { libraryAdmission } from "@/lib/provider-host/library-admission";
import { storage } from "@/lib/storage";
import type { DatabaseConnection, QueryTab } from "@/lib/types";
import { useQueryAdapter } from "@/workspace/hooks/use-query-adapter";
import type { WorkspaceQueryResult } from "@/workspace/types";
import { agentRailOfRecords } from "../helpers/bundled-agent-registry";
import { renderHookWithEngineCatalog as renderHook } from "../helpers/engine-catalog";
import { admittedManifest, declaredLanguageSha256, manifestGrants, packageRow } from "../helpers/package-catalog";
import {
  composedSessionPackage,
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

/** The refusal sentence the planted reader answers for a text of more than one line, generated at run time. */
const SENTENCE = `Send one statement per run (${randomUUID()}).`;

/** A text the reader refuses, one it names `drop` of, and one it names no operation of. */
const REFUSED = "get a\nget b";
const ASKED = "drop items";
const ADMITTED = "get items";

const NAME = "@acme/provider-workspace-verdict";
const ENGINE = "acmeworkspaceverdict";
const naming = (engine: Parameters<NonNullable<SessionPackage["edit"]>>[0]) =>
  namingConfirmationReader(engine, DROP_CONFIRMATION);

/** The planted package: a language naming `drop`, deciding alone, its reader the package's own, its grants its own. */
const READER: SessionPackage = {
  name: NAME,
  engine: ENGINE,
  edit: (engine) => {
    naming(engine);
    const { grants } = packageRow({ name: NAME, version: "1.0.0", digest: "" }, ENGINE, {
      grammarSha256: declaredGrammarSha256({ name: NAME, engine: ENGINE, edit: naming }),
      statementLanguage: PLANTED_CONFIRMATION_LANGUAGE,
      languageSha256: declaredLanguageSha256(admittedManifest(ENGINE, naming)),
      decidesAlone: true,
      readsSqlText: false,
    });
    (engine as Record<string, unknown>).grants = { grants: manifestGrants(grants) };
  },
};

/** Every call the package's hooks received, by name. */
const called: string[] = [];

/** The planted reader: a text of more than one line is refused, one starting with `drop` names `drop` and asks it typed. */
function confirmationReader(text: string): ConfirmationReading {
  if (text.includes("\n")) return { kind: "refusal", sentence: SENTENCE };
  if (!text.startsWith("drop")) return { kind: "operations", operations: [] };
  return { kind: "operations", operations: ["drop"], typed: { type: "text", text: text.slice("drop ".length) } };
}

const scratch = scratchDirectory("studio-package-confirmation-workspace-");
const library = libraryAdmission(async () => [composedSessionPackage(scratch, READER).row]);

/** The browser's catalog as the admitted catalog's client copy. */
let catalog: ClientCatalog;

beforeAll(async () => {
  setHooks(ENGINE, {
    open: () => {
      called.push("open");
      return Promise.resolve({ handle: {} });
    },
    close: () => {
      called.push("close");
      return Promise.resolve();
    },
    // The package's session refuses a text of more than one line, and answers one row for any other.
    execute: (_handle: unknown, request: unknown) => {
      called.push("execute");
      const statement = (request as { statement: string }).statement;
      if (statement.includes("\n")) return Promise.reject(new Error(`the session refuses ${randomUUID()}`));
      let read = false;
      return Promise.resolve({
        results: [
          {
            columns: [{ name: "key" }],
            next: () => {
              const rows = read ? [] : [["items"]];
              read = true;
              return Promise.resolve({ rows, done: true });
            },
            close: () => Promise.resolve(),
          },
        ],
        warnings: [],
        executionTimeMs: 1,
        pageApplied: false,
      });
    },
    [PLANTED_CONFIRMATION_FUNCTION]: (...args: unknown[]) => {
      called.push("reader");
      return confirmationReader(args[0] as string);
    },
  });
  await library.admitBundledProviders();
  catalog = JSON.parse(
    canonicalJsonText(
      clientCatalogOf(servedEngines(), unavailableEngines(), agentRailOfRecords(servedEngines())),
      "the admitted client catalog",
    ),
  ) as ClientCatalog;
});
afterAll(async () => {
  await clearProviderCache();
  forgetServerCatalog();
  removeScratch(scratch);
});

/** A connection of the planted engine, its own id, as a host's store lists it. */
function connection(): DatabaseConnection {
  return {
    id: `conn-${randomUUID()}`,
    name: "Keys",
    type: ENGINE as DatabaseConnection["type"],
    createdAt: new Date("2026-01-01T00:00:00Z"),
  };
}

/** What the host's run rejected with, by run, so a case reads the sentence it handed the workspace. */
const rejections: unknown[] = [];

beforeEach(() => {
  called.length = 0;
  rejections.length = 0;
});

/**
 * The host's run: the library's own provider for `on`, connected, queried and disconnected, its answer the workspace's
 * result; a rejection is recorded and handed on.
 */
function hostRun(on: DatabaseConnection) {
  return mock(async (_connectionId: string, statement: string): Promise<WorkspaceQueryResult> => {
    const provider = await library.createDatabaseProvider(on);
    await provider.connect();
    try {
      const result = await provider.query(statement);
      return { rows: result.rows, fields: result.fields, rowCount: result.rowCount, executionTime: 1 };
    } catch (error) {
      rejections.push(error);
      throw error;
    } finally {
      await provider.disconnect();
    }
  });
}

/** The host's verdict: the library's `readStatementVerdict` over `on`, the connection its server holds. */
function hostVerdict(on: DatabaseConnection) {
  return mock((_connectionId: string, statement: string) => library.readStatementVerdict(on, statement));
}

/**
 * The workspace's adapter on `on`, its one tab held in a list the hook's updates write, its host's run and, where
 * `verdict` is given, its host's verdict; every statement the safety dialog held is recorded across renders.
 */
function mount(
  on: DatabaseConnection,
  verdict?: (connectionId: string, statement: string) => Promise<StatementVerdict>,
) {
  const tabs: QueryTab[] = [{ id: "tab-1", name: "Query 1", query: "", result: null, isExecuting: false, type: "sql" }];
  const onQueryExecute = hostRun(on);
  const params = {
    activeConnection: on,
    onQueryExecute,
    ...(verdict === undefined ? {} : { onStatementVerdict: verdict }),
    tabs,
    activeTabId: "tab-1",
    currentTab: tabs[0],
    setTabs: (update: unknown) => {
      if (typeof update === "function") tabs.splice(0, tabs.length, ...(update as (p: QueryTab[]) => QueryTab[])(tabs));
    },
    fetchSchema: async () => {},
    features: {},
  };
  const dialogs: (string | null)[] = [];
  const { result } = renderHook(
    () => {
      const adapter = useQueryAdapter(params as never);
      dialogs.push(adapter.safetyCheckQuery);
      return adapter;
    },
    { catalog },
  );
  return { result, tabs, onQueryExecute, dialogs };
}

describe("the embedded workspace on its host's verdict, over the real library", () => {
  test("with the host's verdict, a statement the package's reader refuses is refused before any dialog and before the host's run, in the reader's sentence, and the package is never opened", async () => {
    const on = connection();
    const verdict = hostVerdict(on);
    const { result, tabs, onQueryExecute, dialogs } = mount(on, verdict);

    await act(async () => {
      await result.current.executeQuery(REFUSED);
    });

    expect(verdict.mock.calls).toEqual([[on.id, REFUSED]]);
    expect(dialogs.every((dialog) => dialog === null)).toBe(true);
    expect(onQueryExecute).not.toHaveBeenCalled();
    expect(tabs[0].runError).toBe(SENTENCE);
    expect(tabs[0].isExecuting).toBe(false);
    expect(called).toEqual(["reader"]);
  });

  test("a statement the reader asks about opens the dialog with the reader's typed ask, and Proceed runs it through the host once", async () => {
    const on = connection();
    const verdict = hostVerdict(on);
    const { result, tabs, onQueryExecute } = mount(on, verdict);

    await act(async () => {
      await result.current.executeQuery(ASKED);
    });

    expect(result.current.safetyCheckQuery).toBe(ASKED);
    expect(result.current.safetyCheckTypedConfirmation).toEqual({ type: "text", expected: "items" });
    expect(onQueryExecute).not.toHaveBeenCalled();
    expect(called).toEqual(["reader"]);

    await act(async () => {
      result.current.proceedSafetyCheck();
    });
    await act(async () => {
      await onQueryExecute.mock.results[0]?.value;
    });

    expect(onQueryExecute.mock.calls).toEqual([[on.id, ASKED]]);
    expect(tabs[0].result?.rows).toEqual([{ key: "items" }]);
    expect(tabs[0].isExecuting).toBe(false);
    expect(verdict).toHaveBeenCalledTimes(1);
  });

  test("a statement the reader names no operation of runs through the host with no dialog", async () => {
    const on = connection();
    const { result, tabs, onQueryExecute, dialogs } = mount(on, hostVerdict(on));

    await act(async () => {
      await result.current.executeQuery(ADMITTED);
    });

    expect(onQueryExecute.mock.calls).toEqual([[on.id, ADMITTED]]);
    expect(dialogs.every((dialog) => dialog === null)).toBe(true);
    expect(called).toEqual(["reader", "open", "execute", "close"]);
    expect(tabs[0].result?.rows).toEqual([{ key: "items" }]);
  });

  test("a verdict planted to run a statement the package's session refuses ends as the host's error on the tab, never as a result", async () => {
    const on = connection();
    const planted = mock<(connectionId: string, statement: string) => Promise<StatementVerdict>>(() =>
      Promise.resolve({ decision: "run" }),
    );
    const { result, tabs, onQueryExecute } = mount(on, planted);
    const historyBefore = result.current.historyKey;

    await act(async () => {
      await result.current.executeQuery(REFUSED);
    });

    expect(onQueryExecute).toHaveBeenCalledTimes(1);
    expect(called).toContain("execute");
    expect(called).not.toContain("reader");
    expect(rejections).toHaveLength(1);
    expect(tabs[0].result).toBeNull();
    expect(tabs[0].runError).toBe((rejections[0] as Error).message);
    // The host answered an error, so the run is recorded as a failed one, as every error a host answers is.
    expect(result.current.historyKey).toBe(historyBefore + 1);
    expect(storage.getHistory()[0]).toMatchObject({ connectionId: on.id, status: "error" });
    expect(storage.getHistory()[0].rowCount).toBeUndefined();
  });

  test("with no verdict the workspace asks one click about each of the three statements, and the refused one is refused by the package's session after the click", async () => {
    for (const statement of [REFUSED, ASKED, ADMITTED]) {
      called.length = 0;
      rejections.length = 0;
      const { result, tabs, onQueryExecute } = mount(connection());

      // oxlint-disable-next-line no-await-in-loop -- one statement at a time, each case reading the package calls it reset.
      await act(async () => {
        await result.current.executeQuery(statement);
      });
      expect(result.current.safetyCheckQuery).toBe(statement);
      expect(result.current.safetyCheckTypedConfirmation).toBeUndefined();
      expect(onQueryExecute).not.toHaveBeenCalled();

      // oxlint-disable-next-line no-await-in-loop -- one statement at a time, each case reading the package calls it reset.
      await act(async () => {
        result.current.proceedSafetyCheck();
      });
      // oxlint-disable-next-line no-await-in-loop -- one statement at a time, each case reading the package calls it reset.
      await act(async () => {
        // The refused statement's run rejects, and the tab says so; the case reads it there.
        await (onQueryExecute.mock.results[0]?.value as Promise<unknown> | undefined)?.catch(() => {});
      });

      expect(onQueryExecute).toHaveBeenCalledTimes(1);
      expect(called).toEqual(["open", "execute", "close"]);
      if (statement === REFUSED) {
        expect(tabs[0].result).toBeNull();
        expect(tabs[0].runError).toBe((rejections[0] as Error).message);
      } else {
        expect(tabs[0].result?.rows).toEqual([{ key: "items" }]);
        expect(tabs[0].runError).toBeUndefined();
      }
    }
  });
});
