import "../setup-dom";
import "../helpers/mock-sonner";
import "../helpers/mock-navigation";

import { describe, test, expect, beforeEach, afterEach, mock } from "bun:test";
import { act, render, fireEvent, within, waitFor, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import React from "react";
import { mockGlobalFetch, restoreGlobalFetch, type MockFetchResponse } from "../helpers/mock-fetch";

import { DataProfiler } from "@/components/DataProfiler";
import { DataProfiler as PublishedDataProfiler } from "@/exports/components";
import {
  DEFAULT_MASKING_CONFIG,
  resetCachedMaskingPolicy,
  setCachedMaskingPolicy,
  shouldMask,
  type MaskingConfig,
} from "@/lib/data-masking";
import type { ProfileData } from "@/lib/export/data-profile";
import { mockPostgresConnection } from "../fixtures/connections";
import { mockUsersTable } from "../fixtures/schemas";
import { schemaContextOf } from "@/lib/db/detailed-object";
import { SAMPLED_MARKER, sampledSchema } from "../fixtures/sampled-schema";

// =============================================================================
// DataProfiler Tests
// =============================================================================

const mockProfileResponse = {
  tableName: "users",
  totalRows: 100,
  columns: [
    {
      name: "id",
      type: "integer",
      totalRows: 100,
      nullCount: 0,
      nullPercent: 0,
      distinctCount: 100,
      minValue: "1",
      maxValue: "100",
      sampleValues: ["1", "2", "3"],
    },
    {
      name: "name",
      type: "varchar(255)",
      totalRows: 100,
      nullCount: 5,
      nullPercent: 5,
      distinctCount: 90,
      minValue: "Alice",
      maxValue: "Zara",
      sampleValues: ["Alice", "Bob", "Carol"],
    },
    {
      name: "email",
      type: "varchar(255)",
      totalRows: 100,
      nullCount: 0,
      nullPercent: 0,
      distinctCount: 100,
      minValue: "alice@example.com",
      maxValue: "zara@example.com",
      sampleValues: ["alice@example.com", "bob@example.com"],
    },
  ],
};

/** The sentence an open profiler draws for an object its connection's schema reading does not hold. */
const NOT_IN_READING = "This object is not in the connection's schema reading, so Studio cannot profile it.";

function createDefaultProps(overrides: Partial<Parameters<typeof DataProfiler>[0]> = {}) {
  return {
    isOpen: true,
    onClose: mock(() => {}),
    tablePath: ["app", "users"],
    tableSchema: mockUsersTable,
    connection: mockPostgresConnection,
    databaseType: "postgres",
    // Masking off unless a test turns it on, so the values below read as the engine sent them.
    maskingConfig: DEFAULT_MASKING_CONFIG,
    maskingEnabled: false,
    ...overrides,
  };
}

/**
 * The default configuration plus an admin pattern on `name`, the shape Admin > Security >
 * Data Masking saves: a column no built-in rule knows, masked only because an admin said so.
 */
function nameMasked(overrides: Partial<MaskingConfig> = {}, patternEnabled = true): MaskingConfig {
  return {
    ...DEFAULT_MASKING_CONFIG,
    patterns: [
      ...DEFAULT_MASKING_CONFIG.patterns,
      {
        id: "custom-name",
        name: "Name",
        columnPatterns: ["name"],
        maskType: "full",
        enabled: patternEnabled,
        isBuiltin: false,
      },
    ],
    ...overrides,
  };
}

describe("DataProfiler", () => {
  beforeEach(() => {
    mockGlobalFetch({
      "/api/db/profile": { ok: true, json: mockProfileResponse },
      "/api/ai/describe-schema": { ok: false, status: 500, json: { error: "AI not configured" } },
    });
  });

  afterEach(() => {
    cleanup();
    restoreGlobalFetch();
  });

  // ── Does not render when isOpen is false ──────────────────────────────────

  test("does not render when isOpen is false", () => {
    const props = createDefaultProps({ isOpen: false });
    const { container } = render(<DataProfiler {...props} />);

    expect(container.innerHTML).toBe("");
  });

  // ── Renders dialog when isOpen is true ────────────────────────────────────

  test("renders dialog when isOpen is true", () => {
    const props = createDefaultProps({ isOpen: true });
    const { container } = render(<DataProfiler {...props} />);
    const view = within(container);

    expect(view.queryByText("Data Profiler")).not.toBeNull();
  });

  // ── Shows table name in title ─────────────────────────────────────────────

  test("shows the object's ADDRESS in the title area, not its label", () => {
    // Two containers can hold one `users`, so the label alone does not say which object
    // this profile is of (#789, Task 35).
    const props = createDefaultProps({ tablePath: ["shop", "dbo", "users"] });
    const { container } = render(<DataProfiler {...props} />);
    const view = within(container);

    expect(view.queryByText("shop.dbo.users")).not.toBeNull();
    expect(view.queryByText("users")).toBeNull();
  });

  // ── The column rows carry no icon that never varies (#880) ────────────────

  test("no column profile row draws an icon that is the same for every type", async () => {
    // A numeric icon was drawn on every row - text, boolean and date alike - so it said
    // nothing about the column it sat on. The alternative was an icon per type, but a
    // column profile carries only the engine's own type STRING, and classifying that across
    // sixteen dialects is a guess. The type label is on the same row and says it exactly.
    const props = createDefaultProps();
    const { container } = render(<DataProfiler {...props} />);
    const view = within(container);

    await waitFor(() => {
      expect(view.queryByText("Column Profiles")).not.toBeNull();
    });

    // Each row is name + type, and the three fixture columns differ in type.
    expect(view.queryAllByText("integer").length).toBeGreaterThan(0);
    expect(view.queryAllByText("varchar(255)").length).toBeGreaterThan(0);

    const rows = Array.from(container.querySelectorAll("div.bg-surface.rounded-lg.border"));
    const withColumnName = rows.filter((row) => /^(id|name|created_at)/.test(row.textContent ?? ""));
    expect(withColumnName.length).toBeGreaterThan(0);
    for (const row of withColumnName) {
      // The one icon a row may still carry is the sensitive-column lock, which is
      // conditional; nothing unconditional is left.
      const unconditional = Array.from(row.querySelectorAll("svg")).filter(
        (svg) => svg.closest("[title='Sensitive column - values masked']") === null,
      );
      expect(unconditional).toHaveLength(0);
    }
  });

  // ── Loading state during fetch ────────────────────────────────────────────

  test("shows loading state during fetch", () => {
    restoreGlobalFetch();
    // Use a fetch mock that never resolves
    mockGlobalFetch({
      "/api/db/profile": (() => new Promise(() => {})) as () => Promise<MockFetchResponse>,
    });

    const props = createDefaultProps();
    const { container } = render(<DataProfiler {...props} />);
    const view = within(container);

    expect(view.queryByText("Profiling app.users...")).not.toBeNull();
  });

  // ── Displays profiled data after successful fetch ─────────────────────────

  test("displays profiled data after successful fetch", async () => {
    const props = createDefaultProps();
    const { container } = render(<DataProfiler {...props} />);
    const view = within(container);

    await waitFor(() => {
      expect(view.queryByText("Total Rows")).not.toBeNull();
    });

    // Summary stats — "100" appears in multiple places (Total Rows and distinct count)
    const allHundreds = view.queryAllByText("100");
    expect(allHundreds.length).toBeGreaterThan(0);
    expect(view.queryByText("Column Profiles")).not.toBeNull();
    expect(container.textContent).not.toContain(NOT_IN_READING);
  });

  // ── Close button fires onClose ────────────────────────────────────────────

  test("close button fires onClose callback", () => {
    const onClose = mock(() => {});
    const props = createDefaultProps({ onClose });
    const { container } = render(<DataProfiler {...props} />);

    // The close button is in the header with text-fg-muted token
    const closeButton = container.querySelector("button.text-fg-muted");
    expect(closeButton).not.toBeNull();

    fireEvent.click(closeButton!);

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  // ── Null bar coloring: the success token for <20% ────────────────────────

  test("null bar uses the success token when nullPercent < 20", async () => {
    const profileWithLowNull = {
      tableName: "users",
      totalRows: 100,
      columns: [
        {
          name: "id",
          type: "integer",
          totalRows: 100,
          nullCount: 10,
          nullPercent: 10,
          distinctCount: 90,
          minValue: "1",
          maxValue: "100",
          sampleValues: ["1"],
        },
      ],
    };

    restoreGlobalFetch();
    mockGlobalFetch({
      "/api/db/profile": { ok: true, json: profileWithLowNull },
      "/api/ai/describe-schema": { ok: false, status: 500, json: { error: "AI not configured" } },
    });

    const props = createDefaultProps();
    const { container } = render(<DataProfiler {...props} />);

    await waitFor(() => {
      expect(within(container).queryByText("Column Profiles")).not.toBeNull();
    });

    // The null bar inner div should carry the success tint
    const nullBar = container.querySelector(".bg-success-tint");
    expect(nullBar).not.toBeNull();

    // The percent label should also carry the success token
    const nullLabel = within(container).queryByText("10% null");
    expect(nullLabel).not.toBeNull();
    expect(nullLabel!.className).toContain("text-success");
  });

  // ── Null bar coloring: the warning token for 20-50% ──────────────────────

  test("null bar uses the warning token when nullPercent is between 20 and 50", async () => {
    const profileWithMidNull = {
      tableName: "users",
      totalRows: 100,
      columns: [
        {
          name: "status",
          type: "varchar",
          totalRows: 100,
          nullCount: 35,
          nullPercent: 35,
          distinctCount: 65,
          minValue: "A",
          maxValue: "Z",
          sampleValues: ["A"],
        },
      ],
    };

    restoreGlobalFetch();
    mockGlobalFetch({
      "/api/db/profile": { ok: true, json: profileWithMidNull },
      "/api/ai/describe-schema": { ok: false, status: 500, json: { error: "AI not configured" } },
    });

    const props = createDefaultProps();
    const { container } = render(<DataProfiler {...props} />);

    await waitFor(() => {
      expect(within(container).queryByText("Column Profiles")).not.toBeNull();
    });

    const nullBar = container.querySelector(".bg-warning-tint");
    expect(nullBar).not.toBeNull();

    const nullLabel = within(container).queryByText("35% null");
    expect(nullLabel).not.toBeNull();
    expect(nullLabel!.className).toContain("text-warning");
  });

  // ── Null bar coloring: the danger token for >50% ─────────────────────────

  test("null bar uses the danger token when nullPercent > 50", async () => {
    const profileWithHighNull = {
      tableName: "users",
      totalRows: 100,
      columns: [
        {
          name: "notes",
          type: "text",
          totalRows: 100,
          nullCount: 75,
          nullPercent: 75,
          distinctCount: 25,
          minValue: "a",
          maxValue: "z",
          sampleValues: ["a"],
        },
      ],
    };

    restoreGlobalFetch();
    mockGlobalFetch({
      "/api/db/profile": { ok: true, json: profileWithHighNull },
      "/api/ai/describe-schema": { ok: false, status: 500, json: { error: "AI not configured" } },
    });

    const props = createDefaultProps();
    const { container } = render(<DataProfiler {...props} />);

    await waitFor(() => {
      expect(within(container).queryByText("Column Profiles")).not.toBeNull();
    });

    const nullBar = container.querySelector(".bg-danger-tint");
    expect(nullBar).not.toBeNull();

    const nullLabel = within(container).queryByText("75% null");
    expect(nullLabel).not.toBeNull();
    expect(nullLabel!.className).toContain("text-danger");
  });

  // ── Min/Max value display ────────────────────────────────────────────────

  test("displays min and max values for each column", async () => {
    const props = createDefaultProps();
    const { container } = render(<DataProfiler {...props} />);
    const view = within(container);

    await waitFor(() => {
      expect(view.queryByText("Column Profiles")).not.toBeNull();
    });

    // Check min/max labels exist in the rendered output
    const allSpans = container.querySelectorAll("span");
    const minTexts: string[] = [];
    const maxTexts: string[] = [];
    allSpans.forEach((el) => {
      if (el.textContent?.startsWith("min:")) minTexts.push(el.textContent);
      if (el.textContent?.startsWith("max:")) maxTexts.push(el.textContent);
    });

    // We have 3 columns with min/max values
    expect(minTexts.length).toBe(3);
    expect(maxTexts.length).toBe(3);

    // Verify specific values appear (use queryAllByText since values may appear in both min and sample)
    const aliceMatches = view.queryAllByText("Alice");
    expect(aliceMatches.length).toBeGreaterThan(0);
    const zaraMatches = view.queryAllByText("Zara");
    expect(zaraMatches.length).toBeGreaterThan(0);
  });

  // ── Sample values rendered as chips ──────────────────────────────────────

  test("renders sample values as styled chips", async () => {
    const props = createDefaultProps();
    const { container } = render(<DataProfiler {...props} />);
    const view = within(container);

    await waitFor(() => {
      expect(view.queryByText("Column Profiles")).not.toBeNull();
    });

    // Sample values from mockProfileResponse — use queryAllByText since values may appear in multiple places
    const onesMatches = view.queryAllByText("1");
    expect(onesMatches.length).toBeGreaterThan(0);

    // 'Bob' and 'Carol' are unique sample values from name column
    expect(view.queryByText("Bob")).not.toBeNull();
    expect(view.queryByText("Carol")).not.toBeNull();

    // Chips should have the bg-overlay + rounded + font-mono classes
    const chips = container.querySelectorAll("span.bg-overlay.rounded.font-mono");
    expect(chips.length).toBeGreaterThanOrEqual(8); // 3 + 3 + 2 sample values
  });

  // ── AI summary streaming display ─────────────────────────────────────────

  test("displays AI summary when streaming succeeds", async () => {
    const aiText = "This table stores user account data with good data quality.";
    restoreGlobalFetch();

    // Override fetch directly to control the streaming response
    const originalFetch = globalThis.fetch;
    globalThis.fetch = mock(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const pathname = new URL(url, "http://localhost:3000").pathname;

      if (pathname.includes("/api/db/profile")) {
        return new Response(JSON.stringify(mockProfileResponse), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      if (pathname.includes("/api/ai/describe-schema")) {
        // Create a readable stream that yields the AI text
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(aiText));
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/plain" },
        });
      }

      return new Response("Not found", { status: 404 });
    }) as unknown as typeof fetch;

    const props = createDefaultProps();
    const { container } = render(<DataProfiler {...props} />);
    const view = within(container);

    // Wait for profile data to load first
    await waitFor(() => {
      expect(view.queryByText("Column Profiles")).not.toBeNull();
    });

    // The AI section should appear with the streamed content
    await waitFor(
      () => {
        expect(view.queryByText("AI Analysis")).not.toBeNull();
      },
      { timeout: 3000 },
    );

    // The actual AI text should be displayed
    await waitFor(
      () => {
        expect(view.queryByText(aiText)).not.toBeNull();
      },
      { timeout: 3000 },
    );

    globalThis.fetch = originalFetch;
  });

  test("preserves multi-byte characters split across streamed AI summary chunks", async () => {
    const aiText = "müşteri 日本";
    const bytes = new TextEncoder().encode(aiText);
    restoreGlobalFetch();

    const originalFetch = globalThis.fetch;
    globalThis.fetch = mock(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const pathname = new URL(url, "http://localhost:3000").pathname;

      if (pathname.includes("/api/db/profile")) {
        return new Response(JSON.stringify(mockProfileResponse), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      if (pathname.includes("/api/ai/describe-schema")) {
        const stream = new ReadableStream({
          start(controller) {
            for (let i = 0; i < bytes.length; i += 2) {
              controller.enqueue(bytes.slice(i, i + 2));
            }
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/plain" },
        });
      }

      return new Response("Not found", { status: 404 });
    }) as unknown as typeof fetch;

    try {
      const { container } = render(<DataProfiler {...createDefaultProps()} />);
      const view = within(container);
      await waitFor(() => {
        expect(view.queryByText(aiText)).not.toBeNull();
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("displays AI error when describe-schema route refuses", async () => {
    const originalFetch = globalThis.fetch;
    const refusalError = "The request is too large for the configured model's context.";
    restoreGlobalFetch();

    globalThis.fetch = mock(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const pathname = new URL(url, "http://localhost:3000").pathname;

      if (pathname.includes("/api/db/profile")) {
        return new Response(JSON.stringify(mockProfileResponse), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      if (pathname.includes("/api/ai/describe-schema")) {
        return new Response(JSON.stringify({ error: refusalError }), {
          status: 502,
          headers: { "content-type": "application/json" },
        });
      }

      return new Response("Not found", { status: 404 });
    }) as unknown as typeof fetch;

    const props = createDefaultProps();
    const { container } = render(<DataProfiler {...props} />);
    const view = within(container);

    await waitFor(() => {
      expect(view.queryByText("Column Profiles")).not.toBeNull();
    });

    await waitFor(
      () => {
        expect(view.queryByText(refusalError)).not.toBeNull();
      },
      { timeout: 3000 },
    );

    globalThis.fetch = originalFetch;
  });

  test("truncates fullSchemaContext to MAX_SCHEMA_CONTEXT_CHARS when tableSchema exceeds limit", async () => {
    const aiText = "Profiled summary for massive table.";
    restoreGlobalFetch();

    const originalFetch = globalThis.fetch;
    let capturedBody: { schemaContext: string } | null = null;
    const massiveTable = {
      ...mockUsersTable,
      columns: Array.from({ length: 800 }, (_, i) => ({
        name: `col_${i}_${"x".repeat(35)}`,
        type: "varchar(255)",
        nullable: true,
        isPrimary: false,
      })),
    };

    globalThis.fetch = mock(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const pathname = new URL(url, "http://localhost:3000").pathname;

      if (pathname.includes("/api/db/profile")) {
        return new Response(JSON.stringify(mockProfileResponse), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      if (pathname.includes("/api/ai/describe-schema")) {
        const bodyStr = typeof init?.body === "string" ? init.body : await (input as Request).text();
        capturedBody = JSON.parse(bodyStr);
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(aiText));
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/plain" },
        });
      }

      return new Response("Not found", { status: 404 });
    }) as unknown as typeof fetch;

    const props = createDefaultProps({ tableSchema: massiveTable });
    const { container } = render(<DataProfiler {...props} />);
    const view = within(container);

    await waitFor(() => {
      expect(view.queryByText("Column Profiles")).not.toBeNull();
    });

    await waitFor(
      () => {
        expect(view.queryByText(aiText)).not.toBeNull();
      },
      { timeout: 3000 },
    );

    expect(capturedBody).not.toBeNull();
    expect(capturedBody!.schemaContext.length).toBe(30_000);

    globalThis.fetch = originalFetch;
  });

  test("displays AI error when describe-schema fetch throws a network error", async () => {
    const originalFetch = globalThis.fetch;
    restoreGlobalFetch();

    globalThis.fetch = mock(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const pathname = new URL(url, "http://localhost:3000").pathname;

      if (pathname.includes("/api/db/profile")) {
        return new Response(JSON.stringify(mockProfileResponse), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      if (pathname.includes("/api/ai/describe-schema")) {
        throw new Error("Network offline");
      }

      return new Response("Not found", { status: 404 });
    }) as unknown as typeof fetch;

    const props = createDefaultProps();
    const { container } = render(<DataProfiler {...props} />);
    const view = within(container);

    await waitFor(() => {
      expect(view.queryByText("Column Profiles")).not.toBeNull();
    });

    await waitFor(
      () => {
        expect(view.queryByText("Network offline")).not.toBeNull();
      },
      { timeout: 3000 },
    );

    globalThis.fetch = originalFetch;
  });

  // ── Profile fetch error handling ─────────────────────────────────────────

  test("displays error message when profile fetch fails", async () => {
    restoreGlobalFetch();
    mockGlobalFetch({
      "/api/db/profile": { ok: false, status: 500, json: { error: "Connection refused" } },
    });

    const props = createDefaultProps();
    const { container } = render(<DataProfiler {...props} />);
    const view = within(container);

    await waitFor(() => {
      expect(view.queryByText("Connection refused")).not.toBeNull();
    });

    // Error should be in a danger-styled container
    const errorDiv = container.querySelector(".bg-danger-tint\\/10");
    expect(errorDiv).not.toBeNull();
  });

  // ── Column error message display ─────────────────────────────────────────

  test("displays column-level error when col.error is present", async () => {
    const profileWithColError = {
      tableName: "users",
      totalRows: 100,
      columns: [
        {
          name: "id",
          type: "integer",
          totalRows: 100,
          nullCount: 0,
          nullPercent: 0,
          distinctCount: 100,
          error: "Permission denied for column",
        },
      ],
    };

    restoreGlobalFetch();
    mockGlobalFetch({
      "/api/db/profile": { ok: true, json: profileWithColError },
      "/api/ai/describe-schema": { ok: false, status: 500, json: { error: "AI not configured" } },
    });

    const props = createDefaultProps();
    const { container } = render(<DataProfiler {...props} />);
    const view = within(container);

    await waitFor(() => {
      expect(view.queryByText("Permission denied for column")).not.toBeNull();
    });

    // Error text should carry the warning token
    const errorEl = view.queryByText("Permission denied for column");
    expect(errorEl).not.toBeNull();
    expect(errorEl!.className).toContain("text-warning");
  });

  // ── Sensitive column masking (lock icon + masked values) ─────────────────

  test("shows lock icon and masked values for sensitive columns", async () => {
    const props = createDefaultProps({ maskingEnabled: true, userRole: "admin" });
    const { container } = render(<DataProfiler {...props} />);
    const view = within(container);

    await waitFor(() => {
      expect(view.queryByText("Column Profiles")).not.toBeNull();
    });

    // The built-in Email pattern marks `email`, and only it.
    expect(container.querySelectorAll('[title="Sensitive column - values masked"]')).toHaveLength(1);
    expect(view.queryAllByText("a****@e**********").length).toBeGreaterThan(0);
    expect(container.textContent).not.toContain("alice@example.com");
  });

  // ── No fetch when connection is null ─────────────────────────────────────

  test("does not fetch profile when connection is null", () => {
    const fetchMock = restoreGlobalFetch();
    void fetchMock;
    const fetchSpy = mockGlobalFetch({
      "/api/db/profile": { ok: true, json: mockProfileResponse },
    });

    const props = createDefaultProps({ connection: null });
    const { container } = render(<DataProfiler {...props} />);
    const view = within(container);

    // Should not show loading state or profile data
    expect(view.queryByText("Profiling app.users...")).toBeNull();

    // Fetch should not have been called
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  // ── No fetch when tableSchema is null ────────────────────────────────────

  test("does not fetch profile when tableSchema is null", () => {
    restoreGlobalFetch();
    const fetchSpy = mockGlobalFetch({
      "/api/db/profile": { ok: true, json: mockProfileResponse },
    });

    const props = createDefaultProps({ tableSchema: null });
    const { container } = render(<DataProfiler {...props} />);
    const view = within(container);

    // Should not show loading or profile data
    expect(view.queryByText("Profiling app.users...")).toBeNull();

    // The effect calls fetchProfile which returns early if !tableSchema,
    // but it still calls fetch because the guard is inside fetchProfile.
    // Actually looking at the code: useEffect guards on `connection` but not `tableSchema`.
    // fetchProfile guards on both: `if (!connection || !tableSchema) return;`
    // But the useEffect only checks: `if (isOpen && tablePath.length > 0 && connection)`
    // Since connection is provided but tableSchema is null, the effect fires but fetchProfile returns early.
    // So fetch should NOT have been called.
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("an open profiler whose object is not in the schema reading says so, and sends nothing (#3739)", async () => {
    restoreGlobalFetch();
    const fetchSpy = mockGlobalFetch({
      "/api/db/profile": { ok: true, json: mockProfileResponse },
    });
    const onProfile = mock(async () => mockProfileResponse);

    const { container } = render(<DataProfiler {...createDefaultProps({ tableSchema: null, onProfile })} />);

    await waitFor(() => expect(container.textContent).toContain(NOT_IN_READING));
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(onProfile).not.toHaveBeenCalled();
  });

  test("a failed schema read is stated in place of that sentence (#3832)", () => {
    const onProfile = mock(async () => mockProfileResponse);
    const { container, rerender } = render(
      <DataProfiler {...createDefaultProps({ tableSchema: null, schemaError: "permission denied", onProfile })} />,
    );
    const view = within(container);

    expect(view.getByTestId("data-profiler-schema-error").textContent).toContain("The schema could not be read");
    expect(view.getByTitle("permission denied").className).toContain("line-clamp-6");
    expect(container.textContent).not.toContain(NOT_IN_READING);
    expect(onProfile).not.toHaveBeenCalled();

    rerender(<DataProfiler {...createDefaultProps({ tableSchema: null, schemaError: null, onProfile })} />);
    expect(view.queryByTestId("data-profiler-schema-error")).toBeNull();
    expect(container.textContent).toContain(NOT_IN_READING);
  });

  test("an object the schema holds is profiled with no word of a failed read (#3832)", async () => {
    const onProfile = mock(async () => mockProfileResponse);
    const { container } = render(
      <DataProfiler {...createDefaultProps({ schemaError: "permission denied", onProfile })} />,
    );
    await waitFor(() => expect(within(container).queryByText("Total Rows")).not.toBeNull());
    expect(container.textContent).not.toContain("permission denied");
  });

  test("an object that reaches the schema reading while the profiler is open is read once and drawn", async () => {
    const onProfile = mock(async () => mockProfileResponse);
    const { container, rerender } = render(<DataProfiler {...createDefaultProps({ tableSchema: null, onProfile })} />);
    await waitFor(() => expect(container.textContent).toContain(NOT_IN_READING));

    rerender(<DataProfiler {...createDefaultProps({ tableSchema: mockUsersTable, onProfile })} />);

    await waitFor(() => expect(within(container).queryByText("Total Rows")).not.toBeNull());
    expect(onProfile).toHaveBeenCalledTimes(1);
    expect(container.textContent).not.toContain(NOT_IN_READING);
  });

  test("an object that leaves the schema reading under a drawn profile leaves the sentence alone on the card", async () => {
    const onProfile = mock(async () => mockProfileResponse);
    const { container, rerender } = render(<DataProfiler {...createDefaultProps({ onProfile })} />);
    await waitFor(() => expect(within(container).queryByText("Total Rows")).not.toBeNull());

    rerender(<DataProfiler {...createDefaultProps({ tableSchema: null, onProfile })} />);

    await waitFor(() => expect(container.textContent).toContain(NOT_IN_READING));
    expect(within(container).queryByText("Total Rows")).toBeNull();
    expect(within(container).queryByText("Column Profiles")).toBeNull();
    expect(onProfile).toHaveBeenCalledTimes(1);
  });

  // ── A run the reader moved on from draws nothing ─────────────────────────

  /** The profile of the object at `path`, whose total names it: 4,242 for `users`, 77 for any other. */
  const profileOf = (path: readonly string[]) => ({
    ...mockProfileResponse,
    tableName: path.at(-1) ?? "",
    totalRows: path.at(-1) === "users" ? 4242 : 77,
  });

  /** Lets every promise the last answer settled run its writes. */
  const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));

  /** An `onProfile` whose every answer waits, and the calls it got, in order, each settled by its case. */
  function deferredProfiles() {
    const calls: { connectionId: string; path: readonly string[]; answer: PromiseWithResolvers<ProfileData> }[] = [];
    const onProfile = mock(
      ({ connectionId, tablePath }: { connectionId: string; tablePath: readonly string[] }): Promise<ProfileData> => {
        const answer = Promise.withResolvers<ProfileData>();
        calls.push({ connectionId, path: tablePath, answer });
        return answer.promise;
      },
    );
    return { calls, onProfile };
  }

  const ORDERS = { tablePath: ["app", "orders"] };

  test("a late profile of an object the reader left is not drawn under the current one, and asks no AI summary", async () => {
    const { calls, onProfile } = deferredProfiles();
    const onDescribeSchema = mock<(asked: { tableName: string }) => Promise<string>>(async () => "summary");
    const { container, rerender } = render(<DataProfiler {...createDefaultProps({ onProfile, onDescribeSchema })} />);
    rerender(<DataProfiler {...createDefaultProps({ onProfile, onDescribeSchema, ...ORDERS })} />);
    expect(calls.map(({ path }) => path)).toEqual([["app", "users"], ORDERS.tablePath]);

    calls[1]!.answer.resolve(profileOf(calls[1]!.path));
    await settle();
    expect(within(container).queryByText("77")).not.toBeNull();
    calls[0]!.answer.resolve(profileOf(calls[0]!.path));
    await settle();

    expect(within(container).queryByText("77")).not.toBeNull();
    expect(within(container).queryByText("4,242")).toBeNull();
    expect(onDescribeSchema.mock.calls.map(([asked]) => asked.tableName)).toEqual(["app.orders"]);
  });

  test("a late refusal for an object the reader left is not drawn, and does not end the current object's loading", async () => {
    const { calls, onProfile } = deferredProfiles();
    const { container, rerender } = render(<DataProfiler {...createDefaultProps({ onProfile })} />);
    rerender(<DataProfiler {...createDefaultProps({ onProfile, ...ORDERS })} />);

    calls[0]!.answer.reject(new Error("users could not be read"));
    await settle();

    expect(within(container).queryByText("users could not be read")).toBeNull();
    expect(within(container).queryByText("Profiling app.orders...")).not.toBeNull();
  });

  test("a connection change under an open profiler reads the new connection, and the old one's late profile is not drawn", async () => {
    const { calls, onProfile } = deferredProfiles();
    const { container, rerender } = render(<DataProfiler {...createDefaultProps({ onProfile })} />);
    const other = { ...mockPostgresConnection, id: "another-connection" };
    rerender(<DataProfiler {...createDefaultProps({ onProfile, connection: other })} />);
    expect(calls.map(({ connectionId }) => connectionId)).toEqual([mockPostgresConnection.id, other.id]);

    calls[1]!.answer.resolve(profileOf(ORDERS.tablePath));
    await settle();
    calls[0]!.answer.resolve(profileOf(calls[0]!.path));
    await settle();

    expect(within(container).queryByText("77")).not.toBeNull();
    expect(within(container).queryByText("4,242")).toBeNull();
  });

  test("a new object for the same connection does not read the profile again", async () => {
    const { calls, onProfile } = deferredProfiles();
    const { container, rerender } = render(<DataProfiler {...createDefaultProps({ onProfile })} />);
    calls[0]!.answer.resolve(profileOf(calls[0]!.path));
    await settle();

    rerender(<DataProfiler {...createDefaultProps({ onProfile, connection: { ...mockPostgresConnection } })} />);
    await settle();

    expect(onProfile).toHaveBeenCalledTimes(1);
    expect(within(container).queryByText("4,242")).not.toBeNull();
  });

  test("a new callback, schema entry, path array or masking configuration for the same object does not read the profile again", async () => {
    const { calls, onProfile } = deferredProfiles();
    const onDescribeSchema = mock(async () => "summary");
    const props = createDefaultProps({ onProfile, onDescribeSchema });
    const { container, rerender } = render(<DataProfiler {...props} />);
    calls[0]!.answer.resolve(profileOf(calls[0]!.path));
    await settle();

    const later = deferredProfiles();
    rerender(
      <DataProfiler
        {...props}
        onProfile={later.onProfile}
        onDescribeSchema={mock(async () => "another summary")}
        tablePath={[...props.tablePath]}
        tableSchema={{ ...props.tableSchema! }}
        maskingConfig={structuredClone(DEFAULT_MASKING_CONFIG)}
      />,
    );
    await settle();

    expect(onProfile).toHaveBeenCalledTimes(1);
    expect(later.onProfile).not.toHaveBeenCalled();
    expect(onDescribeSchema).toHaveBeenCalledTimes(1);
    expect(within(container).queryByText("4,242")).not.toBeNull();
  });

  test("a late answer of the built-in profile route for an object the reader left is not drawn either", async () => {
    const late = Promise.withResolvers<void>();
    mockGlobalFetch({
      "/api/db/profile": async (request) => {
        const { tablePath } = (await request.json()) as { tablePath: readonly string[] };
        if (tablePath.at(-1) === "users") await late.promise;
        return { ok: true, json: profileOf(tablePath) };
      },
      "/api/ai/describe-schema": { ok: false, status: 500, json: { error: "AI not configured" } },
    });
    const { container, rerender } = render(<DataProfiler {...createDefaultProps()} />);
    rerender(<DataProfiler {...createDefaultProps(ORDERS)} />);
    await waitFor(() => expect(within(container).queryByText("77")).not.toBeNull());

    late.resolve();
    await settle();

    expect(within(container).queryByText("77")).not.toBeNull();
    expect(within(container).queryByText("4,242")).toBeNull();
  });

  test.each([
    ["answer", (summary: PromiseWithResolvers<string>) => summary.resolve("The users table.")],
    ["refusal", (summary: PromiseWithResolvers<string>) => summary.reject(new Error("The users table."))],
  ])("a late AI summary's %s for an object the reader left is not drawn", async (_label, finish) => {
    const onProfile = async ({ tablePath }: { tablePath: readonly string[] }) => profileOf(tablePath);
    const summaries: PromiseWithResolvers<string>[] = [];
    const onDescribeSchema = () => {
      const summary = Promise.withResolvers<string>();
      summaries.push(summary);
      return summary.promise;
    };
    const { container, rerender } = render(<DataProfiler {...createDefaultProps({ onProfile, onDescribeSchema })} />);
    await settle();
    rerender(<DataProfiler {...createDefaultProps({ onProfile, onDescribeSchema, ...ORDERS })} />);
    await settle();
    expect(summaries).toHaveLength(2);

    finish(summaries[0]!);
    await settle();
    expect(within(container).queryByText("The users table.")).toBeNull();
    // The orders summary is still being written, so the one that ended may not end its spinner.
    expect(container.querySelector(".animate-spin")).not.toBeNull();

    summaries[1]!.resolve("The orders table.");
    await settle();
    expect(within(container).queryByText("The orders table.")).not.toBeNull();
    expect(container.querySelector(".animate-spin")).toBeNull();
  });

  test("a late refusal of the built-in summary route for an object the reader left is not drawn", async () => {
    const summaries: PromiseWithResolvers<MockFetchResponse>[] = [];
    mockGlobalFetch({
      "/api/ai/describe-schema": () => {
        const summary = Promise.withResolvers<MockFetchResponse>();
        summaries.push(summary);
        return summary.promise;
      },
    });
    const onProfile = async ({ tablePath }: { tablePath: readonly string[] }) => profileOf(tablePath);
    const { container, rerender } = render(<DataProfiler {...createDefaultProps({ onProfile })} />);
    await settle();
    rerender(<DataProfiler {...createDefaultProps({ onProfile, ...ORDERS })} />);
    await settle();
    expect(summaries).toHaveLength(2);

    summaries[0]!.resolve({ ok: false, status: 500, json: { error: "The users summary was refused." } });
    await settle();
    expect(within(container).queryByText("The users summary was refused.")).toBeNull();

    summaries[1]!.resolve({ ok: false, status: 500, json: { error: "The orders summary was refused." } });
    await settle();
    expect(within(container).queryByText("The orders summary was refused.")).not.toBeNull();
  });

  test("an AI summary still streaming for an object the reader left is stopped, and none of its text is drawn", async () => {
    let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
    const cancelled = mock(() => {});
    globalThis.fetch = mock(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start: (controller) => void (stream = controller),
            cancel: cancelled,
          }),
        ),
    ) as unknown as typeof fetch;
    const onProfile = async ({ tablePath }: { tablePath: readonly string[] }) => profileOf(tablePath);
    const { container, rerender } = render(<DataProfiler {...createDefaultProps({ onProfile })} />);
    await settle();
    rerender(<DataProfiler {...createDefaultProps({ onProfile, tableSchema: null })} />);

    stream!.enqueue(new TextEncoder().encode("The users table."));
    await settle();

    expect(container.textContent).not.toContain("The users table.");
    expect(cancelled).toHaveBeenCalledTimes(1);
  });

  test("an AI summary that only closes after the reader moved to another object is not drawn under that one", async () => {
    const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
    globalThis.fetch = mock(
      async () =>
        new Response(new ReadableStream<Uint8Array>({ start: (controller) => void streams.push(controller) })),
    ) as unknown as typeof fetch;
    const onProfile = async ({ tablePath }: { tablePath: readonly string[] }) => profileOf(tablePath);
    const { container, rerender } = render(<DataProfiler {...createDefaultProps({ onProfile })} />);
    await settle();
    streams[0]!.enqueue(new TextEncoder().encode("The users table."));
    await settle();
    expect(container.textContent).toContain("The users table.");

    rerender(<DataProfiler {...createDefaultProps({ onProfile, ...ORDERS })} />);
    await settle();
    streams[1]!.enqueue(new TextEncoder().encode("The orders table."));
    await settle();
    streams[0]!.close();
    await settle();

    expect(container.textContent).toContain("The orders table.");
    expect(container.textContent).not.toContain("The users table.");
  });

  test("a profiler closed while its profile is read is not still loading when it opens on an object it cannot read", async () => {
    const { calls, onProfile } = deferredProfiles();
    const { container, rerender } = render(<DataProfiler {...createDefaultProps({ onProfile })} />);
    rerender(<DataProfiler {...createDefaultProps({ onProfile, isOpen: false })} />);
    calls[0]!.answer.resolve(profileOf(calls[0]!.path));
    await settle();

    rerender(<DataProfiler {...createDefaultProps({ onProfile, ...ORDERS, tableSchema: null })} />);

    expect(container.textContent).toContain(NOT_IN_READING);
    expect(container.textContent).not.toContain("Profiling app.orders...");
  });

  // ── Platform adapters bypass fetch ───────────────────────────────────────

  test("uses onProfile and onDescribeSchema adapters instead of fetch when provided", async () => {
    restoreGlobalFetch();
    const fetchSpy = mockGlobalFetch({
      "/api/db/profile": { ok: true, json: mockProfileResponse },
      "/api/ai/describe-schema": { ok: false, status: 500, json: { error: "AI not configured" } },
    });

    const onProfile = mock(async () => mockProfileResponse);
    const onDescribeSchema = mock(async () => "Adapter AI summary");

    const props = createDefaultProps({ onProfile, onDescribeSchema });
    const { container } = render(<DataProfiler {...props} />);
    const view = within(container);

    await waitFor(() => {
      expect(view.queryByText("Column Profiles")).not.toBeNull();
    });

    expect(onProfile).toHaveBeenCalledTimes(1);
    const profileArg = (onProfile.mock.calls as unknown[][])[0][0] as {
      connectionId: string;
      tablePath: readonly string[];
    };
    // The adapter is handed the ADDRESS too: a host that resolves it by label has the same
    // ambiguity the built-in fetch had (#789, Task 35).
    expect(profileArg.tablePath).toEqual(["app", "users"]);
    expect(profileArg.connectionId).toBe(mockPostgresConnection.id);

    // The adapter result is rendered as the AI summary
    await waitFor(() => {
      expect(view.queryByText("Adapter AI summary")).not.toBeNull();
    });

    expect(onDescribeSchema).toHaveBeenCalledTimes(1);
    const describeArg = (onDescribeSchema.mock.calls as unknown[][])[0][0] as {
      tableName: string;
      schemaContext: string;
    };
    expect(describeArg.tableName).toBe("app.users");
    expect(describeArg.schemaContext).toContain("Column Profiles:");
    expect(describeArg.schemaContext).toContain("users");

    // Neither endpoint is hit when the adapters are provided
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("draws the summary's markdown as elements, and an HTML payload in it as text (#3833)", async () => {
    const payload = '<img src=x onerror="steal()">';
    const onProfile = mock(async () => mockProfileResponse);
    const onDescribeSchema = mock(async () => `## Purpose\n- **Stores** users\n- ${payload}\n\nA closing line.`);
    const { container } = render(<DataProfiler {...createDefaultProps({ onProfile, onDescribeSchema })} />);
    const view = within(container);

    await waitFor(() => expect(view.queryByRole("heading", { name: "Purpose" })).not.toBeNull());
    expect([...container.querySelectorAll("ul > li")].map((item) => item.textContent)).toEqual([
      "Stores users",
      payload,
    ]);
    expect(container.querySelector("li strong")?.textContent).toBe("Stores");
    expect(view.queryByText("A closing line.")?.tagName).toBe("P");
    expect(container.querySelector("img")).toBeNull();
  });

  test("the published DataProfiler draws a summary with a fenced statement and no editor control", async () => {
    const onProfile = mock(async () => mockProfileResponse);
    const onDescribeSchema = mock(async () => "Try this:\n```sql\nSELECT 1;\n```");
    // Rendered with no catalog value above it, as a host renders the published component.
    const { container } = render(<PublishedDataProfiler {...createDefaultProps({ onProfile, onDescribeSchema })} />);
    await waitFor(() => expect(container.querySelector("pre")?.textContent).toBe("SELECT 1;"));
    expect(within(container).queryByTestId("prose-code-apply")).toBeNull();
  });

  test("hands onProfile the columns of the object's schema row", async () => {
    const onProfile = mock(async () => mockProfileResponse);
    const { container } = render(<DataProfiler {...createDefaultProps({ onProfile })} />);
    await waitFor(() => expect(within(container).queryByText("Column Profiles")).not.toBeNull());
    const handed = (onProfile.mock.calls as unknown[][])[0]?.[0] as { columns: readonly string[] };
    expect(handed.columns).toEqual(mockUsersTable.columns?.map((column) => column.name));
  });

  test("with offersAiSummary false draws no AI Analysis and asks no description", async () => {
    restoreGlobalFetch();
    const fetchSpy = mockGlobalFetch({
      "/api/ai/describe-schema": { ok: true, json: {} },
    });
    const onProfile = mock(async () => mockProfileResponse);
    const onDescribeSchema = mock(async () => "never asked");
    const { container } = render(
      <DataProfiler {...createDefaultProps({ onProfile, onDescribeSchema, offersAiSummary: false })} />,
    );
    const view = within(container);
    await waitFor(() => expect(view.queryByText("Column Profiles")).not.toBeNull());
    // A tick past the profile, where the summary would have been asked.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(view.queryByText("AI Analysis")).toBeNull();
    expect(onDescribeSchema).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  // ── Average null % in summary ────────────────────────────────────────────

  test("displays correct average null percentage in summary", async () => {
    // mockProfileResponse columns: id=0%, name=5%, email=0% → avg = (0+5+0)/3 ≈ 2%
    const props = createDefaultProps();
    const { container } = render(<DataProfiler {...props} />);
    const view = within(container);

    await waitFor(() => {
      expect(view.queryByText("Avg Null %")).not.toBeNull();
    });

    // Math.round((0 + 5 + 0) / 3) = Math.round(1.666) = 2
    expect(view.queryByText("2%")).not.toBeNull();
  });

  // ── Columns count in summary ─────────────────────────────────────────────

  test("displays correct column count in summary", async () => {
    const props = createDefaultProps();
    const { container } = render(<DataProfiler {...props} />);

    await waitFor(() => {
      expect(within(container).queryByText("Columns")).not.toBeNull();
    });

    // Find the Columns summary card and verify its value
    // The summary grid has 3 cards; the Columns card contains "3"
    const summaryCards = container.querySelectorAll(".bg-surface");
    const columnsCard = Array.from(summaryCards).find((card) => card.textContent?.includes("Columns"));
    expect(columnsCard).not.toBeNull();
    expect(columnsCard!.textContent).toContain("3");
  });

  // ── Figures the engine could not produce (E2E-007) ───────────────────────

  /** A profile whose columns hold every partial outcome the route can answer. */
  const partialProfile = {
    tableName: "notes",
    totalRows: 4,
    columns: [
      { name: "id", totalRows: 4, nullCount: 0, nullPercent: 0, distinctCount: 4, minValue: "1", maxValue: "4" },
      {
        name: "body",
        totalRows: 4,
        nullCount: 2,
        nullPercent: 50,
        warnings: ["Distinct count: The text data type cannot be selected as DISTINCT"],
      },
      { name: "geom", totalRows: 4, error: "ORA-22849: type SDO_GEOMETRY is not supported" },
    ],
    omittedColumns: ["c21", "c22"],
  };

  function renderPartial(profile: unknown = partialProfile, extra: Partial<Parameters<typeof DataProfiler>[0]> = {}) {
    restoreGlobalFetch();
    mockGlobalFetch({
      "/api/db/profile": { ok: true, json: profile },
      "/api/ai/describe-schema": { ok: false, status: 500, json: { error: "AI not configured" } },
    });
    return render(<DataProfiler {...createDefaultProps(extra)} />);
  }

  test("the average null share counts only the columns whose nulls were counted", async () => {
    const { container } = renderPartial();
    const view = within(container);
    await waitFor(() => expect(view.queryByText("Avg Null %")).not.toBeNull());

    // (0 + 50) / 2, and not (0 + 50 + 0) / 3: the failed column has no null figure.
    expect(view.queryByText("25%")).not.toBeNull();
  });

  test("the average null share says n/a when no column could be counted", async () => {
    const { container } = renderPartial({ ...partialProfile, columns: [partialProfile.columns[2]] });
    const view = within(container);
    await waitFor(() => expect(view.queryByText("Avg Null %")).not.toBeNull());

    expect(view.queryByText("n/a")).not.toBeNull();
  });

  test("a refused measure shows the engine's reason, and an unknown distinct count is not 0", async () => {
    const { container } = renderPartial();
    const view = within(container);
    await waitFor(() => expect(view.queryByText("ORA-22849: type SDO_GEOMETRY is not supported")).not.toBeNull());

    expect(view.queryByText("Distinct count: The text data type cannot be selected as DISTINCT")).not.toBeNull();
    expect(view.queryAllByText("distinct unknown")).toHaveLength(2);
    expect(view.queryByText("0 distinct")).toBeNull();
  });

  test("columns past the cap are counted and named, not silently dropped", async () => {
    const { container } = renderPartial();
    const view = within(container);
    await waitFor(() => expect(view.queryByText("Columns")).not.toBeNull());

    expect(view.queryByText("3 of 5")).not.toBeNull();
    expect(view.queryByText("Not profiled, past the first 3 columns: c21, c22")).not.toBeNull();
  });

  test("the AI summary says which columns could not be profiled rather than writing undefined", async () => {
    const onDescribeSchema = mock(async () => "summary");
    renderPartial(partialProfile, { onDescribeSchema });
    await waitFor(() => expect(onDescribeSchema).toHaveBeenCalled());

    const sent = (onDescribeSchema.mock.calls[0] as unknown as [{ schemaContext: string }])[0].schemaContext;
    expect(sent).toContain("body: 50% null, distinct unknown, min=N/A, max=N/A");
    expect(sent).toContain("geom: could not be profiled");
    expect(sent).not.toContain("undefined");
  });

  // ── State reset on close/reopen ──────────────────────────────────────────

  test("resets state when closed and reopened", async () => {
    const props = createDefaultProps();
    const { container, rerender } = render(<DataProfiler {...props} />);
    const view = within(container);

    // Wait for profile data to load
    await waitFor(() => {
      expect(view.queryByText("Column Profiles")).not.toBeNull();
    });

    // Close the profiler
    rerender(<DataProfiler {...createDefaultProps({ isOpen: false })} />);

    // Should not render anything when closed
    expect(container.innerHTML).toBe("");

    // Setup a different profile response for reopen
    restoreGlobalFetch();
    const newProfile = {
      tableName: "users",
      totalRows: 999,
      columns: [
        {
          name: "id",
          type: "integer",
          totalRows: 999,
          nullCount: 0,
          nullPercent: 0,
          distinctCount: 999,
          minValue: "1",
          maxValue: "999",
          sampleValues: ["1"],
        },
      ],
    };
    mockGlobalFetch({
      "/api/db/profile": { ok: true, json: newProfile },
      "/api/ai/describe-schema": { ok: false, status: 500, json: { error: "AI not configured" } },
    });

    // Reopen
    rerender(<DataProfiler {...createDefaultProps({ isOpen: true })} />);

    // Wait for new data
    await waitFor(() => {
      expect(within(container).queryByText("Column Profiles")).not.toBeNull();
    });

    // Should show new total rows (999) — may appear in multiple places (totalRows, distinct, maxValue)
    const nineNineNine = within(container).queryAllByText("999");
    expect(nineNineNine.length).toBeGreaterThan(0);
  });
  // ── U4: the error state has two exits ────────────────────────────────────
  //
  // `/api/db/profile` failing is not a Redis-only story (#427 measured it there,
  // where the route answered 400 for every key-prefix row) - any provider can fail
  // the request, and before this the card it renders was a dead end: nothing bound
  // Escape and the header control was the only way out. Both exits are pinned, and
  // each is pinned only after the error card is proven on screen, so neither test
  // could pass against a component that never renders the error branch.

  const REDIS_PROFILE_ERROR = "WRONGTYPE Operation against a key holding the wrong kind of value";

  function mockFailingProfile() {
    restoreGlobalFetch();
    mockGlobalFetch({
      "/api/db/profile": { ok: false, status: 400, json: { error: REDIS_PROFILE_ERROR } },
    });
  }

  /**
   * A host that OWNS `isOpen`, so `onClose` actually unmounts the card. Asserting
   * on the callback alone would pass for a modal that calls it and then stays put,
   * which is the shape of the defect U4 describes.
   */
  function ProfilerHost({ onClosed }: { onClosed: () => void }) {
    const [open, setOpen] = React.useState(true);
    return (
      <DataProfiler
        {...createDefaultProps({
          isOpen: open,
          onClose: () => {
            setOpen(false);
            onClosed();
          },
        })}
      />
    );
  }

  test("Escape dismisses a failed profile", async () => {
    mockFailingProfile();
    const onClosed = mock(() => {});

    const { container } = render(<ProfilerHost onClosed={onClosed} />);

    // Positive first: the error card is on screen.
    await waitFor(() => {
      expect(within(container).queryByText(REDIS_PROFILE_ERROR)).not.toBeNull();
    });

    fireEvent.keyDown(document, { key: "Escape" });

    await waitFor(() => {
      expect(container.innerHTML).toBe("");
    });
    expect(onClosed).toHaveBeenCalledTimes(1);
  });

  test("the header close control dismisses a failed profile", async () => {
    mockFailingProfile();
    const onClosed = mock(() => {});

    const { container } = render(<ProfilerHost onClosed={onClosed} />);

    await waitFor(() => {
      expect(within(container).queryByText(REDIS_PROFILE_ERROR)).not.toBeNull();
    });

    // Reached by its accessible name, not by a CSS class: an icon-only control
    // with no name is one a screen-reader user cannot find either.
    const closeButton = within(container).getByLabelText("Close data profiler");
    fireEvent.click(closeButton);

    await waitFor(() => {
      expect(container.innerHTML).toBe("");
    });
    expect(onClosed).toHaveBeenCalledTimes(1);
  });

  test("a key other than Escape leaves the failed profile open", async () => {
    mockFailingProfile();
    const onClosed = mock(() => {});

    const { container } = render(<ProfilerHost onClosed={onClosed} />);

    await waitFor(() => {
      expect(within(container).queryByText(REDIS_PROFILE_ERROR)).not.toBeNull();
    });

    fireEvent.keyDown(document, { key: "a" });

    expect(within(container).queryByText(REDIS_PROFILE_ERROR)).not.toBeNull();
    expect(onClosed).not.toHaveBeenCalled();
  });

  test("Escape does not fire onClose while the profiler is closed", () => {
    const onClose = mock(() => {});
    render(<DataProfiler {...createDefaultProps({ isOpen: false, onClose })} />);

    fireEvent.keyDown(document, { key: "Escape" });

    expect(onClose).not.toHaveBeenCalled();
  });

  // ── Shortcuts dialog (#746) ────────────────────────────────────────────────

  test("? opens the shortcuts dialog while the profiler is open", () => {
    const props = createDefaultProps({ isOpen: true });
    const { queryByText } = render(<DataProfiler {...props} />);
    expect(queryByText("Keyboard Shortcuts")).toBeNull();

    fireEvent.keyDown(document, { key: "?" });

    expect(queryByText("Keyboard Shortcuts")).not.toBeNull();
  });

  test("? does nothing while the profiler is closed", () => {
    const props = createDefaultProps({ isOpen: false });
    const { queryByText } = render(<DataProfiler {...props} />);

    fireEvent.keyDown(document, { key: "?" });

    expect(queryByText("Keyboard Shortcuts")).toBeNull();
  });

  // Radix's Dialog handles Escape in the capture phase and only calls
  // preventDefault() - not stopPropagation() - so this component's OWN Escape
  // listener (bound on `document`, above) still ran and closed the profiler
  // underneath the shortcuts dialog on the very same keypress.
  test("Escape closes only the shortcuts dialog, leaving the profiler open", async () => {
    const onClosed = mock(() => {});
    const { container, queryByText } = render(<ProfilerHost onClosed={onClosed} />);

    await waitFor(() => {
      expect(within(container).queryByText("Data Profiler")).not.toBeNull();
    });

    fireEvent.keyDown(document, { key: "?" });
    expect(queryByText("Keyboard Shortcuts")).not.toBeNull();

    fireEvent.keyDown(document, { key: "Escape" });

    expect(queryByText("Keyboard Shortcuts")).toBeNull();
    expect(onClosed).not.toHaveBeenCalled();
    expect(within(container).queryByText("Data Profiler")).not.toBeNull();
  });

  // Same rule as every other connection-bearing request: a managed (seed)
  // connection is sent as its seed id, because the copy the browser holds has had
  // `password` and `connectionString` stripped. Sending the object made
  // `/api/db/profile` answer 400 CONFIG_ERROR for a connection-string-only seed
  // (the MongoDB one) whenever the server's provider cache was cold - it appeared
  // to work only while an earlier request had left a provider cached.
  test("sends connectionId for a managed seed connection", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/db/profile": { ok: true, json: mockProfileResponse },
      "/api/ai/describe-schema": { ok: false, status: 500, json: { error: "AI not configured" } },
    });
    const seedConnection = {
      ...mockPostgresConnection,
      id: "seed:mongo-local",
      managed: true,
      seedId: "mongo-local",
    };

    render(<DataProfiler {...createDefaultProps({ connection: seedConnection })} />);

    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([url]) => String(url) === "/api/db/profile")).toBe(true);
    });

    const call = fetchMock.mock.calls.find(([url]) => String(url) === "/api/db/profile");
    if (!call) throw new Error("no /api/db/profile call recorded");
    const body = JSON.parse((call[1] as RequestInit).body as string);
    expect(body.connectionId).toBe("seed:mongo-local");
    expect(body.connection).toBeUndefined();
    expect(body.tablePath).toEqual(["app", "users"]);
  });

  // ── Data profile export ───────────────────────────────────────────────────
  //
  // What gets WRITTEN is asserted in tests/unit/lib/export/data-profile.test.ts.
  // These two cover the wiring only: that the menu reaches the export with the
  // format the item names, and that the masking map the screen uses is the one
  // handed to it.
  //
  // The download itself is taken through the real `downloadText`, so the stubs
  // below are `URL` and `document.createElement`. `mock.module` would be the
  // shorter route and is the wrong one here: it is process-wide, and this file
  // shares its process with QueryHistory's own download test.

  interface CapturedDownload {
    blob: Blob;
    fileName: string;
    restore: () => void;
  }

  function captureDownload(): CapturedDownload {
    const captured = { blob: new Blob([]), fileName: "" };
    const originalCreateElement = document.createElement.bind(document);
    const originalCreateObjectURL = URL.createObjectURL;
    const originalRevokeObjectURL = URL.revokeObjectURL;

    URL.createObjectURL = mock((blob: Blob) => {
      captured.blob = blob;
      return "blob:data-profile";
    });
    URL.revokeObjectURL = mock(() => {});

    document.createElement = mock((tagName: string) => {
      const element = originalCreateElement(tagName);

      if (tagName.toLowerCase() === "a") {
        element.click = mock(() => {
          captured.fileName = (element as HTMLAnchorElement).download;
        });
      }

      return element;
    }) as unknown as typeof document.createElement;

    return {
      get blob() {
        return captured.blob;
      },
      get fileName() {
        return captured.fileName;
      },
      restore() {
        document.createElement = originalCreateElement;
        URL.createObjectURL = originalCreateObjectURL;
        URL.revokeObjectURL = originalRevokeObjectURL;
      },
    };
  }

  async function clickExport(item: string, overrides: Partial<Parameters<typeof DataProfiler>[0]> = {}) {
    const user = userEvent.setup();
    const { container } = render(<DataProfiler {...createDefaultProps(overrides)} />);

    await waitFor(() => {
      expect(within(container).queryByText("Export")).not.toBeNull();
    });

    await user.click(within(container).getByText("Export"));
    // Radix renders the menu content in a portal, so it is not inside `container`.
    await user.click(within(document.body).getByText(item));
  }

  test("the CSV item writes the profile, masked, as a CSV named after the table", async () => {
    const download = captureDownload();

    try {
      await clickExport("Export as CSV", { maskingEnabled: true, maskingConfig: nameMasked() });

      expect(download.blob.type).toStartWith("text/csv");
      expect(download.fileName).toMatch(/^data_profile_users_\d+\.csv$/);

      const text = await download.blob.text();

      // One header row and one row per profiled column.
      expect(text.split("\n")).toHaveLength(4);
      // The masked column reaches the file masked, and the addresses on screen do
      // not reach it at all.
      expect(text).toContain("name,varchar(255),100,5,5,90,********,********,******** | ******** | ********,");
      expect(text).toContain("email,varchar(255),100,0,0,100,a****@e**********,z***@e**********,");
      expect(text).not.toContain("alice@example.com");
      expect(text).not.toContain("Alice");
    } finally {
      download.restore();
    }
  });

  test("the JSON item writes the same profile as JSON", async () => {
    const download = captureDownload();

    try {
      await clickExport("Export as JSON");

      expect(download.blob.type).toStartWith("application/json");
      expect(download.fileName).toMatch(/^data_profile_users_\d+\.json$/);

      const written = JSON.parse(await download.blob.text());

      expect(written).toMatchObject({ tableName: "users", totalRows: 100 });
      expect(written.columns).toHaveLength(3);
    } finally {
      download.restore();
    }
  });
});

describe("DataProfiler and a column the engine only inferred from sampled data", () => {
  afterEach(() => {
    cleanup();
    restoreGlobalFetch();
  });

  test("the AI summary request carries no byte of it", async () => {
    const bodies: string[] = [];
    mockGlobalFetch({
      "/api/db/profile": { ok: true, json: mockProfileResponse },
      "/api/ai/describe-schema": async (req) => {
        bodies.push(await req.text());
        return { ok: false, status: 500, json: { error: "AI not configured" } };
      },
    });
    render(<DataProfiler {...createDefaultProps({ tablePath: ["articles"], tableSchema: sampledSchema[0] })} />);
    await waitFor(() => {
      expect(bodies).toHaveLength(1);
    });
    expect(bodies[0]).toContain("category");
    expect(bodies[0]).not.toContain(SAMPLED_MARKER);
  });

  test("the host's onDescribeSchema receives no byte of it", async () => {
    mockGlobalFetch({ "/api/db/profile": { ok: true, json: mockProfileResponse } });
    const onDescribeSchema = mock(async () => "Adapter AI summary");
    render(
      <DataProfiler
        {...createDefaultProps({ onDescribeSchema, tablePath: ["articles"], tableSchema: sampledSchema[0] })}
      />,
    );
    await waitFor(() => {
      expect(onDescribeSchema).toHaveBeenCalledTimes(1);
    });
    const argument = (onDescribeSchema.mock.calls as unknown as [{ tableName: string; schemaContext: string }][])[0][0];
    expect(argument.schemaContext).toContain("category");
    expect(argument.schemaContext).not.toContain(SAMPLED_MARKER);
  });

  // The profile itself is a human view and still profiles every column; its summary for the model holds only the
  // columns the engine declares, so a sampled key's name and its real min and max never reach a model.
  const profileOf = (names: readonly string[]) => ({
    tableName: "articles",
    totalRows: 3,
    columns: names.map((name) => ({
      name,
      type: "text",
      totalRows: 3,
      nullCount: 0,
      nullPercent: 0,
      distinctCount: 3,
      minValue: `${name}_min`,
      maxValue: `${name}_max`,
      sampleValues: [],
    })),
  });
  const sampledProps = (overrides: Partial<Parameters<typeof DataProfiler>[0]> = {}) =>
    createDefaultProps({
      tablePath: ["articles"],
      tableSchema: sampledSchema[0],
      ...overrides,
    });

  test("the column profiles in the AI summary request leave it out, and the profile table still lists it", async () => {
    const bodies: string[] = [];
    mockGlobalFetch({
      "/api/db/profile": async (req) => {
        const { columns } = JSON.parse(await req.text()) as { columns: string[] };
        return { ok: true, json: profileOf(columns) };
      },
      "/api/ai/describe-schema": async (req) => {
        bodies.push(await req.text());
        return { ok: false, status: 500, json: { error: "AI not configured" } };
      },
    });
    const { container } = render(<DataProfiler {...sampledProps()} />);
    await waitFor(() => {
      expect(bodies).toHaveLength(1);
    });
    expect(bodies[0]).toContain("category_min");
    expect(bodies[0]).not.toContain(SAMPLED_MARKER);
    expect(container.textContent).toContain(SAMPLED_MARKER);
  });

  test("the host's onDescribeSchema receives column profiles without it", async () => {
    const onProfile = mock(async () => profileOf(["category", SAMPLED_MARKER]));
    const onDescribeSchema = mock(async () => "Adapter AI summary");
    render(<DataProfiler {...sampledProps({ onProfile, onDescribeSchema })} />);
    await waitFor(() => {
      expect(onDescribeSchema).toHaveBeenCalledTimes(1);
    });
    const argument = (onDescribeSchema.mock.calls as unknown as [{ tableName: string; schemaContext: string }][])[0][0];
    expect(argument.schemaContext).toContain("category_min");
    expect(argument.schemaContext).not.toContain(SAMPLED_MARKER);
  });
});

describe("DataProfiler and the schema it hands a model", () => {
  afterEach(() => {
    cleanup();
    restoreGlobalFetch();
  });

  // The profiled object goes through `schemaContextOf`, the projection every AI panel's schema takes, so what that
  // projection withholds (a sampled column, a read range kept for the generators) stays out of this request too.
  test("the AI summary request carries the profiled object as schemaContextOf projects it", async () => {
    const RANGE_MARKER = "a-read-range-the-model-never-sees";
    const tableSchema = { ...mockUsersTable, readRanges: [{ prefix: RANGE_MARKER }] };
    const bodies: string[] = [];
    mockGlobalFetch({
      "/api/db/profile": { ok: true, json: mockProfileResponse },
      "/api/ai/describe-schema": async (req) => {
        bodies.push(await req.text());
        return { ok: false, status: 500, json: { error: "AI not configured" } };
      },
    });
    render(<DataProfiler {...createDefaultProps({ tableSchema })} />);
    await waitFor(() => {
      expect(bodies).toHaveLength(1);
    });
    const { schemaContext } = JSON.parse(bodies[0]) as { schemaContext: string };
    expect(schemaContext.endsWith(`\n\nSchema:\n${schemaContextOf([tableSchema])}`)).toBe(true);
    expect(schemaContext).not.toContain(RANGE_MARKER);
  });
});

// =============================================================================
// The profiler masks with the grid's decision (#1421)
//
// Each case renders the profiler with the props the standalone shell hands the grid:
// the saved configuration, the role, and `maskingEnabled` as the shell computes it
// (`shouldMask`). The grid masks a column when `maskingInForce` holds and
// `detectSensitiveColumnsFromConfig` matches it; the profiler is asserted against the
// same truth table, on the screen and in the AI summary request.
// =============================================================================

describe("DataProfiler masks exactly what the results grid masks", () => {
  let bodies: string[];

  beforeEach(() => {
    bodies = [];
    mockGlobalFetch({
      "/api/db/profile": { ok: true, json: mockProfileResponse },
      "/api/ai/describe-schema": async (req) => {
        bodies.push(await req.text());
        return { ok: false, status: 500, json: { error: "AI not configured" } };
      },
    });
  });

  afterEach(() => {
    cleanup();
    restoreGlobalFetch();
    localStorage.clear();
    resetCachedMaskingPolicy();
  });

  /** Render as the standalone shell would for `role` under `config`, and wait for the summary request. */
  async function renderAs(role: string | undefined, config: MaskingConfig, maskingEnabled?: boolean) {
    const { container } = render(
      <DataProfiler
        {...createDefaultProps({
          maskingConfig: config,
          userRole: role,
          maskingEnabled: maskingEnabled ?? shouldMask(role, config),
        })}
      />,
    );
    await waitFor(() => {
      expect(bodies).toHaveLength(1);
    });
    return { text: container.textContent ?? "", summary: bodies[0], container };
  }

  for (const role of ["admin", "user"]) {
    test(`a column an admin pattern masks is masked for the ${role} role: min, max, samples and the AI summary`, async () => {
      const { text, summary, container } = await renderAs(role, nameMasked());

      for (const clear of ["Alice", "Zara", "Bob", "Carol"]) {
        expect(text).not.toContain(clear);
        expect(summary).not.toContain(clear);
      }
      expect(summary).toContain("name: 5% null, 90 distinct, min=********, max=********");
      // The built-in email pattern still applies alongside it.
      expect(summary).not.toContain("alice@example.com");
      expect(container.querySelectorAll('[title="Sensitive column - values masked"]')).toHaveLength(2);
    });
  }

  test("a disabled pattern masks nothing, as in the grid", async () => {
    const { text, summary } = await renderAs("admin", nameMasked({}, false));

    expect(text).toContain("Alice");
    expect(summary).toContain("min=Alice, max=Zara");
  });

  test("masking switched off globally unmasks the built-in kinds too for an admin", async () => {
    const { text, summary, container } = await renderAs("admin", nameMasked({ enabled: false }));

    expect(text).toContain("alice@example.com");
    expect(text).toContain("Alice");
    expect(summary).toContain("min=alice@example.com");
    expect(container.querySelector('[title="Sensitive column - values masked"]')).toBeNull();
  });

  test("a user who may not toggle masking still sees it masked when their local switch is off", async () => {
    // When deployment masking is enabled and the role lacks canToggle, a false local switch cannot unmask.
    const { text, summary } = await renderAs("user", nameMasked({ enabled: true }), false);

    expect(text).not.toContain("alice@example.com");
    expect(text).not.toContain("Alice");
    expect(summary).not.toContain("alice@example.com");
  });

  test("masking switched off globally unmasks for a non-admin user too", async () => {
    const { text, summary } = await renderAs("user", nameMasked({ enabled: false }));

    expect(text).toContain("alice@example.com");
    expect(text).toContain("Alice");
    expect(summary).toContain("min=alice@example.com");
  });

  test("a column only the host's onProfile answers, absent from the schema, is masked too", async () => {
    const onProfile = mock(async () => ({
      ...mockProfileResponse,
      columns: [{ ...mockProfileResponse.columns[2], name: "contact_email" }],
    }));
    const onDescribeSchema = mock(async () => "summary");
    const { container } = render(
      <DataProfiler
        {...createDefaultProps({ onProfile, onDescribeSchema, maskingEnabled: true, userRole: "admin" })}
      />,
    );
    await waitFor(() => {
      expect(onDescribeSchema).toHaveBeenCalledTimes(1);
    });

    expect(container.textContent).toContain("contact_email");
    expect(container.textContent).not.toContain("alice@example.com");
    const [[sent]] = onDescribeSchema.mock.calls as unknown as [[{ schemaContext: string }]];
    expect(sent.schemaContext).toContain("contact_email: 0% null, 100 distinct, min=a****@e**********");
  });

  test("with no masking props it reads the cached deployment policy, as the grid does", async () => {
    setCachedMaskingPolicy(nameMasked());
    const { container } = render(
      <DataProfiler {...createDefaultProps({ maskingConfig: undefined, maskingEnabled: undefined })} />,
    );
    await waitFor(() => {
      expect(bodies).toHaveLength(1);
    });

    expect(container.textContent).not.toContain("Alice");
    expect(container.textContent).not.toContain("alice@example.com");
    expect(bodies[0]).toContain("min=********");
  });
});
