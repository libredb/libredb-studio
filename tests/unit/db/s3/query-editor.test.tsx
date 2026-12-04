import "../../../setup-dom";
import "../../../helpers/mock-navigation";

import { mock } from "bun:test";
import React from "react";

/**
 * The editor language and the completion an S3 tab registers: describe "QueryEditor" > "registers the s3 language
 * before the editor mounts, beside LibreDB" and describe "QueryEditor" > "the S3 completion provider registers for an
 * s3 editor only", moved out of the shared test tests/components/QueryEditor.test.tsx with their titles, describe
 * paths, inputs, assertions and comments kept, and `createDefaultProps` copied. The Monaco editor is mocked as etcd's
 * own query-editor test mocks it, cut to what a mount reads; the Monaco instance hook answers the instance a case sets,
 * and the SQL and MongoDB completion modules are mocked as the shared file mocks them, so a case reads which ones
 * registered. The rules over the custom languages and the completion providers stay in that file on the LibreDB,
 * kubectl, Cypher and Firestore titles. S3's switch ports or removes tests/unit/db/s3/ and names each title
 * here in its case table.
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

let mockUseMonacoReturn: unknown = null;
mock.module("@/hooks/use-monaco-instance", () => ({
  useMonacoInstance: mock(() => mockUseMonacoReturn),
}));

const mockRegisterSQLCompletionProvider = mock((..._args: unknown[]) => ({ dispose: mock(() => {}) }));
mock.module("@/lib/editor/sql-completions", () => ({
  registerSQLCompletionProvider: mockRegisterSQLCompletionProvider,
}));

const mockRegisterMongoDBCompletionProvider = mock<(...args: unknown[]) => { dispose: () => void }>(() => ({
  dispose: mock(() => {}),
}));
mock.module("@/lib/db/providers/document/mongodb/editor-completions", () => ({
  registerMongoDBCompletionProvider: mockRegisterMongoDBCompletionProvider,
}));

// ── Imports AFTER mocks ─────────────────────────────────────────────────────
import { afterEach, beforeEach, describe, expect, type Mock, test } from "bun:test";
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

  test("registers the s3 language before the editor mounts, beside LibreDB", () => {
    render(React.createElement(QueryEditor, createDefaultProps({ language: "s3", value: "aws s3 ls s3://sales/" })));

    // LibreDB's registration is the control: it reaches the same capture, so a missing "s3" is the component.
    expect(capturedLanguageRegistrations).toContain("libredb");
    expect(capturedLanguageRegistrations).toContain("s3");
  });

  describe("the S3 completion provider registers for an s3 editor only", () => {
    type Provider = {
      triggerCharacters?: string[];
      provideCompletionItems: (model: unknown, position: unknown) => { suggestions: Array<{ label: string }> };
    };
    let s3Registrations: Array<{ languageId: string; provider: Provider; dispose: Mock<() => void> }> = [];
    const bucketSchema = JSON.stringify([
      { name: "sales", kind: "bucket", path: ["sales"], columns: [] },
      { name: "logs", kind: "bucket", path: ["logs"], columns: [] },
    ]);
    const modelOf = (text: string) => ({
      getValue: () => text,
      getOffsetAt: () => text.length,
      getPositionAt: (offset: number) => ({ lineNumber: 1, column: offset + 1 }),
    });

    beforeEach(() => {
      s3Registrations = [];
      mockRegisterSQLCompletionProvider.mockClear();
      mockRegisterMongoDBCompletionProvider.mockClear();
      mockUseMonacoReturn = {
        Range: class {},
        languages: {
          CompletionItemKind: { Keyword: 17, Property: 9, EnumMember: 16, Folder: 23 },
          registerCompletionItemProvider: (languageId: string, provider: Provider) => {
            const dispose = mock(() => {});
            s3Registrations.push({ languageId, provider, dispose });
            return { dispose };
          },
        },
      };
    });

    test("an s3 editor completes bucket names from the schema it holds, and disposes the provider on unmount", () => {
      const { unmount } = render(
        React.createElement(QueryEditor, createDefaultProps({ language: "s3", schemaContext: bucketSchema })),
      );
      expect(s3Registrations.map((entry) => entry.languageId)).toEqual(["s3"]);
      expect(mockRegisterSQLCompletionProvider).not.toHaveBeenCalled();
      expect(mockRegisterMongoDBCompletionProvider).not.toHaveBeenCalled();
      const provider = s3Registrations[0]!.provider;
      const at = (text: string) =>
        provider
          .provideCompletionItems(modelOf(text), { lineNumber: 1, column: text.length + 1 })
          .suggestions.map((item) => item.label);
      expect(at("aws s3 ls s3://")).toEqual(["s3://sales/", "s3://logs/"]);
      expect(at("aws s3api head-bucket --bucket ")).toEqual(["sales", "logs"]);
      unmount();
      expect(s3Registrations[0]!.dispose).toHaveBeenCalledTimes(1);
    });

    test("a sql editor registers no S3 completion", () => {
      render(React.createElement(QueryEditor, createDefaultProps({ language: "sql" })));
      expect(s3Registrations).toEqual([]);
    });
  });
});
