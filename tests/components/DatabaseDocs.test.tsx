import "../setup-dom";
import "../helpers/mock-sonner";
import "../helpers/mock-navigation";

import React from "react";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DatabaseDocs } from "@/components/DatabaseDocs";
import { schemaContextOf, type DetailedObject } from "@/lib/db/detailed-object";
import { SAMPLED_MARKER, sampledSchema } from "../fixtures/sampled-schema";
import type { ProviderCapabilities, ProviderLabels } from "@/lib/db/types";
import { TABLE_LABELS } from "../fixtures/provider-labels";
import { MAX_SCHEMA_CONTEXT_CHARS } from "@/lib/llm/types";

const schema: DetailedObject[] = [
  {
    name: "users",
    kind: "table",
    path: ["users"],
    rowCount: 100,
    indexes: [],
    columns: [
      { name: "id", type: "SERIAL", nullable: false, isPrimary: true },
      { name: "email", type: "VARCHAR", nullable: true, isPrimary: false },
    ],
  },
  {
    name: "orders",
    kind: "table",
    path: ["orders"],
    rowCount: 500,
    indexes: [],
    columns: [
      { name: "id", type: "SERIAL", nullable: false, isPrimary: true },
      { name: "amount", type: "NUMERIC", nullable: true, isPrimary: false },
    ],
  },
];

const emptySchema: DetailedObject[] = [];

function mockFetchStream(body: string, ok = true, errorBody?: { error: string }) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(body));
      controller.close();
    },
  });
  return mock(() =>
    Promise.resolve({
      ok,
      body: ok ? stream : null,
      json: () => Promise.resolve(errorBody || {}),
    }),
  );
}

describe("DatabaseDocs", () => {
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    globalThis.fetch = mock(() => Promise.resolve(new Response("", { status: 200 }))) as never;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    cleanup();
  });

  // -----------------------------------------------------------------------
  // Basic rendering
  // -----------------------------------------------------------------------

  test("renders header with table count", () => {
    const { queryByText } = render(
      <DatabaseDocs offersAiDescribe schema={schema} schemaContext="[]" databaseType="postgres" />,
    );
    expect(queryByText("Database Docs")).not.toBeNull();
    expect(queryByText("2 tables")).not.toBeNull();
  });

  test("a failed schema read is stated in place of an empty reference, and nothing of it can be exported (#3749)", () => {
    const { queryByText, getByTestId, getByRole, getByTitle } = render(
      <DatabaseDocs offersAiDescribe schema={emptySchema} schemaContext="[]" schemaError="permission denied" />,
    );
    expect(getByTestId("docs-schema-error").textContent).toContain("The schema could not be read");
    expect(getByTitle("permission denied").className).toContain("line-clamp-6");
    expect(queryByText("Table Reference")).toBeNull();
    expect(queryByText("0 tables")).toBeNull();
    expect(getByRole("button", { name: "Export MD" }).hasAttribute("disabled")).toBe(true);
    expect(getByRole("button", { name: "AI Describe" }).hasAttribute("disabled")).toBe(true);
  });

  test("renders search input", () => {
    const { queryByPlaceholderText } = render(<DatabaseDocs offersAiDescribe schema={schema} schemaContext="[]" />);
    expect(queryByPlaceholderText("Search tables or columns...")).not.toBeNull();
  });

  test("renders table names in Table Reference", () => {
    const { queryByText } = render(<DatabaseDocs offersAiDescribe schema={schema} schemaContext="[]" />);
    expect(queryByText("users")).not.toBeNull();
    expect(queryByText("orders")).not.toBeNull();
    expect(queryByText("Table Reference")).not.toBeNull();
  });

  test("shows column details: name, type, PK, nullable", () => {
    const { queryByText, queryAllByText } = render(
      <DatabaseDocs offersAiDescribe schema={schema} schemaContext="[]" />,
    );
    expect(queryByText("email")).not.toBeNull();
    expect(queryByText("VARCHAR")).not.toBeNull();
    // PK indicator
    expect(queryAllByText("PK").length).toBeGreaterThan(0);
    // Nullable columns show "Yes"
    expect(queryAllByText("Yes").length).toBeGreaterThan(0);
    // Non-nullable columns show "No"
    expect(queryAllByText("No").length).toBeGreaterThan(0);
  });

  test("shows row count for tables", () => {
    const { queryByText } = render(<DatabaseDocs offersAiDescribe schema={schema} schemaContext="[]" />);
    expect(queryByText("100 rows")).not.toBeNull();
    expect(queryByText("500 rows")).not.toBeNull();
  });

  test("shows column count per table", () => {
    const { queryAllByText } = render(<DatabaseDocs offersAiDescribe schema={schema} schemaContext="[]" />);
    expect(queryAllByText("2 columns").length).toBe(2);
  });

  test("renders empty state with 0 tables", () => {
    const { queryByText } = render(<DatabaseDocs offersAiDescribe schema={emptySchema} schemaContext="[]" />);
    expect(queryByText("0 tables")).not.toBeNull();
  });

  // -----------------------------------------------------------------------
  // Search filtering
  // -----------------------------------------------------------------------

  test("search filters by table name", async () => {
    const user = userEvent.setup();
    const { queryByText, queryByPlaceholderText } = render(
      <DatabaseDocs offersAiDescribe schema={schema} schemaContext="[]" />,
    );
    const input = queryByPlaceholderText("Search tables or columns...")!;
    await user.type(input, "orders");

    expect(queryByText("orders")).not.toBeNull();
    expect(queryByText("users")).toBeNull();
  });

  test("search filters by column name", async () => {
    const user = userEvent.setup();
    const { queryByText, queryByPlaceholderText } = render(
      <DatabaseDocs offersAiDescribe schema={schema} schemaContext="[]" />,
    );
    const input = queryByPlaceholderText("Search tables or columns...")!;
    await user.type(input, "email");

    // "users" table has "email" column, so it should still be visible
    expect(queryByText("users")).not.toBeNull();
    // "orders" has no "email" column, so it should be filtered out
    expect(queryByText("orders")).toBeNull();
  });

  test("search is case-insensitive", async () => {
    const user = userEvent.setup();
    const { queryByText, queryByPlaceholderText } = render(
      <DatabaseDocs offersAiDescribe schema={schema} schemaContext="[]" />,
    );
    const input = queryByPlaceholderText("Search tables or columns...")!;
    await user.type(input, "USERS");

    expect(queryByText("users")).not.toBeNull();
  });

  // -----------------------------------------------------------------------
  // AI Documentation generation
  // -----------------------------------------------------------------------

  test("with onDescribeSchema asks it, with the context and the database type, draws its text and posts nothing", async () => {
    const onDescribeSchema = mock(
      async (_input: { schemaContext: string; databaseType?: string }) => "## The host's words",
    );
    const { getByRole, findByText } = render(
      <DatabaseDocs
        offersAiDescribe
        onDescribeSchema={onDescribeSchema}
        schema={schema}
        schemaContext={schemaContextOf(schema)}
        databaseType="postgres"
      />,
    );
    await userEvent.click(getByRole("button", { name: "AI Describe" }));

    await findByText("The host's words");
    expect(onDescribeSchema).toHaveBeenCalledTimes(1);
    const [[asked]] = onDescribeSchema.mock.calls;
    expect(asked).toEqual({
      schemaContext: expect.stringContaining("Table: users (100 rows)"),
      databaseType: "postgres",
    });
    expect(getByRole("button", { name: "Regenerate" }).hasAttribute("disabled")).toBe(false);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  test("with onDescribeSchema draws its rejection and posts nothing", async () => {
    const onDescribeSchema = mock(() => Promise.reject(new Error("the host answers no description")));
    const { getByRole, findByText } = render(
      <DatabaseDocs offersAiDescribe onDescribeSchema={onDescribeSchema} schema={schema} schemaContext="[]" />,
    );
    await userEvent.click(getByRole("button", { name: "AI Describe" }));

    await findByText("the host answers no description");
    expect(getByRole("button", { name: "AI Describe" }).hasAttribute("disabled")).toBe(false);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  test("AI Describe button triggers fetch to /api/ai/describe-schema", async () => {
    const user = userEvent.setup();
    globalThis.fetch = mockFetchStream("## Overview\nThis database has 2 tables.") as unknown as typeof fetch;

    const { queryByText } = render(
      <DatabaseDocs offersAiDescribe schema={schema} schemaContext="[]" databaseType="postgres" />,
    );

    await user.click(queryByText("AI Describe")!);

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalled();
    });

    const fetchCall = (globalThis.fetch as unknown as ReturnType<typeof mock>).mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(fetchCall[0]).toBe("/api/ai/describe-schema");
    const body = JSON.parse(fetchCall[1].body as string);
    expect(body.databaseType).toBe("postgres");
    expect(body.mode).toBe("full");
  });

  test("shows AI-generated documentation after fetch", async () => {
    const user = userEvent.setup();
    globalThis.fetch = mockFetchStream("## Overview\nThis database stores user data.") as unknown as typeof fetch;

    const { queryByText } = render(<DatabaseDocs offersAiDescribe schema={schema} schemaContext="[]" />);

    await user.click(queryByText("AI Describe")!);

    await waitFor(() => {
      expect(queryByText("AI-Generated Documentation")).not.toBeNull();
      expect(queryByText("Overview")).not.toBeNull();
    });
  });

  test("preserves multi-byte characters split across streamed AI description chunks", async () => {
    const aiText = "müşteri 日本";
    const bytes = new TextEncoder().encode(aiText);
    globalThis.fetch = mock(() =>
      Promise.resolve({
        ok: true,
        body: new ReadableStream({
          start(controller) {
            for (let i = 0; i < bytes.length; i += 2) {
              controller.enqueue(bytes.slice(i, i + 2));
            }
            controller.close();
          },
        }),
      }),
    ) as unknown as typeof fetch;

    const user = userEvent.setup();
    const { container, queryByText } = render(
      <DatabaseDocs offersAiDescribe schema={emptySchema} schemaContext="" databaseType="postgres" />,
    );

    await user.click(queryByText("AI Describe")!);
    await waitFor(() => {
      expect(container.textContent).toContain(aiText);
    });
  });

  test("renders AI documentation containing an HTML payload as text", async () => {
    const payload = '<img src=x onerror="steal()">';
    const user = userEvent.setup();
    globalThis.fetch = mockFetchStream(`- ${payload}`) as unknown as typeof fetch;

    const { container, queryByText } = render(<DatabaseDocs offersAiDescribe schema={schema} schemaContext="[]" />);

    await user.click(queryByText("AI Describe")!);

    await waitFor(() => {
      expect(container.textContent).toContain(payload);
    });
    expect(container.querySelector("img")).toBeNull();
  });

  test("draws AI docs markdown with the prose renderer: headings, one list, bold, a numbered line and a fence", async () => {
    const user = userEvent.setup();
    const mdContent =
      "## Section\n### Subsection\n- Item one\n- Item two\n1. **Numbered** item\nPlain text paragraph\n```sql\n- 1\n```\n";
    globalThis.fetch = mockFetchStream(mdContent) as unknown as typeof fetch;

    const { queryByText, container } = render(<DatabaseDocs offersAiDescribe schema={[]} schemaContext="[]" />);

    await user.click(queryByText("AI Describe")!);

    await waitFor(() => {
      expect([...container.querySelectorAll("h4")].map((heading) => heading.textContent)).toEqual([
        "Section",
        "Subsection",
      ]);
      expect([...container.querySelectorAll("ul > li")].map((item) => item.textContent)).toEqual([
        "Item one",
        "Item two",
      ]);
      expect(container.querySelector("ol > li strong")?.textContent).toBe("Numbered");
      expect(queryByText("Plain text paragraph")).not.toBeNull();
      expect(container.querySelector("pre")?.textContent).toBe("- 1");
    });
  });

  test('shows button text "Regenerate" after AI docs exist', async () => {
    const user = userEvent.setup();
    globalThis.fetch = mockFetchStream("Some docs") as unknown as typeof fetch;

    const { queryByText } = render(<DatabaseDocs offersAiDescribe schema={schema} schemaContext="[]" />);

    await user.click(queryByText("AI Describe")!);

    await waitFor(() => {
      expect(queryByText("Regenerate")).not.toBeNull();
    });
  });

  test("displays error on API failure", async () => {
    const user = userEvent.setup();
    globalThis.fetch = mockFetchStream("", false, { error: "LLM quota exceeded" }) as unknown as typeof fetch;

    const { queryByText } = render(<DatabaseDocs offersAiDescribe schema={schema} schemaContext="[]" />);

    await user.click(queryByText("AI Describe")!);

    await waitFor(() => {
      expect(queryByText("LLM quota exceeded")).not.toBeNull();
    });
  });

  test("sends filtered schema context (sorted by rowCount, max 50 tables)", async () => {
    const user = userEvent.setup();
    const schemaCtx = JSON.stringify([
      { name: "small", rowCount: 10, columns: [{ name: "id", type: "int", isPrimary: true }] },
      { name: "big", rowCount: 1000, columns: [{ name: "id", type: "int" }] },
    ]);
    globalThis.fetch = mockFetchStream("docs") as unknown as typeof fetch;

    const { queryByText } = render(<DatabaseDocs offersAiDescribe schema={schema} schemaContext={schemaCtx} />);

    await user.click(queryByText("AI Describe")!);

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalled();
    });

    const fetchCall = (globalThis.fetch as unknown as ReturnType<typeof mock>).mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    const body = JSON.parse(fetchCall[1].body as string);
    // Should contain table info
    expect(body.schemaContext).toContain("big");
    expect(body.schemaContext).toContain("small");
  });

  test("handles invalid schema JSON in context gracefully", async () => {
    const user = userEvent.setup();
    globalThis.fetch = mockFetchStream("docs") as unknown as typeof fetch;

    const { queryByText } = render(<DatabaseDocs offersAiDescribe schema={schema} schemaContext="invalid json!" />);

    await user.click(queryByText("AI Describe")!);

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalled();
    });

    const fetchCall = (globalThis.fetch as unknown as ReturnType<typeof mock>).mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    const body = JSON.parse(fetchCall[1].body as string);
    // Falls back to substring
    expect(body.schemaContext).toBe("invalid json!");
  });

  // -----------------------------------------------------------------------
  // Export Markdown
  // -----------------------------------------------------------------------

  test("Export MD button creates and clicks download link", async () => {
    const user = userEvent.setup();
    const createObjectURLMock = mock(() => "blob:fake-url");
    const revokeObjectURLMock = mock(() => {});
    const clickMock = mock(() => {});

    globalThis.URL.createObjectURL = createObjectURLMock;
    globalThis.URL.revokeObjectURL = revokeObjectURLMock;

    const origCreateElement = document.createElement.bind(document);
    const createElementSpy = mock((tag: string) => {
      const el = origCreateElement(tag);
      if (tag === "a") {
        el.click = clickMock;
      }
      return el;
    });
    document.createElement = createElementSpy as unknown as typeof document.createElement;

    const { queryByText } = render(
      <DatabaseDocs offersAiDescribe schema={schema} schemaContext="[]" databaseType="postgres" />,
    );

    await user.click(queryByText("Export MD")!);

    expect(createObjectURLMock).toHaveBeenCalled();
    expect(clickMock).toHaveBeenCalled();
    expect(revokeObjectURLMock).toHaveBeenCalled();

    // Restore
    document.createElement = origCreateElement;
  });

  test("Export MD includes AI Analysis section when AI docs exist", async () => {
    const user = userEvent.setup();
    const createObjectURLMock = mock(() => "blob:fake-url");
    const revokeObjectURLMock = mock(() => {});
    const clickMock = mock(() => {});

    globalThis.URL.createObjectURL = createObjectURLMock as unknown as typeof URL.createObjectURL;
    globalThis.URL.revokeObjectURL = revokeObjectURLMock;

    const origCreateElement = document.createElement.bind(document);
    const createElementSpy = mock((tag: string) => {
      const el = origCreateElement(tag);
      if (tag === "a") {
        el.click = clickMock;
      }
      return el;
    });
    document.createElement = createElementSpy as unknown as typeof document.createElement;

    globalThis.fetch = mockFetchStream("Schema overview docs") as unknown as typeof fetch;

    const { queryByText } = render(
      <DatabaseDocs offersAiDescribe schema={schema} schemaContext="[]" databaseType="postgres" />,
    );

    await user.click(queryByText("AI Describe")!);

    await waitFor(() => {
      expect(queryByText("Regenerate")).not.toBeNull();
    });

    await user.click(queryByText("Export MD")!);

    expect(createObjectURLMock).toHaveBeenCalled();
    const exportedBlob = (createObjectURLMock.mock.calls as unknown[][])[0][0] as Blob;
    const exported = await exportedBlob.text();
    expect(exported).toContain("## AI Analysis");
    expect(exported).toContain("Schema overview docs");

    // Restore
    document.createElement = origCreateElement;
  });

  test("two objects sharing a label are two cards and two headings, each at its address", async () => {
    // The live SQL Server holds both. Keyed and headed by the label, the list carried one
    // React key for two objects and the exported document held two identical headings with
    // nothing in it to say which was which (#789, Task 36).
    const user = userEvent.setup();
    const createObjectURLMock = mock(() => "blob:fake-url");
    globalThis.URL.createObjectURL = createObjectURLMock as unknown as typeof URL.createObjectURL;
    globalThis.URL.revokeObjectURL = mock(() => {});
    const origCreateElement = document.createElement.bind(document);
    document.createElement = mock((tag: string) => {
      const el = origCreateElement(tag);
      if (tag === "a") el.click = mock(() => {});
      return el;
    }) as unknown as typeof document.createElement;

    const namesakes: DetailedObject[] = [
      {
        name: "customers",
        kind: "table",
        path: ["libredb_objects", "app", "customers"],
        indexes: [],
        columns: [{ name: "name", type: "VARCHAR", nullable: true, isPrimary: false }],
      },
      {
        name: "customers",
        kind: "table",
        path: ["shop", "dbo", "customers"],
        indexes: [],
        columns: [{ name: "email", type: "VARCHAR", nullable: true, isPrimary: false }],
      },
    ];
    // React's duplicate-key warning is the only place a list key is observable, and the key
    // was the label the two objects share.
    const originalError = console.error;
    const errors: string[] = [];
    console.error = (...args: unknown[]) => {
      errors.push(args.map(String).join(" "));
    };
    const { queryByText } = render(
      <DatabaseDocs offersAiDescribe schema={namesakes} schemaContext="[]" databaseType="mssql" />,
    );
    console.error = originalError;
    expect(errors.filter((message) => message.includes("same key"))).toEqual([]);

    expect(queryByText("libredb_objects.app.customers")).not.toBeNull();
    expect(queryByText("shop.dbo.customers")).not.toBeNull();

    await user.click(queryByText("Export MD")!);
    const exported = await ((createObjectURLMock.mock.calls as unknown[][])[0][0] as Blob).text();
    expect(exported).toContain("### libredb_objects.app.customers");
    expect(exported).toContain("### shop.dbo.customers");

    document.createElement = origCreateElement;
  });

  // -----------------------------------------------------------------------
  // Header buttons
  // -----------------------------------------------------------------------

  test("shows AI Describe and Export MD buttons", () => {
    const { queryByText } = render(<DatabaseDocs offersAiDescribe schema={schema} schemaContext="[]" />);
    expect(queryByText("AI Describe")).not.toBeNull();
    expect(queryByText("Export MD")).not.toBeNull();
  });

  test("a shell that offers no AI Describe draws no such control and sends nothing (#3739)", async () => {
    const user = userEvent.setup();
    const { queryByText, queryByRole } = render(
      <DatabaseDocs offersAiDescribe={false} schema={schema} schemaContext="[]" databaseType="postgres" />,
    );
    expect(queryByText("Database Docs")).not.toBeNull();
    expect(queryByText("AI Describe")).toBeNull();
    expect(queryByRole("button", { name: /Regenerate/ })).toBeNull();
    // Export MD and the table reference stay.
    expect(queryByText("Export MD")).not.toBeNull();
    expect(queryByText("users")).not.toBeNull();
    await user.click(queryByText("Export MD")!);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  test("wide schema produces bounded schemaContext that names truncation", async () => {
    const user = userEvent.setup();
    let capturedBody = "";
    globalThis.fetch = mock((_url, init) => {
      capturedBody = (init?.body as string) || "";
      return Promise.resolve({
        ok: true,
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("Doc"));
            controller.close();
          },
        }),
      });
    }) as unknown as typeof fetch;

    // Build a large schema with 50 tables of 50 columns each
    const largeSchema = Array.from({ length: 50 }, (_, i) => ({
      name: `wide_table_${i}`,
      rowCount: 100,
      columns: Array.from({ length: 50 }, (_, j) => ({
        name: `col_${j}_with_a_very_long_descriptive_name`,
        type: "VARCHAR(255)",
      })),
    }));

    const { queryByText } = render(
      <DatabaseDocs offersAiDescribe schema={[]} schemaContext={JSON.stringify(largeSchema)} databaseType="postgres" />,
    );

    await user.click(queryByText("AI Describe")!);

    await waitFor(() => {
      expect(capturedBody).not.toBe("");
    });

    const parsed = JSON.parse(capturedBody);
    expect(parsed.schemaContext).toContain("[Note: Schema was truncated to fit model context limit]");
    expect(parsed.schemaContext.length).toBeLessThanOrEqual(MAX_SCHEMA_CONTEXT_CHARS);
  });
});

// =============================================================================
// The object model: what this page documents at all (#789)
// =============================================================================

describe("DatabaseDocs object filtering", () => {
  afterEach(() => {
    cleanup();
  });

  const capabilities = {
    queryLanguage: "sql",
    objectKinds: [
      { id: "table", role: "relation", label: "Table", labelPlural: "Tables", acceptsRowWrites: true },
      { id: "procedure", role: "routine", label: "Procedure", labelPlural: "Procedures" },
    ],
  } as unknown as ProviderCapabilities;

  const inventory: DetailedObject[] = [
    { name: "users", kind: "table", path: ["users"], columns: [], indexes: [], rowCount: 100 },
    { name: "recalculate_totals", kind: "procedure", path: ["recalculate_totals"], columns: [], indexes: [] },
  ];

  test("a routine is neither counted nor documented", () => {
    const { queryByText } = render(
      <DatabaseDocs offersAiDescribe schema={inventory} schemaContext="[]" capabilities={capabilities} />,
    );
    expect(queryByText("users")).not.toBeNull();
    expect(queryByText("recalculate_totals")).toBeNull();
    // The header count is the same derivation, so a routine cannot be counted as a table.
    expect(queryByText("1 table")).not.toBeNull();
  });
});

describe("DatabaseDocs counts by relation kind (#1466)", () => {
  afterEach(() => {
    cleanup();
  });

  const capabilities = {
    queryLanguage: "sql",
    objectKinds: [
      { id: "table", role: "relation", label: "Table", labelPlural: "Tables", acceptsRowWrites: true },
      { id: "view", role: "relation", label: "View", labelPlural: "Views" },
    ],
  } as unknown as ProviderCapabilities;

  const inventory: DetailedObject[] = [
    ...["employees", "departments", "salaries", "titles"].map((name) => ({
      name,
      kind: "table",
      path: [name],
      columns: [],
      indexes: [],
    })),
    { name: "current_dept", kind: "view", path: ["current_dept"], columns: [], indexes: [] },
  ];

  test("the header names tables and views separately", () => {
    const { queryByText } = render(
      <DatabaseDocs offersAiDescribe schema={inventory} schemaContext="[]" capabilities={capabilities} />,
    );
    expect(queryByText("4 tables, 1 view")).not.toBeNull();
    expect(queryByText("5 tables")).toBeNull();
  });

  test("the Markdown export carries the same counts", async () => {
    const user = userEvent.setup();
    const createObjectURLMock = mock(() => "blob:fake-url");
    globalThis.URL.createObjectURL = createObjectURLMock as unknown as typeof URL.createObjectURL;
    globalThis.URL.revokeObjectURL = mock(() => {});
    const origCreateElement = document.createElement.bind(document);
    document.createElement = mock((tag: string) => {
      const el = origCreateElement(tag);
      if (tag === "a") el.click = mock(() => {});
      return el;
    }) as unknown as typeof document.createElement;

    const { queryByText } = render(
      <DatabaseDocs offersAiDescribe schema={inventory} schemaContext="[]" capabilities={capabilities} />,
    );
    await user.click(queryByText("Export MD")!);

    const exportedBlob = (createObjectURLMock.mock.calls as unknown[][])[0][0] as Blob;
    const exported = await exportedBlob.text();
    expect(exported).toContain("**Relations:** 4 tables, 1 view");

    document.createElement = origCreateElement;
  });
});

describe("DatabaseDocs and a column the engine only inferred from sampled data", () => {
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    cleanup();
  });

  test("its table lists the column, and AI Describe posts no byte of it", async () => {
    const user = userEvent.setup();
    globalThis.fetch = mockFetchStream("## Overview") as unknown as typeof fetch;
    const { queryByText, queryAllByText } = render(
      <DatabaseDocs
        offersAiDescribe
        schema={sampledSchema}
        schemaContext={schemaContextOf(sampledSchema)}
        databaseType="postgres"
      />,
    );
    expect(queryAllByText(SAMPLED_MARKER).length).toBeGreaterThan(0);

    await user.click(queryByText("AI Describe")!);
    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalled();
    });
    const [url, init] = (globalThis.fetch as unknown as ReturnType<typeof mock>).mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("/api/ai/describe-schema");
    expect(String(init.body)).toContain("category");
    expect(String(init.body)).not.toContain(SAMPLED_MARKER);
  });
});

describe("DatabaseDocs and the schema it hands a model (#3833)", () => {
  afterEach(() => {
    cleanup();
  });

  const capabilities = {
    queryLanguage: "sql",
    objectKinds: [
      { id: "table", role: "relation", label: "Table", labelPlural: "Tables", acceptsRowWrites: true },
      { id: "index", role: "attached", label: "Index", labelPlural: "Indexes" },
    ],
  } as unknown as ProviderCapabilities;

  const object = (name: string, extra: Partial<DetailedObject> = {}): DetailedObject => ({
    name,
    kind: "table",
    path: [name],
    columns: [{ name: "id", type: "int", nullable: false, isPrimary: true }],
    indexes: [],
    ...extra,
  });

  /** What AI Describe hands the host for `objects`, through the projection both shells use. */
  async function sentFor(objects: readonly DetailedObject[]): Promise<string> {
    const onDescribeSchema = mock(async (_input: { schemaContext: string; databaseType?: string }) => "described");
    const { getByRole, findByText } = render(
      <DatabaseDocs
        offersAiDescribe
        onDescribeSchema={onDescribeSchema}
        schema={objects}
        schemaContext={schemaContextOf(objects)}
        capabilities={capabilities}
      />,
    );
    await userEvent.click(getByRole("button", { name: "AI Describe" }));
    await findByText("described");
    return onDescribeSchema.mock.calls[0][0].schemaContext;
  }

  test("a row count is written only where it is known, and a real 0 is one", async () => {
    const sent = await sentFor([
      object("orders"),
      object("drafts", { rowCount: 0 }),
      object("users", { rowCount: 100 }),
    ]);
    expect(sent).toBe(
      [
        "Table: orders\nColumns: id (int, PK)",
        "Table: drafts (0 rows)\nColumns: id (int, PK)",
        "Table: users (100 rows)\nColumns: id (int, PK)",
      ].join("\n\n"),
    );
  });

  test("the entry shortened for length says a row count only where it is known", async () => {
    const wide = [object("id").columns[0], { ...object("id").columns[0], type: "x".repeat(MAX_SCHEMA_CONTEXT_CHARS) }];
    const sent = await sentFor([
      object("orders", { columns: wide }),
      object("drafts", { columns: wide, rowCount: 0 }),
      object("users", { columns: wide, rowCount: 100 }),
    ]);
    expect(sent.split("\n\n").slice(0, 3)).toEqual([
      "Table: orders - [2 columns omitted for length]",
      "Table: drafts (0 rows) - [2 columns omitted for length]",
      "Table: users (100 rows) - [2 columns omitted for length]",
    ]);
  });

  test("an index is not sent as a table, and takes none of the 50 places", async () => {
    const indexes = Array.from({ length: 50 }, (_, i) =>
      object(`orders_customer_${i}`, { kind: "index", columns: [] }),
    );
    const sent = await sentFor([...indexes, object("orders")]);
    expect(sent).toBe("Table: orders\nColumns: id (int, PK)");
  });

  test("a column is never called NOT NULL, because a provider's nullable: false can be read from a sample", async () => {
    // What a document engine answers for a field its sampled documents all hold: `nullable: false` and no constraint.
    const sent = await sentFor([
      object("users", {
        columns: [
          { name: "_id", type: "string", nullable: false, isPrimary: true },
          { name: "email", type: "string", nullable: false, isPrimary: false },
        ],
      }),
    ]);
    expect(sent).toBe("Table: users\nColumns: _id (string, PK), email (string)");
  });

  test("a sampled column and a read range stay withheld from the relations it sends", async () => {
    const RANGE_MARKER = "a-read-range-the-model-never-sees";
    const sent = await sentFor(sampledSchema.map((entry) => ({ ...entry, readRanges: [{ prefix: RANGE_MARKER }] })));
    expect(sent).toBe("Table: articles (3 rows)\nColumns: category (keyword)");
  });
});

describe("DatabaseDocs speaks the engine's own words (#3866)", () => {
  const DOCUMENT_LABELS: ProviderLabels = {
    ...TABLE_LABELS,
    entityName: "Collection",
    entityNamePlural: "Collections",
    rowName: "document",
    rowNamePlural: "documents",
  };

  const docsSchema: DetailedObject[] = [
    {
      name: "orders",
      kind: "table",
      path: ["orders"],
      rowCount: 1200,
      indexes: [],
      columns: [{ name: "id", type: "INT", nullable: false, isPrimary: true }],
    },
    {
      name: "config",
      kind: "table",
      path: ["config"],
      rowCount: 1,
      indexes: [],
      columns: [{ name: "id", type: "INT", nullable: false, isPrimary: true }],
    },
    {
      name: "drafts",
      kind: "table",
      path: ["drafts"],
      rowCount: 0,
      indexes: [],
      columns: [],
    },
  ];

  async function exportedMarkdownFor(labels?: ProviderLabels): Promise<string> {
    const user = userEvent.setup();
    const origCreateObjectURL = globalThis.URL.createObjectURL;
    const origRevokeObjectURL = globalThis.URL.revokeObjectURL;
    const origCreateElement = document.createElement.bind(document);
    const createObjectURLMock = mock(() => "blob:fake-url");
    globalThis.URL.createObjectURL = createObjectURLMock as unknown as typeof URL.createObjectURL;
    globalThis.URL.revokeObjectURL = mock(() => {});
    document.createElement = mock((tag: string) => {
      const el = origCreateElement(tag);
      if (tag === "a") el.click = mock(() => {});
      return el;
    }) as unknown as typeof document.createElement;

    try {
      const { queryByText } = render(
        <DatabaseDocs
          offersAiDescribe
          schema={docsSchema}
          schemaContext="[]"
          databaseType="postgres"
          labels={labels}
        />,
      );
      await user.click(queryByText("Export MD")!);
      const exportedBlob = (createObjectURLMock.mock.calls as unknown[][])[0][0] as Blob;
      return await exportedBlob.text();
    } finally {
      globalThis.URL.createObjectURL = origCreateObjectURL;
      globalThis.URL.revokeObjectURL = origRevokeObjectURL;
      document.createElement = origCreateElement;
      cleanup();
    }
  }

  afterEach(() => {
    cleanup();
  });

  test("uses document-engine labels on the page and in exported Markdown", async () => {
    const { queryByText } = render(
      <DatabaseDocs offersAiDescribe schema={docsSchema} schemaContext="[]" labels={DOCUMENT_LABELS} />,
    );
    expect(queryByText("Collection Reference")).not.toBeNull();
    expect(queryByText("Table Reference")).toBeNull();
    expect(queryByText(`${(1200).toLocaleString()} documents`)).not.toBeNull();
    expect(queryByText("1 document")).not.toBeNull();
    expect(queryByText("1 documents")).toBeNull();
    expect(queryByText("0 documents")).not.toBeNull();
    cleanup();

    const md = await exportedMarkdownFor(DOCUMENT_LABELS);
    expect(md).toContain("## Collection Reference");
    expect(md).not.toContain("## Table Reference");
    expect(md).toContain(`Documents: ${(1200).toLocaleString()}`);
    expect(md).toContain("Documents: 1\n");
    expect(md).not.toContain("Rows:");
  });

  test("heading-cases lowercase provider labels on the page and in exported Markdown", async () => {
    const lowerLabels: ProviderLabels = {
      ...DOCUMENT_LABELS,
      entityName: "graph object",
      entityNamePlural: "graph objects",
      rowName: "vertex",
      rowNamePlural: "vertices",
    };
    const { queryByText } = render(
      <DatabaseDocs offersAiDescribe schema={docsSchema} schemaContext="[]" labels={lowerLabels} />,
    );
    expect(queryByText("Graph object Reference")).not.toBeNull();
    expect(queryByText("1 vertex")).not.toBeNull();
    expect(queryByText("0 vertices")).not.toBeNull();
    cleanup();

    const md = await exportedMarkdownFor(lowerLabels);
    expect(md).toContain("## Graph object Reference");
    expect(md).toContain(`Vertices: ${(1200).toLocaleString()}`);
  });

  test("uses relational labels and falls back to relational words when labels are undefined", async () => {
    for (const labels of [TABLE_LABELS, undefined]) {
      const { queryByText } = render(
        <DatabaseDocs offersAiDescribe schema={docsSchema} schemaContext="[]" labels={labels} />,
      );
      expect(queryByText("Table Reference")).not.toBeNull();
      expect(queryByText(`${(1200).toLocaleString()} rows`)).not.toBeNull();
      expect(queryByText("1 row")).not.toBeNull();
      expect(queryByText("1 rows")).toBeNull();
      expect(queryByText("0 rows")).not.toBeNull();
      cleanup();

      const md = await exportedMarkdownFor(labels);
      expect(md).toContain("## Table Reference");
      expect(md).toContain(`Rows: ${(1200).toLocaleString()}`);
      expect(md).toContain("Rows: 1\n");
    }
  });
});
