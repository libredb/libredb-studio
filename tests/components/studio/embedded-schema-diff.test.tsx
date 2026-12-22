/**
 * The published embedded workspace's Diff tab reads through its host (#3733): Current Schema and a compared connection
 * come from the host's `onSchemaFetch`, the connections it offers to compare against are the host's, and a migration
 * Studio's server writes for an engine whose package writes it goes through the host's `onObjectsFetch.writeEngineSql`,
 * or is refused with the shell's own sentence where the host declares none. A host serves none of Studio's routes, so
 * `fetch` answers every request with a 404 page here, as the host measured in the issue did, and no case may send one.
 *
 * The engine is planted (tests/helpers/planted-sql-engine.ts) with a migration function of its own package, so its
 * migration is written on a server; no engine id of Studio's is named. The query editor and the panel library are
 * replaced as embedded-dialog-statement.test.tsx replaces them; everything between the published props and the panel
 * is real. Every wait is on a signal the page or the host gives, never on a timer.
 */
import "../../setup-dom";
import "../../helpers/mock-navigation";

import { afterEach, describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { setupFramerMotionMock, setupMonacoMock } from "../../helpers/mock-monaco";
import { publishedLibraryPackageEngines } from "../../helpers/planted-client-catalog";
import { plantedSqlEngine } from "../../helpers/planted-sql-engine";

setupMonacoMock();
setupFramerMotionMock();

mock.module("@/components/QueryEditor", () => {
  // oxlint-disable-next-line typescript/no-require-imports
  const React = require("react");
  return { QueryEditor: () => React.createElement("div", { "data-testid": "query-editor" }) };
});
mock.module("@/components/ui/resizable", () => {
  // oxlint-disable-next-line typescript/no-require-imports
  const React = require("react");
  return {
    ResizablePanelGroup: ({ children }: Record<string, unknown>) => React.createElement("div", null, children),
    ResizablePanel: ({ children }: Record<string, unknown>) => React.createElement("div", null, children),
    ResizableHandle: () => React.createElement("div", null),
  };
});

/** A planted engine whose package names its own migration function, so Studio's server writes its migration. */
const PLANTED = plantedSqlEngine({
  functions: { acmeColumn: () => "x" },
  edit: (engine) => {
    (engine.migrationDdl as Record<string, unknown>).columnDef = "acmeColumn";
  },
});
mock.module("@/workspace/library-package-engines", () => ({
  LIBRARY_PACKAGE_ENGINES: Object.freeze([...publishedLibraryPackageEngines(), PLANTED.engine]),
}));
const { StudioWorkspace } = await import("@/exports/workspace");
const { SQL_WRITER_UNAVAILABLE_SENTENCE } = await import("@/lib/export/sql-export-chunks");
import type { WorkspaceConnection, WorkspaceObjectReader } from "@/exports/workspace";
import type { DetailedObject } from "@/lib/db/detailed-object";
import type { SqlWritingInput } from "@/lib/db/types";
import { storage } from "@/lib/storage";

const FIRST: WorkspaceConnection = {
  id: "p1",
  name: "DB One",
  type: PLANTED.engine.id,
  capabilities: PLANTED.capabilities,
};
const SECOND: WorkspaceConnection = {
  id: "p2",
  name: "DB Two",
  type: PLANTED.engine.id,
  capabilities: PLANTED.capabilities,
};

/** A table of `name` at `["app", name]` with one integer key column. */
function table(name: string): DetailedObject {
  return {
    name,
    kind: "table",
    path: ["app", name],
    columns: [{ name: "id", type: "integer", nullable: false, isPrimary: true }],
    indexes: [],
  } as unknown as DetailedObject;
}

/** What the host answers for each connection: the second holds a table the first does not. */
const OBJECTS: Record<string, DetailedObject[]> = { p1: [table("users")], p2: [table("users"), table("orders")] };

const reader: WorkspaceObjectReader = {
  listContainers: async () => [],
  countObjects: async () => ({}),
  listObjects: async () => [],
};

const realFetch = globalThis.fetch;

/** Every request the page sends, by method and pathname, each answered with the host's 404 page. */
function installFetch(): string[] {
  const sent: string[] = [];
  globalThis.fetch = mock(async (url: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(url instanceof Request ? url.url : url), "http://localhost:3000").pathname;
    sent.push(`${init?.method ?? "GET"} ${path}`);
    return new Response("<!DOCTYPE html><title>404</title>", { status: 404, headers: { "Content-Type": "text/html" } });
  }) as unknown as typeof fetch;
  return sent;
}

afterEach(() => {
  globalThis.fetch = realFetch;
  cleanup();
  localStorage.clear();
});

/** A stored snapshot of the second connection's objects, which the first's migration compares against. */
function saveBaseline() {
  storage.saveSchemaSnapshot({
    id: "baseline",
    connectionId: SECOND.id,
    connectionName: SECOND.name,
    databaseType: PLANTED.engine.id,
    label: "Baseline",
    schema: OBJECTS.p2,
    createdAt: new Date(),
  });
}

/** Opens the migration view and answers its text once it is no longer the pending line. */
async function migrationText(): Promise<string> {
  fireEvent.click(screen.getByText("SQL Migration"));
  let text = "";
  await waitFor(() => {
    text = document.querySelector("pre")?.textContent ?? "";
    expect(text).not.toBe("");
    expect(text).not.toContain("Studio's server is writing this migration.");
  });
  return text;
}

/** Renders the workspace over the two host connections, with the host's schema reads recorded in `schemaReads`. */
async function renderWorkspace(objectsFetch: WorkspaceObjectReader, schemaReads: string[]) {
  await act(async () => {
    render(
      <StudioWorkspace
        connections={[FIRST, SECOND]}
        onQueryExecute={async () => ({ rows: [], fields: [], rowCount: 0, executionTime: 1 })}
        onSchemaFetch={async (id) => {
          schemaReads.push(id);
          return OBJECTS[id] ?? [];
        }}
        onObjectsFetch={objectsFetch}
      />,
    );
  });
}

/**
 * Picks the stored Baseline as the target and waits for the second read of Current Schema a chosen target makes to
 * settle, so the diff the migration is written from is the last one.
 */
async function compareWithBaseline(schemaReads: string[]) {
  await openDiff();
  await waitFor(() => expect(schemaReads).toEqual(["p1", "p1"]));
  await pickTarget("Baseline");
  await waitFor(() => expect(schemaReads).toEqual(["p1", "p1", "p1"]));
  await act(async () => {});
  await screen.findByText("orders");
}

/** Opens the bottom panel's Diff tab and waits for the panel. */
async function openDiff() {
  fireEvent.click(await screen.findByRole("button", { name: /^Diff$/ }));
  await screen.findByText("Schema Diff");
}

/** Picks `name` in the Diff's target list, the list's "Fetch from connection" part among its options. */
async function pickTarget(name: string) {
  const target = screen.getAllByRole("combobox").find((box) => box.textContent?.includes("Select target"));
  if (target === undefined) throw new Error("the Diff panel shows no target list");
  fireEvent.keyDown(target, { key: "ArrowDown" });
  const option = await screen.findByRole("option", { name: new RegExp(name) });
  await act(async () => {
    fireEvent.keyDown(option, { key: "Enter" });
  });
}

describe("the embedded workspace's Diff tab", () => {
  test("reads Current Schema and a compared connection through the host's onSchemaFetch and sends no request", async () => {
    const sent = installFetch();
    const schemaReads: string[] = [];
    await renderWorkspace(reader, schemaReads);
    await waitFor(() => expect(schemaReads).toContain("p1"));
    const beforeDiff = schemaReads.length;

    await openDiff();

    // The panel's own read of Current Schema has settled, through the host or through a route that failed.
    await waitFor(() =>
      expect(schemaReads.length > beforeDiff || screen.queryByText(/explorer's last copy/) !== null).toBe(true),
    );
    expect(sent).toEqual([]);
    // Current Schema is a read of its own through the host, after the explorer's.
    expect(schemaReads.slice(beforeDiff)).toEqual(["p1"]);
    expect(screen.queryByText(/Current Schema is the explorer's last copy/)).toBeNull();

    // The host's other connection is offered and read through the host; the diff is over the two host answers.
    await pickTarget("DB Two");
    // The pick reads the target through the host, and reads Current Schema again, as a chosen target does.
    await waitFor(() => expect(schemaReads.slice(beforeDiff)).toEqual(["p1", "p2", "p1"]));
    await screen.findByText("orders");
    expect(screen.queryByText(/Nothing was fetched from/)).toBeNull();

    expect(sent).toEqual([]);
  });

  test("asks the host's writeEngineSql for a migration Studio's server writes, and sends no request", async () => {
    saveBaseline();
    const sent = installFetch();
    const marker = randomUUID();
    const written: [string, SqlWritingInput][] = [];
    const schemaReads: string[] = [];
    await renderWorkspace(
      {
        ...reader,
        writeEngineSql: async (connectionId, input) => {
          written.push([connectionId, input]);
          return { text: `-- ${marker}` };
        },
      },
      schemaReads,
    );
    await compareWithBaseline(schemaReads);

    const text = await migrationText();

    expect(sent).toEqual([]);
    expect(text).toBe(`-- ${marker}`);
    // One write per diff the panel computed (the explorer's copy, then each read of Current Schema), each for the
    // active connection's migration.
    expect(written.length).toBeGreaterThan(0);
    expect(written.map(([id, input]) => [id, input.form])).toEqual(written.map(() => ["p1", "migration"]));
  });

  test("refuses a migration Studio's server writes with the shell's sentence where the host declares no writer", async () => {
    saveBaseline();
    const sent = installFetch();
    const schemaReads: string[] = [];
    await renderWorkspace(reader, schemaReads);
    await compareWithBaseline(schemaReads);

    const text = await migrationText();

    expect(sent).toEqual([]);
    expect(text).toBe(`-- ${SQL_WRITER_UNAVAILABLE_SENTENCE}`);
  });
});
