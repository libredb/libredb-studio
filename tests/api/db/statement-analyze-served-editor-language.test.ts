/**
 * POST /api/db/statement/analyze reads the editor language of a provider package's engine from the served catalog: the
 * tab type its capabilities resolve, rendered in the Monaco id its record states, as the web editor's tab reads it,
 * never from Studio's bundled tab type table, which holds only the tab types the legacy declarations state.
 *
 * A package's own tab type has no row in that table once the legacy declaration that stated it is gone, which is the
 * state an engine's switch into a package leaves. This file builds that state by replacing the bundled table's module
 * with a copy of its real exports whose table lacks one tab type's row, so `mock.module` keeps it in a file of its own:
 * bun's module mocks are process-wide. The tab type is the bundled lender's (`nonSqlTabLender` in
 * tests/helpers/package-catalog.ts), read from the bundled records by what their entries state, never by an engine id,
 * and the planted package speaks its language with no dialect, its SQL text kept, so the route reads its statements.
 *
 * The package is written into a scratch providers directory and admitted by Studio's boot admission
 * (tests/helpers/package-session-fixture.ts); each function calls a hook that records its call, so the case reads that
 * nothing was called. `@/lib/auth` is mocked too. Paths are built with `path.join` by the fixture, and no file mode,
 * link, line ending or timer is relied on.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { EngineRecord } from "@/lib/db/server-catalog";
import type { QueryTab } from "@/lib/types";
import { nonSqlTabLender, speakingLanguageOf } from "../../helpers/package-catalog";

const lender = nonSqlTabLender();
// Text a package may name, typed as the published union, as the tab's own reader types it.
const TAB_TYPE = lender.client.editor.tabType as QueryTab["type"];

// A plain copy of the real exports, never the live namespace a mock patches.
const actualEditors = { ...(await import("@/lib/editor/dialect-editors")) };
mock.module("@/lib/editor/dialect-editors", () => ({
  ...actualEditors,
  DIALECT_EDITORS: Object.fromEntries(
    Object.entries(actualEditors.DIALECT_EDITORS).filter(([tabType]) => tabType !== TAB_TYPE),
  ),
}));

const caller = { role: "admin", username: "admin", iat: 1_700_000_000 };
const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mock(async () => caller),
  readSession: mock(async () => ({ kind: "authenticated", session: caller })),
}));

const { clearRateLimitState } = await import("@/lib/api/rate-limit");
const { createHostCore } = await import("@/lib/provider-host/core/host-core");
const { installHostCore } = await import("@/lib/provider-host/instance");
const { editorLanguageForTabType } = await import("@/lib/editor/tab-language");
const { parseResponseJSON } = await import("../../helpers/mock-next");
const { admitSessionPackages, setHooks } = await import("../../helpers/package-session-fixture");
const { removeScratch, scratchDirectory } = await import("../../helpers/provider-artifacts");
const { POST } = await import("@/app/api/db/statement/analyze/route");
const factory = await import("@/lib/db/factory");

/** A package whose engine speaks the lender's editor language. */
const SPEAKING = { name: "acme-analyze-speaking", engine: "acmeanalyzespeaking", edit: speakingLanguageOf(lender) };
const providers = scratchDirectory("studio-served-editor-language-");

/** Every call the package's hooks received, by name. */
const called: string[] = [];
let record: EngineRecord;

beforeAll(async () => {
  installHostCore(createHostCore(), "test");
  const recorded = (name: string) => () => {
    called.push(name);
    return Promise.reject(new Error(`the analysis called ${name}`));
  };
  setHooks(SPEAKING.engine, {
    open: recorded("open"),
    close: recorded("close"),
    health: recorded("health"),
    execute: recorded("execute"),
  });
  const engines = await admitSessionPackages(providers, [SPEAKING]);
  record = engines.get(SPEAKING.engine) as EngineRecord;
});
afterAll(async () => {
  await factory.clearProviderCache();
  removeScratch(providers);
});

/** The status and body the route answers for `text` with the caret at its end on a connection of the package. */
async function analyzeAtEnd(text: string): Promise<{ status: number; body: unknown }> {
  clearRateLimitState();
  const connection = {
    id: `conn-${randomUUID()}`,
    name: "Speaking",
    type: SPEAKING.engine,
    host: "analyze.example.com",
    password: randomUUID(),
  };
  const response = await POST(
    new Request("http://localhost:3000/api/db/statement/analyze", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        connection,
        text,
        selection: { start: text.length, end: text.length },
        cursor: text.length,
      }),
    }) as never,
  );
  return { status: response.status, body: await parseResponseJSON<unknown>(response) };
}

describe("POST /api/db/statement/analyze on a package engine whose tab type Studio's bundled table does not hold", () => {
  test("a package tab type's statement is analysed in its own editor language", async () => {
    // Control: the bundled table, as this file leaves it, renders the tab type in SQL, and the planted record states
    // the tab type in a Monaco id other than SQL.
    expect(editorLanguageForTabType(TAB_TYPE)).toBe("sql");
    expect(record.client.editor.tabType).toBe(TAB_TYPE);
    expect(record.client.editor.tabEditor.monacoId).not.toBe("sql");

    // A language other than SQL runs the whole text, never the statement at the caret.
    const text = "SELECT 1;\nSELECT 2";
    expect(await analyzeAtEnd(text)).toEqual({
      status: 200,
      body: expect.objectContaining({ statement: text, range: { start: 0, end: text.length } }),
    });

    // A comment-only text is a statement to run, not nothing.
    const comment = "-- note";
    const answer = await analyzeAtEnd(comment);
    expect(answer).toEqual({ status: 200, body: expect.objectContaining({ statement: comment }) });
    expect((answer.body as { decision: string }).decision).not.toBe("nothing");

    expect(called).toEqual([]);
  });
});
