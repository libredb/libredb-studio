import "../../../setup-dom";
import "../../../helpers/mock-navigation";

import { mock } from "bun:test";
import React from "react";

/**
 * The editor language an etcd tab registers before the editor mounts: describe "QueryEditor" > "registers the etcd
 * language before the editor mounts, beside LibreDB (#1089)", moved out of the shared test
 * tests/components/QueryEditor.test.tsx with its describe path, inputs, assertions and comment kept (its title said
 * "beside LibreDB and PromQL" until LibreDB alone became the control, a language that never leaves), and
 * `createDefaultProps` copied. The Monaco editor is mocked as that file's mock is, cut to what a mount reads: it hands
 * `beforeMount` a Monaco whose `getLanguages` answers none, so each idempotent register call records its id, and
 * `onMount` an editor whose every method a mount calls is a no-op; the shared file's full editor mock stays there. The
 * rule over the custom languages stays in that file on the LibreDB, kubectl and Cypher registration titles. etcd's
 * switch removes tests/unit/db/etcd/ whole and names each title here in its case table.
 */
let capturedLanguageRegistrations: string[] = [];

mock.module("@monaco-editor/react", () => ({
  default: function MockEditor(props: {
    value?: string;
    defaultValue?: string;
    language?: string;
    onMount?: (...args: unknown[]) => void;
    beforeMount?: (...args: unknown[]) => void;
  }) {
    const { value, defaultValue, language, onMount, beforeMount } = props;
    // As @monaco-editor/react@4.7.0 does, the first render's text and handlers are kept and the handlers called once.
    const firstMountRef = React.useRef({ text: value ?? defaultValue ?? "", beforeMount, onMount });
    React.useEffect(() => {
      const { text, beforeMount: firstBeforeMount, onMount: firstOnMount } = firstMountRef.current;
      const monacoMock = {
        KeyMod: { CtrlCmd: 1, Alt: 2, Shift: 4 },
        KeyCode: { Enter: 13, KeyF: 70 },
        editor: { defineTheme: mock(() => {}) },
        languages: {
          getLanguages: () => [] as { id: string }[],
          register: mock((registered: { id: string }) => {
            capturedLanguageRegistrations.push(registered.id);
          }),
          setMonarchTokensProvider: mock(() => {}),
          setTokensProvider: mock(() => {}),
          setLanguageConfiguration: mock(() => {}),
          registerCompletionItemProvider: mock(() => ({ dispose: () => {} })),
        },
      };
      const editorMock = {
        getValue: () => text,
        getSelection: () => null,
        onDidBlurEditorText: () => {},
        onDidChangeCursorSelection: () => {},
        addCommand: () => {},
        addAction: () => {},
        createContextKey: () => ({ set: () => {}, get: () => false, reset: () => {} }),
        deltaDecorations: () => [],
        focus: () => {},
        updateOptions: () => {},
      };
      firstBeforeMount?.(monacoMock);
      firstOnMount?.(editorMock, monacoMock);
    }, []);
    return React.createElement("textarea", {
      "data-testid": "mock-monaco-editor",
      defaultValue: value ?? defaultValue ?? "",
      "aria-label": `${language ?? "sql"} editor`,
    });
  },
}));

mock.module("@/hooks/use-monaco-instance", () => ({
  useMonacoInstance: mock(() => null),
}));

// ── Imports AFTER mocks ─────────────────────────────────────────────────────
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cleanup } from "@testing-library/react";
import { QueryEditor } from "@/components/QueryEditor";
import { renderWithEngineCatalog as render } from "../../../helpers/engine-catalog";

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
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    capturedLanguageRegistrations = [];
  });

  test("registers the etcd language before the editor mounts, beside LibreDB (#1089)", () => {
    render(React.createElement(QueryEditor, createDefaultProps({ language: "etcd", value: "get /app/ --prefix" })));

    // A language registered before #1089 is the control: it reaches the same capture, so a
    // missing "etcd" is the component and not the mock.
    expect(capturedLanguageRegistrations).toContain("libredb");
    expect(capturedLanguageRegistrations).toContain("etcd");
  });
});
