import "../../setup-dom";

import React from "react";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { useAgentShell } from "@/components/agent/use-agent-shell";
import { railLanguageOf } from "@/lib/agent/posture";
import type { ClientEngine } from "@/lib/catalog/client-catalog";
import { DEFAULT_MASKING_CONFIG } from "@/lib/data-masking";
import type { MaskingRules } from "@/lib/agent/column-values-masking";
import type { DatabaseConnection } from "@/lib/types";
import { AgentConversationServer, closing, DRIVER, ended, ran } from "../../helpers/agent-conversation-server";
import { defaultClientCatalog } from "../../helpers/engine-catalog";
import { restoreGlobalFetch } from "../../helpers/mock-fetch";

const catalog = defaultClientCatalog();
const speaks = (sql: boolean) =>
  catalog.engines.find(
    (engine) => engine.grants.statementLanguage !== null && (railLanguageOf(engine)?.module === "sql") === sql,
  ) as ClientEngine;
const connectionOf = (engine: Pick<ClientEngine, "id">) =>
  ({ id: "seed:shop", name: "shop", type: engine.id, managed: true, seedId: "shop" }) as DatabaseConnection;

let server: AgentConversationServer;
beforeEach(() => {
  localStorage.clear();
  window.sessionStorage.clear();
  server = new AgentConversationServer();
});
afterEach(() => {
  cleanup();
  restoreGlobalFetch();
});

const shell = (connection: DatabaseConnection, over: Partial<Parameters<typeof useAgentShell>[0]> = {}) => {
  const state: Parameters<typeof useAgentShell>[0] = {
    enabled: true,
    lacksModel: false,
    person: "ada",
    connection,
    resolved: { id: "seed:shop" },
    catalog: undefined,
    connections: [connection],
    engineCatalog: catalog,
    saveOwnConnections: async () => ({ ok: true }),
    readMasking: () => DEFAULT_MASKING_CONFIG,
    ...over,
  };
  return renderHook(() => useAgentShell(state)).result;
};

describe("what the shell holds of the agent", () => {
  test("nothing can be asked while the server does not answer questions, or serves no such engine", () => {
    expect(shell(connectionOf(speaks(true))).current.place).toEqual({ connectionId: "seed:shop" });
    expect(shell(connectionOf(speaks(true)), { enabled: false }).current.place).toBeNull();
    expect(shell(connectionOf({ id: "acme-db" as ClientEngine["id"] })).current.place).toBeNull();
    expect(server.requests).toEqual([]);
  });

  test("the open database is known also where nothing can be asked there, and nobody is asked without an agent", () => {
    const own = { ...connectionOf(speaks(true)), id: "c1", seedId: undefined, managed: undefined };
    const resolved = { id: null, reason: "own-connections-unavailable", unmet: ["SWITCH_OFF"] } as const;
    const { open, place, target } = shell(own, { resolved, catalog: "sales" }).current;
    expect(open).toEqual({ connectionId: "own:c1", catalog: "sales" });
    expect(place).toBeNull();
    expect(target?.name).toBe("shop, database sales");
    expect(shell(own, { resolved, enabled: false }).current.open).toBeNull();
    const copy = { ...connectionOf(speaks(true)), managed: false };
    expect(shell(copy, { resolved: { id: null, reason: "browser-only" } }).current.open).toBeNull();
  });

  test("column values are asked for where the connection says so and every masking rule is a plain name", async () => {
    const own = (columnPatterns: string[]): MaskingRules => ({
      ...DEFAULT_MASKING_CONFIG,
      patterns: [
        { id: "custom-1", name: "Own", columnPatterns, maskType: "full", enabled: true, isBuiltin: false },
        ...DEFAULT_MASKING_CONFIG.patterns,
      ],
    });
    const on = { ...connectionOf(speaks(true)), agentColumnValues: true };
    const asked = async (connection: DatabaseConnection, rules: MaskingRules) => {
      const { conversation } = shell(connection, { readMasking: () => rules }).current;
      await act(async () => {
        conversation.startNew();
        await conversation.send({ question: "Who?", permission: "read-data", attachments: [] });
      });
      return server.questions.at(-1)?.columnValues;
    };
    expect(await asked(on, own(["city"]))).toEqual({ except: ["city"] });
    expect(await asked(on, own(["city.*"]))).toBeUndefined();
    expect(await asked({ ...on, agentColumnValues: undefined }, own(["city"]))).toBeUndefined();
    expect(server.questions).toHaveLength(3);
  });

  test.each([
    ["names the tables of a query where its language has a reader", speaks(true), ["orders"]],
    ["names none where it has not", speaks(false), null],
  ])("an answer %s", async (_, engine, tables) => {
    const { conversation } = shell(connectionOf(engine)).current;
    await act(async () => {
      await conversation.send({ question: "Who?", permission: "read-data", attachments: [] });
    });
    const read = ran("arun_1", "s1", "SELECT * FROM orders", 2);
    await act(async () => server.record("arun_1", DRIVER, ...read, closing("Acme."), ended()));
    await waitFor(() => expect(conversation.snapshot().turns[0].turn.state).toBe("answered"));
    expect(conversation.snapshot().turns[0].turn.tables).toEqual(tables);
  });

  test("a schema too large to read is said with the engine's own levels", async () => {
    const engine = catalog.engines.find(({ agentContainers }) => agentContainers !== null) as ClientEngine;
    const { conversation } = shell(connectionOf(engine)).current;
    await act(async () => {
      await conversation.send({ question: "Who?", permission: "read-data", attachments: [] });
    });
    const refused = {
      kind: "event",
      event: { kind: "context-unavailable", atMs: 2, reasonCode: "CATALOG_READ_REFUSED", detail: "", tooLarge: true },
    } as const;
    await act(async () => server.record("arun_1", DRIVER, refused, closing("Acme."), ended()));
    await waitFor(() => expect(conversation.snapshot().turns[0].turn.state).toBe("answered"));
    expect(conversation.snapshot().turns[0].turn.facts).toContainEqual({
      kind: "schema-too-large",
      levels: engine.agentContainers?.levels ?? [],
    });
  });
});

describe("the panel beside the editor", () => {
  const beside = (over: Partial<Parameters<typeof useAgentShell>[0]> = {}) => shell(connectionOf(speaks(true)), over);
  const hide = (result: ReturnType<typeof beside>, isHidden: boolean) =>
    act(() => result.current.side.onHiddenChange(isHidden));

  test("stands there until it is hidden, which this browser remembers until it is shown again", () => {
    const first = beside();
    expect(first.current.side.isHidden).toBe(false);
    hide(first, true);
    expect(first.current.side.isHidden).toBe(true);
    const second = beside();
    expect(second.current.side.isHidden).toBe(true);
    hide(second, false);
    expect(beside().current.side.isHidden).toBe(false);
  });

  test("what leads to the agent from elsewhere shows it", () => {
    const view = beside();
    hide(view, true);
    act(() => view.current.show());
    expect(view.current.side.isHidden).toBe(false);
  });

  test("begins hidden while no model is set up, and opening it then says nothing about the panel of later", () => {
    const view = beside({ enabled: false, lacksModel: true });
    expect(view.current.side.isHidden).toBe(true);
    hide(view, false);
    expect(view.current.side.isHidden).toBe(false);
    expect(beside({ enabled: false, lacksModel: true }).current.side.isHidden).toBe(true);
    hide(view, true);
    expect(beside().current.side.isHidden).toBe(false);
  });

  test("is hidden for this page alone where the browser keeps nothing", () => {
    const real = globalThis.localStorage;
    const refuse = () => {
      throw new Error("blocked");
    };
    globalThis.localStorage = { ...real, getItem: refuse, setItem: refuse, removeItem: refuse };
    try {
      const view = beside();
      expect(view.current.side.isHidden).toBe(false);
      hide(view, true);
      expect(view.current.side.isHidden).toBe(true);
    } finally {
      globalThis.localStorage = real;
    }
  });
});
