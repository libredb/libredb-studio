/**
 * The embedded workspace offers the AI schema description through its host's `onDescribeSchema` (#3750): AI Describe on
 * the Docs tab and the profiler's AI Analysis, each answered by the host alone. A host serves none of Studio's routes, so
 * `fetch` answers every request with a 404 page here, and no case may send one.
 *
 * The host without the prop draws no AI Describe in embedded-no-studio-request.test.tsx, and no AI Analysis in
 * embedded-object-profile.test.tsx.
 *
 * The engine is planted (tests/helpers/generator-engine.ts); no engine id of Studio's is named. The query editor and the
 * panel library are replaced as embedded-object-profile.test.tsx replaces them; everything between the published props
 * and the surfaces is real.
 */
// oxlint-disable no-await-in-loop -- each gesture waits for the one before it to settle, in one mount.
import "../../setup-dom";
import "../../helpers/mock-navigation";

import { afterEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setupFramerMotionMock, setupMonacoMock } from "../../helpers/mock-monaco";
import { plantedEngineId } from "../../helpers/generator-engine";
import { plantedClientCatalog } from "../../helpers/planted-client-catalog";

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

const PLANTED = plantedEngineId();
const plantedEntry = plantedClientCatalog([PLANTED]).client.engines.find((engine) => engine.id === PLANTED);
if (plantedEntry === undefined) throw new Error(`the planted client catalog holds no entry of ${PLANTED}`);
mock.module("@/workspace/library-package-engines", () => ({ LIBRARY_PACKAGE_ENGINES: Object.freeze([plantedEntry]) }));
const { StudioWorkspace } = await import("@/exports/workspace");
const { SCHEMA_DESCRIPTION_FAILED, UNREADABLE_SCHEMA_DESCRIPTION } = await import("@/workspace/schema-description");
import type { StudioWorkspaceProps, WorkspaceObjectReader } from "@/exports/workspace";
import type { SchemaDescriptionInput } from "@/exports/types";
import type { DetailedObject } from "@/lib/db/detailed-object";
import type { ProviderCapabilities } from "@/lib/db/types";

/** One relation kind, whose object the profiler and the Docs tab both describe. */
const capabilities = {
  queryLanguage: "sql",
  containerLevels: [{ id: "schema", label: "Schema", labelPlural: "Schemas" }],
  objectKinds: [{ id: "table", role: "relation", label: "Table", labelPlural: "Tables", hasColumns: true }],
} as unknown as ProviderCapabilities;

/** The host's schema reading. */
const OBJECTS = [
  {
    name: "orders",
    kind: "table",
    path: ["app", "orders"],
    columns: [{ name: "id", type: "integer", nullable: false, isPrimary: true }],
    indexes: [],
  },
] as unknown as DetailedObject[];

/** A host that also reads profiles, so the profiler's own summary is asked of `onDescribeSchema`. */
const reader: WorkspaceObjectReader = {
  listContainers: async () => [{ path: ["app"], level: 0, name: "app", isSessionDefault: true }],
  countObjects: async () => ({ table: { count: 1 } }),
  listObjects: async () => OBJECTS.map(({ name, kind, path }) => ({ name, kind, path })),
  readObjectProfile: async () => ({
    tableName: "orders",
    totalRows: 4242,
    columns: [{ name: "id", totalRows: 4242, nullCount: 0, nullPercent: 0, distinctCount: 4242, minValue: "17" }],
  }),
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

const FIRST = { id: "host-conn-1", name: "Adopter DB", type: PLANTED as never, capabilities };
const SECOND = { ...FIRST, id: "host-conn-2", name: "Second DB" };

type Describe = NonNullable<StudioWorkspaceProps["onDescribeSchema"]>;

function workspace(onDescribeSchema: Describe, connections: (typeof FIRST)[]) {
  return (
    <StudioWorkspace
      connections={connections}
      onQueryExecute={async () => ({ rows: [], fields: [], rowCount: 0, executionTime: 1 })}
      onSchemaFetch={async () => OBJECTS}
      onObjectsFetch={reader}
      onDescribeSchema={onDescribeSchema}
    />
  );
}

/** Renders the workspace, and answers what draws it again over other connections. */
async function renderWorkspace(onDescribeSchema: Describe, connections = [FIRST]) {
  let view: ReturnType<typeof render> | undefined;
  await act(async () => {
    view = render(workspace(onDescribeSchema, connections));
  });
  return async (next: (typeof FIRST)[]) => {
    await act(async () => view?.rerender(workspace(onDescribeSchema, next)));
    await settle();
  };
}

/** Lets every effect and every promise the last gesture started settle. */
async function settle() {
  for (let pass = 0; pass < 5; pass += 1) await act(async () => {});
}

/** Opens the Docs tab once the schema is read, and presses AI Describe. */
async function describeOnDocs() {
  await screen.findByRole("treeitem", { name: /Tables/ });
  await userEvent.click(await screen.findByRole("button", { name: /^Docs$/ }));
  await userEvent.click(await screen.findByRole("button", { name: "AI Describe" }));
  await settle();
}

/** Opens the profiler on the one table. */
async function profileOrders() {
  await userEvent.click(await screen.findByRole("treeitem", { name: /Tables/ }));
  fireEvent.contextMenu(await screen.findByRole("treeitem", { name: /^orders/ }));
  await userEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Profile Table" }));
  await settle();
}

describe("the embedded workspace's AI schema description through its host", () => {
  test("AI Describe on the Docs tab asks the host once with mode full, the context and the connection's type, and draws its text; the page sends no request of its own", async () => {
    const sent = installFetch();
    const asked: SchemaDescriptionInput[] = [];
    await renderWorkspace(async (input) => {
      asked.push(input);
      return "Orders placed by customers.";
    });
    await describeOnDocs();

    await screen.findByText("Orders placed by customers.");
    expect(asked).toEqual([
      { mode: "full", schemaContext: expect.stringContaining("id (integer, PK"), databaseType: PLANTED },
    ]);
    expect(Object.isFrozen(asked[0])).toBe(true);
    expect(sent).toEqual([]);
  });

  test("the profiler asks the host with mode table and the figures it drew, and draws its text as AI Analysis; the page sends no request of its own", async () => {
    const sent = installFetch();
    const asked: SchemaDescriptionInput[] = [];
    await renderWorkspace(async (input) => {
      asked.push(input);
      return "One row per order.";
    });
    await profileOrders();

    await screen.findByText("AI Analysis");
    await screen.findByText("One row per order.");
    expect(asked).toEqual([{ mode: "table", schemaContext: expect.stringContaining("min=17"), databaseType: PLANTED }]);
    expect(sent).toEqual([]);
  });

  test("a host's Error is drawn on the Docs tab", async () => {
    const sent = installFetch();
    const sentence = `The host refused the description ${crypto.randomUUID()}`;
    await renderWorkspace(() => Promise.reject(new Error(sentence)));
    await describeOnDocs();
    await screen.findByText(sentence);
    expect(sent).toEqual([]);
  });

  test.each([
    ["a throw that is no Error", () => Promise.reject("plain text"), SCHEMA_DESCRIPTION_FAILED],
    ["an Error with no message", () => Promise.reject(new Error("")), SCHEMA_DESCRIPTION_FAILED],
    [
      "a synchronous throw that is no Error",
      () => {
        throw 7;
      },
      SCHEMA_DESCRIPTION_FAILED,
    ],
    ["a Response in place of its text", async () => new Response("text"), UNREADABLE_SCHEMA_DESCRIPTION],
    ["no answer", async () => undefined, UNREADABLE_SCHEMA_DESCRIPTION],
  ])("%s is drawn as the seam's own sentence", async (_what, answer, sentence) => {
    const sent = installFetch();
    await renderWorkspace(answer as unknown as Describe);
    await describeOnDocs();
    await screen.findByText(sentence);
    expect(sent).toEqual([]);
  });

  test("a refused description is drawn in the profiler, beside the profile", async () => {
    installFetch();
    await renderWorkspace(async () => 7 as never);
    await profileOrders();
    await screen.findByText(UNREADABLE_SCHEMA_DESCRIPTION);
    expect(screen.queryAllByText("4,242")).not.toEqual([]);
  });

  test("a description of a connection the user left is not drawn under the one now open", async () => {
    installFetch();
    const answer = Promise.withResolvers<string>();
    const asked: SchemaDescriptionInput[] = [];
    const draw = await renderWorkspace(
      (input) => {
        asked.push(input);
        return answer.promise;
      },
      [FIRST, SECOND],
    );
    await describeOnDocs();
    expect(asked).toHaveLength(1);

    // The host drops the open connection, so the workspace opens the second.
    await draw([SECOND]);
    answer.resolve("The first connection's tables.");
    await settle();
    await userEvent.click(await screen.findByRole("button", { name: /^Docs$/ }));
    expect((await screen.findByRole("button", { name: "AI Describe" })).hasAttribute("disabled")).toBe(false);
    expect(screen.queryByText("The first connection's tables.")).toBeNull();
    expect(asked).toHaveLength(1);
  });

  test("a drawn description leaves the Docs tab with its connection", async () => {
    installFetch();
    const draw = await renderWorkspace(async () => "The first connection's tables.", [FIRST, SECOND]);
    await describeOnDocs();
    await screen.findByText("The first connection's tables.");

    await draw([SECOND]);
    await screen.findByRole("button", { name: "AI Describe" });
    expect(screen.queryByText("The first connection's tables.")).toBeNull();
  });
});
