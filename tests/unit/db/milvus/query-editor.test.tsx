import "../../../setup-dom";
import "../../../helpers/mock-navigation";

import { mock } from "bun:test";
import React from "react";

/**
 * The FORMAT button of a Milvus editor: Milvus's case moved out of the shared test tests/components/QueryEditor.test.tsx,
 * with its title, describe path, inputs and assertions kept, and `createDefaultProps` copied. The Monaco editor is
 * mocked as a plain textarea that never mounts Monaco, since the button's title is read from the toolbar alone; the
 * shared file's full editor mock stays there. The rule over every console language, that the button names the
 * language's own request, stays in that file on the planted console's Format title and the formatter census. Milvus's
 * switch removes tests/unit/db/milvus/ whole and names this title in its case table.
 */
mock.module("@monaco-editor/react", () => ({
  default: function MockEditor(props: { value?: string; defaultValue?: string; language?: string }) {
    return React.createElement("textarea", {
      "data-testid": "mock-monaco-editor",
      defaultValue: props.value ?? props.defaultValue ?? "",
      "aria-label": `${props.language ?? "sql"} editor`,
    });
  },
}));

mock.module("@/hooks/use-monaco-instance", () => ({
  useMonacoInstance: mock(() => null),
}));

// ── Imports AFTER mocks ─────────────────────────────────────────────────────
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup } from "@testing-library/react";
import { QueryEditor } from "@/components/QueryEditor";
import { renderWithEngineCatalog as render } from "../../../helpers/engine-catalog";

afterEach(cleanup);

function createDefaultProps(overrides: Partial<Parameters<typeof QueryEditor>[0]> = {}) {
  return {
    value: "SELECT * FROM users",
    onChange: mock(() => {}),
    language: "sql" as const,
    schemaContext: JSON.stringify([
      {
        name: "users",
        rowCount: 100,
        columns: [
          { name: "id", type: "integer", isPrimary: true },
          { name: "name", type: "varchar" },
        ],
      },
      {
        name: "orders",
        rowCount: 500,
        columns: [
          { name: "id", type: "integer", isPrimary: true },
          { name: "amount", type: "numeric" },
        ],
      },
    ]),
    ...overrides,
  };
}

describe("QueryEditor", () => {
  test("FORMAT button names a Milvus request in milvus mode, never SQL (vector-family spec 5.7)", () => {
    const { queryByText } = render(
      React.createElement(
        QueryEditor,
        createDefaultProps({ language: "milvus", value: 'POST /v2/vectordb/collections/list\n{"dbName": "default"}' }),
      ),
    );
    const formatBtn = queryByText("Format")!.closest("button");
    expect(formatBtn?.getAttribute("title")).toContain("Format Milvus request");
    expect(formatBtn?.getAttribute("title")).not.toContain("SQL");
  });
});
