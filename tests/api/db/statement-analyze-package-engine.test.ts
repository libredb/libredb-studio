/**
 * POST /api/db/statement/analyze on an engine an admitted provider package serves (docs/providers/CONTRACT.md, clause
 * C-107): the route answers it from its record, as provider-meta does, without opening a session. The statement at the
 * caret is found under the grammar the engine declares, the gate's verdict is read under the grants its record holds,
 * and core's open check refuses a connection it could never open by name, not-sent, before anything is analysed.
 *
 * The packages are written into a scratch providers directory and admitted by Studio's boot admission
 * (tests/helpers/package-session-fixture.ts); each function calls a hook that records its call, so a case reads that
 * nothing was called. One package's register row reviews the grammar it declares, one has no row. Only `@/lib/auth` is
 * mocked. Paths are built with `path.join` by the fixture, and no file mode, link, line ending or timer is relied on.
 */
// oxlint-disable no-await-in-loop -- each post runs after the one before, on one rate limiter cleared per post.
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { UNGRANTED_SSH_TUNNEL_SENTENCE } from "@/lib/db/claim-grants";
import type { EditorLanguage } from "@/lib/db/editor-language";
import { forgetServerCatalog, installServerCatalog, servedEngines, unavailableEngines } from "@/lib/db/server-catalog";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { installHostCore } from "@/lib/provider-host/instance";
import { runnableTarget } from "@/lib/sql/run-target";
import { parseResponseJSON } from "../../helpers/mock-next";
import { withEngineRecord, withStatementLanguageData } from "../../helpers/package-catalog";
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

const { POST } = await import("@/app/api/db/statement/analyze/route");
const factory = await import("@/lib/db/factory");

/** A package whose register row reviews the grammar it declares, one with no row, and one stating no SQL text. */
const REVIEWED: SessionPackage = { name: "acme-analyze-reviewed", engine: "acmeanalyzereviewed" };
const UNREVIEWED: SessionPackage = { name: "acme-analyze-unreviewed", engine: "acmeanalyzeunreviewed" };
const NOSQL: SessionPackage = {
  name: "acme-analyze-nosql",
  engine: "acmeanalyzenosql",
  edit: (engine) => {
    withStatementLanguageData(engine);
    const members = engine as Record<string, unknown>;
    delete members.sqlText;
    delete members.sqlWriting;
    delete members.migrationDdl;
  },
};
const PACKAGES = [REVIEWED, UNREVIEWED, NOSQL];
const providers = scratchDirectory("studio-package-engine-analyze-");

/** Every call any package's hooks received, by name. */
const called: string[] = [];

beforeAll(async () => {
  installHostCore(createHostCore(), "test");
  for (const pkg of PACKAGES) {
    const record = (name: string) => () => {
      called.push(name);
      return Promise.reject(new Error(`the analysis called ${name}`));
    };
    setHooks(pkg.engine, {
      open: record("open"),
      close: record("close"),
      health: record("health"),
      execute: record("execute"),
    });
  }
  await admitSessionPackages(providers, PACKAGES, {
    [REVIEWED.engine]: { grammarSha256: declaredGrammarSha256(REVIEWED) },
  });
});
afterAll(async () => {
  await factory.clearProviderCache();
  removeScratch(providers);
});

/** A connection of `engine` with its own id and a generated secret. */
function connectionOf(engine: string): Record<string, unknown> {
  return {
    id: `conn-${randomUUID()}`,
    name: "Analyzed",
    type: engine,
    host: "analyze.example.com",
    password: randomUUID(),
  };
}

/** The status and body the route answers for `body`. */
async function analyze(body: Record<string, unknown>): Promise<{ status: number; body: unknown }> {
  clearRateLimitState();
  const response = await POST(
    new Request("http://localhost:3000/api/db/statement/analyze", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }) as never,
  );
  return { status: response.status, body: await parseResponseJSON<unknown>(response) };
}

const TEXT = "SELECT 1; DELETE FROM t";
const SECOND = TEXT.indexOf("DELETE");

describe("POST /api/db/statement/analyze on a provider package's engine", () => {
  test("the statement analysis answers a package engine from its record: the statement at the cursor under its declared grammar, the gate's verdict under its grants, and nothing opened", async () => {
    const reviewed = connectionOf(REVIEWED.engine);
    const atCaret = (connection: Record<string, unknown>, cursor: number) =>
      analyze({ connection, text: TEXT, selection: { start: cursor, end: cursor }, cursor });

    // Reviewed: the caret's statement, the gate asking about the write and running the read.
    expect(await atCaret(reviewed, SECOND + 2)).toEqual({
      status: 200,
      body: {
        decision: "confirm",
        statement: "DELETE FROM t",
        range: { start: SECOND, end: TEXT.length },
        route: "query",
        unreadable: false,
        typedConfirmation: null,
      },
    });
    expect(await atCaret(reviewed, 2)).toEqual({
      status: 200,
      body: { decision: "run", statement: "SELECT 1", range: { start: 0, end: 8 }, route: "query" },
    });
    // The whole text selected is a script.
    expect(
      await analyze({ connection: reviewed, text: TEXT, selection: { start: 0, end: TEXT.length }, cursor: 0 }),
    ).toEqual({
      status: 200,
      body: expect.objectContaining({ decision: "confirm", statement: TEXT, route: "multi-query" }),
    });

    // Unreviewed: the statement is still the one at the caret, and a read asks too.
    expect(await atCaret(connectionOf(UNREVIEWED.engine), 2)).toEqual({
      status: 200,
      body: {
        decision: "confirm",
        statement: "SELECT 1",
        range: { start: 0, end: 8 },
        route: "query",
        unreadable: false,
        typedConfirmation: null,
      },
    });

    // An engine that states no SQL text is refused by name, not-sent.
    expect(await atCaret(connectionOf(NOSQL.engine), 0)).toEqual({
      status: 400,
      body: expect.objectContaining({
        error:
          "This connection's engine states no SQL text, so Studio has no statement to analyse and analysed nothing.",
        code: "FACET_NOT_OFFERED",
        outcome: "not-sent",
      }),
    });
    // A malformed field is the caller's, answered first.
    expect(await analyze({ connection: reviewed, text: 1 })).toEqual({
      status: 400,
      body: { error: "text must be a string" },
    });

    expect(called).toEqual([]);
  });

  test("the analysis of a package engine whose dialect is its own runs the target its record's Monaco id selects", async () => {
    // The admitted catalog with the reviewed engine's record copy stating a dialect, a tab type and a Monaco id of its
    // own, each generated here: no other served record states them, so only the record's own tab type can answer it.
    const admitted = { engines: servedEngines(), unavailable: unavailableEngines() };
    const monacoId = `m-${randomUUID()}` as EditorLanguage;
    const crafted = withEngineRecord(admitted, REVIEWED.engine, (engine) => ({
      ...engine,
      client: {
        ...engine.client,
        editor: {
          ...engine.client.editor,
          queryDialect: `d-${randomUUID()}`,
          tabType: `t-${randomUUID()}`,
          tabEditor: { ...engine.client.editor.tabEditor, monacoId },
        },
      },
    }));
    const grammar = crafted.engines.get(REVIEWED.engine)?.statementGrammar ?? null;
    if (grammar === null) throw new Error(`the reviewed engine ${REVIEWED.engine} states no grammar`);
    const cursor = SECOND + 2;
    // The terminator is read only for a selection, and this cursor selects nothing.
    const at = {
      text: TEXT,
      selection: { start: cursor, end: cursor },
      cursor,
      grammar,
      statementTerminator: undefined,
    };
    const expected = runnableTarget({ ...at, editorLanguage: monacoId });
    // Vacuity: the record's Monaco id selects another target than SQL's would.
    expect(expected).not.toEqual(runnableTarget({ ...at, editorLanguage: "sql" }));

    forgetServerCatalog();
    installServerCatalog(crafted);
    try {
      const answer = await analyze({
        connection: connectionOf(REVIEWED.engine),
        text: TEXT,
        selection: { start: cursor, end: cursor },
        cursor,
      });
      expect(answer).toEqual({
        status: 200,
        body: expect.objectContaining({ statement: expected.statement }),
      });
    } finally {
      forgetServerCatalog();
      installServerCatalog(admitted);
    }
    expect(called).toEqual([]);
  });

  test("the statement analysis refuses a package engine's connection that core's open check refuses, by name, before anything is analysed", async () => {
    const answer = await analyze({
      connection: {
        ...connectionOf(REVIEWED.engine),
        sshTunnel: { enabled: true, host: "bastion.example.com", port: 22, username: "u", authMethod: "password" },
      },
      text: TEXT,
      selection: { start: 0, end: 0 },
      cursor: 0,
    });
    expect(answer).toEqual({
      status: 400,
      body: expect.objectContaining({
        error: UNGRANTED_SSH_TUNNEL_SENTENCE,
        code: "CONFIG_ERROR",
        outcome: "not-sent",
      }),
    });
    expect(called).toEqual([]);
  });
});
