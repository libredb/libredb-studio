import "../../../setup-dom";
import "../../../helpers/mock-navigation";

import { mock, type Mock } from "bun:test";
import React from "react";

/**
 * The InfluxQL editor language in the editor: describe "QueryEditor" > "registers the influxql language before the
 * editor mounts, beside the other custom languages" and describe "QueryEditor" > "the InfluxQL completion provider
 * registers for an influxql editor only" with its two titles, moved out of the shared test
 * tests/components/QueryEditor.test.tsx with their describe paths, inputs, assertions and comment kept, and
 * `createDefaultProps` copied. The Monaco editor is mocked as etcd's copy (tests/unit/db/etcd/query-editor.test.tsx)
 * cuts that file's mock to what a mount reads; `@/hooks/use-monaco-instance` answers the settable
 * `mockUseMonacoReturn`, as that file's mock does, so the completion cases hand the component the Monaco their
 * registrations record in; and that file's mocks of `@/lib/editor/sql-completions` and of the MongoDB editor
 * completions are copied with their export lists, since the completion cases assert neither registers. The rules over
 * the custom languages stay in that file on the Cypher and Firestore registration titles and completion describes. The
 * pair's switch ports or removes tests/unit/db/influxdb/ and names each title here in its case table.
 */
let capturedLanguageRegistrations: string[] = [];
let mockUseMonacoReturn: unknown = null;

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
  useMonacoInstance: mock(() => mockUseMonacoReturn),
}));

// ── Mock editor/sql-completions ─────────────────────────────────────────────
const mockRegisterSQLCompletionProvider = mock((..._args: unknown[]) => ({ dispose: mock(() => {}) }));
mock.module("@/lib/editor/sql-completions", () => ({
  registerSQLCompletionProvider: mockRegisterSQLCompletionProvider,
}));

// ── Mock editor/mongodb-completions ─────────────────────────────────────────
const mockRegisterMongoDBCompletionProvider = mock<(...args: unknown[]) => { dispose: () => void }>(() => ({
  dispose: mock(() => {}),
}));
mock.module("@/lib/db/providers/document/mongodb/editor-completions", () => ({
  registerMongoDBCompletionProvider: mockRegisterMongoDBCompletionProvider,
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
    mockUseMonacoReturn = null;
  });

  // -----------------------------------------------------------------------
  // InfluxQL (InfluxDB spec 6.7)
  // -----------------------------------------------------------------------

  test("registers the influxql language before the editor mounts, beside the other custom languages", () => {
    render(
      React.createElement(
        QueryEditor,
        createDefaultProps({ language: "influxql", value: 'SELECT * FROM "home".."home"' }),
      ),
    );
    // The languages registered before it are the control: a missing "influxql" is the component.
    expect(capturedLanguageRegistrations).toContain("graph-cypher");
    expect(capturedLanguageRegistrations).toContain("influxql");
  });

  describe("the InfluxQL completion provider registers for an influxql editor only", () => {
    type Provider = {
      triggerCharacters?: string[];
      provideCompletionItems: (
        model: unknown,
        position: unknown,
      ) => { suggestions: Array<{ label: string; insertText: string }> };
    };
    let influxqlRegistrations: Array<{ languageId: string; provider: Provider; dispose: Mock<() => void> }> = [];
    const measurementSchema = JSON.stringify([
      {
        name: "home",
        kind: "measurement",
        path: ["home", "home"],
        columns: [
          { name: "time", type: "time" },
          { name: "room", type: "tag" },
          { name: "temp", type: "float" },
        ],
      },
    ]);
    const modelOf = (text: string) => ({ getValue: () => text, getOffsetAt: () => text.length });

    beforeEach(() => {
      influxqlRegistrations = [];
      mockRegisterSQLCompletionProvider.mockClear();
      mockRegisterMongoDBCompletionProvider.mockClear();
      mockUseMonacoReturn = {
        Range: class {},
        languages: {
          CompletionItemKind: { Keyword: 17, Class: 5, Field: 3, Property: 9 },
          registerCompletionItemProvider: (languageId: string, provider: Provider) => {
            const dispose = mock(() => {});
            influxqlRegistrations.push({ languageId, provider, dispose });
            return { dispose };
          },
        },
      };
    });

    test("an influxql editor completes sources and keys from the schema it holds, and nothing else registers", () => {
      const { unmount } = render(
        React.createElement(
          QueryEditor,
          createDefaultProps({ language: "influxql", databaseType: "influxdb", schemaContext: measurementSchema }),
        ),
      );
      expect(influxqlRegistrations.map((entry) => entry.languageId)).toEqual(["influxql"]);
      expect(mockRegisterSQLCompletionProvider).not.toHaveBeenCalled();
      expect(mockRegisterMongoDBCompletionProvider).not.toHaveBeenCalled();
      const provider = influxqlRegistrations[0]!.provider;
      const inserts = (text: string) =>
        provider
          .provideCompletionItems(modelOf(text), { lineNumber: 1, column: text.length + 1 })
          .suggestions.map((item) => item.insertText);
      expect(inserts("SELECT * FROM ")).toEqual(['"home".."home"']);
      expect(inserts('SELECT * FROM "home".."home" WHERE ')).toContain('"room"');
      unmount();
      expect(influxqlRegistrations[0]!.dispose).toHaveBeenCalledTimes(1);
    });

    test("a sql editor registers no InfluxQL completion", () => {
      render(
        React.createElement(QueryEditor, createDefaultProps({ language: "sql", schemaContext: measurementSchema })),
      );
      expect(influxqlRegistrations).toEqual([]);
    });
  });
});
