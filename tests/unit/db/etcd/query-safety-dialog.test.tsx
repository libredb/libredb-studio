/**
 * etcd's row in the confirmation dialog: describe "QuerySafetyDialog" > "etcd's row" of the shared test
 * tests/components/QuerySafetyDialog.test.tsx, moved with its titles, describe path, inputs, assertions and comment kept.
 * The parts of that file the describe reads are copied as it writes them: its three side-effect imports, the engine
 * catalog render, `createStreamResponse`, `SAFE_PAYLOAD`, and the outer describe's `onClose`, `onProceed` and hooks. The
 * put's value is generated at run time rather than written as a literal.
 * The rules over every engine stay in the shared file, held on the stand-in row: describe "a vocabulary's typed
 * confirmation and its safety-analysis switch" and describe "a typed confirmation the caller already read". etcd's
 * switch removes tests/unit/db/etcd/ whole and names each title here in its case table.
 */
import "../../../setup-dom";
import "../../../helpers/mock-sonner";
import "../../../helpers/mock-navigation";

import React from "react";
import { describe, test, expect, beforeEach, afterEach, mock } from "bun:test";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { QuerySafetyDialog } from "@/components/QuerySafetyDialog";
import { renderWithEngineCatalog as render } from "../../../helpers/engine-catalog";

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
  const SAFE_PAYLOAD = {
    riskLevel: "safe",
    summary: "Read-only query.",
    warnings: [],
    affectedRows: "none",
    cascadeEffects: "none",
    recommendation: "Proceed.",
  };

  beforeEach(() => {
    onClose.mockClear();
    onProceed.mockClear();
  });

  afterEach(() => {
    cleanup();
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
          query={`put /app/token ${crypto.randomUUID()}`}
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
