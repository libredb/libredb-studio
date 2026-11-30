import "../setup-dom";
import "../helpers/mock-sonner";
import "../helpers/mock-navigation";

import React from "react";
import { describe, test, expect, beforeEach, afterEach, mock } from "bun:test";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { QuerySafetyDialog, writesUnderGrammar } from "@/components/QuerySafetyDialog";
import { PrometheusProvider } from "@/lib/db/providers/timeseries/prometheus/index";
import { generateSelectQuery, generateTableQuery } from "@/lib/query-generators";
import { INFLUXQL_POLICY_SENTENCES } from "@/lib/languages/influxql/policy";
import type { TypedConfirmationAsk } from "@/lib/db/types";
import { DEFAULT_SQL_GRAMMAR, type SqlGrammar } from "@libredb/provider-sdk/sql";
import { installStandInVocabulary, STAND_IN_TYPE } from "../helpers/stand-in-vocabulary";
import { isDangerousQuery, statementRefusal } from "../helpers/browser-gate-by-type";
import { renderWithEngineCatalog as render } from "../helpers/engine-catalog";
import { render as renderOutsideCatalog } from "@testing-library/react";
import { QuerySafetyDialog as PublishedQuerySafetyDialog } from "@/exports/components";
import { ProviderUnavailableError } from "@/lib/db/errors";
import { forgetServerCatalog, installServerCatalog, servedEngineRecord } from "@/lib/db/server-catalog";
import { plantedClientCatalog } from "../helpers/planted-client-catalog";
import { PLANTED_GATE_IDS, plantedGateCatalog } from "../helpers/planted-gate-catalog";
import { OUTSIDE_THE_UNION, refusalOf } from "../helpers/outside-the-union";
import { schemaContextOf } from "@/lib/db/detailed-object";
import { SAMPLED_MARKER, sampledSchema } from "../fixtures/sampled-schema";
import { generatorEngine } from "../helpers/generator-engine";
import { plantedEditorEngine } from "../helpers/planted-editor-engine";
import { isDangerousQuery as entryIsDangerousQuery } from "@/lib/sql/dangerous-query";

function createStreamResponse({
  chunks,
  ok = true,
  status = 200,
  jsonBody = {},
}: {
  chunks: string[];
  ok?: boolean;
  status?: number;
  jsonBody?: unknown;
}) {
  let idx = 0;
  return {
    ok,
    status,
    body: {
      getReader: () => ({
        read: async () => {
          if (idx >= chunks.length) {
            return { done: true, value: undefined };
          }
          const value = new TextEncoder().encode(chunks[idx]);
          idx += 1;
          return { done: false, value };
        },
      }),
    },
    json: async () => jsonBody,
  } as unknown as Response;
}

describe("QuerySafetyDialog", () => {
  const onClose = mock(() => {});
  const onProceed = mock(() => {});

  beforeEach(() => {
    onClose.mockClear();
    onProceed.mockClear();
  });

  afterEach(() => {
    cleanup();
  });

  test("renders nothing when dialog is closed", () => {
    const { container } = render(
      <QuerySafetyDialog isOpen={false} query="SELECT 1" schemaContext="" onClose={onClose} onProceed={onProceed} />,
    );
    expect(container.textContent).toBe("");
  });

  test("when open, getByRole alertdialog finds the dialog, and its accessible description contains the statement", () => {
    const query = "DELETE FROM employee WHERE 1 = 0";
    const { getByRole } = render(
      <QuerySafetyDialog isOpen query={query} schemaContext="" onClose={onClose} onProceed={onProceed} />,
    );
    const dialog = getByRole("alertdialog", { name: "Query Safety Check" });
    expect(dialog).not.toBeNull();
    expect(document.querySelectorAll('[role="alertdialog"]').length).toBe(1);
    const describedBy = dialog.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    const descriptionElement = document.getElementById(describedBy!);
    expect(descriptionElement?.textContent).toContain(query);
  });

  test("document.activeElement is the Cancel button right after it opens", () => {
    const { getByRole } = render(
      <QuerySafetyDialog
        isOpen
        query="DELETE FROM employee WHERE 1 = 0"
        schemaContext=""
        onClose={onClose}
        onProceed={onProceed}
      />,
    );
    const dialog = getByRole("alertdialog", { name: "Query Safety Check" });
    const cancelButton = within(dialog).getByRole("button", { name: "Cancel" });
    expect(document.activeElement).toBe(cancelButton);
  });

  test("Escape calls onClose once and never onProceed", () => {
    const { getByRole } = render(
      <QuerySafetyDialog
        isOpen
        query="DELETE FROM employee WHERE 1 = 0"
        schemaContext=""
        onClose={onClose}
        onProceed={onProceed}
      />,
    );
    getByRole("alertdialog", { name: "Query Safety Check" });
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onProceed).not.toHaveBeenCalled();
  });

  test("Cancel calls onClose once and never onProceed", () => {
    const { getByRole } = render(
      <QuerySafetyDialog
        isOpen
        query="DELETE FROM employee WHERE 1 = 0"
        schemaContext=""
        onClose={onClose}
        onProceed={onProceed}
      />,
    );
    const dialog = getByRole("alertdialog", { name: "Query Safety Check" });
    const cancelButton = within(dialog).getByRole("button", { name: "Cancel" });
    fireEvent.click(cancelButton);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onProceed).not.toHaveBeenCalled();
  });

  test("Execute calls onProceed once and never onClose", async () => {
    const { getByRole } = render(
      <QuerySafetyDialog
        isOpen
        query="DELETE FROM employee WHERE 1 = 0"
        schemaContext=""
        onClose={onClose}
        onProceed={onProceed}
      />,
    );
    const dialog = getByRole("alertdialog", { name: "Query Safety Check" });
    const executeButton = within(dialog).getByRole("button", { name: "Execute Query" });
    await waitFor(() => expect(executeButton.hasAttribute("disabled")).toBe(false));
    fireEvent.click(executeButton);
    expect(onProceed).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  // Radix hands focus back only to an AlertDialogTrigger, and the editor opens this dialog without
  // one, so the element that had focus is what the dialog itself must return to.
  test.each([
    ["Escape", () => fireEvent.keyDown(document, { key: "Escape" })],
    ["Cancel", () => fireEvent.click(screen.getByRole("button", { name: "Cancel" }))],
  ])("after %s, focus is back where it was when the dialog opened", async (_label, dismiss) => {
    function Editor() {
      const [open, setOpen] = React.useState(false);
      return (
        <>
          <button onClick={() => setOpen(true)}>RUN</button>
          <QuerySafetyDialog
            isOpen={open}
            query="DELETE FROM employee WHERE 1 = 0"
            schemaContext=""
            onClose={() => setOpen(false)}
            onProceed={onProceed}
          />
        </>
      );
    }
    const { getByRole, queryByRole } = render(<Editor />);
    const run = getByRole("button", { name: "RUN" });
    run.focus();
    fireEvent.click(run);
    expect(document.activeElement?.textContent).toBe("Cancel");
    dismiss();
    await waitFor(() => expect(queryByRole("alertdialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(run));
    expect(onProceed).not.toHaveBeenCalled();
  });

  test("keeps the primitive's phone gutter", () => {
    // `max-w-lg` alone would replace the primitive's `max-w-[calc(100%-2rem)]`, and at 390px wide
    // the dialog would touch both edges of the screen, where main kept 16px on each side.
    const { getByRole } = render(
      <QuerySafetyDialog
        isOpen
        query="DELETE FROM employee"
        schemaContext=""
        onClose={onClose}
        onProceed={onProceed}
      />,
    );
    const classes = getByRole("alertdialog").className.split(/\s+/);
    expect(classes).toContain("max-w-[calc(100%-2rem)]");
    expect(classes).toContain("sm:max-w-lg");
    expect(classes).not.toContain("max-w-lg");
  });

  test("renders parsed high-risk analysis and caution action label", async () => {
    const payload = {
      riskLevel: "high",
      summary: "This query can update many rows.",
      warnings: [
        {
          type: "update",
          severity: "warning",
          message: "Potential full-table update",
          detail: "WHERE clause is too broad.",
        },
      ],
      affectedRows: "12000",
      cascadeEffects: "none",
      recommendation: "Add stricter predicates before execution.",
    };
    const markdownJson = `\`\`\`json\n${JSON.stringify(payload)}\n\`\`\``;
    globalThis.fetch = mock(async () => createStreamResponse({ chunks: [markdownJson] })) as unknown as typeof fetch;

    const { queryByText } = render(
      <QuerySafetyDialog
        isOpen
        query="UPDATE users SET role = 'admin'"
        schemaContext='[{"name":"users","rowCount":12000,"columns":[{"name":"id","type":"integer"}]}]'
        databaseType="postgres"
        onClose={onClose}
        onProceed={onProceed}
      />,
    );

    await waitFor(() => {
      expect(queryByText("High Risk")).not.toBeNull();
      expect(queryByText("This query can update many rows.")).not.toBeNull();
      expect(queryByText("Potential full-table update")).not.toBeNull();
      expect(queryByText("Affected rows:")).not.toBeNull();
      expect(queryByText("Proceed with Caution")).not.toBeNull();
    });
  });

  test("shows raw response when analysis payload cannot be parsed", async () => {
    globalThis.fetch = mock(async () =>
      createStreamResponse({ chunks: ["Plain text analysis output"] }),
    ) as unknown as typeof fetch;

    const { queryByText } = render(
      <QuerySafetyDialog
        isOpen
        query="DELETE FROM users WHERE id = 5"
        schemaContext=""
        onClose={onClose}
        onProceed={onProceed}
      />,
    );

    await waitFor(() => {
      expect(queryByText("Plain text analysis output")).not.toBeNull();
    });
  });

  test("shows API error message when backend returns non-ok response", async () => {
    globalThis.fetch = mock(async () =>
      createStreamResponse({
        chunks: [],
        ok: false,
        status: 400,
        jsonBody: { error: "Rate limit exceeded" },
      }),
    ) as unknown as typeof fetch;

    const { queryByText } = render(
      <QuerySafetyDialog isOpen query="DROP TABLE users" schemaContext="" onClose={onClose} onProceed={onProceed} />,
    );

    await waitFor(() => {
      expect(queryByText("Rate limit exceeded")).not.toBeNull();
    });
  });

  test.each(["Cancel", "Execute Query"])("unconfigured AI keeps explicit query confirmation: %s", async (action) => {
    const configError = "Gemini API key is required. Set LLM_API_KEY environment variable.";
    globalThis.fetch = mock(async () =>
      createStreamResponse({
        chunks: [],
        ok: false,
        status: 503,
        jsonBody: { error: configError, code: "LLM_UNCONFIGURED", statusCode: 503 },
      }),
    ) as unknown as typeof fetch;
    const view = render(
      <QuerySafetyDialog
        isOpen
        query="DROP TABLE users"
        schemaContext=""
        databaseType="postgres"
        onClose={onClose}
        onProceed={onProceed}
      />,
    );
    await waitFor(() => expect(view.queryByText("Analyzing query safety...") === null).toBe(true));
    expect(view.queryByText(configError) === null).toBe(true);
    expect(
      view.getByText(
        "This statement may change data, database objects, or permissions. Review the query before proceeding.",
      ),
    ).toBeTruthy();
    expect(view.getByText("DROP TABLE users")).toBeTruthy();
    expect(isDangerousQuery("DROP TABLE users", "postgres")).toBe(true);
    expect(onProceed).not.toHaveBeenCalled();
    fireEvent.click(view.getByRole("button", { name: action }));
    expect(onProceed).toHaveBeenCalledTimes(action === "Execute Query" ? 1 : 0);
    expect(onClose).toHaveBeenCalledTimes(action === "Cancel" ? 1 : 0);
  });

  test.each([
    "Invalid provider: gemni. Valid options: gemini, openai, ollama, custom",
    "Model name is required for ollama provider.",
    "Custom provider requires LLM_API_URL environment variable.",
    'Model not found. Make sure "llama3" is pulled in Ollama.',
  ])("a configured AI failure remains visible: %s", async (message) => {
    globalThis.fetch = mock(async () =>
      createStreamResponse({ chunks: [], ok: false, status: 503, jsonBody: { error: message, code: "LLM_CONFIG" } }),
    ) as unknown as typeof fetch;
    const view = render(
      <QuerySafetyDialog isOpen query="DROP TABLE users" schemaContext="" onClose={onClose} onProceed={onProceed} />,
    );
    await waitFor(() => expect(view.queryByText("Analyzing query safety...") === null).toBe(true));
    expect(view.queryByText(message) !== null).toBe(true);
    expect(onProceed).not.toHaveBeenCalled();
  });

  test("an invalid configured AI key still reports its authentication error", async () => {
    globalThis.fetch = mock(async () =>
      createStreamResponse({
        chunks: [],
        ok: false,
        status: 401,
        jsonBody: { error: "Gemini API key is invalid", code: "LLM_AUTH" },
      }),
    ) as unknown as typeof fetch;
    const view = render(
      <QuerySafetyDialog isOpen query="DROP TABLE users" schemaContext="" onClose={onClose} onProceed={onProceed} />,
    );
    await waitFor(() => expect(view.queryByText("Gemini API key is invalid")).not.toBeNull());
    expect(onProceed).not.toHaveBeenCalled();
  });

  test("calls onClose and onProceed from action buttons", async () => {
    const safePayload = {
      riskLevel: "safe",
      summary: "Query looks safe.",
      warnings: [],
      affectedRows: "none",
      cascadeEffects: "none",
      recommendation: "Proceed.",
    };
    globalThis.fetch = mock(async () =>
      createStreamResponse({ chunks: [JSON.stringify(safePayload)] }),
    ) as unknown as typeof fetch;

    const { queryByText, getByRole } = render(
      <QuerySafetyDialog isOpen query="SELECT * FROM users" schemaContext="" onClose={onClose} onProceed={onProceed} />,
    );

    await waitFor(() => {
      expect(queryByText("Execute Query")).not.toBeNull();
    });

    const cancelButton = queryByText("Cancel");
    expect(cancelButton).not.toBeNull();
    fireEvent.click(cancelButton!);
    expect(onClose).toHaveBeenCalled();

    const proceedButton = queryByText("Execute Query");
    expect(proceedButton).not.toBeNull();
    fireEvent.click(proceedButton!);
    expect(onProceed).toHaveBeenCalled();

    const closeIconButton = getByRole("button", { name: "Close" });
    expect(closeIconButton).not.toBeNull();
    fireEvent.click(closeIconButton);
    expect(onClose.mock.calls.length).toBeGreaterThan(1);
  });

  test("truncates query preview at 300 characters with ellipsis", async () => {
    const longQuery = "SELECT " + "a".repeat(350) + " FROM users";
    const safePayload = {
      riskLevel: "safe",
      summary: "Safe query.",
      warnings: [],
      affectedRows: "none",
      cascadeEffects: "none",
      recommendation: "OK.",
    };
    globalThis.fetch = mock(async () =>
      createStreamResponse({ chunks: [JSON.stringify(safePayload)] }),
    ) as unknown as typeof fetch;

    const { getByText } = render(
      <QuerySafetyDialog isOpen query={longQuery} schemaContext="" onClose={onClose} onProceed={onProceed} />,
    );

    const preElement = getByText(longQuery.substring(0, 300) + "...");
    expect(preElement).not.toBeNull();
    const preText = preElement.textContent || "";
    expect(preText.length).toBeLessThanOrEqual(303); // 300 chars + '...'
    expect(preText.endsWith("...")).toBe(true);
    expect(preText).toBe(longQuery.substring(0, 300) + "...");
  });

  test('shows "Execute Anyway" button text for critical risk', async () => {
    const criticalPayload = {
      riskLevel: "critical",
      summary: "Extremely dangerous operation.",
      warnings: [],
      affectedRows: "all",
      cascadeEffects: "none",
      recommendation: "Do not execute.",
    };
    globalThis.fetch = mock(async () =>
      createStreamResponse({ chunks: [`\`\`\`json\n${JSON.stringify(criticalPayload)}\n\`\`\``] }),
    ) as unknown as typeof fetch;

    const { queryByText } = render(
      <QuerySafetyDialog
        isOpen
        query="DROP DATABASE production"
        schemaContext=""
        onClose={onClose}
        onProceed={onProceed}
      />,
    );

    await waitFor(() => {
      expect(queryByText("Execute Anyway")).not.toBeNull();
      expect(queryByText("Critical Risk")).not.toBeNull();
    });
  });

  test('shows "Proceed with Caution" for high risk', async () => {
    const highPayload = {
      riskLevel: "high",
      summary: "High risk detected.",
      warnings: [],
      affectedRows: "none",
      cascadeEffects: "none",
      recommendation: "Be careful.",
    };
    globalThis.fetch = mock(async () =>
      createStreamResponse({ chunks: [JSON.stringify(highPayload)] }),
    ) as unknown as typeof fetch;

    const { queryByText } = render(
      <QuerySafetyDialog isOpen query="DELETE FROM orders" schemaContext="" onClose={onClose} onProceed={onProceed} />,
    );

    await waitFor(() => {
      expect(queryByText("Proceed with Caution")).not.toBeNull();
    });
  });

  test('shows "Execute Query" for safe, low, and medium risk levels', async () => {
    for (const riskLevel of ["safe", "low", "medium"] as const) {
      cleanup();
      onClose.mockClear();
      onProceed.mockClear();

      const payload = {
        riskLevel,
        summary: `${riskLevel} level query.`,
        warnings: [],
        affectedRows: "none",
        cascadeEffects: "none",
        recommendation: "OK.",
      };
      globalThis.fetch = mock(async () =>
        createStreamResponse({ chunks: [JSON.stringify(payload)] }),
      ) as unknown as typeof fetch;

      const { queryByText } = render(
        <QuerySafetyDialog isOpen query="SELECT 1" schemaContext="" onClose={onClose} onProceed={onProceed} />,
      );

      await waitFor(() => {
        expect(queryByText("Execute Query")).not.toBeNull();
      });

      cleanup();
    }
  });

  test('displays cascadeEffects when not "none"', async () => {
    const payload = {
      riskLevel: "high",
      summary: "Cascade risk.",
      warnings: [],
      affectedRows: "none",
      cascadeEffects: "Will delete related rows in orders and invoices tables",
      recommendation: "Check FK constraints.",
    };
    globalThis.fetch = mock(async () =>
      createStreamResponse({ chunks: [JSON.stringify(payload)] }),
    ) as unknown as typeof fetch;

    const { queryByText } = render(
      <QuerySafetyDialog
        isOpen
        query="DELETE FROM customers WHERE id = 1"
        schemaContext=""
        onClose={onClose}
        onProceed={onProceed}
      />,
    );

    await waitFor(() => {
      expect(queryByText("Cascade effects:")).not.toBeNull();
      expect(queryByText("Will delete related rows in orders and invoices tables")).not.toBeNull();
    });
  });

  test('displays affectedRows when not "none"', async () => {
    const payload = {
      riskLevel: "medium",
      summary: "Medium risk update.",
      warnings: [],
      affectedRows: "5000",
      cascadeEffects: "none",
      recommendation: "Double check.",
    };
    globalThis.fetch = mock(async () =>
      createStreamResponse({ chunks: [JSON.stringify(payload)] }),
    ) as unknown as typeof fetch;

    const { queryByText } = render(
      <QuerySafetyDialog
        isOpen
        query="UPDATE users SET status = 'inactive'"
        schemaContext=""
        onClose={onClose}
        onProceed={onProceed}
      />,
    );

    await waitFor(() => {
      expect(queryByText("Affected rows:")).not.toBeNull();
      expect(queryByText("5000")).not.toBeNull();
    });
  });

  test("applies correct severity styling to warnings (critical=danger, warning=warning, info=accent)", async () => {
    const payload = {
      riskLevel: "high",
      summary: "Multiple warnings.",
      warnings: [
        { type: "drop", severity: "critical", message: "Critical warning", detail: "Critical detail" },
        { type: "update", severity: "warning", message: "Warning level", detail: "Warning detail" },
        { type: "select", severity: "info", message: "Info level", detail: "Info detail" },
      ],
      affectedRows: "none",
      cascadeEffects: "none",
      recommendation: "Review carefully.",
    };
    globalThis.fetch = mock(async () =>
      createStreamResponse({ chunks: [JSON.stringify(payload)] }),
    ) as unknown as typeof fetch;

    const { queryByText } = render(
      <QuerySafetyDialog
        isOpen
        query="DROP TABLE important_data"
        schemaContext=""
        onClose={onClose}
        onProceed={onProceed}
      />,
    );

    await waitFor(() => {
      expect(queryByText("Critical warning")).not.toBeNull();
      expect(queryByText("Warning level")).not.toBeNull();
      expect(queryByText("Info level")).not.toBeNull();
    });

    const criticalEl = queryByText("Critical warning")!.closest("div");
    expect(criticalEl?.className).toContain("bg-danger-tint/5");
    expect(criticalEl?.className).toContain("border-danger-tint/20");

    const warningEl = queryByText("Warning level")!.closest("div");
    expect(warningEl?.className).toContain("bg-warning-tint/5");
    expect(warningEl?.className).toContain("border-warning-tint/20");

    const infoEl = queryByText("Info level")!.closest("div");
    expect(infoEl?.className).toContain("bg-brand-tint/5");
    expect(infoEl?.className).toContain("border-brand-tint/20");
  });

  test("uses onAnalyzeSafety adapter instead of fetch when provided", async () => {
    const fetchMock = mock(async () => createStreamResponse({ chunks: [] }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const adapterAnalysis = {
      riskLevel: "medium" as const,
      summary: "Adapter analysis result.",
      warnings: [],
      affectedRows: "42",
      cascadeEffects: "none",
      recommendation: "Review before running.",
    };
    const onAnalyzeSafety = mock(async (_params: { query: string; schemaContext: string }) => adapterAnalysis);

    const { queryByText } = render(
      <QuerySafetyDialog
        isOpen
        query="UPDATE users SET active = false WHERE id = 1"
        schemaContext='[{"name":"users","rowCount":42,"columns":[{"name":"id","type":"integer"}]}]'
        onClose={onClose}
        onProceed={onProceed}
        onAnalyzeSafety={onAnalyzeSafety}
      />,
    );

    await waitFor(() => {
      expect(queryByText("Medium Risk")).not.toBeNull();
      expect(queryByText("Adapter analysis result.")).not.toBeNull();
      expect(queryByText("42")).not.toBeNull();
    });

    expect(onAnalyzeSafety).toHaveBeenCalledTimes(1);
    const params = onAnalyzeSafety.mock.calls[0][0];
    expect(params.query).toBe("UPDATE users SET active = false WHERE id = 1");
    expect(params.schemaContext).toContain("users (42 rows)");
    expect(params.schemaContext).toContain("id (integer)");
    // The built-in fetch path must be bypassed entirely
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("shows error when onAnalyzeSafety adapter rejects", async () => {
    const onAnalyzeSafety = mock(async (_params: { query: string; schemaContext: string }) => {
      throw new Error("Adapter unavailable");
    });

    const { queryByText } = render(
      <QuerySafetyDialog
        isOpen
        query="DELETE FROM users WHERE id = 1"
        schemaContext=""
        onClose={onClose}
        onProceed={onProceed}
        onAnalyzeSafety={onAnalyzeSafety}
      />,
    );

    await waitFor(() => {
      expect(queryByText("Adapter unavailable")).not.toBeNull();
    });
  });

  test("falls back to substring truncation when schemaContext is invalid JSON", async () => {
    const invalidSchema = "this is not valid JSON but is longer than we need for testing purposes";
    const safePayload = {
      riskLevel: "safe",
      summary: "Query is safe.",
      warnings: [],
      affectedRows: "none",
      cascadeEffects: "none",
      recommendation: "Proceed.",
    };
    const fetchMock = mock(async () => createStreamResponse({ chunks: [JSON.stringify(safePayload)] }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const { queryByText } = render(
      <QuerySafetyDialog
        isOpen
        query="SELECT * FROM users"
        schemaContext={invalidSchema}
        databaseType="postgres"
        onClose={onClose}
        onProceed={onProceed}
      />,
    );

    await waitFor(() => {
      expect(queryByText("Query is safe.")).not.toBeNull();
    });

    // Verify fetch was called with the fallback truncated schema (substring of invalid JSON)
    expect(fetchMock).toHaveBeenCalled();
    const callBody = JSON.parse(((fetchMock.mock.calls as unknown[][])[0][1] as RequestInit).body as string);
    expect(callBody.schemaContext).toBe(invalidSchema.substring(0, 2000));
  });

  test("parses plain JSON response without code block wrapping", async () => {
    const payload = {
      riskLevel: "low",
      summary: "Low risk query detected.",
      warnings: [{ type: "select", severity: "info", message: "Large result set", detail: "May return many rows." }],
      affectedRows: "none",
      cascadeEffects: "none",
      recommendation: "Consider adding LIMIT.",
    };
    // Send plain JSON without ```json wrapper
    globalThis.fetch = mock(async () =>
      createStreamResponse({ chunks: [JSON.stringify(payload)] }),
    ) as unknown as typeof fetch;

    const { queryByText } = render(
      <QuerySafetyDialog
        isOpen
        query="SELECT * FROM large_table"
        schemaContext=""
        onClose={onClose}
        onProceed={onProceed}
      />,
    );

    await waitFor(() => {
      expect(queryByText("Low Risk")).not.toBeNull();
      expect(queryByText("Low risk query detected.")).not.toBeNull();
      expect(queryByText("Large result set")).not.toBeNull();
      expect(queryByText("Execute Query")).not.toBeNull();
    });
  });

  test("displays raw response text when JSON parsing fails completely", async () => {
    const rawText = "The query appears safe but I cannot provide structured analysis right now.";
    globalThis.fetch = mock(async () => createStreamResponse({ chunks: [rawText] })) as unknown as typeof fetch;

    const { queryByText } = render(
      <QuerySafetyDialog
        isOpen
        query="DELETE FROM temp_table WHERE created < NOW()"
        schemaContext=""
        onClose={onClose}
        onProceed={onProceed}
      />,
    );

    await waitFor(() => {
      expect(queryByText(rawText)).not.toBeNull();
    });
  });

  test("high and critical risk buttons carry the danger solid background token", async () => {
    // Test critical risk button
    const criticalPayload = {
      riskLevel: "critical",
      summary: "Critical operation.",
      warnings: [],
      affectedRows: "all",
      cascadeEffects: "none",
      recommendation: "Stop.",
    };
    globalThis.fetch = mock(async () =>
      createStreamResponse({ chunks: [JSON.stringify(criticalPayload)] }),
    ) as unknown as typeof fetch;

    const { queryByText, unmount } = render(
      <QuerySafetyDialog
        isOpen
        query="TRUNCATE TABLE users"
        schemaContext=""
        onClose={onClose}
        onProceed={onProceed}
      />,
    );

    await waitFor(() => {
      expect(queryByText("Execute Anyway")).not.toBeNull();
    });

    const criticalButton = queryByText("Execute Anyway")!.closest("button");
    expect(criticalButton?.className).toContain("bg-danger-solid");

    unmount();
    cleanup();

    // Test high risk button
    const highPayload = {
      riskLevel: "high",
      summary: "High risk operation.",
      warnings: [],
      affectedRows: "10000",
      cascadeEffects: "none",
      recommendation: "Be very careful.",
    };
    globalThis.fetch = mock(async () =>
      createStreamResponse({ chunks: [JSON.stringify(highPayload)] }),
    ) as unknown as typeof fetch;

    const result2 = render(
      <QuerySafetyDialog
        isOpen
        query="DELETE FROM audit_log"
        schemaContext=""
        onClose={onClose}
        onProceed={onProceed}
      />,
    );

    await waitFor(() => {
      expect(result2.queryByText("Proceed with Caution")).not.toBeNull();
    });

    const highButton = result2.queryByText("Proceed with Caution")!.closest("button");
    expect(highButton?.className).toContain("bg-danger-solid");
  });

  // ── Honesty about text the reading could not resolve (#297) ────────────────
  //
  // The gate now opens this dialog for a statement carrying a run no reader can
  // resolve, and a silent `true` would be only half of the bar: the operator is
  // then reading a risk analysis produced from text whose reading stopped early.
  // So the dialog says which of the two situations it is in.

  const UNREADABLE_QUERY = "SELECT '\\';\nUPDATE t SET x = 1";

  const SAFE_PAYLOAD = {
    riskLevel: "safe",
    summary: "Read-only query.",
    warnings: [],
    affectedRows: "none",
    cascadeEffects: "none",
    recommendation: "Proceed.",
  };

  test("says part of the statement could not be read, and that this is why it asks", async () => {
    globalThis.fetch = mock(async () =>
      createStreamResponse({ chunks: [JSON.stringify(SAFE_PAYLOAD)] }),
    ) as unknown as typeof fetch;

    const { queryByText } = render(
      <QuerySafetyDialog
        isOpen
        query={UNREADABLE_QUERY}
        schemaContext=""
        databaseType="postgres"
        onClose={onClose}
        onProceed={onProceed}
      />,
    );

    // Said immediately, without waiting on the analysis: the reason for asking is
    // this client-side reading, not anything the model returns.
    expect(queryByText("Part of this statement could not be read")).not.toBeNull();
    expect(queryByText(/never closes/)).not.toBeNull();
    expect(queryByText(/why you are being asked/)).not.toBeNull();

    // And it goes on saying so BESIDE a verdict that read the statement as safe.
    // The analysis was produced from text whose reading stopped early, so a "Safe"
    // answer is not allowed to be the last thing the operator sees.
    await waitFor(() => {
      expect(queryByText("Safe")).not.toBeNull();
    });
    expect(queryByText("Part of this statement could not be read")).not.toBeNull();
  });

  test("says nothing of the kind for a statement it read whole", async () => {
    globalThis.fetch = mock(async () =>
      createStreamResponse({ chunks: [JSON.stringify(SAFE_PAYLOAD)] }),
    ) as unknown as typeof fetch;

    const { queryByText } = render(
      <QuerySafetyDialog
        isOpen
        query="DELETE FROM users WHERE id = 5"
        schemaContext=""
        databaseType="postgres"
        onClose={onClose}
        onProceed={onProceed}
      />,
    );

    expect(queryByText("Part of this statement could not be read")).toBeNull();

    await waitFor(() => {
      expect(queryByText("Safe")).not.toBeNull();
    });
    expect(queryByText("Part of this statement could not be read")).toBeNull();
  });

  /**
   * The notice is the DIALECT's answer, like the gate that opened the dialog: the
   * component already receives the connection's type, so it resolves the grammar
   * itself rather than being told what to say.
   */
  test("reads the statement under the dialect it was given", async () => {
    globalThis.fetch = mock(async () =>
      createStreamResponse({ chunks: [JSON.stringify(SAFE_PAYLOAD)] }),
    ) as unknown as typeof fetch;

    // An Oracle alternate-quoted literal: an unresolvable run to a reader that does
    // not have the form, one closed literal to Oracle's.
    const alternateQuoted = "SELECT q'{it's}' FROM dual";

    const { queryByText, unmount } = render(
      <QuerySafetyDialog
        isOpen
        query={alternateQuoted}
        schemaContext=""
        databaseType="postgres"
        onClose={onClose}
        onProceed={onProceed}
      />,
    );
    expect(queryByText("Part of this statement could not be read")).not.toBeNull();

    unmount();
    cleanup();

    const onOracle = render(
      <QuerySafetyDialog
        isOpen
        query={alternateQuoted}
        schemaContext=""
        databaseType="oracle"
        onClose={onClose}
        onProceed={onProceed}
      />,
    );
    expect(onOracle.queryByText("Part of this statement could not be read")).toBeNull();
  });

  /**
   * The nesting fact reaches the notice as well (#300), and the two halves of that
   * issue's dialog bar are visible here side by side: a nested comment that never
   * closes is text the reader could not resolve and the notice says so, while a
   * balanced one was read WHOLE - the dialog is open because the statement really
   * is a `DROP`, and claiming the text could not be read would be the false half.
   */
  test("says so for a nested comment that never closes, and nothing for one that does", async () => {
    globalThis.fetch = mock(async () =>
      createStreamResponse({ chunks: [JSON.stringify(SAFE_PAYLOAD)] }),
    ) as unknown as typeof fetch;

    const unclosed = render(
      <QuerySafetyDialog
        isOpen
        query="/* outer /* inner */ DROP TABLE users"
        schemaContext=""
        databaseType="postgres"
        onClose={onClose}
        onProceed={onProceed}
      />,
    );
    expect(unclosed.queryByText("Part of this statement could not be read")).not.toBeNull();

    unclosed.unmount();
    cleanup();

    const balanced = render(
      <QuerySafetyDialog
        isOpen
        query="/* outer /* inner */ still a note */ DROP TABLE users"
        schemaContext=""
        databaseType="postgres"
        onClose={onClose}
        onProceed={onProceed}
      />,
    );
    expect(balanced.queryByText("Part of this statement could not be read")).toBeNull();
  });

  // A lone carriage return in a `--` comment ends the comment on PostgreSQL and not on CockroachDB, which connects on
  // the same type id, so the notice says why a statement that may read as a SELECT asks. A CR LF pair is an ordinary
  // line end, and the notice stays silent.
  test("says so for a line comment holding a lone carriage return", async () => {
    globalThis.fetch = mock(async () =>
      createStreamResponse({ chunks: [JSON.stringify(SAFE_PAYLOAD)] }),
    ) as unknown as typeof fetch;

    for (const databaseType of ["postgres", "mysql", "spark"] as const) {
      const split = render(
        <QuerySafetyDialog
          isOpen
          query={"SELECT 1 -- x\r; DELETE FROM t"}
          schemaContext=""
          databaseType={databaseType}
          onClose={onClose}
          onProceed={onProceed}
        />,
      );
      expect(split.queryByText("Part of this statement could not be read")).not.toBeNull();
      expect(split.queryByText(/lone carriage return/)).not.toBeNull();
      split.unmount();
      cleanup();
    }

    const paired = render(
      <QuerySafetyDialog
        isOpen
        query={"SELECT 1 -- x\r\n; DELETE FROM t"}
        schemaContext=""
        databaseType="postgres"
        onClose={onClose}
        onProceed={onProceed}
      />,
    );
    expect(paired.queryByText("Part of this statement could not be read")).toBeNull();
  });

  // A vocabulary that asks for a typed value, or keeps its statements from the analysis (#1089, section 5.5 and
  // E10). These tests install a row of their own under the stand-in type id, trino, which ships no row
  // (tests/helpers/stand-in-vocabulary.ts), so each rule is pinned apart from any shipped vocabulary row, and the
  // texts are read under Trino's grammar; etcd's row,
  // the one shipped row that declares both fields, is pinned with its own commands in the describe after this one.
  describe("a vocabulary's typed confirmation and its safety-analysis switch", () => {
    const MISSING_NAME =
      "This statement is confirmed by typing the connection's name, which this editor did not provide, so it cannot run from here.";
    const LOCAL_ONLY =
      "This editor checked the statement itself: statements for this engine are not sent to an AI provider for a risk analysis.";
    const asks = (text: string): TypedConfirmationAsk | undefined => {
      if (text === "wipe-prefix /App/") return { type: "text", text: "/App/" };
      if (text === "wipe-prefix  a") return { type: "text", text: " a" };
      if (text === "wipe-both /app/ /cfg/") {
        return { type: "connection-name", targets: ["/app/ (prefix)", "/cfg/ (prefix)"] };
      }
      return undefined;
    };
    const proceed = () => screen.getByRole("button", { name: "Execute Query" }) as HTMLButtonElement;
    let remove: () => void = () => {};

    afterEach(() => {
      remove();
      remove = () => {};
    });

    test("a text ask holds Proceed disabled until the text is typed exactly", () => {
      remove = installStandInVocabulary({ typedConfirmation: asks, safetyAnalysis: false });
      render(
        <QuerySafetyDialog
          isOpen
          query="wipe-prefix /App/"
          schemaContext=""
          databaseType={STAND_IN_TYPE}
          onClose={onClose}
          onProceed={onProceed}
        />,
      );

      const field = screen.getByLabelText("Type /App/ to confirm") as HTMLInputElement;
      expect(field.value).toBe("");
      expect(proceed().disabled).toBe(true);
      expect(proceed().className).toContain("opacity-50");
      for (const wrong of ["/app/", " /App/", "/App/ ", "/APP/"]) {
        fireEvent.change(field, { target: { value: wrong } });
        expect({ wrong, disabled: proceed().disabled }).toEqual({ wrong, disabled: true });
      }
      fireEvent.click(proceed());
      expect(onProceed).not.toHaveBeenCalled();

      fireEvent.change(field, { target: { value: "/App/" } });
      expect(proceed().disabled).toBe(false);
      expect(proceed().className).not.toContain("opacity-50");
      fireEvent.click(proceed());
      expect(onProceed).toHaveBeenCalledTimes(1);
    });

    test("draws the text to type with its whitespace kept", () => {
      remove = installStandInVocabulary({ typedConfirmation: asks, safetyAnalysis: false });
      render(
        <QuerySafetyDialog
          isOpen
          query="wipe-prefix  a"
          schemaContext=""
          databaseType={STAND_IN_TYPE}
          onClose={onClose}
          onProceed={onProceed}
        />,
      );

      const shown = screen.getByRole("alertdialog").querySelector("label span") as HTMLElement;
      expect(shown.textContent).toBe(" a");
      expect(shown.className).toContain("whitespace-pre-wrap");
      const field = screen.getByRole("textbox") as HTMLInputElement;
      fireEvent.change(field, { target: { value: "a" } });
      expect(proceed().disabled).toBe(true);
      fireEvent.change(field, { target: { value: " a" } });
      expect(proceed().disabled).toBe(false);
    });

    test("a reopened dialog starts empty, with Proceed disabled again", async () => {
      remove = installStandInVocabulary({ typedConfirmation: asks, safetyAnalysis: false });
      function Editor() {
        const [open, setOpen] = React.useState(false);
        return (
          <>
            <button onClick={() => setOpen(true)}>RUN</button>
            <QuerySafetyDialog
              isOpen={open}
              query="wipe-prefix /App/"
              schemaContext=""
              databaseType={STAND_IN_TYPE}
              onClose={() => setOpen(false)}
              onProceed={onProceed}
            />
          </>
        );
      }
      render(<Editor />);

      fireEvent.click(screen.getByRole("button", { name: "RUN" }));
      fireEvent.change(screen.getByLabelText("Type /App/ to confirm"), { target: { value: "/App/" } });
      expect(proceed().disabled).toBe(false);
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

      fireEvent.click(screen.getByRole("button", { name: "RUN" }));
      expect((screen.getByLabelText("Type /App/ to confirm") as HTMLInputElement).value).toBe("");
      expect(proceed().disabled).toBe(true);
      expect(onProceed).not.toHaveBeenCalled();
    });

    test("a different ask while the dialog is open starts its field empty", () => {
      remove = installStandInVocabulary({ typedConfirmation: asks, safetyAnalysis: false });
      const gate = (query: string) => (
        <QuerySafetyDialog
          isOpen
          query={query}
          schemaContext=""
          databaseType={STAND_IN_TYPE}
          onClose={onClose}
          onProceed={onProceed}
        />
      );
      const view = render(gate("wipe-prefix /App/"));
      fireEvent.change(screen.getByLabelText("Type /App/ to confirm"), { target: { value: "/App/" } });
      expect(proceed().disabled).toBe(false);

      // What was typed for one ask is never carried to another.
      view.rerender(gate("wipe-prefix  a"));
      expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("");
      expect(proceed().disabled).toBe(true);
    });

    test("a connection-name ask lists every target and asks for the connection's name", () => {
      remove = installStandInVocabulary({ typedConfirmation: asks, safetyAnalysis: false });
      render(
        <QuerySafetyDialog
          isOpen
          query="wipe-both /app/ /cfg/"
          schemaContext=""
          databaseType={STAND_IN_TYPE}
          connectionName="prod-etcd"
          onClose={onClose}
          onProceed={onProceed}
        />,
      );

      const dialog = screen.getByRole("alertdialog");
      expect(dialog.textContent).toContain("Targets");
      expect(Array.from(dialog.querySelectorAll("li")).map((item) => item.textContent)).toEqual([
        "/app/ (prefix)",
        "/cfg/ (prefix)",
      ]);
      const field = screen.getByLabelText("Type prod-etcd to confirm");
      expect(proceed().disabled).toBe(true);
      fireEvent.change(field, { target: { value: "Prod-etcd" } });
      expect(proceed().disabled).toBe(true);
      fireEvent.change(field, { target: { value: "prod-etcd" } });
      expect(proceed().disabled).toBe(false);
    });

    test.each<[string, string | undefined]>([
      ["no connectionName", undefined],
      ["an empty connectionName", ""],
    ])(
      "with %s, a connection-name ask shows the refusal in place of the field, and Proceed stays disabled",
      (_label, connectionName) => {
        remove = installStandInVocabulary({ typedConfirmation: asks, safetyAnalysis: false });
        render(
          <QuerySafetyDialog
            isOpen
            query="wipe-both /app/ /cfg/"
            schemaContext=""
            databaseType={STAND_IN_TYPE}
            connectionName={connectionName}
            onClose={onClose}
            onProceed={onProceed}
          />,
        );

        const dialog = screen.getByRole("alertdialog");
        expect(dialog.textContent).toContain(MISSING_NAME);
        expect(within(dialog).queryByRole("textbox")).toBeNull();
        // The targets are still named: they are what the refusal is about.
        expect(dialog.textContent).toContain("/cfg/ (prefix)");
        expect(proceed().disabled).toBe(true);
        fireEvent.click(proceed());
        expect(onProceed).not.toHaveBeenCalled();
      },
    );

    test("a name that disappears while the dialog is open takes Proceed back", () => {
      remove = installStandInVocabulary({ typedConfirmation: asks, safetyAnalysis: false });
      const gate = (connectionName: string) => (
        <QuerySafetyDialog
          isOpen
          query="wipe-both /app/ /cfg/"
          schemaContext=""
          databaseType={STAND_IN_TYPE}
          connectionName={connectionName}
          onClose={onClose}
          onProceed={onProceed}
        />
      );
      const view = render(gate("prod-etcd"));
      fireEvent.change(screen.getByLabelText("Type prod-etcd to confirm"), { target: { value: "prod-etcd" } });
      expect(proceed().disabled).toBe(false);

      view.rerender(gate(""));
      expect(screen.getByRole("alertdialog").textContent).toContain(MISSING_NAME);
      expect(proceed().disabled).toBe(true);
    });

    test("a text ask needs no connection name", () => {
      remove = installStandInVocabulary({ typedConfirmation: asks, safetyAnalysis: false });
      render(
        <QuerySafetyDialog
          isOpen
          query="wipe-prefix /App/"
          schemaContext=""
          databaseType={STAND_IN_TYPE}
          onClose={onClose}
          onProceed={onProceed}
        />,
      );

      expect(screen.getByLabelText("Type /App/ to confirm")).toBeTruthy();
      expect(screen.getByRole("alertdialog").textContent).not.toContain(MISSING_NAME);
    });

    test("a row that keeps its statements from the analysis posts nothing, calls no adapter, and says so", () => {
      remove = installStandInVocabulary({ safetyAnalysis: false });
      const fetchMock = mock(async () => createStreamResponse({ chunks: [JSON.stringify(SAFE_PAYLOAD)] }));
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      const onAnalyzeSafety = mock(async () => ({ ...SAFE_PAYLOAD, riskLevel: "safe" as const }));
      render(
        <QuerySafetyDialog
          isOpen
          query="wipe everything"
          schemaContext=""
          databaseType={STAND_IN_TYPE}
          onClose={onClose}
          onProceed={onProceed}
          onAnalyzeSafety={onAnalyzeSafety}
        />,
      );

      // The analysis would have been asked for while the dialog rendered: both calls start before its first await.
      expect(fetchMock).not.toHaveBeenCalled();
      expect(onAnalyzeSafety).not.toHaveBeenCalled();
      expect(screen.queryByText("Analyzing query safety...")).toBeNull();
      expect(screen.getByText(LOCAL_ONLY)).toBeTruthy();
      expect(
        screen.getByText(
          "This statement may change data, database objects, or permissions. Review the query before proceeding.",
        ),
      ).toBeTruthy();
      // The statement preview stays.
      expect(screen.getByRole("alertdialog").textContent).toContain("wipe everything");
      expect(proceed().disabled).toBe(false);
      fireEvent.click(proceed());
      expect(onProceed).toHaveBeenCalledTimes(1);
    });

    test("a row that asks for a typed value and allows the analysis gets both, and the field still holds Proceed", async () => {
      remove = installStandInVocabulary({ typedConfirmation: asks });
      const fetchMock = mock(async () => createStreamResponse({ chunks: [JSON.stringify(SAFE_PAYLOAD)] }));
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      render(
        <QuerySafetyDialog
          isOpen
          query="wipe-prefix /App/"
          schemaContext=""
          databaseType={STAND_IN_TYPE}
          onClose={onClose}
          onProceed={onProceed}
        />,
      );

      await waitFor(() => expect(screen.queryByText("Safe")).not.toBeNull());
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(screen.queryByText(LOCAL_ONLY)).toBeNull();
      expect(proceed().disabled).toBe(true);
      fireEvent.change(screen.getByLabelText("Type /App/ to confirm"), { target: { value: "/App/" } });
      expect(proceed().disabled).toBe(false);
    });

    test("an engine whose row declares neither field keeps today's dialog", async () => {
      const fetchMock = mock(async () => createStreamResponse({ chunks: [JSON.stringify(SAFE_PAYLOAD)] }));
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      render(
        <QuerySafetyDialog
          isOpen
          query="FLUSHALL"
          schemaContext=""
          databaseType="redis"
          connectionName="cache"
          onClose={onClose}
          onProceed={onProceed}
        />,
      );

      await waitFor(() => expect(screen.queryByText("Safe")).not.toBeNull());
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(screen.queryByText(LOCAL_ONLY)).toBeNull();
      expect(proceed().disabled).toBe(false);
    });
  });

  // etcd's own row (#1089, section 5.5 and E10), as the editor's gate meets it: guard.ts reads the text with the
  // provider's parser, so the dialog asks what the command really is.
  describe("etcd's row", () => {
    const MISSING_NAME =
      "This statement is confirmed by typing the connection's name, which this editor did not provide, so it cannot run from here.";
    const LOCAL_ONLY =
      "This editor checked the statement itself: statements for this engine are not sent to an AI provider for a risk analysis.";
    const proceed = () => screen.getByRole("button", { name: "Execute Query" }) as HTMLButtonElement;

    test("a prefix delete holds Proceed disabled on /app/ and enables it on /App/, the prefix as typed", () => {
      render(
        <QuerySafetyDialog
          isOpen
          query="del /App/ --prefix"
          schemaContext=""
          databaseType="etcd"
          connectionName="prod-etcd"
          onClose={onClose}
          onProceed={onProceed}
        />,
      );

      const field = screen.getByLabelText("Type /App/ to confirm") as HTMLInputElement;
      fireEvent.change(field, { target: { value: "/app/" } });
      expect(proceed().disabled).toBe(true);
      fireEvent.change(field, { target: { value: "/App/" } });
      expect(proceed().disabled).toBe(false);
    });

    test("a reopened dialog starts empty, with Proceed disabled again", async () => {
      function Editor() {
        const [open, setOpen] = React.useState(false);
        return (
          <>
            <button onClick={() => setOpen(true)}>RUN</button>
            <QuerySafetyDialog
              isOpen={open}
              query="del /App/ --prefix"
              schemaContext=""
              databaseType="etcd"
              connectionName="prod-etcd"
              onClose={() => setOpen(false)}
              onProceed={onProceed}
            />
          </>
        );
      }
      render(<Editor />);

      fireEvent.click(screen.getByRole("button", { name: "RUN" }));
      fireEvent.change(screen.getByLabelText("Type /App/ to confirm"), { target: { value: "/App/" } });
      expect(proceed().disabled).toBe(false);
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

      fireEvent.click(screen.getByRole("button", { name: "RUN" }));
      expect((screen.getByLabelText("Type /App/ to confirm") as HTMLInputElement).value).toBe("");
      expect(proceed().disabled).toBe(true);
    });

    test.each<[string, string | undefined]>([
      ["no connectionName", undefined],
      ["an empty connectionName", ""],
    ])(
      "a txn with two destructive targets and %s shows the refusal, with Proceed disabled",
      (_label, connectionName) => {
        expect(() =>
          render(
            <QuerySafetyDialog
              isOpen
              query={"txn\n\ndel /app/ --prefix\ndel /cfg/ --prefix\n\n"}
              schemaContext=""
              databaseType="etcd"
              connectionName={connectionName}
              onClose={onClose}
              onProceed={onProceed}
            />,
          ),
        ).not.toThrow();

        const dialog = screen.getByRole("alertdialog");
        expect(dialog.textContent).toContain(MISSING_NAME);
        expect(within(dialog).queryByRole("textbox")).toBeNull();
        expect(Array.from(dialog.querySelectorAll("li")).map((item) => item.textContent)).toEqual([
          "/app/ (prefix)",
          "/cfg/ (prefix)",
        ]);
        expect(proceed().disabled).toBe(true);
      },
    );

    test("no etcd statement is posted for an AI analysis, a put's value included (E10)", () => {
      const fetchMock = mock(async () => createStreamResponse({ chunks: [JSON.stringify(SAFE_PAYLOAD)] }));
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      const onAnalyzeSafety = mock(async () => ({ ...SAFE_PAYLOAD, riskLevel: "safe" as const }));
      render(
        <QuerySafetyDialog
          isOpen
          query="put /app/token s3cr3t-value"
          schemaContext=""
          databaseType="etcd"
          connectionName="prod-etcd"
          onClose={onClose}
          onProceed={onProceed}
          onAnalyzeSafety={onAnalyzeSafety}
        />,
      );

      expect(fetchMock).not.toHaveBeenCalled();
      expect(onAnalyzeSafety).not.toHaveBeenCalled();
      expect(screen.getByText(LOCAL_ONLY)).toBeTruthy();
      // A single-key write asks one click and no typed text (#1089 5.1.3).
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(proceed().disabled).toBe(false);
    });
  });
});

describe("isDangerousQuery", () => {
  // A procedural body is one statement to the runner since #1312, and its own keyword is
  // BEGIN or CREATE. The writes inside it still ask, as they did when the splitter cut them.
  test("a write inside a procedural body still asks", () => {
    expect(isDangerousQuery("BEGIN x := 1; DELETE FROM emp; END;", "oracle")).toBe(true);
    expect(isDangerousQuery("CREATE TRIGGER t AFTER INSERT ON a BEGIN SELECT 1; DELETE FROM b; END", "sqlite")).toBe(
      true,
    );
    expect(isDangerousQuery("BEGIN x := 1; SELECT 1 INTO y FROM dual; END;", "oracle")).toBe(false);
  });

  // The block's FIRST statement is the write, so the fragment the gate reads starts with
  // the block's own word. Before #1312 Oracle refused that fragment; now the block runs.
  test.each([
    ["oracle", "BEGIN DELETE FROM emp; END;"],
    ["oracle", "BEGIN IF 1=1 THEN DELETE FROM emp; END IF; END;"],
    ["oracle", "DECLARE v NUMBER; BEGIN DELETE FROM emp; END;"],
    ["oracle", "BEGIN NULL; EXCEPTION WHEN OTHERS THEN DROP TABLE t; END;"],
    ["oracle", "<<outer>> BEGIN TRUNCATE TABLE t; END outer;"],
    ["mssql", "IF @@ROWCOUNT > 0 DELETE FROM t"],
    ["mssql", "DECLARE @n INT = 1; WHILE @n > 0 BEGIN DELETE TOP (1) FROM t; SET @n = 0; END"],
  ] as const)("a write that opens a block asks on %s: %s", (type, sql) => {
    expect(isDangerousQuery(sql, type)).toBe(true);
  });

  test.each([
    "BEGIN EXECUTE IMMEDIATE 'DROP TABLE t PURGE'; EXCEPTION WHEN OTHERS THEN IF SQLCODE != -942 THEN RAISE; END IF; END;",
    "BEGIN EXECUTE IMMEDIATE 'TRUNCATE TABLE t'; END;",
    "DECLARE c INTEGER := DBMS_SQL.OPEN_CURSOR; BEGIN DBMS_SQL.PARSE(c, 'DROP TABLE t', DBMS_SQL.NATIVE); END;",
  ])("dynamic SQL in a block asks, its text being a literal the gate cannot read: %s", (sql) => {
    expect(isDangerousQuery(sql, "oracle")).toBe(true);
  });

  test("a variable or a FOR UPDATE lock clause named like a write does not ask", () => {
    expect(isDangerousQuery("DECLARE @alter INT = 1; SELECT @alter", "mssql")).toBe(false);
    expect(isDangerousQuery("DECLARE @drop INT = 1, @update INT = 2, @delete INT = 3; SELECT @drop", "mssql")).toBe(
      false,
    );
    expect(
      isDangerousQuery("DECLARE CURSOR c IS SELECT id FROM emp FOR UPDATE; BEGIN OPEN c; CLOSE c; END;", "oracle"),
    ).toBe(false);
    // The exception names only those two shapes: a real write after them still asks.
    expect(isDangerousQuery("DECLARE @alter INT = 1; IF @alter = 1 DELETE FROM t", "mssql")).toBe(true);
    expect(isDangerousQuery("BEGIN SELECT 1 INTO x FROM t FOR UPDATE; UPDATE t SET a = 1; END;", "oracle")).toBe(true);
  });

  test("a block that only reads, or a word inside a literal, does not ask", () => {
    expect(isDangerousQuery("BEGIN SELECT 'delete' INTO x FROM dual; END;", "oracle")).toBe(false);
    expect(isDangerousQuery("IF @x > 0 SELECT 1", "mssql")).toBe(false);
    // A procedure call cannot be read into: what it does is the server's, as before.
    expect(isDangerousQuery("EXEC sp_cleanup", "mssql")).toBe(false);
  });

  test("a write after a separator line asks", () => {
    expect(isDangerousQuery("SELECT 1\nGO\nDROP TABLE t", "mssql")).toBe(true);
    expect(isDangerousQuery("SELECT 1 FROM dual\n/\nDROP TABLE t", "oracle")).toBe(true);
  });

  test("detects dangerous DML and DDL statements", () => {
    expect(isDangerousQuery("DELETE FROM users")).toBe(true);
    expect(isDangerousQuery("DROP TABLE users")).toBe(true);
    expect(isDangerousQuery("ALTER TABLE users ADD COLUMN x int")).toBe(true);
    expect(isDangerousQuery("GRANT SELECT ON users TO analyst")).toBe(true);
  });

  test("detects UPDATE/DELETE without WHERE as dangerous", () => {
    expect(isDangerousQuery("UPDATE users SET active = false")).toBe(true);
    expect(isDangerousQuery("DELETE FROM sessions")).toBe(true);
  });

  test("allows read-only queries", () => {
    expect(isDangerousQuery("SELECT * FROM users")).toBe(false);
    expect(isDangerousQuery("WITH cte AS (SELECT 1) SELECT * FROM cte")).toBe(false);
  });

  // ── A comment cannot hide the statement (#294) ───────────────────────────

  /**
   * The predicate used to re-derive the leading-keyword test with its own anchored
   * patterns (`/^\s*DROP\b/i`, …), which tolerate whitespace but not a comment. So
   * writing a note above a destructive statement - the most ordinary habit there is
   * - skipped the confirmation dialog entirely on both execution paths.
   */
  test.each<[string, string]>([
    ["a line comment", "-- cleanup\nDROP TABLE users"],
    ["a block comment", "/* nightly */ TRUNCATE TABLE audit"],
    ["stacked comments", "-- one\n/* two */\n-- three\nDELETE FROM sessions"],
    ["a MySQL hash comment", "# note\nDELETE FROM sessions"],
    ["an indented comment", "   -- note\n   ALTER TABLE users ADD COLUMN x int"],
    ["a comment above GRANT", "-- audit\nGRANT SELECT ON users TO analyst"],
    ["a comment above REVOKE", "/* audit */ REVOKE SELECT ON users FROM analyst"],
    ["a comment above UPDATE", "-- fix\nUPDATE users SET admin = true"],
  ])("prompts for a destructive statement behind %s", (_label, query) => {
    expect(isDangerousQuery(query)).toBe(true);
  });

  test.each<[string, string]>([
    ["a plain read", "SELECT * FROM users"],
    ["a read behind a comment", "-- daily report\nSELECT * FROM users"],
    ["a read whose comment names DROP", "SELECT * FROM t -- DROP TABLE users"],
    ["a read whose comment names UPDATE ... SET", "SELECT * FROM t /* UPDATE t SET x = 1 */"],
    ["a read quoting UPDATE ... SET in a string", "SELECT note FROM logs WHERE note = 'UPDATE t SET x = 1'"],
    ["a read of a column named UPDATE", 'SELECT "UPDATE" FROM audit'],
  ])("never prompts for %s", (_label, query) => {
    expect(isDangerousQuery(query)).toBe(false);
  });

  // ── Writes a read-shaped statement carries ───────────────────────────────

  /**
   * The `UPDATE … SET` probe is deliberately NOT anchored to the statement's own
   * keyword, unlike the vocabulary test above.
   *
   * PostgreSQL's data-modifying CTE is OPERATED by its `SELECT` - which is the
   * honest answer, and the one the query limiter needs to avoid bounding the rows a
   * write commits (#287) - so anchoring this probe too would take the last human
   * check away from a statement that really does write. The probe reads the
   * statement's CODE (`findCodeWord`), so the cost of keeping it unanchored is no
   * longer a prompt on every read that merely mentions both words: the two string
   * and comment cases above used to prompt and now do not.
   */
  test("prompts for a write hidden inside a read-shaped statement", () => {
    expect(isDangerousQuery("WITH moved AS (UPDATE t SET a = 1 RETURNING *) SELECT * FROM moved")).toBe(true);
  });

  /**
   * `DELETE`, `MERGE` and `INSERT` are the rest of the data-modifying set the
   * `UPDATE … SET` probe above already covers for `UPDATE` (#1862). They count as
   * the first word of a CTE body, or as the keyword that operates a body opening
   * with `WITH`. The statement need not lead with `WITH`. The same words inside a
   * string or a comment do not ask, and a plain `WITH … SELECT` does not either.
   * CockroachDB is the postgres type-id, so it shares the grammar.
   */
  test.each<[string, string]>([
    ["a DELETE", "WITH d AS (DELETE FROM users RETURNING *) SELECT count(*) FROM d"],
    [
      "a MERGE that deletes",
      "WITH m AS (MERGE INTO users u USING (SELECT 1 id) s ON u.id=s.id WHEN MATCHED THEN DELETE RETURNING u.id) SELECT * FROM m",
    ],
    ["an INSERT", "WITH i AS (INSERT INTO users(id) VALUES (1) RETURNING id) SELECT * FROM i"],
    ["a nested WITH that deletes", "WITH x AS (WITH y AS (SELECT 1) DELETE FROM t RETURNING *) SELECT * FROM x"],
    [
      "a nested WITH that inserts",
      "WITH x AS (WITH y AS (SELECT 1) INSERT INTO t VALUES (1) RETURNING *) SELECT * FROM x",
    ],
    ["a parenthesised WITH that deletes", "(WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d)"],
    ["a CREATE TABLE whose query deletes", "CREATE TABLE t2 AS WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d"],
  ])("prompts for a data-modifying CTE that carries %s", (_label, query) => {
    expect(isDangerousQuery(query, "postgres")).toBe(true);
  });

  test("prompts for a data-modifying CTE on cockroachdb, which shares the PostgreSQL grammar", () => {
    expect(isDangerousQuery("WITH d AS (DELETE FROM users RETURNING *) SELECT count(*) FROM d", "postgres")).toBe(true);
  });

  test.each<[string, string]>([
    ["DELETE inside a string", "WITH d AS (SELECT 'DELETE FROM users') SELECT count(*) FROM d"],
    [
      "MERGE and DELETE inside a comment",
      "WITH m AS (SELECT 1 /* MERGE INTO users WHEN MATCHED THEN DELETE */) SELECT * FROM m",
    ],
    ["INSERT inside a line comment", "WITH i AS (SELECT 1) SELECT * FROM i -- INSERT INTO users VALUES (1)"],
  ])("does not prompt for a WITH that only names %s", (_label, query) => {
    expect(isDangerousQuery(query, "postgres")).toBe(false);
  });

  test("does not prompt for a plain WITH … SELECT", () => {
    expect(isDangerousQuery("WITH cte AS (SELECT 1) SELECT * FROM cte", "postgres")).toBe(false);
    expect(isDangerousQuery("WITH x AS (WITH y AS (SELECT 1) SELECT * FROM y) SELECT * FROM x", "postgres")).toBe(
      false,
    );
    expect(isDangerousQuery("(WITH d AS (SELECT 1) SELECT * FROM d)", "postgres")).toBe(false);
    expect(isDangerousQuery("CREATE TABLE t2 AS WITH d AS (SELECT 1) SELECT * FROM d", "postgres")).toBe(false);
  });

  // DELETE, INSERT and MERGE are non-reserved, so a name spelled that way is not a write.
  test.each<[string, string]>([
    ["merge", "WITH a AS (SELECT merge FROM audit) SELECT * FROM a"],
    ["delete", "WITH a AS (SELECT delete FROM audit) SELECT * FROM a"],
    ["insert", "WITH a AS (SELECT insert FROM audit) SELECT * FROM a"],
    ["merge in a MATERIALIZED CTE", "WITH a AS MATERIALIZED (SELECT merge FROM audit) SELECT * FROM a"],
    ["delete in a NOT MATERIALIZED CTE", "WITH a AS NOT MATERIALIZED (SELECT delete FROM audit) SELECT * FROM a"],
    ["merge", "WITH merge AS (SELECT 1 FROM audit) SELECT * FROM merge"],
    ["delete", "WITH delete AS (SELECT 1 FROM audit) SELECT * FROM delete"],
    ["insert", "WITH insert AS (SELECT 1 FROM audit) SELECT * FROM insert"],
    ["merge in a column list", "WITH a (merge) AS (SELECT 1) SELECT * FROM a"],
    ["merge aliased as delete", "WITH a AS (SELECT merge AS delete FROM audit) SELECT * FROM a"],
    ["delete inside a nested WITH", "WITH x AS (WITH y AS (SELECT delete FROM audit) SELECT * FROM y) SELECT * FROM x"],
    ["delete in a parenthesised WITH", "(WITH a AS (SELECT delete FROM audit) SELECT * FROM a)"],
    ["delete in a CREATE TABLE AS WITH", "CREATE TABLE t2 AS WITH a AS (SELECT delete FROM audit) SELECT * FROM a"],
  ])("does not prompt for a column or CTE named %s", (_label, query) => {
    expect(isDangerousQuery(query, "postgres")).toBe(false);
  });

  test.each<[string, string]>([
    [
      "DELETE after MATERIALIZED",
      "WITH d AS /* hint */ MATERIALIZED /* body */ (/* open */ DELETE FROM users RETURNING *) SELECT count(*) FROM d",
    ],
    [
      "INSERT after NOT MATERIALIZED",
      "WITH i AS NOT MATERIALIZED (INSERT INTO users(id) VALUES (1) RETURNING id) SELECT * FROM i",
    ],
    [
      "MERGE after MATERIALIZED",
      "WITH m AS MATERIALIZED (MERGE INTO users u USING (SELECT 1 id) s ON u.id=s.id WHEN MATCHED THEN DELETE RETURNING u.id) SELECT * FROM m",
    ],
    [
      "a later DELETE",
      "WITH a AS (SELECT merge FROM audit), d AS MATERIALIZED (DELETE FROM users RETURNING *) SELECT * FROM d",
    ],
  ])("prompts for a data-modifying CTE that opens with %s", (_label, query) => {
    expect(isDangerousQuery(query, "postgres")).toBe(true);
  });

  test("prompts for a destructive statement a CTE list only precedes", () => {
    expect(isDangerousQuery("WITH x AS (SELECT id FROM t) DELETE FROM t USING x WHERE t.id = x.id")).toBe(true);
  });

  /**
   * PostgreSQL executes the statement under `EXPLAIN ANALYZE`, in the legacy spelling and in a parenthesised
   * option list. The operative keyword is `EXPLAIN`, so the gate reads the statement that remains once the
   * options are stripped (#1863). `ANALYZE` is off only for a boolean false (`false`, `off`, `no`, `0` and their
   * accepted prefixes) or an integer literal of value 0, and so is a plain `EXPLAIN`. `0x1`, `0b1`, `0o1` and `0_1`
   * are the integer 1, so they execute.
   * CockroachDB is the postgres type-id and shares the grammar. A dialect that does not set
   * `explainExecutesWithAnalyze` is unchanged: MySQL's `EXPLAIN ANALYZE` is outside this row.
   */
  test.each<[string, string]>([
    ["a DELETE", "EXPLAIN ANALYZE DELETE FROM users"],
    ["a DROP TABLE", "EXPLAIN ANALYZE DROP TABLE users"],
    ["an UPDATE under a parenthesised option list", "EXPLAIN (ANALYZE, BUFFERS) UPDATE users SET id = 0"],
    ["a DELETE under ANALYZE VERBOSE", "EXPLAIN ANALYZE VERBOSE DELETE FROM users"],
    ["the British ANALYSE spelling", "EXPLAIN ANALYSE DELETE FROM users"],
    ["ANALYZE with no space before the option list", "EXPLAIN(ANALYZE)DELETE FROM users"],
    ["ANALYZE written in any case", "explain analyze delete from users"],
    ["a comment between EXPLAIN and ANALYZE", "EXPLAIN /* plan */ ANALYZE DELETE FROM users"],
    ["a note above the EXPLAIN", "-- profile\nEXPLAIN ANALYZE DELETE FROM users"],
    ["ANALYZE after other options", "EXPLAIN (BUFFERS, ANALYZE) DELETE FROM users"],
    ["ANALYZE true", "EXPLAIN (ANALYZE true) DELETE FROM users"],
    ["ANALYZE on", "EXPLAIN (ANALYZE on) DELETE FROM users"],
    ["ANALYZE 1", "EXPLAIN (ANALYZE 1) DELETE FROM users"],
    ["ANALYZE 0x1, a hexadecimal 1", "EXPLAIN (ANALYZE 0x1) DELETE FROM users"],
    ["ANALYZE 0b1, a binary 1", "EXPLAIN (ANALYZE 0b1) DELETE FROM users"],
    ["ANALYZE 0o1, an octal 1", "EXPLAIN (ANALYZE 0o1) DELETE FROM users"],
    ["ANALYZE 0_1, a decimal 1 with a separator", "EXPLAIN (ANALYZE 0_1) DELETE FROM users"],
    ["ANALYZE 0X1", "EXPLAIN (ANALYZE 0X1) DELETE FROM users"],
    ["ANALYZE 0B1", "EXPLAIN (ANALYZE 0B1) DELETE FROM users"],
    ["ANALYZE 0O1", "EXPLAIN (ANALYZE 0O1) DELETE FROM users"],
    ["ANALYZE 0x_1", "EXPLAIN (ANALYZE 0x_1) DELETE FROM users"],
    ["ANALYZE 0o_1", "EXPLAIN (ANALYZE 0o_1) DELETE FROM users"],
    ["ANALYZE 0b_1", "EXPLAIN (ANALYZE 0b_1) DELETE FROM users"],
    ["ANALYZE 0x10", "EXPLAIN (ANALYZE 0x10) DELETE FROM users"],
    ["ANALYZE 2", "EXPLAIN (ANALYZE 2) DELETE FROM users"],
    ["ANALYZE +1", "EXPLAIN (ANALYZE +1) DELETE FROM users"],
    ["ANALYZE -1", "EXPLAIN (ANALYZE -1) DELETE FROM users"],
    ["ANALYZE +0x1", "EXPLAIN (ANALYZE +0x1) DELETE FROM users"],
    ["ANALYZE 0.0, a float rather than the integer 0", "EXPLAIN (ANALYZE 0.0) DELETE FROM users"],
    ["ANALYZE 0e0", "EXPLAIN (ANALYZE 0e0) DELETE FROM users"],
    ["ANALYZE 0e+1", "EXPLAIN (ANALYZE 0e+1) DELETE FROM users"],
    ["ANALYZE 0e+", "EXPLAIN (ANALYZE 0e+) DELETE FROM users"],
    ["ANALYZE 0e-", "EXPLAIN (ANALYZE 0e-) DELETE FROM users"],
    ["ANALYZE 0x, which is not an integer", "EXPLAIN (ANALYZE 0x) DELETE FROM users"],
    ["ANALYZE 0x_", "EXPLAIN (ANALYZE 0x_) DELETE FROM users"],
    ["ANALYZE 0o", "EXPLAIN (ANALYZE 0o) DELETE FROM users"],
    ["ANALYZE 0b", "EXPLAIN (ANALYZE 0b) DELETE FROM users"],
    ["ANALYZE 0b2, trailing junk on a binary literal", "EXPLAIN (ANALYZE 0b2) DELETE FROM users"],
    ["ANALYZE 0x1g, trailing junk", "EXPLAIN (ANALYZE 0x1g) DELETE FROM users"],
    ["ANALYZE 0.1a", "EXPLAIN (ANALYZE 0.1a) DELETE FROM users"],
    ["ANALYZE 1e2a", "EXPLAIN (ANALYZE 1e2a) DELETE FROM users"],
    ["ANALYZE falsehood, which is not the boolean", "EXPLAIN (ANALYZE falsehood) DELETE FROM users"],
    ["ANALYZE note, which is not the boolean", "EXPLAIN (ANALYZE note) DELETE FROM users"],
    ["ANALYZE offside", "EXPLAIN (ANALYZE offside) DELETE FROM users"],
    ["a bare o, which is not a unique prefix", "EXPLAIN (ANALYZE o) DELETE FROM users"],
    ["ANALYZE yes", "EXPLAIN (ANALYZE yes) DELETE FROM users"],
    ["ANALYZE t, a prefix of true", "EXPLAIN (ANALYZE t) DELETE FROM users"],
    ["a sign that is not followed by a number", "EXPLAIN (ANALYZE +false) DELETE FROM users"],
    ["a sign with no number after it", "EXPLAIN (ANALYZE +) DELETE FROM users"],
    ["ANALYZE 'true'", "EXPLAIN (ANALYZE 'true') DELETE FROM users"],
    ["a parenthesised ANALYSE", "EXPLAIN (ANALYSE, VERBOSE) DROP TABLE users"],
    ["FORMAT before ANALYZE", "EXPLAIN (FORMAT JSON, ANALYZE) DELETE FROM users"],
    ["a data-modifying CTE under the EXPLAIN", "EXPLAIN ANALYZE WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d"],
    ["a nested EXPLAIN ANALYZE", "EXPLAIN ANALYZE EXPLAIN ANALYZE DELETE FROM users"],
    ["a DELETE in a later statement", "EXPLAIN ANALYZE SELECT 1; DELETE FROM users"],
    ["a ) inside an option string, which does not close the list", "EXPLAIN (ANALYZE ')') DELETE FROM users"],
    ["an equals sign, which is not the off spelling", "EXPLAIN (ANALYZE = false) DELETE FROM users"],
    ["an off value that is only a comment", "EXPLAIN (ANALYZE /* false */) DELETE FROM users"],
    ["ANALYZE on after an ANALYZE off", "EXPLAIN (ANALYZE false, ANALYZE) DELETE FROM users"],
    ["a quoted name where a boolean would be", 'EXPLAIN (ANALYZE "off") DELETE FROM users'],
  ])("prompts for EXPLAIN ANALYZE of %s", (_label, query) => {
    expect(isDangerousQuery(query, "postgres")).toBe(true);
  });

  test("prompts for EXPLAIN ANALYZE on cockroachdb, which shares the PostgreSQL grammar", () => {
    expect(isDangerousQuery("EXPLAIN ANALYZE DELETE FROM users", "postgres")).toBe(true);
    expect(isDangerousQuery("EXPLAIN ANALYZE DROP TABLE users", "postgres")).toBe(true);
  });

  test.each<[string, string]>([
    ["ANALYZE false", "EXPLAIN (ANALYZE false) DELETE FROM users"],
    ["ANALYZE off", "EXPLAIN (ANALYZE off) DELETE FROM users"],
    ["ANALYZE no", "EXPLAIN (ANALYZE no) DELETE FROM users"],
    ["ANALYZE 0", "EXPLAIN (ANALYZE 0) DELETE FROM users"],
    ["ANALYZE 'false'", "EXPLAIN (ANALYZE 'false') DELETE FROM users"],
    ["ANALYZE 'no'", "EXPLAIN (ANALYZE 'no') DELETE FROM users"],
    ["ANALYZE '0'", "EXPLAIN (ANALYZE '0') DELETE FROM users"],
    ["ANALYZE f, a prefix of false", "EXPLAIN (ANALYZE f) DELETE FROM users"],
    ["ANALYZE n, a prefix of no", "EXPLAIN (ANALYZE n) DELETE FROM users"],
    ["ANALYZE of, a prefix of off", "EXPLAIN (ANALYZE of) DELETE FROM users"],
    ["ANALYZE 00", "EXPLAIN (ANALYZE 00) DELETE FROM users"],
    ["ANALYZE 0x0", "EXPLAIN (ANALYZE 0x0) DELETE FROM users"],
    ["ANALYZE 0b0", "EXPLAIN (ANALYZE 0b0) DELETE FROM users"],
    ["ANALYZE 0o0", "EXPLAIN (ANALYZE 0o0) DELETE FROM users"],
    ["ANALYZE 0_0", "EXPLAIN (ANALYZE 0_0) DELETE FROM users"],
    ["ANALYZE 0X0", "EXPLAIN (ANALYZE 0X0) DELETE FROM users"],
    ["ANALYZE 0x_0", "EXPLAIN (ANALYZE 0x_0) DELETE FROM users"],
    ["ANALYZE +0", "EXPLAIN (ANALYZE +0) DELETE FROM users"],
    ["ANALYZE -0", "EXPLAIN (ANALYZE -0) DELETE FROM users"],
    ["ANALYZE +0x0", "EXPLAIN (ANALYZE +0x0) DELETE FROM users"],
    ["ANALYZE 0.., the integer 0 with the range operator given back", "EXPLAIN (ANALYZE 0..) DELETE FROM users"],
    ["a plain EXPLAIN of a DELETE", "EXPLAIN DELETE FROM users"],
    ["a plain EXPLAIN of an UPDATE … SET", "EXPLAIN UPDATE users SET id = 0"],
    ["ANALYZE false around an UPDATE … SET", "EXPLAIN (ANALYZE false) UPDATE users SET id = 0"],
    ["EXPLAIN ANALYZE of a SELECT", "EXPLAIN ANALYZE SELECT 1"],
    ["EXPLAIN VERBOSE, which does not execute", "EXPLAIN VERBOSE DELETE FROM users"],
    ["a parenthesised list with no ANALYZE", "EXPLAIN (BUFFERS) DELETE FROM users"],
    ["FORMAT JSON and no ANALYZE", "EXPLAIN (FORMAT JSON) DELETE FROM users"],
    ["ANALYZE only inside a comment", "EXPLAIN /* ANALYZE */ DELETE FROM users"],
    ["a nested comment hiding ANALYZE", "EXPLAIN /* outer /* ANALYZE */ still */ DELETE FROM users"],
    ["ANALYZE commented out inside the option list", "EXPLAIN (/* ANALYZE */ VERBOSE) DELETE FROM users"],
    ["DROP inside the explained SELECT's string", "EXPLAIN ANALYZE SELECT 'DROP TABLE users'"],
    ["DELETE inside a comment of the explained SELECT", "EXPLAIN ANALYZE SELECT 1 /* DELETE FROM users */"],
    ["ANALYZE written as a string, not an option", "EXPLAIN 'ANALYZE DELETE FROM users'"],
    ["the option name written as a string", "EXPLAIN ('ANALYZE') DELETE FROM users"],
    ["an unclosed option list", "EXPLAIN (ANALYZE DELETE FROM users"],
    ["ANALYZE with no statement after it", "EXPLAIN ANALYZE"],
    ["a DO block that is only planned", "EXPLAIN DO $$ BEGIN DELETE FROM t; END $$"],
    ["ANALYZE false around a DO block", "EXPLAIN (ANALYZE false) DO $$ BEGIN DELETE FROM t; END $$"],
    ["a nested EXPLAIN that does not analyze", "EXPLAIN ANALYZE EXPLAIN DELETE FROM users"],
  ])("does not prompt for %s", (_label, query) => {
    expect(isDangerousQuery(query, "postgres")).toBe(false);
  });

  test("does not prompt for EXPLAIN ANALYZE on a dialect whose EXPLAIN does not execute", () => {
    expect(isDangerousQuery("EXPLAIN ANALYZE DELETE FROM users", "mysql")).toBe(false);
    expect(isDangerousQuery("EXPLAIN ANALYZE DELETE FROM users")).toBe(false);
  });

  test("prompts for a DO block EXPLAIN ANALYZE will execute", () => {
    expect(isDangerousQuery("EXPLAIN ANALYZE DO $$ BEGIN DELETE FROM t; END $$", "postgres")).toBe(true);
  });

  // ── Nothing to read ─────────────────────────────────────────────────────

  test.each<[string, string]>([
    ["empty text", ""],
    ["whitespace only", "   \n"],
    ["a comment only", "-- just a note"],
    ["a parenthesised read", "(SELECT 1)"],
  ])("does not prompt for %s, which is not a statement", (_label, query) => {
    expect(isDangerousQuery(query)).toBe(false);
  });

  /**
   * A `WITH` whose list never closes cannot be TYPED, so the destructive keyword
   * inside it is not reported. No dialect accepts the text either, so what the
   * server receives is a syntax error rather than a dropped table - pinned so the
   * gap stays a decision.
   *
   * This is the boundary of #297's rule, which is about text no reader can RESOLVE:
   * here every character was read, and the shape it spells is an incomplete
   * statement rather than a run hiding what is written inside it. The same keyword
   * inside a list that DOES close asks (#1862). This one does not, because the list
   * cannot be crossed and the probe refuses to guess.
   */
  test("does not prompt when the statement's shape cannot be typed", () => {
    expect(isDangerousQuery("WITH t AS (DELETE FROM x")).toBe(false);
  });

  /**
   * Answers pinned so a regression is silence, and so `docs/editor/query-optimization.md`
   * cannot drift from them.
   *
   * A `DELETE`, `MERGE` or `INSERT` that opens a CTE body whose list can be read asks
   * (#1862), including a body that opens with `WITH` and a `WITH` that is not the
   * statement's first word. Those words stay out of the unanchored `UPDATE … SET`
   * pair: widening that pair would make every read whose code names one of them prompt.
   *
   * The multi-statement rows closed an older gap (S1): the predicate reads the SAME
   * fragments `/api/db/multi-query` will run, so a later `DROP` is answered by its
   * own fragment's keyword rather than by luck. A regression there is silence on a
   * script's second statement.
   */
  test.each<[string, string, boolean]>([
    ["a DELETE hidden in a CTE body", "WITH gone AS (DELETE FROM t RETURNING *) SELECT * FROM gone", true],
    [
      "a DELETE that operates a nested WITH",
      "WITH x AS (WITH y AS (SELECT 1) DELETE FROM t RETURNING *) SELECT * FROM x",
      true,
    ],
    [
      "an INSERT that operates a nested WITH",
      "WITH x AS (WITH y AS (SELECT 1) INSERT INTO t VALUES (1) RETURNING *) SELECT * FROM x",
      true,
    ],
    ["a parenthesised WITH that deletes", "(WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d)", true],
    [
      "a CREATE TABLE whose query deletes",
      "CREATE TABLE t2 AS WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d",
      true,
    ],
    ["a DROP after a leading SELECT", "SELECT 1; DROP TABLE users", true],
    ["an UPDATE after a leading SELECT", "SELECT 1;\nUPDATE t SET x = 1", true],
  ])("answers %s with %p", (_label, query, expected) => {
    expect(isDangerousQuery(query)).toBe(expected);
  });

  // ── Text no reader can resolve asks instead of staying silent (#297) ──────
  //
  // Every OTHER reader in `src/lib/sql/` errs toward not ACTING on text it cannot
  // resolve, and that is the safe direction for them: their mistake is a row bound
  // appended to a write, i.e. a partial commit. Here the costs are reversed - a
  // false prompt costs one click, silence costs an unconfirmed destructive
  // statement - so this predicate reads the span reader's `terminated: false` as
  // its own answer rather than discarding it.

  test("prompts for a write hidden behind an undeterminable literal", () => {
    // `'\'` closes the string under PostgreSQL's reading and continues it under
    // MySQL's, so `spans.ts` declines to guess and everything after the quote is
    // invisible to a reader walking code words. The write is the second statement
    // of a script node-postgres sends through the simple query protocol.
    expect(isDangerousQuery("SELECT '\\';\nUPDATE t SET x = 1")).toBe(true);
    // Not only the unanchored probe's vocabulary: a DROP written there was
    // invisible too, and this predicate never looked for it past the leading word.
    expect(isDangerousQuery("SELECT '\\';\nDROP TABLE users")).toBe(true);
  });

  test.each<[string, string]>([
    ["a literal that never closes", "SELECT 'unclosed FROM t"],
    ["a block comment that never closes", "SELECT 1 /* unclosed"],
    ["a dollar-quoted body that never closes", "SELECT $fn$ begin"],
    ["a bracket-quoted name that never closes", "SELECT [name FROM t"],
    ["a double-quoted name that never closes", 'SELECT "name FROM t'],
  ])("prompts for %s", (_label, query) => {
    expect(isDangerousQuery(query)).toBe(true);
  });

  /**
   * The cost of asking, bounded by assertion rather than by hope.
   *
   * The reason this predicate stayed silent was the false prompts the honest answer
   * buys: `spans.ts` reports an undeterminable literal for any closing quote behind
   * an ODD backslash run, and a legitimate PostgreSQL literal ending in a backslash
   * is exactly that shape. What must NOT happen is a prompt for every statement
   * that merely CONTAINS a backslash, which is what a text-level backslash test
   * would have produced.
   */
  test.each<[string, string]>([
    ["a backslash inside a literal", "SELECT 'a\\nb' FROM t"],
    ["a literal ending in a doubled backslash", "SELECT 'C:\\\\Users\\\\me' FROM files"],
    ["an escaped LIKE wildcard", "SELECT * FROM t WHERE p LIKE 'a\\_b'"],
    ["a backslash in a comment", "-- C:\\\nSELECT 1"],
  ])("never prompts for %s, whose runs all resolve", (_label, query) => {
    expect(isDangerousQuery(query)).toBe(false);
  });

  /**
   * The most frequent prompt this rule buys, named rather than left to be
   * discovered: `\'` is MySQL's OWN escape for an apostrophe, and `spans.ts` reports
   * a closing quote behind an odd backslash run as undeterminable for every dialect
   * whose grammar row does not declare `backslashAlwaysEscapes`. Only Databend's row
   * declares it; MySQL's is false, because `NO_BACKSLASH_ESCAPES` changes its reading
   * per session. So an everyday MySQL read asks, and naming MySQL does not narrow
   * it: this is the one cost the channel cannot resolve today.
   */
  test("prompts for a literal escaping its apostrophe with a backslash, under either dialect", () => {
    const everyday = "SELECT * FROM t WHERE name = 'it\\'s'";

    expect(isDangerousQuery(everyday, "mysql")).toBe(true);
    expect(isDangerousQuery(everyday, "postgres")).toBe(true);
  });

  /**
   * PostgreSQL reads `[…]` as a subscript, so none of these is unresolvable and an
   * everyday read does not ask. The rule was established from the manual (4.2.3
   * Subscripts, 4.2.12 Array Constructors, whose own example is
   * `SELECT ARRAY[[1,2],[3,4]]`) after the dialect was briefly left at the
   * compatibility NAME reading, which could not close a nested array or a key
   * carrying a `]` and therefore prompted on ordinary statements. A confirmation
   * the operator learns to click through protects nothing, so a false prompt on
   * everyday syntax is not the cheap direction it looks like.
   */
  test.each<[string, string]>([
    ["a nested array", "SELECT ARRAY[[1,2],[3,4]] AS a FROM t"],
    ["a subscript key holding a close bracket", "SELECT j['a]b'] FROM t"],
    ["a nested subscript", "SELECT t.data[idx[0]] FROM t"],
    ["an ordinary subscript and array literal", "SELECT a[1], ARRAY[1,2] FROM t"],
  ])("does not prompt for %s on PostgreSQL", (_label, query) => {
    expect(isDangerousQuery(query, "postgres")).toBe(false);
  });

  // The reading is a reading, not a licence: a subscript run that never closes is
  // still unresolvable, and a write inside one still asks.
  test("still prompts where a PostgreSQL subscript run does not close", () => {
    expect(isDangerousQuery("SELECT ARRAY[[1,2] AS a FROM t", "postgres")).toBe(true);
  });

  /**
   * The same class on SQLite, because the shared name reading honours SQL Server's
   * doubled `]` for it: the escape swallows the real closer, so the run never
   * terminates and the statement asks. SQLite rejects the text either way - recorded
   * in `docs/providers/sqlite.md` beside the bound that divergence already cost.
   */
  test("prompts for a SQLite name whose doubled bracket swallows its closer", () => {
    expect(isDangerousQuery("SELECT [a]] FROM t", "sqlite")).toBe(true);
  });

  /**
   * Both execution paths ask about whatever is in the editor, so this predicate is
   * handed MongoDB documents and Redis commands too - and the unresolvable-run rule
   * must not fire on them. Their text is not SQL, so a SQL span reader's verdict
   * about it is not evidence of anything: the escaped quote below closes perfectly
   * in JSON and in Redis's own argument parsing, and the dialog would have said
   * "part of this statement could not be read" about text that reads fine.
   *
   * The rule that keeps this honest is the one the repo already applies to
   * behaviour that differs by database: ask the single type-to-facts table
   * (`readsSqlText`), never a type test written here.
   */
  test("does not prompt for non-SQL query text whose escaped quote a SQL reader cannot resolve", () => {
    expect(isDangerousQuery('{"operation":"find","filter":{"msg":"say \\"hi\\""}}', "mongodb")).toBe(false);
    expect(isDangerousQuery('{"operation":"find","filter":{"msg":"hi"}}', "mongodb")).toBe(false);
    // A READ whose argument carries the same escaped quote. This case used to be
    // `SET k "a\"b"`, which the non-SQL vocabulary now prompts for on its own merits
    // (S8) - so the escaped quote is asserted through a command that asks for nothing.
    expect(isDangerousQuery('GETRANGE k "a\\"b" 0 1', "redis")).toBe(false);
  });

  // ── The non-SQL half of the vocabulary (S8) ──────────────────────────────
  //
  // Both execution paths ask this predicate about every connection, and for these two
  // types it answered false whatever the text said: a `FLUSHALL` and a `deleteMany`
  // reached the engine with no confirmation at all. What each command or operation
  // means, and which of them these two providers can actually dispatch, is pinned in
  // tests/unit/db/destructive-commands.test.ts; these rows pin that the GATE reads it.

  test.each<[string, "mongodb" | "redis", string]>([
    ["a MongoDB deleteMany", "mongodb", '{"collection":"users","operation":"deleteMany","filter":{}}'],
    ["a MongoDB updateMany", "mongodb", '{"collection":"u","operation":"updateMany","filter":{},"update":{}}'],
    ["a Redis FLUSHALL", "redis", "FLUSHALL"],
    ["a Redis DEL", "redis", "DEL session:1"],
    ["a Redis DEL in the JSON form", "redis", '{"command":"DEL","args":["session:1"]}'],
  ])("prompts for %s", (_label, type, query) => {
    expect(isDangerousQuery(query, type)).toBe(true);
  });

  test.each<[string, "mongodb" | "redis", string]>([
    ["a MongoDB find", "mongodb", '{"collection":"users","operation":"find","filter":{}}'],
    ["a MongoDB aggregate that only groups", "mongodb", '{"collection":"o","operation":"aggregate","pipeline":[]}'],
    ["a Redis SCAN", "redis", "SCAN 0 MATCH session:* COUNT 50"],
    ["a Redis HGETALL", "redis", "HGETALL user:1"],
  ])("does not prompt for %s", (_label, type, query) => {
    expect(isDangerousQuery(query, type)).toBe(false);
  });

  // An empty tab is not a command, and both call sites hand this predicate the buffer
  // as it stands - so the unreadable-asks rule must not fire on nothing.
  test.each<["mongodb" | "redis"]>([["mongodb"], ["redis"]])("does not prompt for an empty %s buffer", (type) => {
    expect(isDangerousQuery("", type)).toBe(false);
  });

  // Only the unresolvable-run half was narrowed. The keyword half still reads the
  // text it is given, whatever connection it is about to run on - not realistic
  // Mongo input, but it is what pins that the predicate was not switched off
  // wholesale for these two types.
  test("still prompts for a destructive keyword under a non-SQL type", () => {
    expect(isDangerousQuery("DROP TABLE users", "mongodb")).toBe(true);
  });

  // ── PromQL is never read as SQL (#1085, section 2) ───────────────────────
  //
  // A PromQL expression can start with a metric name, and the name is the server's data: a
  // recording rule or an exporter may legally call a metric `update`, `delete` or `drop`.
  // Read as SQL, the selector the tree runs for such a metric was a DELETE or an UPDATE, so
  // the dialog asked, and sent the text for AI analysis, before an expression whose only
  // destination is the provider's query endpoint, which cannot write. The capabilities are
  // the provider's own, so the text below is exactly what a click in the tree and "Generate
  // Query" put in the editor. Each negative is paired with the dialect-less SQL reading of
  // the same text, the grammar prometheus text used to be read under, which must still ask.

  const prometheusCapabilities = new PrometheusProvider({
    id: "prometheus-gate",
    name: "Prometheus",
    type: "prometheus",
    host: "localhost",
    createdAt: new Date(0),
  }).getCapabilities();

  test.each<[string]>([
    ["update"],
    ["delete"],
    ["drop"],
    ["alter"],
    ["truncate"],
    ["grant"],
    ["revoke"],
    ["Update"],
    ["DROP"],
  ])("does not prompt when the tree runs a metric named %s on prometheus", (name) => {
    const click = generateTableQuery([name], generatorEngine("prometheus"), prometheusCapabilities);
    const buffer = generateSelectQuery([name], [], generatorEngine("prometheus"), prometheusCapabilities);
    // The premise: the click runs the bare name, and both texts read as a write under SQL.
    expect(click).toBe(name);
    expect(isDangerousQuery(click)).toBe(true);
    expect(isDangerousQuery(buffer)).toBe(true);

    expect(isDangerousQuery(click, "prometheus")).toBe(false);
    expect(isDangerousQuery(buffer, "prometheus")).toBe(false);
  });

  test.each<[string, string]>([
    ["a selector with a matcher", 'delete{job="x"}'],
    ["a recording-rule name", "drop:rate5m"],
    ["a selector with an offset", "update offset 5m"],
    ["arithmetic on such a metric", "delete / 2"],
    ["label names that spell UPDATE ... SET", 'x{update="a", set="b"}'],
    ["a grouping by the same two labels", "sum by (update, set) (x)"],
  ])("does not prompt for %s on prometheus", (_label, query) => {
    expect(isDangerousQuery(query)).toBe(true);
    expect(isDangerousQuery(query, "prometheus")).toBe(false);
  });

  // The change is prometheus's own row, not a new order for every non-SQL type: the SQL
  // keyword test still reads a Redis buffer in front of the Redis vocabulary, as the
  // MongoDB row above pins for MongoDB.
  test("still prompts for a destructive keyword under redis", () => {
    expect(isDangerousQuery("DROP TABLE users", "redis")).toBe(true);
  });

  // ── InfluxQL is read by its own lexer, and what it refuses never runs (InfluxDB spec 5.7, A.11) ──
  //
  // The `influxdb` row decides alone: the browser-safe InfluxQL policy the provider runs reads the text, so a
  // regex holding `\/` and a backslash escape inside a string or an identifier, which a SQL span reader reads
  // as an unterminated quote, close where the server closes them and ask nothing. What the policy refuses is
  // refused by the row's `refuse` before the run, so the dialog is never shown for it; on 1.x and 2.x that
  // policy is the only boundary before `DROP DATABASE`.

  test.each<[string, string, boolean]>([
    ["a regex holding an escaped slash", String.raw`SELECT * FROM cpu WHERE host =~ /a\/b/`, false],
    ["a regex holding a quote", String.raw`SELECT * FROM cpu WHERE host =~ /it's/`, true],
    ["a backslash escape in a string", String.raw`SELECT * FROM cpu WHERE host = 'it\'s'`, true],
    ["a backslash escape in an identifier", String.raw`SELECT * FROM "we\"ird" WHERE time > now() - 1h`, true],
  ])("does not prompt for %s on influxdb, and the policy allows it", (_label, query, sqlAsks) => {
    // The premise: the SQL reading of the same text, where it differs, asks.
    expect(isDangerousQuery(query)).toBe(sqlAsks);
    expect(isDangerousQuery(query, "influxdb")).toBe(false);
    expect(statementRefusal(query, "influxdb")).toBeUndefined();
  });

  test("DROP DATABASE on influxdb is refused by the row's refuse before the run, alone or after a read", () => {
    expect(statementRefusal("DROP DATABASE x", "influxdb")).toBe(INFLUXQL_POLICY_SENTENCES.notARead("DROP"));
    expect(statementRefusal("SHOW DATABASES; DROP DATABASE x", "influxdb")).toBe(
      INFLUXQL_POLICY_SENTENCES.multipleStatements(1, 15),
    );
    // A `\r` ends a `--` comment and a line, so the `;` below is a separator the server reads, at line 2 column 1.
    expect(statementRefusal("SHOW DATABASES -- c\r; DROP DATABASE x", "influxdb")).toBe(
      INFLUXQL_POLICY_SENTENCES.multipleStatements(2, 1),
    );
  });

  test("65,537 bytes of text is refused on influxdb before the run, and 65,536 bytes is not", () => {
    const head = "SELECT * FROM cpu -- ";
    const over = head + "x".repeat(65_537 - head.length);
    // Three-byte characters, so the bound is counted in UTF-8 bytes and not in characters.
    const atBound = `${head} ${"\u20ac".repeat((65_536 - head.length - 1) / 3)}`;
    expect(new TextEncoder().encode(over).length).toBe(65_537);
    expect(new TextEncoder().encode(atBound).length).toBe(65_536);

    expect(statementRefusal(over, "influxdb")).toBe(
      "The statement is 65537 bytes in UTF-8, over the 65536-byte limit for this connection type. Shorten it to run it.",
    );
    expect(statementRefusal(atBound, "influxdb")).toBeUndefined();
  });

  // ── A request the tree writes only reads ─────────────────────────────────
  //
  // An object may legally be called `delete`, `drop` or `update`. On a package engine whose dialect row states request
  // templates and whose language's reader names no operation, the texts the tree writes for such an object, the request
  // a click runs and the one Generate Query opens, are requests naming the object as text, so the gate never asks. Each
  // negative is paired with the reading the same text met before a dialect named it, MongoDB's (the #427 class), which
  // finds no operation in a request and asks.

  test.each<[string]>([["delete"], ["drop"], ["update"], ["truncate"], ["DROP"]])(
    "does not prompt when the tree reads an object named %s on a package engine whose language names no operation",
    (name) => {
      const planted = plantedEditorEngine({ grantedLanguage: true });
      const row = planted.engine.client.editor.dialect;
      if (row === null || row.generators === null) throw new Error("the planted engine states no request templates");
      const { table, select } = row.generators;
      if (table.objectMember === null || select.objectMember === null) {
        throw new Error("the planted engine's request templates name no object member");
      }
      const click = generateTableQuery([name], planted.engine, planted.capabilities);
      const buffer = generateSelectQuery([name], [], planted.engine, planted.capabilities);
      // The premise: both texts are requests naming the object, and neither is a MongoDB command.
      expect(JSON.parse(click)[table.objectMember]).toBe(name);
      expect(JSON.parse(buffer)[select.objectMember]).toBe(name);
      expect(isDangerousQuery(click, "mongodb")).toBe(true);
      expect(isDangerousQuery(buffer, "mongodb")).toBe(true);

      expect(entryIsDangerousQuery(click, planted.engine)).toBe(false);
      expect(entryIsDangerousQuery(buffer, planted.engine)).toBe(false);
    },
  );

  // ── The dialect decides what the statement says (#292) ──────────────────
  //
  // This predicate is the last check before a destructive statement runs, and it
  // was reading `#` by a rule that belongs to PostgreSQL. On MySQL that rule let
  // a comment hide the `)` that closes a CTE body, so the reader reported the
  // `SELECT` inside the comment's reach and the `DELETE` after the list ran with
  // no confirmation at all. Both callers hold the active connection's type, so
  // the predicate is told which dialect it is reading.

  test("prompts for a DELETE a hash comment hid, once the dialect is named", () => {
    const query = "WITH t AS (\n  #- drop the ) SELECT here\n  SELECT id FROM logs\n) DELETE FROM users";

    expect(isDangerousQuery(query)).toBe(false);
    expect(isDangerousQuery(query, "mysql")).toBe(true);
  });

  // The other direction, which is why the dialect and not a blanket "a hash is a
  // comment" is the fix: in MySQL the write really is commented out and prompting
  // would be a false alarm, while in PostgreSQL those characters are an operator
  // and the write is the statement's own code.
  test("reads a write written after a hash as the dialect reads it", () => {
    const query = "SELECT 1 # UPDATE t SET x = 1";

    expect(isDangerousQuery(query, "mysql")).toBe(false);
    expect(isDangerousQuery(query, "postgres")).toBe(true);
  });

  test("a dialect changes nothing for a statement carrying no hash", () => {
    expect(isDangerousQuery("DROP TABLE users", "postgres")).toBe(true);
    expect(isDangerousQuery("SELECT * FROM users", "mysql")).toBe(false);
  });

  // The bracket grammar reaches this predicate for the same reason (#295): under
  // ClickHouse's reading a nested array closes, so the keyword after the CTE list
  // is read and asked about, where the quoted-name reading took the closing `]]`
  // for an escape and never closed the run.
  //
  // Both readings ask now, and for two different reasons - ClickHouse's because it
  // read the `DELETE`, the name reading because it could not read the statement at
  // all (#297), which is also what the dialog then tells the operator. Which
  // reading resolves that text is pinned in tests/unit/sql/spans.test.ts.
  test("prompts for a DELETE a nested array hid, whether or not the dialect is named", () => {
    const query = "WITH [[1,2],[3,4]] AS x DELETE FROM t";

    expect(isDangerousQuery(query)).toBe(true);
    expect(isDangerousQuery(query, "clickhouse")).toBe(true);
  });

  /**
   * The narrowing #295 recorded here, now closed by #297's rule rather than left
   * pinned: bracket text that does not balance is undeterminable under the subscript
   * reading, so naming ClickHouse used to LOSE this prompt (the name reading happened
   * to close its run at the inner `]` and read the `DELETE`). Both readings ask now -
   * one because it read the statement, the other because it could not.
   */
  test("asks for bracket text no reader can resolve, under either reading", () => {
    const query = "WITH [[1,2] AS x DELETE FROM t";

    expect(isDangerousQuery(query)).toBe(true);
    expect(isDangerousQuery(query, "clickhouse")).toBe(true);
  });

  // ── `//` is a line comment on two engines and an operator on the rest (S1) ──
  //
  // The fourth grammar fact, and the only one two unrelated engines share: CQL and
  // ClickHouse read `//` to end of line, so a `;` behind it separates nothing and a
  // statement behind it is text nobody wrote. Measured 2026-08-25 - Cassandra 5.0.9
  // and ScyllaDB 2026.2.4 return the row for `SELECT release_version FROM
  // system.local // note; DROP KEYSPACE nope`, and ClickHouse 26.7.1 answers 1 for
  // `SELECT 1 // note; DROP TABLE nope` while the bare DROP is refused on both. Every
  // other dialect here reads the characters where they stand: PostgreSQL 18 answers
  // "operator does not exist: integer // integer".
  //
  // This predicate splits the buffer and asks about each fragment, so the fact decides
  // whether there IS a second fragment to ask about - which is what makes the answer
  // differ by dialect for one identical string.

  test.each<["cassandra" | "clickhouse"]>([["cassandra"], ["clickhouse"]])(
    "stays silent on %s, where the destructive half is commented out",
    (type) => {
      expect(isDangerousQuery("SELECT 1 // note; DROP TABLE users", type)).toBe(false);
    },
  );

  test.each<[string]>([["postgres"], ["mysql"], ["trino"], ["mssql"]])(
    "prompts on %s, where `//` is not a comment and the DROP is a statement",
    (type) => {
      expect(isDangerousQuery("SELECT 1 // note; DROP TABLE users", type as "postgres")).toBe(true);
    },
  );

  // The compatibility default, for a dialect this product has not measured: `//` is
  // not a comment there either, so the fragment behind it is asked about. Silence
  // would be the answer that needs the evidence, not the prompt.
  test("prompts with no dialect at all, which is the unmeasured reading", () => {
    expect(isDangerousQuery("SELECT 1 // note; DROP TABLE users")).toBe(true);
  });

  // The line comment ENDS at the newline, so what follows is code again - the same
  // reading `--` gets, and the reason `//` is not a to-end-of-buffer rule. The `;` here
  // sits on the second line, so it really is a boundary and the DROP really is a
  // statement: Cassandra 5.0.9 answers "line 2:0 mismatched input 'DROP'" for the same
  // text, which is the engine agreeing there are two things here.
  test("prompts on cassandra where the separator is on the line after the comment", () => {
    expect(isDangerousQuery("SELECT 1 // note\n; DROP TABLE users", "cassandra")).toBe(true);
  });

  // ── Where a block comment ends decides what this predicate reads (#300) ──
  //
  // The third grammar fact, and the one that reaches this predicate through the
  // KEYWORD rather than through unresolvable text: with the comment closed at its
  // first `*/`, the word after it answers for the statement, and a word an
  // operator commented out is never in the dangerous set. So a destructive
  // statement written after a nested comment ran with no confirmation at all on
  // every dialect that nests - which is PostgreSQL, SQL Server and ClickHouse.

  test.each<["postgres" | "mssql" | "clickhouse"]>([["postgres"], ["mssql"], ["clickhouse"]])(
    "prompts on %s for a destructive statement a nested comment hid",
    (type) => {
      const query = "/* outer /* inner */ still a note */ DROP TABLE users";

      expect(isDangerousQuery(query, type)).toBe(true);
    },
  );

  test.each<[string, string]>([
    ["a DELETE", "DELETE FROM users WHERE id = 1"],
    ["a TRUNCATE", "TRUNCATE TABLE users"],
    ["a write inside a CTE list", "WITH t AS (UPDATE users SET seen = true RETURNING id) SELECT * FROM t"],
  ])("prompts for %s hidden behind a nested comment under a nesting grammar", (_label, statement) => {
    expect(isDangerousQuery(`/* outer /* inner */ still a note */ ${statement}`, "postgres")).toBe(true);
  });

  // The answer a flat grammar requires, pinned rather than left to the
  // implementation: MySQL closes the comment at the first `*/`, so `still` really
  // is the word that follows it and `*/ DROP …` is text MySQL rejects outright.
  // Staying silent there is the dialect's own reading, not a missed prompt.
  test("stays silent under a flat grammar, where the same text is a syntax error", () => {
    const query = "/* outer /* inner */ still a note */ DROP TABLE users";

    expect(isDangerousQuery(query)).toBe(false);
    expect(isDangerousQuery(query, "mysql")).toBe(false);
    expect(isDangerousQuery(query, "sqlite")).toBe(false);
  });

  // One opener too many: the comment never closes under a nesting grammar, so the
  // statement is unreadable rather than misread - and unresolvable text asks
  // (#297). The two halves of #300's dialog bar meet here: whichever way the text
  // goes, a null keyword no longer means silence.
  test("asks where the nested comment never closes, because the text cannot be read", () => {
    const query = "/* outer /* inner */ DROP TABLE users";

    expect(isDangerousQuery(query, "postgres")).toBe(true);
    // Flat, the comment closed and the DROP is the statement's own leading keyword.
    expect(isDangerousQuery(query, "mysql")).toBe(true);
  });

  /**
   * The trivia alphabet the reader shares with the rest of the folder is ASCII, and the
   * LEADING scan's is deliberately wider (JS `\s`) - the alphabet the pattern it
   * replaced used, so the conversion answers what that pattern answered.
   *
   * On one engine the narrower reading would cost this prompt rather than merely
   * differ: a `latin1` MySQL connection reads byte 0xA0 as a space and executes the
   * statement behind it (verified on MySQL 26.7 through mysql2 - a row comes back under
   * `charset=latin1`, and the same text is rejected under the `utf8mb4` the provider
   * negotiates by default), and a connection string is where that charset comes from.
   * U+2028 is here for the compatibility rule alone; no engine tried accepts it.
   */
  test.each<[string, string]>([
    ["a no-break space", " DROP TABLE users"],
    ["a line separator", "\u2028DROP TABLE users"],
  ])("still prompts for a destructive statement behind %s", (_label, query) => {
    expect(isDangerousQuery(query, "mysql")).toBe(true);
    expect(isDangerousQuery(query)).toBe(true);
  });

  test("ordinary comments keep their answers under a nesting grammar", () => {
    expect(isDangerousQuery("/* note */ DROP TABLE users", "postgres")).toBe(true);
    expect(isDangerousQuery("/* a */ /* b */ SELECT * FROM users", "postgres")).toBe(false);
    expect(isDangerousQuery("/* was a DELETE once */ SELECT 1", "postgres")).toBe(false);
    expect(isDangerousQuery("/* a * b */ SELECT 1", "postgres")).toBe(false);
  });

  // ── Shape of the scan ───────────────────────────────────────────────────

  /**
   * A timing guard: this predicate runs on the editor's execute path, and the
   * pattern it replaced was measurably quadratic.
   *
   * `/\bUPDATE\b[\s\S]*?\bSET\b/i` restarts its lazy tail at every `UPDATE` in the
   * text, so a script holding many of them and no `SET` cost one full scan each -
   * measured on the real export before this change: 10.5ms at 14 KB, **1025ms at
   * 140 KB**, 6406ms at 350 KB. A pasted migration script reaches those sizes.
   *
   * The statement below leads with `SELECT` on purpose: a leading `UPDATE` is
   * answered by the vocabulary test without the probe ever running, so it would
   * guard nothing.
   *
   * WHAT IS ASSERTED IS THE SHAPE, NOT A CPU BUDGET, and the defect is what decides
   * that. Quadratic is a statement about GROWTH, so the same predicate is timed at
   * 35 KB and at ten times that, and the question is what the tenfold text costs:
   * linear answers about ten, and the quadratic pattern this replaced answers about a
   * hundred, which is what its own numbers above say (2.5x the text, 6.25x the time).
   * The absolute `< 200ms` this replaces measured the machine as much as the code -
   * it is one sample on a shared box, and a test process descheduled for 200ms of
   * its own turn reports a performance regression that is not there.
   *
   * Best of nine, interleaved: preemption only ever ADDS time, so the minimum of a
   * run is its least-polluted sample, and alternating the two sizes keeps a slow
   * patch of the machine from landing on one of them alone. Measured here on 20 cores:
   * 10.3x idle, worst of 40 concurrent processes 17.8x, worst of 64 25.1x, so the
   * ceiling of 40 sits above every load this suite is run under and well below the
   * defect.
   *
   * Both answers are asserted on every sample, so a predicate that returned early
   * cannot pass this by being fast for a reason the ratio cannot see.
   */
  test("answers in time that grows with the statement, not with its square", () => {
    const manyUpdates = (repeats: number) => `SELECT ${"UPDATE ".repeat(repeats)}(`;
    const small = manyUpdates(5_000); // 35 KB
    const large = manyUpdates(50_000); // 350 KB, ten times the text

    const timeOne = (query: string) => {
      const started = performance.now();
      const dangerous = isDangerousQuery(query);
      const elapsed = performance.now() - started;
      expect(dangerous).toBe(false);
      return elapsed;
    };

    let smallBest = Number.POSITIVE_INFINITY;
    let largeBest = Number.POSITIVE_INFINITY;
    for (let round = 0; round < 9; round += 1) {
      smallBest = Math.min(smallBest, timeOne(small));
      largeBest = Math.min(largeBest, timeOne(large));
    }

    const ratio = largeBest / smallBest;
    const measured = `${smallBest.toFixed(1)}ms at 35KB, ${largeBest.toFixed(1)}ms at 350KB, ${ratio.toFixed(1)}x`;
    expect(ratio, measured).toBeLessThan(40);
    // And a ceiling the ratio cannot see: a rewrite that is uniformly slow keeps its
    // shape while costing a second per execute. 17.4ms measured here, 6406ms for the
    // pattern this replaced, so 2000ms separates the two without measuring the
    // machine the way the old absolute budget did.
    expect(largeBest, measured).toBeLessThan(2000);
  });

  // ── The gate reads what the RUNNER will run (S1) ─────────────────────────

  /**
   * A buffer holding more than one statement does not run as one: the editor sends it
   * to `/api/db/multi-query`, which splits it and runs the fragments in order. This
   * predicate read only the whole text, so the operative keyword of
   * `SELECT 1; DROP TABLE users` is SELECT and the DROP ran unconfirmed - the gate and
   * the runner disagreed about what was going to run.
   *
   * The fix is the shared splitter under the same grammar, so the two ask about the
   * same fragments.
   */
  test.each<[string, string]>([
    ["a DROP in the second statement", "SELECT 1; DROP TABLE users"],
    ["a DELETE after a read", "SELECT count(*) FROM users;\nDELETE FROM sessions"],
    ["an UPDATE ... SET in the last statement", "SELECT 1; SELECT 2; UPDATE t SET x = 1"],
    ["a write behind a comment in a later fragment", "SELECT 1;\n-- cleanup\nTRUNCATE TABLE audit"],
  ])("prompts for %s, which only a fragment carries", (_label, query) => {
    expect(isDangerousQuery(query, "postgres")).toBe(true);
  });

  test("a script of reads still does not prompt", () => {
    expect(isDangerousQuery("SELECT 1; SELECT 2;\nSELECT * FROM users", "postgres")).toBe(false);
  });

  /**
   * The entry's own attack, from both sides - and the two dialects answer differently
   * because the ENGINES do, which is the whole point of threading the grammar.
   *
   * Measured on postgres 18 (container libredb-postgres): block comments nest, so the
   * operator's text is one read and the table survives it - `ran = 1`, and the table
   * still in `pg_class` afterwards. The splitter now agrees, so no bare DROP fragment
   * exists to run and the gate has nothing to ask about.
   *
   * Measured on MySQL (container libredb-mysql): comments are flat, so the same text
   * really does drop the table - `information_schema.tables` for that schema went to
   * 0 - and the whole-text reading found no operative keyword at all, because the
   * first code character there is the `;`. That is the silence this test closes.
   */
  test("the S1 attack: silent under PostgreSQL because nothing destructive runs", () => {
    const attack = "/* a /* b */ ; DROP TABLE users; -- */ SELECT 1";

    expect(isDangerousQuery(attack, "postgres")).toBe(false);
  });

  test("the S1 attack: prompts under MySQL, where the DROP really is a statement", () => {
    const attack = "/* a /* b */ ; DROP TABLE users; -- */ SELECT 1";

    expect(isDangerousQuery(attack, "mysql")).toBe(true);
  });

  /**
   * The narrowing that keeps this from becoming a false-prompt machine on the two
   * dialects whose text is not SQL: a `;` in a Mongo document or a Redis command
   * separates nothing, so a fragment cut there is invented (#427) - and the
   * multi-statement route is a SQL route those never take.
   *
   * Written so that removing the narrowing changes the answer. The first fixture of
   * this test put the `;` inside quotes, where the splitter cuts nothing under any
   * grammar, so both arms produced one fragment either way and the assertion held
   * with the guard deleted.
   */
  test("does not cut a Redis buffer at a `;` outside quotes to invent a fragment to prompt about", () => {
    // A Redis key may contain a `;`, and this is one command - `GET`, a read. Cut
    // under the SQL grammar the same text is `GET migration` plus
    // `drop table users`, and that second, invented fragment is a write: measured
    // here as two fragments from `splitStatements`, the second of which
    // `isDangerousQuery` alone calls dangerous.
    expect(isDangerousQuery("GET migration;drop table users", "redis")).toBe(false);
  });

  test("answers a MongoDB buffer from its own vocabulary, not from a split reading", () => {
    // Valid JSON cannot carry a `;` outside a string, so this is the direction that
    // shape can produce. mongosh syntax is what the provider refuses, so the
    // vocabulary reports it unreadable and the gate asks - while a split-and-keyword
    // reading of the same two fragments finds no operative write at all
    // (`deleteMany` is not the word DELETE, and `db.notes.drop()` is not DROP TABLE).
    expect(isDangerousQuery("db.notes.deleteMany({});db.notes.find({})", "mongodb")).toBe(true);
    // And the everyday read that motivated the narrowing still does not prompt: the
    // SQL inside the filter is a value, and `find` is not in the vocabulary.
    expect(isDangerousQuery('{"operation":"find","filter":{"note":"; drop table t"}}', "mongodb")).toBe(false);
  });
});

describe("QuerySafetyDialog and a column the engine only inferred from sampled data", () => {
  const QUERY = "DELETE FROM articles WHERE category = 'x'";
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    cleanup();
  });

  test("the safety analysis request carries no byte of it", async () => {
    const fetchMock = mock(async () => createStreamResponse({ chunks: ["Plain text analysis output"] }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    render(
      <QuerySafetyDialog
        isOpen
        query={QUERY}
        schemaContext={schemaContextOf(sampledSchema)}
        databaseType="postgres"
        onClose={() => {}}
        onProceed={() => {}}
      />,
    );
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });
    const body = String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body);
    expect(body).toContain("category");
    expect(body).not.toContain(SAMPLED_MARKER);
  });

  test("the host's onAnalyzeSafety receives no byte of it", async () => {
    const onAnalyzeSafety = mock(async () => ({
      riskLevel: "low" as const,
      summary: "Deletes the rows of one category.",
      warnings: [],
      affectedRows: "unknown",
      cascadeEffects: "none",
      recommendation: "Proceed.",
    }));
    render(
      <QuerySafetyDialog
        isOpen
        query={QUERY}
        schemaContext={schemaContextOf(sampledSchema)}
        databaseType="postgres"
        onClose={() => {}}
        onProceed={() => {}}
        onAnalyzeSafety={onAnalyzeSafety}
      />,
    );
    await waitFor(() => {
      expect(onAnalyzeSafety).toHaveBeenCalled();
    });
    const argument = (onAnalyzeSafety.mock.calls[0] as unknown as [{ query: string; schemaContext: string }])[0];
    expect(argument.schemaContext).toContain("category");
    expect(argument.schemaContext).not.toContain(SAMPLED_MARKER);
  });
});

// The dialog reads the connection's engine from the page's engine catalog: a planted package engine's entry is read as
// the browser's gate reads it, an engine only refused packages name draws the server's sentence, and the published
// export renders inside the library's catalog with no provider of the host's.
describe("QuerySafetyDialog and the page's engine catalog", () => {
  let originalFetch: typeof globalThis.fetch;
  let fetchMock: ReturnType<typeof mock>;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    fetchMock = mock(async () => createStreamResponse({ chunks: ["Plain text analysis output"] }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    cleanup();
  });

  test("a planted package engine's dialog reads its entry: no unavailable notice, its row's analysis opt-out and nothing unreadable", () => {
    const planted = plantedGateCatalog();
    render(
      <QuerySafetyDialog
        isOpen
        query="SELECT 'x"
        schemaContext=""
        databaseType={PLANTED_GATE_IDS.language}
        connectionName="Acme"
        onClose={() => {}}
        onProceed={() => {}}
      />,
      { catalog: planted.client },
    );
    const dialog = screen.getByRole("alertdialog", { name: "Query Safety Check" });
    expect(within(dialog).queryByText("Connection unavailable")).toBeNull();
    expect(screen.queryByTestId("query-safety-refusal")).toBeNull();
    // The row declares no safety analysis, so the statement stays on this device and nothing is posted.
    expect(within(dialog).queryByText(/not sent to an AI provider/)).not.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    // The entry's grants say its text is not SQL, so an unclosed quote is nothing unreadable, and nothing is typed.
    expect(within(dialog).queryByText("Part of this statement could not be read")).toBeNull();
    expect(within(dialog).queryByRole("textbox")).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Execute Query" }).hasAttribute("disabled")).toBe(false);
  });

  test("an engine only refused packages name draws the unavailable notice with the server's sentence", () => {
    const planted = plantedClientCatalog([], ["acmegategone"]);
    installServerCatalog(planted.server);
    let served: unknown;
    try {
      servedEngineRecord("acmegategone");
    } catch (error) {
      served = error;
    } finally {
      forgetServerCatalog();
    }
    expect(served).toBeInstanceOf(ProviderUnavailableError);
    render(
      <QuerySafetyDialog
        isOpen
        query="SELECT 1"
        schemaContext=""
        databaseType="acmegategone"
        connectionName="Acme"
        onClose={() => {}}
        onProceed={() => {}}
      />,
      { catalog: planted.client },
    );
    const dialog = screen.getByRole("alertdialog", { name: "Query Safety Check" });
    expect(within(dialog).queryByText("Connection unavailable")).not.toBeNull();
    expect(screen.getByTestId("query-safety-refusal").textContent).toBe(
      `Acme: ${(served as ProviderUnavailableError).message}`,
    );
    expect(screen.getByTestId("query-safety-refusal").textContent).not.toBe(
      `Acme: ${refusalOf("acmegategone").message}`,
    );
    expect(within(dialog).getByRole("button", { name: "Execute Query" }).hasAttribute("disabled")).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("the published QuerySafetyDialog reads the library's catalog with no host provider", () => {
    // The testing library's own render: no catalog of the test's.
    const published = renderOutsideCatalog(
      <PublishedQuerySafetyDialog
        isOpen
        query="SELECT 'x"
        schemaContext=""
        databaseType="postgres"
        connectionName="Acme"
        onClose={() => {}}
        onProceed={() => {}}
        // An analysis that never answers: the test reads only what the dialog draws before one would.
        onAnalyzeSafety={() => new Promise(() => {})}
      />,
    );
    // A bundled type gates as the internal dialog does: its unclosed literal could not be read.
    expect(published.queryByText("Part of this statement could not be read")).not.toBeNull();
    expect(published.queryByText("Connection unavailable")).toBeNull();
    published.unmount();

    const unknown = renderOutsideCatalog(
      <PublishedQuerySafetyDialog
        isOpen
        query="SELECT 1"
        schemaContext=""
        databaseType="acmefoo"
        connectionName="Acme"
        onClose={() => {}}
        onProceed={() => {}}
      />,
    );
    expect(unknown.getByTestId("query-safety-refusal").textContent).toBe(`Acme: ${refusalOf("acmefoo").message}`);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

// A host hands this published dialog the connection's type as a plain string (FND-1, Q2). A value that is not a type
// id, the empty string and null included, is refused by name in place of the analysis: nothing is read under another
// engine's grammar or the SQL defaults, nothing is sent to be analysed, and Execute stays disabled. An omitted
// databaseType is no connection, as before.
describe("QuerySafetyDialog and a databaseType outside the union (FND-1)", () => {
  // An unterminated quote, which a SQL reading would call unreadable, so the test sees that notice is not drawn.
  const QUERY = "DELETE FROM employee WHERE name = 'x";
  let originalFetch: typeof globalThis.fetch;
  let fetchMock: ReturnType<typeof mock>;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    fetchMock = mock(async () => createStreamResponse({ chunks: ["Plain text analysis output"] }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    cleanup();
  });

  test.each(OUTSIDE_THE_UNION)(
    "draws the refusal for %s in place of the analysis, and sends nothing",
    (_label, value) => {
      const onAnalyzeSafety = mock(async () => {
        throw new Error("no analysis is asked for a refused type");
      });
      render(
        <QuerySafetyDialog
          isOpen
          query={QUERY}
          schemaContext=""
          databaseType={value as string}
          connectionName="Acme"
          onClose={() => {}}
          onProceed={() => {}}
          onAnalyzeSafety={onAnalyzeSafety}
        />,
      );
      const dialog = screen.getByRole("alertdialog", { name: "Query Safety Check" });
      expect(screen.getByTestId("query-safety-refusal").textContent).toBe(`Acme: ${refusalOf(value).message}`);
      expect(within(dialog).queryByText("Connection unavailable")).not.toBeNull();
      expect(within(dialog).getByRole("button", { name: "Execute Query" }).hasAttribute("disabled")).toBe(true);
      expect(within(dialog).queryByText("Part of this statement could not be read")).toBeNull();
      expect(within(dialog).queryByText(/not sent to an AI provider/)).toBeNull();
      expect(within(dialog).queryByText("Analyzing query safety...")).toBeNull();
      expect(within(dialog).queryByText(/Review the query before proceeding/)).toBeNull();
      expect(within(dialog).queryByRole("textbox")).toBeNull();
      expect(onAnalyzeSafety).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  test.each([
    ["no connection name", undefined],
    ["an empty connection name", ""],
  ])("names This connection when the caller gives %s", (_label, connectionName) => {
    render(
      <QuerySafetyDialog
        isOpen
        query={QUERY}
        schemaContext=""
        databaseType="acmefoo"
        connectionName={connectionName}
        onClose={() => {}}
        onProceed={() => {}}
      />,
    );
    expect(screen.getByTestId("query-safety-refusal").textContent).toBe(
      `This connection: ${refusalOf("acmefoo").message}`,
    );
    // With no onAnalyzeSafety the dialog would post to the safety route, so this is where sending nothing shows.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // etcd's row is the one shipped row that asks for a typed value, and its table is read by index, so a value that
  // converts to "etcd" is the one that would draw the field if the refusal did not come first.
  test.each([
    ['a String object of "etcd"', new String("etcd")],
    ['the array ["etcd"]', ["etcd"]],
  ])("draws no typed confirmation for %s, whose conversion names etcd", (_label, value) => {
    render(
      <QuerySafetyDialog
        isOpen
        query="del /App/ --prefix"
        schemaContext=""
        databaseType={value as unknown as string}
        connectionName="Acme"
        onClose={() => {}}
        onProceed={() => {}}
      />,
    );
    expect(screen.getByTestId("query-safety-refusal").textContent).toBe(`Acme: ${refusalOf(value).message}`);
    expect(screen.queryByLabelText("Type /App/ to confirm")).toBeNull();
    expect(screen.getByRole("button", { name: "Execute Query" }).hasAttribute("disabled")).toBe(true);
  });

  test("its accessible description is the refusal, as the connection dialog's is", () => {
    render(
      <QuerySafetyDialog
        isOpen
        query={QUERY}
        schemaContext=""
        databaseType="constructor"
        connectionName="Acme"
        onClose={() => {}}
        onProceed={() => {}}
      />,
    );
    const dialog = screen.getByRole("alertdialog", { name: "Query Safety Check" });
    const describedBy = dialog.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)?.textContent).toBe(`Acme: ${refusalOf("constructor").message}`);
    // The statement stays on screen as plain text.
    expect(within(dialog).queryByText(QUERY)).not.toBeNull();
  });

  test("Cancel closes it, and nothing is run", () => {
    const onClose = mock(() => {});
    const onProceed = mock(() => {});
    render(
      <QuerySafetyDialog
        isOpen
        query={QUERY}
        schemaContext=""
        databaseType=""
        onClose={onClose}
        onProceed={onProceed}
      />,
    );
    const dialog = screen.getByRole("alertdialog", { name: "Query Safety Check" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Execute Query" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onProceed).not.toHaveBeenCalled();
  });

  test("a closed dialog handed such a value renders nothing and does not throw", () => {
    const { container } = render(
      <QuerySafetyDialog
        isOpen={false}
        query={QUERY}
        schemaContext=""
        databaseType="__proto__"
        onClose={() => {}}
        onProceed={() => {}}
      />,
    );
    expect(container.textContent).toBe("");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("a host that swaps the type for one outside the union while the analysis runs stops it and draws the refusal", async () => {
    const signals: AbortSignal[] = [];
    const onAnalyzeSafety = mock(
      ({ signal }: { query: string; schemaContext: string; signal?: AbortSignal }) =>
        new Promise<never>((_resolve, reject) => {
          signals.push(signal!);
          signal!.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );
    const view = (databaseType: string) => (
      <QuerySafetyDialog
        isOpen
        query={QUERY}
        schemaContext=""
        databaseType={databaseType}
        connectionName="Acme"
        onClose={() => {}}
        onProceed={() => {}}
        onAnalyzeSafety={onAnalyzeSafety}
      />
    );
    const { rerender } = render(view("postgres"));
    expect(onAnalyzeSafety).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Analyzing query safety...")).not.toBeNull();
    rerender(view("acmefoo"));
    expect(signals[0].aborted).toBe(true);
    expect(screen.getByTestId("query-safety-refusal").textContent).toBe(`Acme: ${refusalOf("acmefoo").message}`);
    expect(screen.getByRole("button", { name: "Execute Query" }).hasAttribute("disabled")).toBe(true);
    expect(onAnalyzeSafety).toHaveBeenCalledTimes(1);
  });

  test("a type id is analysed as before", async () => {
    render(
      <QuerySafetyDialog
        isOpen
        query={QUERY}
        schemaContext=""
        databaseType="postgres"
        onClose={() => {}}
        onProceed={() => {}}
      />,
    );
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByTestId("query-safety-refusal")).toBeNull();
    expect(screen.queryByText("Part of this statement could not be read")).not.toBeNull();
  });

  test("an omitted databaseType is read as no connection, as before", async () => {
    render(<QuerySafetyDialog isOpen query={QUERY} schemaContext="" onClose={() => {}} onProceed={() => {}} />);
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByTestId("query-safety-refusal")).toBeNull();
  });
});

describe("Snowflake's confirmation forms", () => {
  const FORMS = [
    "CREATE OR REPLACE TABLE t AS SELECT 1",
    "INSERT OVERWRITE INTO t SELECT 1",
    "MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN DELETE",
    "COPY INTO @s FROM t",
    "REMOVE @s/a",
    "RM @s/a",
    "EXECUTE IMMEDIATE 'SELECT 1'",
    "EXECUTE TASK t",
    "CALL p()",
    "CREATE WAREHOUSE w",
    "CREATE TASK t AS SELECT 1",
    "CREATE USER u",
    "CREATE ROLE r",
    "CREATE NETWORK POLICY n",
    "CREATE OR ALTER TABLE t (a INT)",
    "EXECUTE ALERT a",
    "EXECUTE NOTEBOOK n()",
    "EXECUTE JOB SERVICE IN COMPUTE POOL p FROM SPECIFICATION $$ spec: {} $$",
    "EXECUTE DBT PROJECT p",
    "CREATE COMPUTE POOL p MIN_NODES = 1 MAX_NODES = 1 INSTANCE_FAMILY = GPU_NV_L",
    "CREATE SERVICE s IN COMPUTE POOL p FROM SPECIFICATION $$ spec: {} $$",
    "CREATE DYNAMIC TABLE d TARGET_LAG = '1 minute' WAREHOUSE = w AS SELECT 1",
    "CREATE TRANSIENT DYNAMIC TABLE d TARGET_LAG = '1 minute' WAREHOUSE = w AS SELECT 1",
    "CREATE ALERT a WAREHOUSE = w SCHEDULE = '1 MINUTE' IF (EXISTS (SELECT 1)) THEN SELECT 1",
    "CREATE MATERIALIZED VIEW mv AS SELECT 1",
    "CREATE SECURE MATERIALIZED VIEW mv AS SELECT 1",
    "CREATE PIPE p AUTO_INGEST = TRUE AS COPY INTO t FROM @s",
    "CREATE EXTERNAL ACCESS INTEGRATION i ALLOWED_NETWORK_RULES = (r) ENABLED = TRUE",
    "CREATE API INTEGRATION i API_PROVIDER = AWS_API_GATEWAY API_AWS_ROLE_ARN = 'arn:aws:iam::1:role/r' API_ALLOWED_PREFIXES = ('https://example.com') ENABLED = TRUE",
    "CREATE NETWORK RULE r MODE = EGRESS TYPE = HOST_PORT VALUE_LIST = ('example.com')",
    "CREATE REPLICATION GROUP g OBJECT_TYPES = DATABASES ALLOWED_DATABASES = d ALLOWED_ACCOUNTS = o.a",
    "CREATE FAILOVER GROUP g OBJECT_TYPES = DATABASES ALLOWED_DATABASES = d ALLOWED_ACCOUNTS = o.a",
    "CREATE CORTEX SEARCH SERVICE s ON c WAREHOUSE = w TARGET_LAG = '1 hour' AS SELECT c FROM t",
    "CREATE DYNAMIC ICEBERG TABLE d TARGET_LAG = '1 minute' WAREHOUSE = w AS SELECT 1",
    // SF-013: forms that change who can sign in, move data out of the account or create a billed account.
    "CREATE SECURITY INTEGRATION D_GATE_SI TYPE = D_INVALID_NOPE",
    "CREATE NOTIFICATION INTEGRATION n TYPE = QUEUE NOTIFICATION_PROVIDER = AWS_SNS ENABLED = TRUE",
    "CREATE STORAGE INTEGRATION s TYPE = EXTERNAL_STAGE STORAGE_PROVIDER = 'S3' ENABLED = TRUE",
    "CREATE ACCOUNT D_GATE_ACCT ADMIN_NAME = a ADMIN_PASSWORD = 'p' EMAIL = 'a@example.com' EDITION = STANDARD",
    "CREATE MANAGED ACCOUNT r ADMIN_NAME = a, ADMIN_PASSWORD = 'p', TYPE = READER",
    "CREATE SHARE sh",
    "CREATE STAGE E_NO_STAGE_X URL = 's3://bucket/path/'",
    "CREATE STAGE IF NOT EXISTS s STORAGE_INTEGRATION = i URL = 'azure://a.blob.core.windows.net/c'",
    "CREATE TEMPORARY STAGE s URL = 'gcs://bucket/'",
    "CREATE TEMP STAGE s /* external */ URL='s3://bucket/'",
  ];

  test.each(FORMS)("asks for %s, in any case and behind any comment", (sql) => {
    for (const text of [sql, sql.toLowerCase()]) {
      for (const lead of ["", "-- x\n", "// x\n", "/* x */ "]) {
        expect(isDangerousQuery(`${lead}${text}`, "snowflake")).toBe(true);
      }
    }
  });

  test("a form's later words may sit behind comments and line breaks, and a cut-off form does not ask", () => {
    expect(isDangerousQuery("CREATE /* x */ OR ALTER TABLE t (a INT)", "snowflake")).toBe(true);
    expect(isDangerousQuery("CREATE -- x\nOR\n  ALTER TABLE t (a INT)", "snowflake")).toBe(true);
    expect(isDangerousQuery("EXECUTE // x\n ALERT a", "snowflake")).toBe(true);
    expect(isDangerousQuery("CREATE OR", "snowflake")).toBe(false);
    expect(isDangerousQuery("CREATE OR /* x */", "snowflake")).toBe(false);
    expect(isDangerousQuery("EXECUTE 'ALERT'", "snowflake")).toBe(false);
  });

  test("a form after a read, inside a block, behind a procedure definition or a SYSTEM$ call asks", () => {
    expect(isDangerousQuery("SELECT 1; EXECUTE IMMEDIATE 'SELECT 2'", "snowflake")).toBe(true);
    expect(isDangerousQuery("BEGIN CREATE OR REPLACE TABLE t AS SELECT 1; END", "snowflake")).toBe(true);
    expect(isDangerousQuery("BEGIN COPY INTO @s FROM t; END", "snowflake")).toBe(true);
    expect(isDangerousQuery("BEGIN CREATE OR ALTER TABLE t (a INT); END", "snowflake")).toBe(true);
    expect(isDangerousQuery("SELECT 1; EXECUTE ALERT a", "snowflake")).toBe(true);
    expect(isDangerousQuery("BEGIN CREATE API INTEGRATION i ENABLED = TRUE; END", "snowflake")).toBe(true);
    expect(isDangerousQuery("BEGIN CREATE STAGE s URL = 's3://b/'; END", "snowflake")).toBe(true);
    expect(isDangerousQuery("SELECT 1; CREATE SHARE sh", "snowflake")).toBe(true);
    // ALTER SESSION does not ask, but a write beside it still does, and so does any other ALTER (SF-030).
    expect(isDangerousQuery("ALTER SESSION SET QUERY_TAG = 'e'; DELETE FROM t", "snowflake")).toBe(true);
    expect(isDangerousQuery("BEGIN ALTER SESSION SET QUERY_TAG = 'e'; DROP TABLE t; END", "snowflake")).toBe(true);
    expect(isDangerousQuery("ALTER SESSIONS_T RENAME TO x", "snowflake")).toBe(true);
    expect(isDangerousQuery("ALTER TABLE session SET COMMENT = 'x'", "snowflake")).toBe(true);
    expect(isDangerousQuery("ALTER USER u SET DEFAULT_ROLE = r", "snowflake")).toBe(true);
    // A session policy is an account object that outlives the statement, so altering one asks.
    expect(isDangerousQuery("ALTER SESSION POLICY p SET SESSION_IDLE_TIMEOUT_MINS = 600", "snowflake")).toBe(true);
    expect(isDangerousQuery("ALTER SESSION POLICY IF EXISTS p UNSET SESSION_IDLE_TIMEOUT_MINS", "snowflake")).toBe(
      true,
    );
    expect(isDangerousQuery("ALTER /* x */ SESSION POLICY p RENAME TO q", "snowflake")).toBe(true);
    expect(isDangerousQuery("BEGIN ALTER SESSION POLICY p SET SESSION_IDLE_TIMEOUT_MINS = 600; END", "snowflake")).toBe(
      true,
    );
    expect(
      isDangerousQuery(
        "WITH p AS PROCEDURE () RETURNS INT LANGUAGE SQL AS $$ BEGIN RETURN 1; END $$ CALL p()",
        "snowflake",
      ),
    ).toBe(true);
    expect(isDangerousQuery("SELECT SYSTEM$CLUSTERING_INFORMATION('t')", "snowflake")).toBe(true);
    expect(isDangerousQuery("select system$clustering_information('t')", "snowflake")).toBe(true);
    // A quoted upper-case name resolves as the bare name does, so a quoted SYSTEM$ call asks too.
    expect(isDangerousQuery('SELECT "SYSTEM$WAIT"(10)', "snowflake")).toBe(true);
    expect(isDangerousQuery('SELECT "SYSTEM$WAIT" /* x */ (10)', "snowflake")).toBe(true);
    expect(isDangerousQuery('SELECT SNOWFLAKE.."SYSTEM$WAIT"(10)', "snowflake")).toBe(true);
  });

  // `$` is a name character and `$$` the only dollar-quoted form (M64), and a backslash inside `"…"` is part of the
  // name (M61), so neither hides the code written after it.
  test("a `$` inside a name and a backslash inside a quoted name hide nothing written after them", () => {
    expect(isDangerousQuery("SELECT 1 AS a$b$c; DELETE FROM t", "snowflake")).toBe(true);
    expect(isDangerousQuery('SELECT 1 AS "a\\", SYSTEM$CANCEL_ALL_QUERIES(1) --"', "snowflake")).toBe(true);
  });

  test.each([
    "SELECT 'MERGE INTO t'",
    "SELECT 'SYSTEM$X'",
    'SELECT "SYSTEM$X" FROM t',
    'SELECT "system$wait"(10)',
    'SELECT "SYSTEM$X" AS a, f(1) FROM t',
    "SELECT 1 /* CALL p() */",
    "SHOW TABLES",
    "CREATE TABLE t2 CLONE t",
    "UNDROP TABLE t",
    "SELECT 1 AS a // note; DROP TABLE t",
    "// MERGE INTO t\nSELECT 1",
    "SELECT my_system$x FROM t",
    "BEGIN SELECT 1; END",
    // An internal stage keeps its files in the account, so only a stage with a URL asks (SF-013).
    "CREATE STAGE s",
    "CREATE TEMPORARY STAGE s FILE_FORMAT = (TYPE = CSV) COMMENT = 'URL = s3://not/a/url'",
    "CREATE STAGE s -- URL = 's3://b/'",
    "BEGIN CREATE STAGE s; END",
    "SELECT url FROM t",
    // Each Snowflake statement runs in its own session, so a session setting cannot outlive it (SF-030).
    "ALTER SESSION SET QUERY_TAG = 'e'",
    "alter session unset query_tag",
    "-- tag\nALTER /* x */ SESSION SET TIMEZONE = 'UTC'",
    "BEGIN ALTER SESSION SET QUERY_TAG = 'e'; END",
  ])("does not ask for %s", (sql) => {
    expect(isDangerousQuery(sql, "snowflake")).toBe(false);
  });

  // Today's answers on four other engines, measured before the forms existed, so the forms reach no other dialect.
  // MERGE asks on every engine, as shared vocabulary rather than a Snowflake form.
  test.each([
    ["postgres", false],
    ["mssql", false],
    ["databend", false],
    ["bigquery", false],
  ] as const)("%s keeps its verdicts", (type, expected) => {
    expect(isDangerousQuery("CREATE OR REPLACE VIEW v AS SELECT 1", type)).toBe(expected);
    expect(isDangerousQuery("MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN DELETE", type)).toBe(true);
    expect(isDangerousQuery("CALL p()", type)).toBe(expected);
    expect(isDangerousQuery("COPY INTO t FROM @s", type)).toBe(expected);
    expect(isDangerousQuery("SELECT SYSTEM$X()", type)).toBe(expected);
    expect(isDangerousQuery("MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN UPDATE SET a = 1", type)).toBe(true);
  });

  // Another engine's session can outlive the statement (a pooled Oracle session keeps it), so only Snowflake's row
  // exempts ALTER SESSION (SF-030).
  test.each(["postgres", "mysql", "oracle", "mssql", "databend"] as const)(
    "%s still asks for ALTER SESSION",
    (type) => {
      expect(isDangerousQuery("ALTER SESSION SET NLS_DATE_FORMAT = 'YYYY'", type)).toBe(true);
    },
  );

  test("SQL Server's procedure call still runs unasked", () => {
    expect(isDangerousQuery("EXEC sp_cleanup", "mssql")).toBe(false);
  });
});

// The `wordThenLiteral` code form, read before any row declares it: a code word whose next code, past whitespace and
// comments, is a string literal. Spark's row declares `{ wordThenLiteral: "USING" }` for
// `TRANSFORM ... USING '<command>'`.
describe("a confirmCodeForms word followed by a string literal", () => {
  const FORM: SqlGrammar = {
    ...DEFAULT_SQL_GRAMMAR,
    blockComment: "nesting",
    backslashAlwaysEscapes: true,
    rawStrings: true,
    confirmCodeForms: [{ wordThenLiteral: "USING" }],
  };

  test.each([
    "SELECT TRANSFORM(a) USING 'cat' FROM t",
    "SELECT TRANSFORM(a) using 'cat' AS (b) FROM t",
    'SELECT TRANSFORM(a) USING "cat" FROM t',
    "SELECT TRANSFORM(a) USING /* c */ r'cat' FROM t",
    "SELECT TRANSFORM(a) USING -- c\n 'cat' FROM t",
    "FROM t MAP a USING 'cat'",
    "FROM t REDUCE a USING 'cat' AS (b)",
    // A `USING` that no literal follows does not end the reading: a later one still asks.
    "WITH s AS (SELECT * FROM a JOIN b USING (id)) SELECT TRANSFORM(id) USING 'cat' FROM s",
  ])("asks for %j", (sql) => {
    expect(writesUnderGrammar(sql, FORM)).toBe(true);
  });

  test.each([
    "SELECT * FROM a JOIN b USING (id)",
    "CREATE TABLE t (a INT) USING parquet",
    "CREATE TABLE t (a INT) USING `parquet`",
    "SELECT TRANSFORM(a) USING $$cat$$ FROM t",
    "SELECT 1 /* USING 'cat' */",
    "SELECT 'USING', 'cat'",
    "SELECT using_col FROM t WHERE x = 'cat'",
    // A literal inside a comment between the word and its next code is not the literal that follows it.
    "SELECT * FROM a JOIN b USING /* 'cat' */ (id)",
  ])("does not ask for %j", (sql) => {
    expect(writesUnderGrammar(sql, FORM)).toBe(false);
  });

  test("absent: the same text asks nothing", () => {
    expect(writesUnderGrammar("SELECT TRANSFORM(a) USING 'cat' FROM t", DEFAULT_SQL_GRAMMAR)).toBe(false);
  });
});

// The `quotedCall` code form, read before any row declares it: a terminated quoted name whose text is the form's name,
// compared without case, that a `(` follows past whitespace and comments. Spark's row declares one per reflection
// function, since Spark resolves `` `reflect`(...) `` as `reflect(...)`.
describe("a confirmCodeForms quoted name called as a function", () => {
  const FORM: SqlGrammar = { ...DEFAULT_SQL_GRAMMAR, confirmCodeForms: [{ quotedCall: "REFLECT" }] };

  test.each([
    "SELECT `reflect`('a', 'b')",
    "SELECT `REFLECT`('a')",
    "SELECT \"Reflect\"('a')",
    "SELECT `reflect` /* c */ ('a')",
    "SELECT `reflect` -- c\n('a')",
    "SELECT s.`reflect`('a')",
    // A quoted name no `(` follows does not end the reading: a later one still asks.
    "SELECT `reflect` AS c, `reflect`('a') FROM t",
  ])("asks for %j", (sql) => {
    expect(writesUnderGrammar(sql, FORM)).toBe(true);
  });

  test.each([
    "SELECT `reflect` FROM t",
    "SELECT `reflect`.a FROM t",
    "SELECT `reflection`('a')",
    "SELECT `re``flect`('a')",
    "SELECT 'reflect'('a')",
    "SELECT 1 /* `reflect`('a') */",
    // The bare word is the word sequence's to ask for, not this form's.
    "SELECT reflect('a')",
    // A quoted name that never closes is not read as a call here; `isDangerousQuery` asks for it as unreadable text.
    "SELECT `reflect('a')",
  ])("does not ask for %j", (sql) => {
    expect(writesUnderGrammar(sql, FORM)).toBe(false);
  });
});

// The `computedCall` code form, read before any row declares it: a code word, then a parenthesised run, then a `(`, past
// whitespace and comments, which calls a function whose name the run computes. Spark's row declares
// `{ computedCall: "IDENTIFIER" }` for `IDENTIFIER(<expr>)(...)`.
describe("a confirmCodeForms word whose parenthesised run names the function called", () => {
  const FORM: SqlGrammar = { ...DEFAULT_SQL_GRAMMAR, confirmCodeForms: [{ computedCall: "IDENTIFIER" }] };

  test.each([
    "SELECT IDENTIFIER('f')('a', 'b')",
    "SELECT identifier('f' || 'g')(1)",
    "SELECT IDENTIFIER /* c */ (concat('f', ')')) -- c\n (1)",
    "SELECT IDENTIFIER(f(g(1), '('))(2)",
    // An IDENTIFIER whose name is not called does not end the reading: a later one still asks.
    "SELECT IDENTIFIER('c') FROM t WHERE IDENTIFIER('f')(1) > 0",
  ])("asks for %j", (sql) => {
    expect(writesUnderGrammar(sql, FORM)).toBe(true);
  });

  test.each([
    "SELECT * FROM IDENTIFIER('t')",
    "SELECT IDENTIFIER('c') FROM t",
    "SELECT identifier FROM t",
    "SELECT IDENTIFIER('f'",
    "SELECT 'IDENTIFIER(f)(1)'",
    "SELECT 1 /* IDENTIFIER('f')(1) */",
  ])("does not ask for %j", (sql) => {
    expect(writesUnderGrammar(sql, FORM)).toBe(false);
  });
});

// The `dollarQuoted` code form, read before any row declares it: a dollar-quoted run, `$$` or a tagged opener, at a code
// position as the span reader reads one at each character. Spark's row declares it, since Spark 4.2 reads such a run as
// a metric view's YAML definition, which the gate does not read.
describe("a confirmCodeForms dollar-quoted run", () => {
  const FORM: SqlGrammar = { ...DEFAULT_SQL_GRAMMAR, confirmCodeForms: [{ dollarQuoted: true }] };

  test.each([
    "SELECT $$x$$",
    "SELECT $tag$x$tag$",
    "SELECT 1 /* c */, $$x$$ FROM t",
    // The run is read at each character, as Spark's lexer reads it: Spark's names hold no `$`, so a `$$` right after a
    // name's letters opens a run.
    "SELECT a$$x$$",
    // A run that never closes asks too; `isDangerousQuery` asks for it as unreadable text as well.
    "SELECT $$x",
  ])("asks for %j", (sql) => {
    expect(writesUnderGrammar(sql, FORM)).toBe(true);
  });

  test.each(["SELECT '$$x$$'", "SELECT `$$x$$`", "SELECT 1 -- $$x$$", "SELECT 1 /* $t$x$t$ */", "SELECT $1"])(
    "does not ask for %j",
    (sql) => {
      expect(writesUnderGrammar(sql, FORM)).toBe(false);
    },
  );
});

// The `confirmConfigKeys` fact, read before any row declares it: a SET or RESET of a listed session key asks, and so
// does a RESET with no key, which restores every key. Spark's row lists variable substitution and the catalog keys.
describe("a confirmConfigKeys key set or reset", () => {
  const KEYS: SqlGrammar = {
    ...DEFAULT_SQL_GRAMMAR,
    confirmConfigKeys: ["spark.sql.variable.substitute", "spark.sql.defaultCatalog", "spark.sql.catalog."],
  };

  test.each([
    "SET spark.sql.variable.substitute=true",
    "SET spark.sql.variable.substitute = true",
    "set SPARK.SQL.VARIABLE.SUBSTITUTE=TRUE",
    "SET `spark.sql.variable.substitute`=true",
    "SET /* c */ spark.sql.variable.substitute=true",
    "-- note\nSET spark.sql.variable.substitute=true",
    "RESET spark.sql.variable.substitute",
    "SET spark.sql.defaultCatalog=lake",
    "SET spark.sql.catalog.lake=org.apache.iceberg.spark.SparkCatalog",
    "SET spark.sql.catalog.lake.uri=thrift://metastore:9083",
    "RESET",
    "RESET;",
  ])("asks for %j", (sql) => {
    expect(writesUnderGrammar(sql, KEYS)).toBe(true);
  });

  test.each([
    "SET spark.sql.shuffle.partitions=8",
    "SET spark.sql.catalogImplementation=hive",
    "SET spark.sql.variable.substitute.depth=40",
    "SET TIME ZONE 'UTC'",
    "SET VAR x = 1",
    "SET CATALOG 'lake'",
    "SET PATH = DEFAULT_PATH",
    "SET -v",
    "SET",
    "RESET spark.sql.shuffle.partitions",
    "SELECT 'SET spark.sql.variable.substitute=true'",
    // A SET without `=` only shows the key's value.
    "SET spark.sql.variable.substitute",
    "SET spark.sql.defaultCatalog;",
  ])("does not ask for %j", (sql) => {
    expect(writesUnderGrammar(sql, KEYS)).toBe(false);
  });

  test("absent: a RESET and a listed key ask nothing", () => {
    expect(writesUnderGrammar("RESET", DEFAULT_SQL_GRAMMAR)).toBe(false);
    expect(writesUnderGrammar("SET spark.sql.variable.substitute=true", DEFAULT_SQL_GRAMMAR)).toBe(false);
  });

  // Spark takes an unquoted key from the text after the keyword through `String.trim`, which removes every character
  // at or below U+0020. A key in backticks, or in double quotes where Spark reads double quotes as identifier quotes
  // (`spark.sql.ansi.enabled` and `spark.sql.ansi.doubleQuotedIdentifiers` both on), is one token, and the white space
  // and comments around it are hidden (`SparkSqlParser.scala`, `parsers.scala` and `SqlBaseLexer.g4`, v4.2.0), so the
  // key is read the same way here.
  test.each([
    "SET\u0001spark.sql.variable.substitute=true",
    "RESET spark.sql.variable.substitute\u001f",
    "RESET\u0001",
    'SET "spark.sql.variable.substitute"=true',
    'RESET "spark.sql.defaultCatalog"',
    "SET `spark.sql.variable.substitute`/**/=true",
    "SET `spark.sql.variable.substitute`/**/=`true`",
    "RESET `spark.sql.variable.substitute`-- note",
    "RESET `spark.sql.defaultCatalog`/**/",
    "SET `spark.sql.variable.substitute`=true",
    "SET　`spark.sql.defaultCatalog`=`lake`",
    'SET "spark.sql.variable.substitute"/**/=true',
  ])("asks for %j, the key read as Spark reads it", (sql) => {
    expect(writesUnderGrammar(sql, KEYS)).toBe(true);
  });

  test.each([
    "SET\u0001spark.sql.shuffle.partitions=8",
    'SET "spark.sql.variable.substitute.depth"=40',
    // A quoted key with no `=` after it, past white space and comments, only shows the value; Spark refuses the last.
    "SET `spark.sql.variable.substitute`",
    "SET `spark.sql.variable.substitute` /* c */;",
    "SET `spark.sql.defaultCatalog`x=lake",
  ])("does not ask for %j, the key read as Spark reads it", (sql) => {
    expect(writesUnderGrammar(sql, KEYS)).toBe(false);
  });

  test("a doubled quote inside a quoted key is one quote, as Spark reads it", () => {
    const QUOTED: SqlGrammar = { ...DEFAULT_SQL_GRAMMAR, confirmConfigKeys: ["a`b", 'a"b'] };
    expect(writesUnderGrammar("SET `a``b`=1", QUOTED)).toBe(true);
    expect(writesUnderGrammar('SET "a""b"=1', QUOTED)).toBe(true);
    expect(writesUnderGrammar("SET `a````b`=1", QUOTED)).toBe(false);
  });
});

// Spark's row: the forms that replace or overwrite data, load code, start a process, call a Java method, run text the
// gate cannot read, drop partitions, rebind a catalog or switch variable substitution back on.
describe("Apache Spark's confirmation forms", () => {
  test.each([
    "CREATE OR REPLACE TABLE t AS SELECT 1",
    "CREATE OR REPLACE TEMPORARY VIEW v AS SELECT 1",
    "REPLACE TABLE t (a INT) USING parquet",
    "MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN DELETE",
    "LOAD DATA INPATH '/data/x.csv' OVERWRITE INTO TABLE t",
    "CALL lake.system.rewrite_data_files('db.t')",
    "EXECUTE IMMEDIATE 'SELECT 1'",
    "ADD JAR '/opt/lib/udf.jar'",
    "ADD ARCHIVES '/opt/lib/a.zip'",
    "INSERT OVERWRITE TABLE t SELECT 1",
    "FROM s INSERT INTO u SELECT a INSERT OVERWRITE TABLE t SELECT a",
    "INSERT INTO t REPLACE WHERE a = 1 SELECT 1",
    "INSERT INTO t REPLACE USING (a) SELECT 1",
    // Spark 4.2's INSERT forms: WITH SCHEMA EVOLUTION before OVERWRITE, and REPLACE ON with a condition.
    "INSERT WITH SCHEMA EVOLUTION OVERWRITE TABLE t SELECT * FROM s",
    "FROM s INSERT INTO u SELECT a INSERT WITH SCHEMA EVOLUTION OVERWRITE t SELECT a",
    "INSERT INTO t REPLACE ON t.id = s.id SELECT * FROM s",
    "INSERT WITH SCHEMA EVOLUTION INTO t AS x BY NAME REPLACE ON x.id = s.id (SELECT * FROM u) AS s",
    "CREATE FUNCTION f AS 'com.example.F' USING JAR '/opt/lib/udf.jar'",
    "CREATE TEMPORARY FUNCTION f AS 'com.example.F' USING FILE '/opt/lib/f.py'",
    "CREATE FUNCTION f AS 'com.example.F' USING ARCHIVE '/opt/lib/a.zip'",
    "MSCK REPAIR TABLE t DROP PARTITIONS",
    "REPAIR TABLE t SYNC PARTITIONS",
    "SELECT TRANSFORM(a) USING 'cat' AS (b) FROM t",
    'SELECT TRANSFORM(a) USING "cat" FROM t',
    "SELECT TRANSFORM(a) USING /* c */ r'cat' FROM t",
    "SELECT reflect('java.util.UUID', 'randomUUID')",
    "SELECT java_method('java.util.UUID', 'randomUUID')",
    "SELECT try_reflect('java.util.UUID', 'randomUUID')",
    // Spark resolves a function name without case, quoted or not, and IDENTIFIER(<expr>) computes the name it calls.
    "SELECT `reflect`('java.util.UUID', 'randomUUID')",
    "SELECT `java_method`('java.util.UUID', 'randomUUID')",
    "SELECT `try_reflect`('java.util.UUID', 'randomUUID')",
    "SELECT system.builtin.`REFLECT` /* c */ ('java.util.UUID', 'randomUUID')",
    "SELECT \"Java_Method\"('java.util.UUID', 'randomUUID')",
    "SELECT IDENTIFIER('reflect')('java.util.UUID', 'randomUUID')",
    "SELECT identifier -- c\n('java' || '_method') /* d */ ('java.util.UUID', 'randomUUID')",
    // A dollar-quoted body is code the gate does not read: Spark 4.2 reads it as a metric view's YAML definition.
    "CREATE VIEW mv WITH METRICS LANGUAGE YAML AS $$\nversion: 0.1\nsource: s\nmeasures:\n  - name: total\n    expr: SUM(amount)\n$$",
    "SET spark.sql.variable.substitute=true",
    "SET spark.sql.defaultCatalog=lake",
    "SET spark.sql.catalog.lake=org.apache.iceberg.spark.SparkCatalog",
    "RESET",
    // A quoted key is one token, read past the white space and comments Spark hides.
    "SET `spark.sql.variable.substitute`/**/=true",
    "SET `spark.sql.variable.substitute`/**/=`true`",
    "RESET `spark.sql.variable.substitute`-- note",
    "RESET `spark.sql.defaultCatalog`/**/",
    "SET `spark.sql.variable.substitute`=true",
    "SET　`spark.sql.defaultCatalog`=`lake`",
    'SET "spark.sql.variable.substitute"/**/=true',
  ])("asks for %j", (sql) => {
    expect(isDangerousQuery(sql, "spark")).toBe(true);
  });

  test("a CTE-led DELETE asks with a raw string or a hint in its CTE list, and so does a later statement", () => {
    expect(isDangerousQuery("WITH x AS (SELECT r'C:\\' AS a) DELETE FROM t", "spark")).toBe(true);
    expect(isDangerousQuery("WITH x AS (SELECT /*+ REPARTITION(2) */ a FROM u) DELETE FROM t", "spark")).toBe(true);
    expect(isDangerousQuery("SELECT 1; SET spark.sql.variable.substitute=true", "spark")).toBe(true);
    // A comment that holds `/*+` ends at its first `*/`, so the DROP after it is code.
    expect(isDangerousQuery("SELECT 1 /* x /*+ */ ; DROP TABLE t; -- */", "spark")).toBe(true);
    expect(isDangerousQuery("BEGIN SELECT r'\\'; DROP TABLE t; SELECT '\\''; END", "spark")).toBe(true);
  });

  test("a CTE-led DELETE after a `--` comment a backslash continues asks, as Spark reads it", () => {
    // Spark reads `WITH c AS (SELECT 1 ) DELETE FROM u`: the backslash carries the comment over `) SELECT 1 --`.
    expect(isDangerousQuery("WITH c AS (SELECT 1 -- note \\\n) SELECT 1 --\n) DELETE FROM u", "spark")).toBe(true);
  });

  test("a CTE-led INSERT OVERWRITE on the line after a lone carriage return asks, as Spark reads it", () => {
    // Spark ends the `--` comment at the carriage return and reads `WITH c AS (SELECT 1) INSERT OVERWRITE TABLE u
    // SELECT 1`; a comment read on to the line feed leaves `WITH c AS (SELECT 1) SELECT 1`, which does not ask.
    expect(isDangerousQuery("WITH c AS (SELECT 1) -- note\rINSERT OVERWRITE TABLE u\nSELECT 1", "spark")).toBe(true);
  });

  test("a CTE-led DELETE after a hint closed right before `*` asks: `*/*` is the hint's closer and a `*`", () => {
    expect(isDangerousQuery("WITH c AS (SELECT /*+ H */* FROM t) DELETE FROM u -- */", "spark")).toBe(true);
  });

  test("schema evolution and a REPLACE ask only where the INSERT overwrites or replaces rows", () => {
    expect(isDangerousQuery("INSERT WITH SCHEMA EVOLUTION /* note */ OVERWRITE t SELECT 1", "spark")).toBe(true);
    expect(isDangerousQuery("INSERT INTO t REPLACE -- note\nON t.id = 1 SELECT 1", "spark")).toBe(true);
    expect(isDangerousQuery("INSERT WITH SCHEMA EVOLUTION INTO t SELECT 1", "spark")).toBe(false);
    expect(isDangerousQuery("CREATE VIEW v WITH SCHEMA EVOLUTION AS SELECT 1", "spark")).toBe(false);
    expect(isDangerousQuery("SELECT replace(a, 'x', 'y') FROM t JOIN u ON t.id = u.id", "spark")).toBe(false);
  });

  test("a quoted reflection name asks only where a `(` follows it, and IDENTIFIER only where its name is called", () => {
    expect(isDangerousQuery("SELECT `Reflect` ('java.util.UUID', 'randomUUID')", "spark")).toBe(true);
    expect(isDangerousQuery("SELECT `reflect`, `java_method` FROM t", "spark")).toBe(false);
    expect(isDangerousQuery("SELECT `reflection`('a') FROM t", "spark")).toBe(false);
    expect(isDangerousQuery("SELECT * FROM IDENTIFIER('t') WHERE IDENTIFIER('c') > 1", "spark")).toBe(false);
    // The text cannot tell a column list from a call's arguments, so a table IDENTIFIER names before one asks too.
    expect(isDangerousQuery("CREATE TABLE IDENTIFIER('t') (a INT)", "spark")).toBe(true);
  });

  test("a dollar-quoted body asks only where it stands at a code position", () => {
    expect(isDangerousQuery("CREATE VIEW mv WITH METRICS LANGUAGE YAML AS $m$ source: s $m$", "spark")).toBe(true);
    expect(isDangerousQuery("SELECT '$$x$$', `$$y$$` FROM t -- $$z$$", "spark")).toBe(false);
  });

  test.each([
    "SELECT transform(arr, x -> x + 1) FROM t",
    "SELECT map(1, 2)",
    "SELECT reflection FROM t",
    "SELECT * FROM a JOIN b USING (id)",
    "CREATE TABLE t (a INT) USING parquet",
    "SET spark.sql.shuffle.partitions=8",
    "SET TIME ZONE 'UTC'",
    "SELECT /*+ MERGE(t) */ * FROM t JOIN u ON t.id = u.id",
    "SELECT r'C:\\' AS a",
    "INSERT INTO t VALUES (1)",
    "USE NAMESPACE studio",
    "SET CATALOG 'lake'",
    "CACHE TABLE t",
    // A SET without `=` only shows the key's value, and these forms name no listed key.
    "SET spark.sql.variable.substitute",
    "SET `spark.sql.defaultCatalog`",
    "SET VAR x = 1",
    "SET PATH = DEFAULT_PATH",
    "SET -v",
  ])("does not ask for %j", (sql) => {
    expect(isDangerousQuery(sql, "spark")).toBe(false);
  });

  test.each(["postgres", "databend", "snowflake"] as const)("%s keeps its verdicts", (type) => {
    expect(isDangerousQuery("SELECT reflect('a', 'b')", type)).toBe(false);
    expect(isDangerousQuery("SELECT try_reflect('a', 'b')", type)).toBe(false);
    expect(isDangerousQuery("SELECT `reflect`('a', 'b')", type)).toBe(false);
    expect(isDangerousQuery("SELECT IDENTIFIER('reflect')('a', 'b')", type)).toBe(false);
    expect(isDangerousQuery("SET spark.sql.variable.substitute=true", type)).toBe(false);
    expect(isDangerousQuery("SELECT TRANSFORM(a) USING 'cat' FROM t", type)).toBe(false);
  });
});

// MERGE writes rows on every engine that has it, whichever WHEN branches it carries, so it is a shared keyword like
// UPDATE and DELETE rather than a form each row declares.
describe("MERGE asks on every SQL engine", () => {
  test.each([
    ["MERGE t USING s ON 1=1 WHEN MATCHED THEN DELETE;", "mssql"],
    ["MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN DELETE", "postgres"],
    ["merge into t using s on t.id = s.id when not matched then insert values (s.id)", "postgres"],
    ["WITH s AS (SELECT 1 AS id) MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN DELETE", "postgres"],
    ["-- sync\nMERGE INTO t USING s ON (t.id = s.id) WHEN MATCHED THEN DELETE WHERE 1 = 1", "oracle"],
    ["BEGIN MERGE INTO t USING s ON (t.id = s.id) WHEN MATCHED THEN DELETE WHERE 1 = 1; END;", "oracle"],
    ["MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN DELETE", "db2"],
    ["MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN DELETE", "duckdb"],
    ["MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN DELETE", "trino"],
    ["MERGE ds.t USING ds.s ON t.id = s.id WHEN MATCHED THEN DELETE", "bigquery"],
    ["MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN DELETE", "databend"],
    ["MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN DELETE", "snowflake"],
    ["MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN DELETE", "spark"],
    ["SELECT 1; MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN DELETE", "postgres"],
  ] as const)("%j on %s", (sql, type) => {
    expect(isDangerousQuery(sql, type)).toBe(true);
  });

  test("a name or a literal that only spells the word does not ask", () => {
    expect(isDangerousQuery("SELECT * FROM merge_log", "postgres")).toBe(false);
    expect(isDangerousQuery("SELECT 'MERGE INTO t' AS note", "mssql")).toBe(false);
  });
});

// PostgreSQL's DO runs an anonymous block whose body is a literal the gate does not read, so it asks whatever the body
// does; the DO of ON CONFLICT and of CREATE RULE is followed by a word, never by a body, and does not.
describe("a PostgreSQL DO block asks", () => {
  test.each([
    "DO $$ BEGIN DELETE FROM t; END $$",
    "DO $body$ BEGIN DROP TABLE t; END $body$",
    "do /* c */ $$ BEGIN RAISE NOTICE 'x'; END $$",
    "DO 'BEGIN DELETE FROM t; END'",
    "DO LANGUAGE plpgsql $$ BEGIN DELETE FROM t; END $$",
    "SELECT 1; DO $$ BEGIN DELETE FROM t; END $$",
  ])("%j", (sql) => {
    expect(isDangerousQuery(sql, "postgres")).toBe(true);
  });

  test.each([
    "INSERT INTO t VALUES (1) ON CONFLICT DO NOTHING",
    "BEGIN; INSERT INTO t VALUES (1) ON CONFLICT (id) DO NOTHING; COMMIT;",
    "CREATE RULE r AS ON INSERT TO t DO INSTEAD NOTHING",
    "SELECT 'DO $$ BEGIN DELETE FROM t; END $$' AS note",
    "SELECT do FROM t WHERE do = 'x'",
  ])("does not ask for %j", (sql) => {
    expect(isDangerousQuery(sql, "postgres")).toBe(false);
  });

  test("MySQL's DO, which evaluates expressions, is not read as a block", () => {
    expect(isDangerousQuery("DO SLEEP(1)", "mysql")).toBe(false);
    expect(isDangerousQuery("DO 'x'", "mysql")).toBe(false);
  });
});

// An INSERT-shaped statement whose text overwrites or deletes rows already there changes rows, so it asks as UPDATE and
// DELETE do. The gate reads the statement, not the table: a plain INSERT and an INSERT ... SELECT do not ask, also where
// the table's own definition turns them into a replace.
describe("MySQL's statements that overwrite rows through an INSERT ask", () => {
  // REPLACE deletes the row a new one collides with on a primary or unique key, with or without INTO; ON DUPLICATE KEY
  // UPDATE updates it, after VALUES, SET or SELECT. Measured on MySQL 8.4.13: each ran from the editor with no dialog.
  // INSERT OVERWRITE is StarRocks' and Apache Doris' (TABLE is Doris' spelling): it replaces every row of the table or
  // of the partitions it names. The relatives on the mysql type id have no row of their own, so they get these answers.
  test.each([
    "REPLACE INTO t (id, v) VALUES (1, 'a')",
    "REPLACE t (id, v) VALUES (1, 'a')",
    "REPLACE LOW_PRIORITY INTO t VALUES (1, 'a')",
    "REPLACE INTO t SET id = 1, v = 'a'",
    "REPLACE INTO t SELECT id, v FROM u",
    "replace into t values (1, 'a')",
    "-- refresh\nREPLACE INTO t VALUES (1, 'a')",
    "# refresh\nREPLACE INTO t VALUES (1, 'a')",
    "INSERT INTO t (id, v) VALUES (1, 'a') ON DUPLICATE KEY UPDATE v = 'b'",
    "INSERT INTO t SET id = 1, v = 'a' ON DUPLICATE KEY UPDATE v = 'b'",
    "INSERT INTO t SELECT id, v FROM u ON DUPLICATE KEY UPDATE v = u.v",
    "INSERT INTO t VALUES (1, 'a') AS n ON DUPLICATE KEY UPDATE v = n.v",
    "insert into t values (1, 'a') on /* c */ duplicate key -- d\nupdate v = 'b'",
    "SELECT 1; REPLACE INTO t VALUES (1, 'a')",
    "SELECT 1; INSERT INTO t VALUES (1, 'a') ON DUPLICATE KEY UPDATE v = 'b'",
    "INSERT OVERWRITE t SELECT id, v FROM u",
    "INSERT OVERWRITE t PARTITION (p1) SELECT id, v FROM u",
    "INSERT OVERWRITE t VALUES (1, 'a')",
    "INSERT OVERWRITE TABLE t SELECT id, v FROM u",
    "insert /* c */ overwrite t select id, v from u",
    "SELECT 1; INSERT OVERWRITE t SELECT id, v FROM u",
  ])("asks for %j", (sql) => {
    expect(isDangerousQuery(sql, "mysql")).toBe(true);
  });

  test.each([
    "INSERT INTO t (id, v) VALUES (1, 'a')",
    "INSERT INTO t SELECT id, v FROM u",
    "INSERT IGNORE INTO t VALUES (1, 'a')",
    "INSERT INTO overwrite VALUES (1, 'a')",
    "SELECT REPLACE(v, 'a', 'b') FROM t",
    "SELECT 'REPLACE INTO t VALUES (1)' AS note",
    "INSERT INTO t VALUES ('ON DUPLICATE KEY UPDATE')",
    "INSERT INTO t VALUES (1, 'a') # ON DUPLICATE KEY UPDATE v = 'b'",
    "CREATE TABLE t (id INT, ts TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP)",
  ])("does not ask for %j", (sql) => {
    expect(isDangerousQuery(sql, "mysql")).toBe(false);
  });

  test("a script led by BEGIN that only calls REPLACE() asks: inside a block every form counts anywhere in the code", () => {
    // The accepted cost of reading a REPLACE without INTO as the statement: the gate reads a block's code for its
    // forms, and a false prompt costs one click where silence costs an unconfirmed REPLACE.
    expect(isDangerousQuery("BEGIN; SELECT REPLACE(v, 'a', 'b') FROM t; COMMIT;", "mysql")).toBe(true);
  });

  const REPLACED_WITHOUT_ROWS = [
    "CREATE OR REPLACE VIEW v AS SELECT 1 AS x",
    "CREATE OR REPLACE PROCEDURE p() SELECT 1",
    "CREATE OR REPLACE FUNCTION f() RETURNS INT DETERMINISTIC RETURN 1",
  ];

  test.each(REPLACED_WITHOUT_ROWS)(
    "a script led by BEGIN that holds %j asks: the same accepted false prompt",
    (sql) => {
      // The object holds no rows of its own, but inside a block led by BEGIN the gate reads every form anywhere in the
      // code, so the REPLACE in CREATE OR REPLACE counts as the statement: one click, the fail-safe direction.
      expect(isDangerousQuery(`BEGIN; ${sql}; COMMIT;`, "mysql")).toBe(true);
    },
  );

  test.each(REPLACED_WITHOUT_ROWS.flatMap((sql) => [sql, `SELECT 1; ${sql}`, `START TRANSACTION; ${sql}; COMMIT;`]))(
    "does not ask for %j outside a script led by BEGIN",
    (sql) => {
      expect(isDangerousQuery(sql, "mysql")).toBe(false);
    },
  );

  test.each(["postgres", "mssql", "oracle"] as const)("%s keeps its verdicts", (type) => {
    expect(isDangerousQuery("SELECT REPLACE(v, 'a', 'b') FROM t", type)).toBe(false);
    expect(isDangerousQuery("INSERT INTO t VALUES (1, 'a') ON DUPLICATE KEY UPDATE v = 'b'", type)).toBe(false);
  });
});

describe("SQLite's statements that overwrite rows through an INSERT ask", () => {
  // REPLACE INTO and INSERT OR REPLACE delete the row a new one collides with on a primary or unique key, and so a
  // different row than the one the key names. OR ROLLBACK, OR ABORT and OR FAIL refuse the new row with an error and
  // OR IGNORE skips it, so none of them changes a row that is there (measured through bun:sqlite on SQLite 3.53.4, and
  // on sqld 0.24.33 for libSQL, which reads the same grammar).
  const ENGINES = ["sqlite", "libsql"] as const;
  const pairs = (statements: readonly string[]) =>
    ENGINES.flatMap((type) => statements.map((sql) => [type, sql] as const));

  test.each(
    pairs([
      "REPLACE INTO t (id, v) VALUES (1, 'a')",
      "INSERT OR REPLACE INTO t (id, v) VALUES (1, 'a')",
      "replace into t values (1, 'a')",
      "insert or replace into t values (1, 'a')",
      "INSERT /* c */ OR -- d\nREPLACE INTO t VALUES (1, 'a')",
      "WITH c AS (SELECT 1 AS id) REPLACE INTO t SELECT id, 'a' FROM c",
      "WITH c AS (SELECT 1 AS id) INSERT OR REPLACE INTO t SELECT id, 'a' FROM c",
      "SELECT 1; REPLACE INTO t VALUES (1, 'a')",
      "BEGIN; INSERT OR REPLACE INTO t VALUES (1, 'a'); COMMIT;",
    ]),
  )("%s asks for %j", (type, sql) => {
    expect(isDangerousQuery(sql, type)).toBe(true);
  });

  test.each(
    pairs([
      "INSERT INTO t (id, v) VALUES (1, 'a')",
      "INSERT INTO t SELECT id, v FROM u",
      "INSERT OR IGNORE INTO t VALUES (1, 'a')",
      "INSERT OR ABORT INTO t VALUES (1, 'a')",
      "INSERT OR FAIL INTO t VALUES (1, 'a')",
      "INSERT OR ROLLBACK INTO t VALUES (1, 'a')",
      "SELECT replace(v, 'a', 'b') FROM t",
      "BEGIN; SELECT replace(v, 'a', 'b') FROM t; COMMIT;",
      "SELECT 'INSERT OR REPLACE INTO t' AS note",
    ]),
  )("%s does not ask for %j", (type, sql) => {
    expect(isDangerousQuery(sql, type)).toBe(false);
  });
});

describe("MySQL's LOAD DATA and LOAD XML that replace rows ask", () => {
  // REPLACE before INTO TABLE deletes the row a loaded one collides with on a primary or unique key. Measured on MySQL
  // 8.4.13: `LOAD DATA INFILE ... REPLACE INTO TABLE t` turned (1, 'a', 'keep-me') into (1, 'loaded', NULL) from the
  // editor with no dialog, IGNORE kept the row, and a load with neither refused the duplicate with ERROR 1062. The words
  // follow a file name, not the statement's keyword, so the form is read anywhere in the code.
  test.each([
    "LOAD DATA INFILE '/var/lib/mysql-files/rows.csv' REPLACE INTO TABLE t FIELDS TERMINATED BY ','",
    "LOAD DATA LOCAL INFILE 'rows.csv' REPLACE INTO TABLE t",
    "LOAD DATA LOW_PRIORITY LOCAL INFILE 'rows.csv' REPLACE INTO TABLE probe.t (id, v)",
    "LOAD XML LOCAL INFILE 'rows.xml' REPLACE INTO TABLE t ROWS IDENTIFIED BY '<row>'",
    "load data local infile 'rows.csv' replace into table t",
    "LOAD DATA INFILE 'rows.csv' REPLACE /* c */ INTO -- d\nTABLE t",
    "LOAD DATA INFILE 'rows.csv' REPLACE INTO TABLE `t`",
    "SELECT 1; LOAD DATA INFILE 'rows.csv' REPLACE INTO TABLE t",
  ])("asks for %j", (sql) => {
    expect(isDangerousQuery(sql, "mysql")).toBe(true);
  });

  // What the code form could newly catch and must not: a load that keeps the rows there, the words in a literal or a
  // comment, and a REPLACE() call, which a `(` follows rather than INTO.
  test.each([
    "LOAD DATA INFILE 'rows.csv' IGNORE INTO TABLE t",
    "LOAD DATA INFILE 'rows.csv' INTO TABLE t",
    "LOAD DATA INFILE 'replace into table.csv' INTO TABLE t",
    "LOAD DATA INFILE 'rows.csv' INTO TABLE t # REPLACE INTO TABLE t",
    "SELECT 'REPLACE INTO TABLE t' AS note",
    "SELECT REPLACE(note, 'INTO', 'TABLE') FROM t",
    "SELECT `replace` FROM t",
    "CREATE TABLE u REPLACE SELECT id, v FROM t",
  ])("does not ask for %j", (sql) => {
    expect(isDangerousQuery(sql, "mysql")).toBe(false);
  });

  test("SingleStore's CREATE PIPELINE with a replacing load asks, the accepted false prompt of the form", () => {
    // SingleStore connects through the mysql type id, and its pipeline definition writes the same words
    // (`CREATE PIPELINE ... AS LOAD DATA ... REPLACE INTO TABLE t`, SingleStore reference "CREATE PIPELINE"). Creating a
    // pipeline loads nothing, and the START PIPELINE that runs the replacing load does not ask: the definition is the
    // only text that shows the REPLACE, so the prompt is kept there.
    expect(isDangerousQuery("CREATE PIPELINE p AS LOAD DATA S3 'bucket/key' REPLACE INTO TABLE t", "mysql")).toBe(true);
    expect(isDangerousQuery("START PIPELINE p", "mysql")).toBe(false);
  });
});

describe("MariaDB's CREATE OR REPLACE TABLE asks on a mysql connection", () => {
  // MariaDB connects through the mysql type id. Measured on MariaDB 11.8.9: CREATE OR REPLACE TABLE dropped t and its
  // row with no dialog, and the AS SELECT form left only the selected row. MySQL refuses the TABLE form (8.4.13, ERROR
  // 1064), so on MySQL it never runs.
  test.each([
    "CREATE OR REPLACE TABLE t (id INT PRIMARY KEY, v VARCHAR(32))",
    "CREATE OR REPLACE TABLE t AS SELECT 2 AS id, 'other' AS v",
    "CREATE OR REPLACE TABLE t LIKE u",
    "create or replace table t (id int)",
    "CREATE /* c */ OR -- d\nREPLACE TABLE t (id INT)",
    "SELECT 1; CREATE OR REPLACE TABLE t (id INT)",
    // A TEMPORARY table replaces the session's temporary table of that name and its rows: measured on MariaDB 11.8.9,
    // a temporary table holding a row read none after it, and the AS SELECT form left only the selected row, while a
    // base table of the same name kept its row. DROP TEMPORARY TABLE asks for the same rows. MySQL 8.4.13 refuses the
    // statement with ERROR 1064.
    "CREATE OR REPLACE TEMPORARY TABLE tt (id INT, v VARCHAR(32))",
    "CREATE OR REPLACE TEMPORARY TABLE tt AS SELECT 9 AS id, 'other' AS v",
    "create or replace temporary table tt (id int)",
    "CREATE OR /* c */ REPLACE -- d\nTEMPORARY TABLE tt (id INT)",
  ])("asks for %j", (sql) => {
    expect(isDangerousQuery(sql, "mysql")).toBe(true);
  });

  // Each replaces an object that holds no rows of its own and kept t's row on MariaDB 11.8.9.
  test.each([
    "CREATE OR REPLACE VIEW v AS SELECT 1 AS x",
    "CREATE OR REPLACE PROCEDURE p() SELECT 1",
    "CREATE OR REPLACE FUNCTION f() RETURNS INT DETERMINISTIC RETURN 1",
    "CREATE TABLE IF NOT EXISTS t (id INT)",
    "CREATE TEMPORARY TABLE tt (id INT)",
  ])("does not ask for %j", (sql) => {
    expect(isDangerousQuery(sql, "mysql")).toBe(false);
  });
});

describe("Databend's REPLACE asks", () => {
  // REPLACE deletes the row a new one collides with on the key its ON clause names. Measured on Databend
  // v1.2.951-nightly: REPLACE INTO turned (1, 'a', 'keep-me') into (1, 'new', NULL) from the editor with no dialog, INTO
  // is optional (`REPLACE t ON (id) VALUES ...` replaced the row too), and ON is required ("expecting `ON`").
  test.each([
    "REPLACE INTO t ON (id) VALUES (1, 'a')",
    "REPLACE t ON (id) VALUES (1, 'a')",
    "REPLACE INTO t (id, v) ON (id) SELECT id, v FROM u",
    "replace into t on (id) values (1, 'a')",
    "-- refresh\nREPLACE /* c */ INTO t ON (id) VALUES (1, 'a')",
    "SELECT 1; REPLACE INTO t ON (id) VALUES (1, 'a')",
    "BEGIN; REPLACE INTO t ON (id) VALUES (1, 'a'); COMMIT;",
  ])("asks for %j", (sql) => {
    expect(isDangerousQuery(sql, "databend")).toBe(true);
  });

  test.each([
    "INSERT INTO t VALUES (1, 'a')",
    "SELECT replace(v, 'a', 'b') FROM t",
    "BEGIN; SELECT replace(v, 'a', 'b') FROM t; COMMIT;",
    "SELECT 'REPLACE INTO t ON (id)' AS note",
  ])("does not ask for %j", (sql) => {
    expect(isDangerousQuery(sql, "databend")).toBe(false);
  });

  test("a script led by BEGIN that calls replace() before an ON asks: inside a block the form is read anywhere", () => {
    // The accepted cost of reading REPLACE with the ON that every REPLACE statement carries: in a block the gate reads
    // the form anywhere in the code, and a join's ON after the call satisfies it, the fail-safe direction.
    expect(
      isDangerousQuery("BEGIN; SELECT replace(t.v, 'a', 'b') FROM t JOIN u ON t.id = u.id; COMMIT;", "databend"),
    ).toBe(true);
  });
});

describe("DuckDB's INSERT OR REPLACE asks", () => {
  // Measured on DuckDB 1.5.5: INSERT OR REPLACE overwrote (1, 'a', 'keep-me') with (1, 'new', NULL) from the editor with
  // no dialog, BY NAME included, and ON CONFLICT ... DO UPDATE SET updated it, which the code-wide UPDATE ... SET
  // reading already asks about. INSERT OR IGNORE, ON CONFLICT DO NOTHING, a plain INSERT and INSERT ... BY NAME or BY
  // POSITION kept the row, refusing a duplicate key with a Constraint Error where they do not skip it.
  test.each([
    "INSERT OR REPLACE INTO t VALUES (1, 'a')",
    "INSERT OR REPLACE INTO t (id, v) VALUES (1, 'a')",
    "INSERT OR REPLACE INTO t BY NAME SELECT 1 AS id, 'a' AS v",
    "insert or replace into t values (1, 'a')",
    "INSERT /* c */ OR -- d\nREPLACE INTO t VALUES (1, 'a')",
    "WITH c AS (SELECT 1 AS id) INSERT OR REPLACE INTO t SELECT id, 'a' FROM c",
    "SELECT 1; INSERT OR REPLACE INTO t VALUES (1, 'a')",
    "BEGIN; INSERT OR REPLACE INTO t VALUES (1, 'a'); COMMIT;",
    "INSERT INTO t VALUES (1, 'a') ON CONFLICT (id) DO UPDATE SET v = EXCLUDED.v",
  ])("asks for %j", (sql) => {
    expect(isDangerousQuery(sql, "duckdb")).toBe(true);
  });

  test.each([
    "INSERT INTO t VALUES (1, 'a')",
    "INSERT OR IGNORE INTO t VALUES (1, 'a')",
    "INSERT INTO t VALUES (1, 'a') ON CONFLICT DO NOTHING",
    "INSERT INTO t BY NAME SELECT 1 AS id, 'a' AS v",
    "INSERT INTO t BY POSITION VALUES (1, 'a')",
    "SELECT replace(v, 'a', 'b') FROM t",
    "BEGIN; SELECT replace(v, 'a', 'b') FROM t; COMMIT;",
    "SELECT 'INSERT OR REPLACE INTO t' AS note",
  ])("does not ask for %j", (sql) => {
    expect(isDangerousQuery(sql, "duckdb")).toBe(false);
  });
});

describe("a typed confirmation the caller already read", () => {
  const onClose = mock(() => {});
  const onProceed = mock((_typed?: string) => {});
  const proceed = () => screen.getByRole("button", { name: "Execute Query" }) as HTMLButtonElement;
  const safe = async () => ({
    riskLevel: "low" as const,
    summary: "s",
    warnings: [],
    affectedRows: "",
    cascadeEffects: "",
    recommendation: "",
  });

  beforeEach(() => {
    onClose.mockClear();
    onProceed.mockClear();
  });

  afterEach(() => {
    cleanup();
  });

  test("draws the field and targets from the prop", async () => {
    const name = crypto.randomUUID();
    const target = `/${crypto.randomUUID()}/`;
    render(
      <QuerySafetyDialog
        isOpen
        query="DELETE FROM t"
        schemaContext=""
        databaseType="postgres"
        connectionName={name}
        typedConfirmation={{ type: "connection-name", expected: name, targets: [target] }}
        onClose={onClose}
        onProceed={onProceed}
        onAnalyzeSafety={safe}
      />,
    );
    const dialog = screen.getByRole("alertdialog");
    expect(dialog.textContent).toContain(target);
    const field = screen.getByLabelText(`Type ${name} to confirm`) as HTMLInputElement;
    await waitFor(() => expect(screen.queryByRole("button", { name: "Skip analysis" })).toBeNull());
    expect(proceed().disabled).toBe(true);
    fireEvent.change(field, { target: { value: name.toUpperCase() } });
    expect(proceed().disabled).toBe(true);
    fireEvent.change(field, { target: { value: name } });
    expect(proceed().disabled).toBe(false);
  });

  test("a text ask from the prop draws its field with no targets", () => {
    const text = `/${crypto.randomUUID()}/`;
    render(
      <QuerySafetyDialog
        isOpen
        query="lease revoke 694d77aa9e38260f"
        schemaContext=""
        databaseType="etcd"
        connectionName={crypto.randomUUID()}
        typedConfirmation={{ type: "text", expected: text }}
        onClose={onClose}
        onProceed={onProceed}
      />,
    );
    expect(screen.getByLabelText(`Type ${text} to confirm`)).toBeTruthy();
    expect(screen.getByRole("alertdialog").textContent).not.toContain("Targets");
  });

  test("a name ask with no targets draws the field and no targets list", () => {
    const name = crypto.randomUUID();
    render(
      <QuerySafetyDialog
        isOpen
        query="del /a /b"
        schemaContext=""
        databaseType="etcd"
        connectionName={name}
        typedConfirmation={{ type: "connection-name", expected: name, targets: [] }}
        onClose={onClose}
        onProceed={onProceed}
      />,
    );
    expect(screen.getByLabelText(`Type ${name} to confirm`)).toBeTruthy();
    expect(screen.getByRole("alertdialog").textContent).not.toContain("Targets");
  });

  test("a null prop draws no field", () => {
    render(
      <QuerySafetyDialog
        isOpen
        query="del /a /b"
        schemaContext=""
        databaseType="etcd"
        connectionName={crypto.randomUUID()}
        typedConfirmation={null}
        onClose={onClose}
        onProceed={onProceed}
      />,
    );
    expect(within(screen.getByRole("alertdialog")).queryByRole("textbox")).toBeNull();
    expect(proceed().disabled).toBe(false);
  });

  test("Proceed hands the typed value to onProceed", () => {
    const name = crypto.randomUUID();
    render(
      <QuerySafetyDialog
        isOpen
        query="del /a /b"
        schemaContext=""
        databaseType="etcd"
        connectionName={name}
        typedConfirmation={{ type: "connection-name", expected: name, targets: ["/a"] }}
        onClose={onClose}
        onProceed={onProceed}
      />,
    );
    fireEvent.change(screen.getByLabelText(`Type ${name} to confirm`), { target: { value: name } });
    fireEvent.click(proceed());
    expect(onProceed.mock.calls).toEqual([[name]]);
  });

  test("Proceed of the dialog's own reading hands the value it asked for", () => {
    render(
      <QuerySafetyDialog
        isOpen
        query="del /App/ --prefix"
        schemaContext=""
        databaseType="etcd"
        connectionName={crypto.randomUUID()}
        onClose={onClose}
        onProceed={onProceed}
      />,
    );
    fireEvent.change(screen.getByLabelText("Type /App/ to confirm"), { target: { value: "/App/" } });
    fireEvent.click(proceed());
    expect(onProceed.mock.calls).toEqual([["/App/"]]);
  });

  test("Proceed without a field hands no value", async () => {
    render(
      <QuerySafetyDialog
        isOpen
        query="DELETE FROM t"
        schemaContext=""
        databaseType="postgres"
        connectionName={crypto.randomUUID()}
        onClose={onClose}
        onProceed={onProceed}
        onAnalyzeSafety={safe}
      />,
    );
    await waitFor(() => expect(proceed().disabled).toBe(false));
    fireEvent.click(proceed());
    expect(onProceed.mock.calls).toEqual([[]]);
  });
});

describe("a typed field reopened during the dialog's exit animation", () => {
  // The content's exit animation keeps it mounted after it closes (Radix Presence waits for `animationend`), and
  // happy-dom reports no animation, so the stub below reports one on closed content the way a browser does. A dialog
  // reopened before the animation ends is a new ask: the field starts empty and Proceed waits for the name again.
  const realGetComputedStyle = globalThis.getComputedStyle;

  beforeEach(() => {
    const stub = (element: Element, pseudo?: string | null) => {
      // A browser's computed style is live, and Presence keeps the one it read on mount, so the stub answers from
      // the element's state at each read.
      const style = realGetComputedStyle(element, pseudo);
      return new Proxy(style, {
        get: (target, property) =>
          property === "animationName" && element.getAttribute("data-state") === "closed"
            ? "exit"
            : Reflect.get(target, property, target),
      });
    };
    globalThis.getComputedStyle = stub as typeof globalThis.getComputedStyle;
    window.getComputedStyle = stub as typeof window.getComputedStyle;
  });

  afterEach(() => {
    cleanup();
    globalThis.getComputedStyle = realGetComputedStyle;
    window.getComputedStyle = realGetComputedStyle;
  });

  test("an opening with the same expected name starts from an empty field and a disabled Proceed", () => {
    const name = crypto.randomUUID();
    const dialog = (isOpen: boolean) => (
      <QuerySafetyDialog
        isOpen={isOpen}
        query="del /a /b"
        schemaContext=""
        databaseType="etcd"
        connectionName={name}
        typedConfirmation={{ type: "connection-name", expected: name, targets: ["/a"] }}
        onClose={() => {}}
        onProceed={() => {}}
      />
    );
    const { rerender } = render(dialog(true));
    const content = screen.getByRole("alertdialog");
    fireEvent.change(screen.getByLabelText(`Type ${name} to confirm`), { target: { value: name } });
    rerender(dialog(false));
    rerender(dialog(true));
    // The same content node, so the reopening happened inside the exit animation rather than after an unmount.
    expect(screen.getByRole("alertdialog")).toBe(content);
    const again = screen.getByLabelText(`Type ${name} to confirm`) as HTMLInputElement;
    expect(again.value).toBe("");
    expect((screen.getByRole("button", { name: "Execute Query" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
