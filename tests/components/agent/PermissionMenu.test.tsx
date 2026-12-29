import "../../setup-dom";

import React from "react";
import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { agentTarget, serverIdOf } from "@/components/agent/agent-target";
import { PermissionMenu } from "@/components/agent/PermissionMenu";
import { permissionChoices, permissionInForce } from "@/components/agent/permissions";
import { operationsWorkflowOpens } from "@/lib/agent/agent-manifest";
import type { ClientEngine } from "@/lib/catalog/client-catalog";
import type { DatabaseConnection } from "@/lib/types";
import { defaultClientCatalog } from "../../helpers/engine-catalog";

afterEach(cleanup);

const catalog = defaultClientCatalog();
const found = (is: (engine: ClientEngine) => boolean): ClientEngine => {
  const engine = catalog.engines.find(is);
  if (engine === undefined) throw new Error("the published catalog has no such engine");
  return engine;
};
const reads = ({ grants }: ClientEngine) => grants.agentExecution && grants.statementLanguage !== null;
const READS = found(reads);
const NOTHING = found((engine) => !reads(engine) && !operationsWorkflowOpens(engine));
/** An engine that is read only through what its server reports about itself. */
const ACTIVITY: ClientEngine = {
  ...NOTHING,
  grants: { ...NOTHING.grants, agentReadings: READS.grants.agentReadings },
};

const names = (engine: ClientEngine) =>
  permissionChoices(engine, "shop").map(({ permission, available }) => [permission, available]);

describe("what the agent may do on an engine", () => {
  test("an engine that can be read offers reading first", () => {
    expect(names(READS)).toEqual([
      ["read-data", true],
      ["suggest-only", true],
    ]);
  });

  test("an engine that cannot be read offers Only suggests queries and says why", () => {
    expect(names(NOTHING)).toEqual([
      ["read-data", false],
      ["suggest-only", true],
    ]);
    expect(permissionChoices(NOTHING, "shop")[0].body).toBe(
      "Reads are not available on shop. The agent can write a query and you run it.",
    );
    expect(permissionInForce(permissionChoices(NOTHING, "shop"), null)).toBe("suggest-only");
  });

  test("an engine with readings only offers the server's activity", () => {
    expect(READS.grants.agentReadings.length).toBeGreaterThan(0);
    expect(names(ACTIVITY)).toEqual([
      ["read-data", false],
      ["server-activity", true],
      ["suggest-only", true],
    ]);
    expect(permissionInForce(permissionChoices(ACTIVITY, "shop"))).toBe("server-activity");
  });

  test("the chosen one holds where it is available, else the conversation's, else the default", () => {
    const choices = permissionChoices(READS, "shop");
    expect(permissionInForce(choices, "suggest-only", "read-data")).toBe("suggest-only");
    expect(permissionInForce(choices, null, "suggest-only")).toBe("suggest-only");
    expect(permissionInForce(choices, "server-activity", null)).toBe("read-data");
  });
});

describe("the menu", () => {
  const menu = (engine = READS) => {
    const onChange = mock(() => {});
    const view = render(
      <PermissionMenu
        choices={permissionChoices(engine, "shop")}
        permission="suggest-only"
        locked={false}
        onChange={onChange}
      />,
    );
    const trigger = view.getByRole("button", { name: "What the agent may do: Only suggests queries" });
    fireEvent.keyDown(trigger, { key: "Enter" });
    return { ...view, trigger, onChange };
  };

  test("each choice carries its sentence, and choosing one says which", () => {
    const { getAllByRole, onChange } = menu();
    const items = getAllByRole("menuitemradio");
    expect(items.map((item) => [item.textContent, item.getAttribute("aria-checked")])).toEqual([
      ["Can read dataRuns read-only queries to answer. It cannot change anything.", "false"],
      [
        "Only suggests queriesReads table and column names from the database. Does not read your rows and does not run the query it writes.",
        "true",
      ],
    ]);
    fireEvent.click(items[0]);
    expect(onChange).toHaveBeenCalledWith("read-data");
  });

  test("a choice that is not available cannot be chosen", () => {
    const { getAllByRole, onChange } = menu(NOTHING);
    const [item] = getAllByRole("menuitemradio");
    expect(item.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(item);
    expect(onChange).not.toHaveBeenCalled();
  });

  test("Escape closes the menu and returns the focus", async () => {
    const { getByRole, queryByRole, trigger } = menu();
    fireEvent.keyDown(getByRole("menu"), { key: "Escape" });
    await waitFor(() => expect(queryByRole("menu")).toBeNull());
    expect(document.activeElement).toBe(trigger);
  });
});

describe("the connection that is asked about", () => {
  const connection = { id: "c1", name: "shop", type: READS.id } as DatabaseConnection;
  const refusals = (resolved: Parameters<typeof agentTarget>[1], over: Partial<DatabaseConnection> = {}) =>
    agentTarget({ ...connection, ...over }, resolved, catalog)?.refusals;

  test("a connection the server cannot resolve is named, with the reason", () => {
    expect(refusals({ id: "seed:shop" })).toEqual([]);
    expect(refusals({ id: null, reason: "browser-only" })?.[0]).toContain("The server does not have shop");
    expect(agentTarget(null, null, catalog)).toBeNull();
  });

  test("the database of a whole server is part of the name, in every sentence", () => {
    const target = agentTarget(connection, { id: null, reason: "browser-only" }, catalog, "sales");
    expect(target?.name).toBe("shop, database sales");
    expect(target?.refusals[0]).toContain("shop, database sales");
  });

  test("the server's id of the open connection is told whether or not something can be asked there", () => {
    const pending = { id: null, reason: "own-connections-pending" } as const;
    const seedCopy = { ...connection, seedId: "shop" };
    expect(serverIdOf(connection, { id: "own:c1" })).toBe("own:c1");
    expect(serverIdOf(connection, pending)).toBe("own:c1");
    expect(serverIdOf(connection, { id: null, reason: "own-connections-unavailable", unmet: [] })).toBe("own:c1");
    expect(serverIdOf(seedCopy, { id: "seed:shop" })).toBe("seed:shop");
    expect(serverIdOf(seedCopy, { id: null, reason: "browser-only" })).toBeNull();
    expect(serverIdOf(seedCopy, { id: null, reason: "seed-config-unreadable" })).toBeNull();
  });

  test("an unreadable server configuration is not blamed on the connection", () => {
    expect(refusals({ id: null, reason: "seed-config-unreadable" })?.[0]).toContain("Nothing is wrong with shop.");
  });

  test("own connections: every unmet condition is named, and none before the policy was read", () => {
    expect(refusals({ id: null, reason: "own-connections-pending" })).toEqual([]);
    const unmet = refusals({ id: null, reason: "own-connections-unavailable", unmet: ["POLICY_UNREAD"] });
    expect(unmet).toHaveLength(1);
  });

  test("an engine the catalog does not serve is refused by name", () => {
    const target = agentTarget({ ...connection, type: "acme-db" as DatabaseConnection["type"] }, { id: "x" }, catalog);
    expect(target?.engine).toBeNull();
    expect(target?.refusals.join()).toContain("acme-db");
  });
});
