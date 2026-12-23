/**
 * `QueryEditor` formats through the editor language registry and through nothing else (vector-family spec 3.8):
 * whether a tab has a Format button, and what Format writes, are its language row's formatter.
 *
 * The registry is replaced by a stand-in that gives JSON a formatter of its own and takes SQL's away, which no real
 * record does, so an editor that still branched on its language could not draw these buttons. A module mock is
 * process-wide, so the real formatters are pinned in `tests/unit/editor/editor-language-registry.test.ts` and the real
 * toolbar in `QueryEditor.test.tsx`. The Monaco double here is the smallest that mounts the editor.
 */
import "../setup-dom";
import "../helpers/mock-navigation";

import { afterEach, describe, expect, mock, test } from "bun:test";
import React from "react";

/** Each text the stand-in formatter was handed, in order. */
const formatted: string[] = [];

/** The last value the editor set on each Monaco context key, by key name. */
const contextKeys = new Map<string, unknown>();

mock.module("@/lib/db/editor-language", () => ({
  EDITOR_LANGUAGES: {},
  formatterForLanguage: (language: string) =>
    language === "json"
      ? (text: string) => {
          formatted.push(text);
          return text.toUpperCase();
        }
      : undefined,
  // The stand-in registry carries no language of its own to register, no console or tokenizer stated as data, and no
  // completion source.
  declaredConsoleLanguages: () => ({}),
  declaredEngineCompletions: () => ({}),
  declaredTokenizerLanguages: () => ({}),
  registerEditorLanguages: () => {},
  registerEditorCompletions: () => undefined,
}));

mock.module("@monaco-editor/react", () => ({
  default: function MockEditor(props: {
    defaultValue?: string;
    onChange?: (value: string | undefined) => void;
    onMount?: (editor: unknown, monaco: unknown) => void;
  }) {
    const { defaultValue, onChange, onMount } = props;
    const valueRef = React.useRef(defaultValue ?? "");
    const [text, setText] = React.useState(defaultValue ?? "");
    React.useEffect(() => {
      const editor = {
        getId: () => "vs.editor.ICodeEditor:1",
        getValue: () => valueRef.current,
        revealPosition: () => undefined,
        getScrollTop: () => 0,
        getScrollLeft: () => 0,
        setScrollPosition: () => {},
        pushUndoStop: () => true,
        // QueryEditor writes the formatted text as one edit over the whole text (#3880).
        executeEdits: (_source: string, edits: { text: string }[]) => {
          valueRef.current = edits[0].text;
          setText(edits[0].text);
          onChange?.(edits[0].text);
          return true;
        },
        getSelection: () => null,
        getModel: () => ({
          getValue: () => valueRef.current,
          getFullModelRange: () => ({ getStartPosition: () => ({ lineNumber: 1, column: 1 }) }),
        }),
        getPosition: () => null,
        onDidBlurEditorText: () => undefined,
        onDidChangeCursorSelection: () => undefined,
        addCommand: () => undefined,
        addAction: () => undefined,
        createContextKey: (name: string, initial: unknown) => {
          contextKeys.set(name, initial);
          return {
            set: (value: unknown) => contextKeys.set(name, value),
            get: () => contextKeys.get(name),
            reset: () => contextKeys.delete(name),
          };
        },
        updateOptions: () => undefined,
        deltaDecorations: () => [],
        focus: () => undefined,
      };
      const monaco = {
        KeyMod: { CtrlCmd: 1, Alt: 2, Shift: 4 },
        KeyCode: { Enter: 3, KeyF: 36 },
        Selection: { fromPositions: (start: unknown) => start },
      };
      onMount?.(editor, monaco);
      // Mounted once, as @monaco-editor/react calls the first render's onMount once.
      // oxlint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return React.createElement("textarea", { "data-testid": "mock-monaco-editor", value: text, readOnly: true });
  },
  loader: { init: mock(() => Promise.resolve()), config: mock(() => {}) },
}));

mock.module("@/hooks/use-monaco-instance", () => ({ useMonacoInstance: () => null }));

const { cleanup, fireEvent } = await import("@testing-library/react");
const { renderWithEngineCatalog: render } = await import("../helpers/engine-catalog");
const { QueryEditor } = await import("@/components/QueryEditor");

afterEach(() => {
  cleanup();
  formatted.length = 0;
  contextKeys.clear();
});

describe("QueryEditor's Format control follows the tab language's registry formatter", () => {
  test("a language whose record has a formatter draws Format, and Format writes the formatter's text", () => {
    const onChange = mock(() => {});
    const { getByTestId, queryByText } = render(
      React.createElement(QueryEditor, { value: "up == 0", language: "json", onChange }),
    );
    const button = queryByText("Format");
    expect(button).not.toBeNull();
    fireEvent.click(button!);
    expect(formatted).toEqual(["up == 0"]);
    expect((getByTestId("mock-monaco-editor") as HTMLTextAreaElement).value).toBe("UP == 0");
    expect(onChange).toHaveBeenCalledWith("UP == 0");
  });

  test("a language whose record has no formatter draws no Format control", () => {
    const { queryByText } = render(React.createElement(QueryEditor, { value: "SELECT 1", language: "sql" }));
    expect(queryByText("Format")).toBeNull();
    expect(formatted).toEqual([]);
  });

  test("an SQL tab whose record has no formatter offers no Format SQL context-menu entry", () => {
    // The entry's label stays SQL-only, but it is offered only where the registry gives SQL a formatter, so the
    // menu never offers a Format that does nothing.
    render(React.createElement(QueryEditor, { value: "SELECT 1", language: "sql" }));
    expect(contextKeys.get("libredbCanFormatSql")).toBe(false);
  });
});
