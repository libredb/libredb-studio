import "../../setup-dom";
import "../../helpers/mock-sonner";
import "../../helpers/mock-navigation";

import { describe, test, expect, afterEach, beforeEach, mock } from "bun:test";
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { renderWithEngineCatalog as render } from "../../helpers/engine-catalog";
import React from "react";
import { mockGlobalFetch, restoreGlobalFetch } from "../../helpers/mock-fetch";

import { StudioModals } from "@/components/studio/StudioModals";
import { DEFAULT_MASKING_CONFIG } from "@/lib/data-masking";
import type { DetailedObject } from "@/lib/db/detailed-object";
import { pathKey } from "@/lib/db/object-path";
import type { ProviderCapabilities } from "@/lib/db/types";
import { mockPostgresConnection } from "../../fixtures/connections";
import { mockSchema } from "../../fixtures/schemas";
import { STAND_IN_TYPE, standInClientCatalog } from "../../helpers/stand-in-vocabulary";

// =============================================================================
// StudioModals hands the profiler the masking its shell hands the grid (#1421)
// =============================================================================

const profile = {
  tableName: "users",
  totalRows: 2,
  columns: [
    {
      name: "email",
      type: "varchar(255)",
      totalRows: 2,
      nullCount: 0,
      nullPercent: 0,
      distinctCount: 2,
      minValue: "alice@example.com",
      maxValue: "zara@example.com",
      sampleValues: ["alice@example.com"],
    },
  ],
};

function renderModals(
  profilerMasking: NonNullable<React.ComponentProps<typeof StudioModals>["profiler"]>["masking"],
  overrides: Partial<React.ComponentProps<typeof StudioModals>> = {},
  catalog = standInClientCatalog(),
) {
  const noop = mock(() => {});
  return render(
    <StudioModals
      activeConnection={mockPostgresConnection}
      schema={mockSchema}
      schemaContext=""
      databaseType="postgres"
      showSaveQuery={false}
      saveQueryModalOpen={false}
      onCloseSaveQuery={noop}
      onSaveQuery={noop}
      defaultQuery=""
      showImport={false}
      importModalOpen={false}
      onCloseImport={noop}
      onImport={noop}
      safetyCheckQuery={null}
      onCloseSafety={noop}
      onProceedSafety={noop}
      profiler={{ path: ["public", "users"], onClose: noop, masking: profilerMasking }}
      showCodeGenerator
      codeGenPath={null}
      onCloseCodeGen={noop}
      showTestDataGenerator={false}
      testDataPath={null}
      onCloseTestData={noop}
      onExecuteTestData={noop}
      {...overrides}
    />,
    { catalog },
  );
}

describe("StudioModals: the profiler's masking", () => {
  beforeEach(() => {
    mockGlobalFetch({
      "/api/db/profile": { ok: true, json: profile },
      "/api/ai/describe-schema": { ok: false, status: 500, json: { error: "AI not configured" } },
    });
  });

  afterEach(() => {
    cleanup();
    restoreGlobalFetch();
  });

  test("masking in force reaches the profiler, which masks the column", async () => {
    const { container } = renderModals({ config: DEFAULT_MASKING_CONFIG, enabled: true, role: "user" });
    await waitFor(() => {
      expect(container.textContent).toContain("Column Profiles");
    });
    expect(container.textContent).not.toContain("alice@example.com");
  });

  test("masking switched off reaches the profiler too, which then shows the value", async () => {
    const { container } = renderModals({ config: DEFAULT_MASKING_CONFIG, enabled: false, role: "admin" });
    await waitFor(() => {
      expect(container.textContent).toContain("Column Profiles");
    });
    expect(container.textContent).toContain("alice@example.com");
  });

  test("a profiler given onProfile and no AI summary reads through it and sends nothing", async () => {
    restoreGlobalFetch();
    const sent = mockGlobalFetch({ "/api/db/profile": { ok: true, json: profile } });
    const onProfile = mock(async () => profile);
    const noop = mock(() => {});
    const { container } = renderModals(
      { config: DEFAULT_MASKING_CONFIG, enabled: false, role: "admin" },
      {
        profiler: {
          path: ["public", "users"],
          onClose: noop,
          masking: { config: DEFAULT_MASKING_CONFIG, enabled: false, role: "admin" },
          onProfile,
          offersAiSummary: false,
        },
      },
    );
    await waitFor(() => {
      expect(container.textContent).toContain("alice@example.com");
    });
    await act(async () => {});
    expect(onProfile).toHaveBeenCalledTimes(1);
    expect((onProfile.mock.calls as unknown[][])[0]?.[0]).toMatchObject({
      connectionId: mockPostgresConnection.id,
      tablePath: ["public", "users"],
    });
    expect(container.textContent).not.toContain("AI Analysis");
    expect(sent).not.toHaveBeenCalled();
  });

  test("the profiler of an object with no schema entry states the failed read, or that the reading holds no such object (#3832)", () => {
    const masking = { config: DEFAULT_MASKING_CONFIG, enabled: false, role: "admin" };
    const failed = renderModals(masking, { schema: [], schemaError: "permission denied" });
    expect(within(failed.container).getByTitle("permission denied")).toBeTruthy();
    expect(failed.container.textContent).not.toContain("not in the connection's schema reading");
    cleanup();

    const answered = renderModals(masking, { schema: [] });
    expect(answered.container.textContent).toContain(
      "This object is not in the connection's schema reading, so Studio cannot profile it.",
    );
  });

  test("a shell that passes no profiler mounts none and sends nothing, with the code generator on (#3739)", async () => {
    restoreGlobalFetch();
    const sent = mockGlobalFetch({ "/api/db/profile": { ok: true, json: profile } });
    const { container } = renderModals(
      { config: DEFAULT_MASKING_CONFIG, enabled: false, role: "admin" },
      { profiler: undefined },
    );
    await act(async () => {});
    expect(container.textContent).not.toContain("Data Profiler");
    expect(sent).not.toHaveBeenCalled();
  });
});

// =============================================================================
// StudioModals hands its dialogs the connection's type, which picks an SQL engine's quoting (FND-1)
// =============================================================================

describe("StudioModals: the connection's type reaches the Test Data and import dialogs", () => {
  const orderItems = {
    name: "Order Items",
    kind: "table",
    path: ["shop", "Order Items"],
    columns: [{ name: "order date", type: "VARCHAR(50)", nullable: false, isPrimary: false }],
    indexes: [],
  } as unknown as DetailedObject;
  // Oracle's own declaration names no identifierQuoting: its quoting is its SQL engine row, read by the type alone, and
  // it quotes the lower-case schema it would fold to upper case, which PostgreSQL leaves bare.
  const oracleShaped = {
    queryLanguage: "sql",
    defaultPort: 1521,
    objectKinds: [{ id: "table", role: "relation", label: "Table", labelPlural: "Tables", acceptsRowWrites: true }],
  } as unknown as ProviderCapabilities;
  const db2 = {
    activeConnection: { ...mockPostgresConnection, type: "db2" as const },
    databaseType: "db2" as const,
    schema: [orderItems],
    capabilities: oracleShaped,
  };

  afterEach(() => {
    cleanup();
  });
});

// =============================================================================
// StudioModals hands the safety dialog the typed confirmation its shell already read (FND-5 slice 6c)
// =============================================================================

describe("StudioModals: the safety check's typed confirmation", () => {
  // The stand-in's entry keeps the statement from the analysis, so only the typed confirmation holds Proceed
  // (tests/helpers/stand-in-vocabulary.ts).
  afterEach(() => {
    cleanup();
  });

  test("hands the safety check's typed confirmation to the dialog, and its typed value to onProceedSafety", () => {
    const name = crypto.randomUUID();
    const onProceedSafety = mock((_typed?: string) => {});
    const { baseElement } = renderModals(
      { config: DEFAULT_MASKING_CONFIG, enabled: false, role: "admin" },
      {
        databaseType: STAND_IN_TYPE,
        connectionName: name,
        showCodeGenerator: false,
        profiler: undefined,
        safetyCheckQuery: "wipe-two /a/ /b/",
        safetyCheckTypedConfirmation: { type: "connection-name", expected: name, targets: ["/a"] },
        onProceedSafety,
      },
      standInClientCatalog({ safetyAnalysis: false }),
    );
    const dialog = within(baseElement).getByRole("alertdialog");
    expect(dialog.textContent).toContain("/a");
    act(() => fireEvent.change(within(dialog).getByLabelText(`Type ${name} to confirm`), { target: { value: name } }));
    act(() => fireEvent.click(within(dialog).getByRole("button", { name: "Execute Query" })));
    expect(onProceedSafety.mock.calls).toEqual([[name]]);
  });
});
