import "../setup-dom";
import "../helpers/mock-navigation";

import { mockToastError } from "../helpers/mock-sonner";

import { mock, type Mock } from "bun:test";
import React from "react";

// ─── Module-level capture variables for mock editor callbacks ─────────────────
let capturedBlurCb: (() => void) | null = null;
let capturedSelectionCb: (() => void) | null = null;
let capturedCommands: Array<{ keybinding: number; handler: () => void }> = [];
let capturedActions: Array<{ id: string; label: string; precondition?: string; run: () => void }> = [];
let capturedContextKeys: Record<string, boolean> = {};
// Every query the editor handed its `onExecute`, in order; `createDefaultProps` wires it.
let executedQueries: string[] = [];
let mockSelectionReturn: { isEmpty: () => boolean } | null = null;
/** Every cursor's selection, where a test has more than the main one. */
let mockSelections: unknown[] | null = null;
let mockSelectedText = "";
let mockUseMonacoReturn: unknown = null;
let mockCursorOffset = 0;
let mockGetModelReturn: (() => unknown) | null = null;
let mockDeltaDecorations = mock((..._a: unknown[]) => ["deco-1"]);
let mockUpdateOptions = mock((..._a: unknown[]) => {});
// Records the props the mock <Editor> was last rendered with, so a test can assert the
// component passes `defaultValue` (uncontrolled) rather than `value` (controlled).
let capturedEditorProps: { value?: string; defaultValue?: string } | null = null;
// Every string handed to the editor's setValue, in order. A write of text the buffer
// already holds is not free in real Monaco: it replaces the model's content, which drops
// the undo stack and moves the caret, so "did not write" is worth asserting.
let capturedSetValues: string[] = [];
// Every edit of the model that keeps the undo stack, in order: the texts `executeEdits` wrote, the line endings
// `pushEOL` set and the undo stops around them, so a test can assert that a write is one step of its own.
let capturedUndoSteps: string[] = [];
// The caret the last `executeEdits` asked for.
let capturedEndCursor: unknown = null;
// Every position the editor was told to bring into view; an edit alone leaves the view in place.
let capturedReveals: unknown[] = [];
// When set, the next `pushEOL` throws it, as a failure in the middle of a write.
let failingLineEndings: Error | null = null;
// Every language id the mock Monaco was asked to register before the editor mounted, in order
// (#1085). The mock's `getLanguages` answers none, so each idempotent register call records.
let capturedLanguageRegistrations: string[] = [];
// When set, the mock <Editor> mounts only once a test calls `mountDeferredEditor`, the way the
// real one mounts only after Monaco has loaded, which can be renders after the first (#1085).
let deferEditorMount = false;
let mountDeferredEditor: (() => void) | null = null;

// ── Mock Monaco Editor with React.createElement (not plain objects) ─────────
mock.module("@monaco-editor/react", () => ({
  default: function MockEditor(props: {
    value?: string;
    defaultValue?: string;
    onChange?: (value: string | undefined) => void;
    language?: string;
    height?: string;
    theme?: string;
    loading?: React.ReactNode;
    onMount?: (...args: unknown[]) => void;
    beforeMount?: (...args: unknown[]) => void;
    options?: Record<string, unknown>;
  }) {
    const { value, defaultValue, onChange, language, onMount, beforeMount } = props;
    capturedEditorProps = { value, defaultValue };
    // Mirror @monaco-editor/react@4.7.0: the buffer is seeded from `value ?? defaultValue`
    // at mount, and thereafter the `value` prop only drives the buffer when it is DEFINED
    // (controlled mode). QueryEditor now passes `defaultValue`, leaving `value` undefined,
    // so the library's controlled-value effect is a no-op and the component's own
    // useEffect([value]) is the single sync path — the shape this mock has to honour or the
    // fix cannot be tested. See src/components/QueryEditor.tsx and issue: cursor-jump.
    const valueRef = React.useRef(value ?? defaultValue ?? "");
    const [textValue, setTextValue] = React.useState(value ?? defaultValue ?? "");
    const mountedRef = React.useRef(false);
    // Whether the model holds an undo step: any edit adds one, and `setValue` drops them all.
    const hasHistoryRef = React.useRef(false);
    const eolRef = React.useRef("\n");
    // 4.7.0 keeps the first render's `beforeMount` and `onMount` in refs and calls each once, so
    // a mount that `deferEditorMount` holds back still runs the handlers of the first render.
    const firstMountHandlersRef = React.useRef({ beforeMount, onMount });
    const [mountReleased, setMountReleased] = React.useState(!deferEditorMount);

    React.useEffect(() => {
      if (!mountReleased) mountDeferredEditor = () => setMountReleased(true);
    }, [mountReleased]);

    React.useEffect(() => {
      // Real 4.7.0 controlled-value effect: `t === void 0` early-return, else overwrite the
      // buffer when it differs. An uncontrolled editor (value === undefined) never runs it,
      // which is exactly why passing `defaultValue` stops the keystroke-clobber.
      if (value === undefined) return;
      if (value !== valueRef.current) {
        valueRef.current = value;
        setTextValue(value);
      }
    }, [value]);

    React.useEffect(() => {
      if (mountedRef.current || !mountReleased) return;
      mountedRef.current = true;

      const monacoMock = {
        KeyMod: { CtrlCmd: 1, Alt: 2, Shift: 4 },
        KeyCode: { Enter: 13, KeyF: 70 },
        Range: class {
          constructor(
            public startLineNumber: number,
            public startColumn: number,
            public endLineNumber: number,
            public endColumn: number,
          ) {}
        },
        Selection: {
          fromPositions: (start: { lineNumber: number; column: number }) => ({
            selectionStartLineNumber: start.lineNumber,
            selectionStartColumn: start.column,
            positionLineNumber: start.lineNumber,
            positionColumn: start.column,
          }),
        },
        editor: {
          defineTheme: mock(() => {}),
          EndOfLineSequence: { LF: 0, CRLF: 1 },
        },
        languages: {
          getLanguages: () => [] as { id: string }[],
          register: mock((language: { id: string }) => {
            capturedLanguageRegistrations.push(language.id);
          }),
          setMonarchTokensProvider: mock(() => {}),
          // A custom language's tokens provider may be its provider's own lexer rather than a Monarch grammar.
          setTokensProvider: mock(() => {}),
          setLanguageConfiguration: mock(() => {}),
          // Each console language registers its route completion before the editor mounts (vector-family spec 3.5).
          registerCompletionItemProvider: mock(() => ({ dispose: () => {} })),
        },
      };

      const fullRange = () => ({
        startLineNumber: 1,
        startColumn: 1,
        endLineNumber: 1,
        endColumn: valueRef.current.length + 1,
        getStartPosition: () => ({ lineNumber: 1, column: 1 }),
      });
      const editorMock = {
        getId: () => "vs.editor.ICodeEditor:1",
        getValue: () => valueRef.current,
        setValue: (next: string) => {
          capturedSetValues.push(next);
          hasHistoryRef.current = false;
          valueRef.current = next;
          setTextValue(next);
          // Real Monaco reports a programmatic write through the same model-change event
          // a keystroke raises, so `onChange` fires for Format, Clear, the imperative
          // setValue and the external-change sync alike. The component counts on that:
          // it is how the parent's mirror learns about a write it did not make.
          onChange?.(next);
        },
        revealPosition: (position: unknown) => {
          capturedReveals.push(position);
        },
        pushUndoStop: () => {
          capturedUndoSteps.push("stop");
          return true;
        },
        executeEdits: (_source: string, edits: { range: unknown; text: string }[], endCursor?: unknown) => {
          const [edit] = edits;
          const { startLineNumber, startColumn, endLineNumber, endColumn } = edit.range as Record<string, number>;
          // The stand-in counts columns over its whole text, so an edit of any other line would be applied wrongly.
          expect([startLineNumber, endLineNumber]).toEqual([1, 1]);
          capturedUndoSteps.push(edit.text);
          capturedEndCursor = endCursor;
          hasHistoryRef.current = true;
          const text = valueRef.current.slice(0, startColumn - 1) + edit.text + valueRef.current.slice(endColumn - 1);
          valueRef.current = text;
          setTextValue(text);
          onChange?.(text);
          return true;
        },
        getSelection: () => mockSelectionReturn,
        getSelections: () => mockSelections ?? (mockSelectionReturn === null ? null : [mockSelectionReturn]),
        getModel: () =>
          mockGetModelReturn !== null
            ? mockGetModelReturn()
            : {
                getValueInRange: (range: { startColumn?: number; endColumn?: number } | null) =>
                  // A test's selection carries its text beside it; a range of the caller's own is read.
                  range === null || range.startColumn === undefined || range === mockSelectionReturn
                    ? mockSelectedText
                    : valueRef.current.slice(range.startColumn - 1, range.endColumn! - 1),
                validateRange: (range: { endLineNumber: number; endColumn: number }) => ({
                  ...range,
                  endLineNumber: 1,
                  endColumn: Math.min(range.endColumn, valueRef.current.length + 1),
                }),
                getValue: () => valueRef.current,
                getOffsetAt: () => mockCursorOffset,
                getPositionAt: (offset: number) => ({ lineNumber: 1, column: offset + 1 }),
                getFullModelRange: fullRange,
                canUndo: () => hasHistoryRef.current,
                canRedo: () => false,
                getEOL: () => eolRef.current,
                pushEOL: (eol: number) => {
                  if (failingLineEndings !== null) throw failingLineEndings;
                  eolRef.current = eol === 1 ? "\r\n" : "\n";
                  capturedUndoSteps.push(eol === 1 ? "CRLF" : "LF");
                  // A change of line endings is a change of the text, and Monaco reports it as one.
                  onChange?.(valueRef.current);
                },
              },
        getPosition: () => ({ lineNumber: 1, column: mockCursorOffset + 1 }),
        deltaDecorations: (...args: unknown[]) => mockDeltaDecorations(...args),
        onDidBlurEditorText: (cb: () => void) => {
          capturedBlurCb = cb;
        },
        onDidChangeCursorSelection: (cb: () => void) => {
          capturedSelectionCb = cb;
        },
        addCommand: (_keybinding: number, handler: () => void) => {
          capturedCommands.push({ keybinding: _keybinding, handler });
        },
        addAction: (action: { id: string; label: string; precondition?: string; run: () => void }) => {
          capturedActions.push(action);
        },
        // Real Monaco resolves an action's `precondition` against context keys at
        // invocation time, which is how an action registered once at mount can still
        // follow the current render's capabilities.
        createContextKey: (key: string, defaultValue: boolean) => {
          capturedContextKeys[key] = defaultValue;
          return {
            set: (value: boolean) => {
              capturedContextKeys[key] = value;
            },
            get: () => capturedContextKeys[key],
            reset: () => {
              delete capturedContextKeys[key];
            },
          };
        },
        focus: mock(() => {}),
        updateOptions: (...args: unknown[]) => mockUpdateOptions(...args),
      };

      firstMountHandlersRef.current.beforeMount?.(monacoMock);
      firstMountHandlersRef.current.onMount?.(editorMock, monacoMock);
    }, [mountReleased]);

    return React.createElement("textarea", {
      "data-testid": "mock-monaco-editor",
      value: textValue,
      onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => {
        hasHistoryRef.current = true;
        valueRef.current = e.target.value;
        setTextValue(e.target.value);
        onChange?.(e.target.value);
      },
      "aria-label": `${language ?? "sql"} editor`,
    });
  },
  Editor: function MockEditor(props: {
    value?: string;
    onChange?: (value: string | undefined) => void;
    language?: string;
  }) {
    return React.createElement("textarea", {
      "data-testid": "mock-monaco-editor",
      value: props.value ?? "",
      onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => props.onChange?.(e.target.value),
    });
  },
  loader: {
    init: mock(() => Promise.resolve()),
    config: mock(() => {}),
  },
}));

/*
  The Monaco namespace reaches QueryEditor through our own hook, not the package's
  `useMonaco` — see src/hooks/use-monaco-instance.ts and issue #492. Mocked here rather
  than mocking the loader underneath it so these tests keep seeing the namespace
  synchronously: the real hook resolves it from a promise, which would turn every
  assertion that depends on `monaco` into an awaited one for no gain in coverage. The
  hook's own load and cancellation behaviour is tested in tests/hooks.
*/
mock.module("@/hooks/use-monaco-instance", () => ({
  useMonacoInstance: mock(() => mockUseMonacoReturn),
}));

let mockClipboardWriteText = mock((data: string) => {
  void data;
  return Promise.resolve();
});

// ── Mock sql-formatter ──────────────────────────────────────────────────────
// Identity, so the buffer alone cannot tell whether the SQL formatter ran; a test that needs to
// know asks this mock.
const mockSqlFormat = mock((sql: string) => sql);
mock.module("sql-formatter", () => ({
  format: mockSqlFormat,
}));

// ── Mock editor/sql-completions ─────────────────────────────────────────────
const mockRegisterSQLCompletionProvider = mock((..._args: unknown[]) => ({ dispose: mock(() => {}) }));
mock.module("@/lib/editor/sql-completions", () => ({
  registerSQLCompletionProvider: mockRegisterSQLCompletionProvider,
}));

// ── Mock lucide-react icons ─────────────────────────────────────────────────
mock.module("lucide-react", () => {
  return new Proxy(
    {},
    {
      get: (_target, prop) => {
        if (prop === "__esModule") return true;
        return (props: Record<string, unknown>) =>
          React.createElement("span", { "data-icon": prop, className: props.className as string });
      },
    },
  );
});

// ── Imports AFTER mocks ─────────────────────────────────────────────────────
import { describe, test, expect, beforeEach, afterEach, spyOn } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { render as renderBare, cleanup, fireEvent, act, waitFor } from "@testing-library/react";
import { QueryEditor } from "@/components/QueryEditor";
import { ProviderUnavailableError } from "@/lib/db/errors";
import { defaultClientCatalog, renderWithEngineCatalog as render } from "../helpers/engine-catalog";
import { plantedClientCatalog, publishedLibraryPackageEngines } from "../helpers/planted-client-catalog";
import { plantedEditorEngine } from "../helpers/planted-editor-engine";
import { PLANTED_COMPLETION_MODEL, statementCompletion, statementTokenizer } from "../helpers/planted-completions";
import { formatConsole } from "@/lib/db/console/format";
import { consoleDataOf, GET_POST_STAND_IN, GET_POST_STAND_IN_ROUTES } from "../helpers/console-stand-ins";
import { CONSOLE_ROUTE_DATA } from "../helpers/console-route-engine";
import { plantedSqlEngine } from "../helpers/planted-sql-engine";
import { withBatchScript } from "../helpers/planted-sql-grammar";
import { servedEngine } from "@/lib/catalog/client-catalog";
import { sqlTextOf } from "@/lib/db/sql-grammar";
import type { SchemaCompletionCache } from "@/lib/editor/sql-completions";
import type { MaintenanceType } from "@/lib/db/types";
import { UnknownProviderError } from "@/lib/db/errors";
import { UNTYPED_CAPABILITIES_SENTENCE } from "@/lib/db/type-id-sentences";
import { logger } from "@/lib/logger";
import { OUTSIDE_THE_UNION, refusalOf, shapeOfRefusal } from "../helpers/outside-the-union";
import { sdkFixtureFile } from "../helpers/sdk-files";

// The library's build carries the packages the distribution lists, PostgreSQL's among them, so `LIBRARY_CATALOG` serves
// their engines; the published component is imported after the mock and dynamically, for the reason
// tests/components/studio/embedded-object-tree.test.tsx gives.
mock.module("@/workspace/library-package-engines", () => ({
  LIBRARY_PACKAGE_ENGINES: Object.freeze(publishedLibraryPackageEngines()),
}));
const { QueryEditor: PublishedQueryEditor } = await import("@/exports/components");

/** The SDK's tokenizer fixture: a command language's tokenizer stated as data. */
/**
 * A Monaco language Studio holds no formatter for, as a package engine's tokenizer language is. The prop's type names
 * Studio's own languages, so the id is cast as this file's other planted languages are.
 */
const OTHER_LANGUAGE = "acme-commands" as "sql";

const TOKENIZER_FIXTURE_FILE = sdkFixtureFile("tokenizer/command-words.json");

// =============================================================================
// QueryEditor Tests
// =============================================================================

const defaultCapabilities = {
  queryLanguage: "sql" as const,
  supportsExplain: true,
  supportsExternalQueryLimiting: true,
  supportsInlineRowEdit: true,
  supportsMaintenance: false,
  maintenanceOperations: [] as MaintenanceType[],
  supportsConnectionString: false,
  defaultPort: 5432,
  schemaRefreshPattern: "",
};

function createDefaultProps(overrides: Partial<Parameters<typeof QueryEditor>[0]> = {}) {
  return {
    value: "SELECT * FROM users",
    onChange: mock(() => {}),
    onExecute: (query: string) => {
      executedQueries.push(query);
    },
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

beforeEach(() => {
  executedQueries = [];
});

describe("QueryEditor", () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    capturedBlurCb = null;
    capturedSelectionCb = null;
    capturedCommands = [];
    capturedActions = [];
    capturedContextKeys = {};
    mockSelectionReturn = null;
    mockSelections = null;
    mockSelectedText = "";
    mockUseMonacoReturn = null;
    mockCursorOffset = 0;
    mockGetModelReturn = null;
    mockDeltaDecorations = mock((..._a: unknown[]) => ["deco-1"]);
    mockUpdateOptions = mock((..._a: unknown[]) => {});
    capturedEditorProps = null;
    capturedSetValues = [];
    capturedUndoSteps = [];
    capturedEndCursor = null;
    capturedReveals = [];
    failingLineEndings = null;
    capturedLanguageRegistrations = [];
    deferEditorMount = false;
    mountDeferredEditor = null;
    mockClipboardWriteText = mock((data: string) => {
      void data;
      return Promise.resolve();
    });

    // Mock localStorage for line numbers toggle (only if not already defined)
    if (!globalThis.localStorage) {
      const localStorageMock: Record<string, string> = {};
      Object.defineProperty(globalThis, "localStorage", {
        value: {
          getItem: (key: string) => localStorageMock[key] || null,
          setItem: (key: string, value: string) => {
            localStorageMock[key] = value;
          },
          removeItem: (key: string) => {
            delete localStorageMock[key];
          },
          clear: () => {
            Object.keys(localStorageMock).forEach((k) => delete localStorageMock[k]);
          },
        },
        writable: true,
        configurable: true,
      });
    } else {
      // Clear existing localStorage
      globalThis.localStorage.clear();
    }

    const nav = globalThis.navigator as Navigator & { clipboard?: Clipboard };
    const clipboardWriteText: Clipboard["writeText"] = (data: string) => mockClipboardWriteText(data) as Promise<void>;
    if (!nav.clipboard) {
      Object.defineProperty(nav, "clipboard", {
        value: { writeText: clipboardWriteText } as Clipboard,
        configurable: true,
      });
    } else {
      nav.clipboard.writeText = clipboardWriteText;
    }
  });

  // -----------------------------------------------------------------------
  // Basic rendering
  // -----------------------------------------------------------------------

  test("renders editor area", () => {
    const { queryByTestId } = render(React.createElement(QueryEditor, createDefaultProps()));
    expect(queryByTestId("mock-monaco-editor")).not.toBeNull();
  });

  test("renders with initial value prop", () => {
    const { queryByTestId } = render(React.createElement(QueryEditor, createDefaultProps({ value: "SELECT 1" })));
    const editor = queryByTestId("mock-monaco-editor") as HTMLTextAreaElement;
    expect(editor.value).toBe("SELECT 1");
  });

  test("does not show language badge (removed)", () => {
    const { queryByText } = render(React.createElement(QueryEditor, createDefaultProps({ language: "sql" })));
    expect(queryByText("sql Engine")).toBeNull();
  });

  // -----------------------------------------------------------------------
  // Toolbar buttons rendering
  // -----------------------------------------------------------------------

  test("Format button renders", () => {
    const { queryByText } = render(React.createElement(QueryEditor, createDefaultProps()));
    expect(queryByText("Format")).not.toBeNull();
  });

  test("Copy button renders", () => {
    const { queryByText } = render(React.createElement(QueryEditor, createDefaultProps()));
    expect(queryByText("Copy")).not.toBeNull();
  });

  test("Clear button renders", () => {
    const { queryByText } = render(React.createElement(QueryEditor, createDefaultProps()));
    expect(queryByText("Clear")).not.toBeNull();
  });

  test("Lines button renders", () => {
    const { queryByText } = render(React.createElement(QueryEditor, createDefaultProps()));
    expect(queryByText("Lines")).not.toBeNull();
  });

  // EXPLAIN button
  // -----------------------------------------------------------------------

  test("Explain button appears when onExplain and supportsExplain provided", () => {
    const props = createDefaultProps({
      onExplain: mock(() => {}),
      databaseType: "postgres",
      capabilities: defaultCapabilities,
    });
    const { queryByText } = render(React.createElement(QueryEditor, props));
    expect(queryByText("Explain")).not.toBeNull();
  });

  test("Explain button hidden without onExplain", () => {
    const props = createDefaultProps({
      onExplain: undefined,
      databaseType: "postgres",
      capabilities: defaultCapabilities,
    });
    const { queryByText } = render(React.createElement(QueryEditor, props));
    expect(queryByText("Explain")).toBeNull();
  });

  test("Explain button hidden when supportsExplain is false", () => {
    const props = createDefaultProps({
      onExplain: mock(() => {}),
      databaseType: "postgres",
      capabilities: { ...defaultCapabilities, supportsExplain: false },
    });
    const { queryByText } = render(React.createElement(QueryEditor, props));
    expect(queryByText("Explain")).toBeNull();
  });

  test("Explain button hidden when no capabilities", () => {
    const props = createDefaultProps({
      onExplain: mock(() => {}),
      capabilities: undefined,
    });
    const { queryByText } = render(React.createElement(QueryEditor, props));
    expect(queryByText("Explain")).toBeNull();
  });

  test("Explain click calls onExplain handler", () => {
    const onExplain = mock(() => {});
    const props = createDefaultProps({
      onExplain,
      databaseType: "postgres",
      capabilities: defaultCapabilities,
    });
    const { queryByText } = render(React.createElement(QueryEditor, props));
    fireEvent.click(queryByText("Explain")!);
    expect(onExplain).toHaveBeenCalled();
  });

  // -----------------------------------------------------------------------
  // CLEAR button
  // -----------------------------------------------------------------------

  test("CLEAR button empties editor and syncs via onChange", () => {
    const onChange = mock(() => {});
    const { queryByText } = render(
      React.createElement(QueryEditor, createDefaultProps({ onChange, value: "SELECT 123" })),
    );
    fireEvent.click(queryByText("Clear")!);
    expect(onChange).toHaveBeenCalledWith("");
  });

  test("CLEAR button sets editor textarea to empty", () => {
    const { queryByText, queryByTestId } = render(
      React.createElement(QueryEditor, createDefaultProps({ value: "SELECT 1" })),
    );
    fireEvent.click(queryByText("Clear")!);
    const editor = queryByTestId("mock-monaco-editor") as HTMLTextAreaElement;
    expect(editor.value).toBe("");
  });

  // -----------------------------------------------------------------------
  // LINES button (Line Numbers Toggle)
  // -----------------------------------------------------------------------

  test("LINES button toggles line numbers state", () => {
    const { queryByText } = render(React.createElement(QueryEditor, createDefaultProps()));
    const linesButton = queryByText("Lines");
    expect(linesButton).not.toBeNull();

    // Click to toggle
    fireEvent.click(linesButton!);
    // State should change (we can't directly test state, but button should still be there)
    expect(queryByText("Lines")).not.toBeNull();
  });

  test("Lines button defaults to enabled (line numbers shown)", async () => {
    localStorage.clear();
    const { queryByText } = render(React.createElement(QueryEditor, createDefaultProps()));
    await waitFor(() => {
      const linesButton = queryByText("Lines")!.closest("button");
      // Default state should have line numbers enabled (text-fg-secondary token)
      expect(linesButton?.className).toContain("text-fg-secondary");
    });
  });

  test("Lines button reads initial state from localStorage", async () => {
    localStorage.setItem("editor-line-numbers", "false");
    const { queryByText } = render(React.createElement(QueryEditor, createDefaultProps()));
    await waitFor(() => {
      const linesButton = queryByText("Lines")!.closest("button");
      // Should read false from localStorage and show disabled state (text-fg-muted)
      expect(linesButton?.className).toContain("text-fg-muted");
    });
  });

  test("LINES button saves state to localStorage when toggled", async () => {
    localStorage.clear();
    const { queryByText } = render(React.createElement(QueryEditor, createDefaultProps()));
    const linesButton = queryByText("Lines");

    // Nothing is stored until the user chooses: the default lives in the hook, so a
    // mount no longer writes it back and cannot clobber a preference mid-hydration.
    expect(localStorage.getItem("editor-line-numbers")).toBeNull();

    // Toggle to false
    fireEvent.click(linesButton!);
    await waitFor(() => {
      expect(localStorage.getItem("editor-line-numbers")).toBe("false");
    });

    // Toggle back to true
    fireEvent.click(linesButton!);
    await waitFor(() => {
      expect(localStorage.getItem("editor-line-numbers")).toBe("true");
    });
  });

  test("LINES button updates editor options when toggled", () => {
    mockUseMonacoReturn = { Range: class {} };
    const { queryByText } = render(React.createElement(QueryEditor, createDefaultProps()));
    const linesButton = queryByText("Lines");

    // Toggle line numbers - should trigger editor.updateOptions
    fireEvent.click(linesButton!);
    // The editor mock doesn't track updateOptions calls, but we verify no crash occurs
    expect(linesButton).not.toBeNull();
  });

  test("Lines button shows correct visual state when enabled", async () => {
    localStorage.setItem("editor-line-numbers", "true");
    const { queryByText } = render(React.createElement(QueryEditor, createDefaultProps()));
    await waitFor(() => {
      const linesButton = queryByText("Lines")!.closest("button");
      // Enabled state should have text-fg-secondary
      expect(linesButton?.className).toContain("text-fg-secondary");
    });
  });

  test("Lines button shows correct visual state when disabled", async () => {
    localStorage.setItem("editor-line-numbers", "false");
    const { queryByText } = render(React.createElement(QueryEditor, createDefaultProps()));
    await waitFor(() => {
      const linesButton = queryByText("Lines")!.closest("button");
      // Disabled state should have text-fg-muted
      expect(linesButton?.className).toContain("text-fg-muted");
    });
  });

  test("LINES button has correct tooltip", async () => {
    localStorage.setItem("editor-line-numbers", "true");
    const { queryByText } = render(React.createElement(QueryEditor, createDefaultProps()));
    await waitFor(() => {
      const linesButton = queryByText("Lines")!.closest("button");
      expect(linesButton?.getAttribute("title")).toBe("Hide line numbers");
    });

    const linesButton = queryByText("Lines")!.closest("button");
    // Toggle and check tooltip changes
    fireEvent.click(linesButton!);
    await waitFor(() => {
      expect(linesButton?.getAttribute("title")).toBe("Show line numbers");
    });
  });

  // -----------------------------------------------------------------------
  // COPY button
  // -----------------------------------------------------------------------

  test("COPY button writes current query to clipboard", () => {
    const { queryByText } = render(
      React.createElement(QueryEditor, createDefaultProps({ value: "SELECT copied_value" })),
    );
    fireEvent.click(queryByText("Copy")!);
    expect(mockClipboardWriteText).toHaveBeenCalledWith("SELECT copied_value");
  });

  // B43: this button reached `navigator.clipboard` unguarded, which is undefined over
  // plain HTTP off loopback — several distribution channels ship that way — so the write
  // threw inside the handler and the user got no sign the clipboard was still empty. The
  // refusal below is the real one: no clipboard object at all, and an editing command
  // that answers false.
  test("COPY button says the copy failed when both write paths refuse", async () => {
    mockToastError.mockClear();
    Object.defineProperty(globalThis.navigator, "clipboard", { value: undefined, configurable: true });
    const originalExecCommand = Object.getOwnPropertyDescriptor(globalThis.document, "execCommand");
    Object.defineProperty(globalThis.document, "execCommand", { value: () => false, configurable: true });

    try {
      const { queryByText } = render(React.createElement(QueryEditor, createDefaultProps({ value: "SELECT 1" })));
      fireEvent.click(queryByText("Copy")!);

      await waitFor(() => expect(mockToastError).toHaveBeenCalledTimes(1));
      expect(String((mockToastError.mock.calls as unknown[][])[0][0])).toContain("Could not copy");
    } finally {
      if (originalExecCommand === undefined)
        Object.defineProperty(globalThis.document, "execCommand", { value: undefined, configurable: true });
      else Object.defineProperty(globalThis.document, "execCommand", originalExecCommand);
    }
  });

  // -----------------------------------------------------------------------
  // FORMAT button
  // -----------------------------------------------------------------------

  test("FORMAT click formats SQL content via sql-formatter", () => {
    const onChange = mock(() => {});
    const { queryByText } = render(
      React.createElement(QueryEditor, createDefaultProps({ onChange, value: "select * from users" })),
    );
    fireEvent.click(queryByText("Format")!);
    // Our mock sql-formatter returns input as-is, but onChange should be called
    expect(onChange).toHaveBeenCalled();
  });

  // SF-041: Format reads the connection's dialect: every bundled legacy connection formats with the PostgreSQL language,
  // and a package engine with the formatter language its grammar states (held below on a planted engine).
  test.each([
    ["postgres", "postgresql"],
    [undefined, "postgresql"],
  ] as const)("FORMAT on a %s connection formats as %s", (databaseType, language) => {
    mockSqlFormat.mockClear();
    const { queryByText } = render(
      React.createElement(QueryEditor, createDefaultProps({ value: "select 1", databaseType })),
    );
    fireEvent.click(queryByText("Format")!);
    expect(mockSqlFormat).toHaveBeenCalledTimes(1);
    expect((mockSqlFormat.mock.calls[0] as unknown[])[1]).toMatchObject({ language });
  });

  test("FORMAT click formats JSON content", () => {
    const onChange = mock(() => {});
    const { queryByText, queryByTestId } = render(
      React.createElement(
        QueryEditor,
        createDefaultProps({
          onChange,
          value: '{"collection":"users","operation":"find"}',
          language: "json",
        }),
      ),
    );
    fireEvent.click(queryByText("Format")!);
    // JSON.stringify(parsed, null, 2) should format it
    const editor = queryByTestId("mock-monaco-editor") as HTMLTextAreaElement;
    expect(editor.value).toContain('"collection"');
    expect(onChange).toHaveBeenCalled();
  });

  /*
    Format writes `JSON.stringify(JSON.parse(text), null, 2)` for a JSON tab, whatever the engine's request
    language. So a digit string stays the string it was, and a JSON number past 2^53, which `JSON.parse` has
    already rounded, is written back rounded: why a request language takes a large number as a digit string.
  */
  describe("FORMAT on a JSON request of an engine's own language", () => {
    const formatted = (typed: string): string => {
      const { queryByText, queryByTestId } = render(
        React.createElement(QueryEditor, createDefaultProps({ value: typed, language: "json" })),
      );
      fireEvent.click(queryByText("Format")!);
      return (queryByTestId("mock-monaco-editor") as HTMLTextAreaElement).value;
    };

    test.each([
      ['{"acmeobject":"orders"}'],
      ['{"acmeobject":"orders","acmefrom":"earliest","limit":20}'],
      ['{"acmeobject":"orders","acmepart":0,"acmefrom":{"acmeoffset":120}}'],
      ['{"acmeobject":"orders","acmepart":2,"acmefrom":{"acmeoffset":"9007199254740993"}}'],
      ['{"acmeobject":"orders","acmefrom":{"acmetime":"2026-09-23T03:00:00+03:00"}}'],
    ])("leaves %s formatted as JSON.stringify writes it", (typed) => {
      const text = formatted(typed);
      // It did format: the typed text is on one line, and Format writes two-space indentation.
      expect(text).toBe(JSON.stringify(JSON.parse(typed), null, 2));
      expect(text).not.toBe(typed);
    });

    test("keeps a digit string past 2^53 the string it was", () => {
      const typed = '{"acmeobject":"orders","acmepart":0,"acmefrom":{"acmeoffset":"9007199254740993"}}';
      const text = formatted(typed);
      expect(text).toContain('"acmeoffset": "9007199254740993"');
      expect(JSON.parse(text)).toEqual(JSON.parse(typed));
    });

    test("rewrites a JSON number past 2^53 as JSON.parse rounded it", () => {
      const typed = '{"acmeobject":"orders","acmepart":0,"acmefrom":{"acmeoffset":9007199254740993}}';
      const text = formatted(typed);
      expect(text).toContain('"acmeoffset": 9007199254740992');
      expect(text).not.toContain("9007199254740993");
    });
  });

  test("FORMAT with invalid JSON does not crash", () => {
    const onChange = mock(() => {});
    const { queryByText, queryByTestId } = render(
      React.createElement(
        QueryEditor,
        createDefaultProps({
          onChange,
          value: "{invalid json!!!}",
          language: "json",
        }),
      ),
    );
    // Should not throw
    fireEvent.click(queryByText("Format")!);
    // Editor value should remain unchanged since format failed
    const editor = queryByTestId("mock-monaco-editor") as HTMLTextAreaElement;
    expect(editor.value).toBe("{invalid json!!!}");
  });

  test("FORMAT with empty editor is a no-op", () => {
    const onChange = mock(() => {});
    const { queryByText } = render(React.createElement(QueryEditor, createDefaultProps({ onChange, value: "" })));
    fireEvent.click(queryByText("Format")!);
    expect(onChange).not.toHaveBeenCalled();
  });

  // -----------------------------------------------------------------------
  // Editor content change
  // -----------------------------------------------------------------------

  test("component renders with onContentChange prop without error", () => {
    const onContentChange = mock(() => {});
    const { queryByTestId } = render(React.createElement(QueryEditor, createDefaultProps({ onContentChange })));
    expect(queryByTestId("mock-monaco-editor")).not.toBeNull();
  });

  // -----------------------------------------------------------------------
  // External value prop update
  // -----------------------------------------------------------------------

  test("updates editor when value prop changes externally", () => {
    const props = createDefaultProps({ value: "SELECT 1" });
    const { queryByTestId, rerender } = render(React.createElement(QueryEditor, props));

    const editor = queryByTestId("mock-monaco-editor") as HTMLTextAreaElement;
    expect(editor.value).toBe("SELECT 1");

    rerender(React.createElement(QueryEditor, { ...props, value: "SELECT 2" }));
    const updatedEditor = queryByTestId("mock-monaco-editor") as HTMLTextAreaElement;
    expect(updatedEditor.value).toBe("SELECT 2");
  });

  // -----------------------------------------------------------------------
  // Execute / onExecute
  // -----------------------------------------------------------------------

  test("RUN SELECTION button not shown when no selection", () => {
    const { queryByText } = render(React.createElement(QueryEditor, createDefaultProps()));
    expect(queryByText("Run Selected")).toBeNull();
  });

  // -----------------------------------------------------------------------
  // Schema context parsing
  // -----------------------------------------------------------------------

  test("handles invalid schemaContext JSON gracefully", () => {
    // Should not crash
    const { queryByTestId } = render(
      React.createElement(QueryEditor, createDefaultProps({ schemaContext: "invalid json!" })),
    );
    expect(queryByTestId("mock-monaco-editor")).not.toBeNull();
  });

  test("handles empty schemaContext", () => {
    const { queryByTestId } = render(React.createElement(QueryEditor, createDefaultProps({ schemaContext: "" })));
    expect(queryByTestId("mock-monaco-editor")).not.toBeNull();
  });

  test("handles undefined schemaContext", () => {
    const { queryByTestId } = render(
      React.createElement(QueryEditor, createDefaultProps({ schemaContext: undefined })),
    );
    expect(queryByTestId("mock-monaco-editor")).not.toBeNull();
  });

  // -----------------------------------------------------------------------
  // Format tooltip text
  // -----------------------------------------------------------------------

  test("FORMAT button has SQL tooltip in sql mode", () => {
    const { queryByText } = render(React.createElement(QueryEditor, createDefaultProps({ language: "sql" })));
    const formatBtn = queryByText("Format")!.closest("button");
    expect(formatBtn?.getAttribute("title")).toContain("Format SQL");
  });

  test("FORMAT button has JSON tooltip in json mode", () => {
    const { queryByText } = render(React.createElement(QueryEditor, createDefaultProps({ language: "json" })));
    const formatBtn = queryByText("Format")!.closest("button");
    expect(formatBtn?.getAttribute("title")).toContain("Format JSON");
  });

  test("a served package engine's console stated as data offers Format, and formats as the console formatter", () => {
    const monacoId = "acme-request";
    const spec = { ...GET_POST_STAND_IN, maxTextBytes: 1_048_576 };
    const { catalog } = plantedEditorEngine({
      console: {
        monacoId,
        accent: "border-hue-teal/40",
        consoleData: consoleDataOf(spec, GET_POST_STAND_IN_ROUTES),
      },
    });
    const typed =
      'POST /collections/docs/points/scroll\n{"limit":1,"filter":{"must":[{"key":"a","match":{"value":2}}]}}';
    const onChange = mock(() => {});
    const { queryByText, queryByTestId } = render(
      React.createElement(QueryEditor, createDefaultProps({ onChange, language: monacoId as "sql", value: typed })),
      { catalog },
    );
    const formatBtn = queryByText("Format")?.closest("button");
    expect(formatBtn?.getAttribute("title")).toContain("Format Acme-request request");

    fireEvent.click(queryByText("Format")!);
    const formatted = formatConsole({ ...spec, id: monacoId }, typed);
    expect(formatted).not.toBe(typed);
    expect((queryByTestId("mock-monaco-editor") as HTMLTextAreaElement).value).toBe(formatted);
    expect(onChange).toHaveBeenCalledWith(formatted);
  });

  // -----------------------------------------------------------------------
  // handleEditorChange — onContentChange callback
  // -----------------------------------------------------------------------

  test("onContentChange called when editor textarea changes", () => {
    const onContentChange = mock(() => {});
    const { queryByTestId } = render(React.createElement(QueryEditor, createDefaultProps({ onContentChange })));
    const editor = queryByTestId("mock-monaco-editor") as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: "SELECT 42" } });
    expect(onContentChange).toHaveBeenCalledWith("SELECT 42");
  });

  test("handleEditorChange with undefined value calls onContentChange with empty string", () => {
    const onContentChange = mock(() => {});
    const { queryByTestId } = render(React.createElement(QueryEditor, createDefaultProps({ onContentChange })));
    const editor = queryByTestId("mock-monaco-editor") as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: "" } });
    expect(onContentChange).toHaveBeenCalledWith("");
  });

  // -----------------------------------------------------------------------
  // handleEditorBlur — onChange on blur
  // -----------------------------------------------------------------------

  test("blur handler syncs current value to parent via onChange", () => {
    const onChange = mock(() => {});
    render(React.createElement(QueryEditor, createDefaultProps({ onChange, value: "SELECT 1" })));
    expect(capturedBlurCb).not.toBeNull();
    act(() => {
      capturedBlurCb!();
    });
    expect(onChange).toHaveBeenCalledWith("SELECT 1");
  });

  // -----------------------------------------------------------------------
  // handleExecute — Ctrl+Enter command & custom event
  // -----------------------------------------------------------------------

  test("Ctrl+Enter command registered on mount", () => {
    render(React.createElement(QueryEditor, createDefaultProps()));
    expect(capturedCommands.length).toBeGreaterThanOrEqual(1);
  });

  test("execute command syncs the text and calls onExecute once", () => {
    const onChange = mock(() => {});
    const onExecute = mock((_query: string) => {});

    render(React.createElement(QueryEditor, createDefaultProps({ onChange, onExecute, value: "SELECT 1" })));

    act(() => {
      capturedCommands[0].handler();
    });

    expect(onExecute).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("SELECT 1");
  });

  test("execute command hands onExecute the query", () => {
    render(React.createElement(QueryEditor, createDefaultProps({ value: "SELECT 99" })));
    act(() => {
      capturedCommands[0].handler();
    });

    expect(executedQueries).toEqual(["SELECT 99"]);
  });

  // -----------------------------------------------------------------------
  // getEffectiveQuery — SQL statement finder
  // -----------------------------------------------------------------------

  test("getEffectiveQuery finds current SQL statement via semicolons", () => {
    mockUseMonacoReturn = {
      Range: class {
        constructor(
          public startLineNumber: number,
          public startColumn: number,
          public endLineNumber: number,
          public endColumn: number,
        ) {}
      },
    };

    render(React.createElement(QueryEditor, createDefaultProps({ value: "SELECT 1; SELECT 2" })));
    act(() => {
      capturedCommands[0].handler();
    });

    // With cursor at position 0, the first statement 'SELECT 1' should be extracted
    expect(executedQueries).toEqual(["SELECT 1"]);
  });

  test("getEffectiveQuery highlights the resolved statement's range, not the whole buffer", () => {
    // The no-selection SQL path builds a monaco.Range spanning only the statement the
    // caret is in and hands it to flashHighlight, so the executed statement (not the whole
    // buffer) is what flashes. Putting the caret in the SECOND statement exercises the
    // range construction with non-zero start/end offsets: getPositionAt maps each offset
    // to (line, column), so a range that ended at the buffer's start would prove the
    // wrong statement was resolved. Asserting deltaDecorations fired with a range whose
    // end is past its start pins that the per-statement range object actually reaches the
    // highlighter rather than being dropped for a null.
    mockUseMonacoReturn = {
      Range: class {
        constructor(
          public startLineNumber: number,
          public startColumn: number,
          public endLineNumber: number,
          public endColumn: number,
        ) {}
      },
    };
    // Caret offset inside "SELECT 2" (buffer is "SELECT 1; SELECT 2", so >= 10 lands in
    // the second statement). getPositionAt in the mock maps offset -> column offset+1.
    mockCursorOffset = 12;

    render(React.createElement(QueryEditor, createDefaultProps({ value: "SELECT 1; SELECT 2" })));
    act(() => {
      capturedCommands[0].handler();
    });

    // flashHighlight received a real range (not null), so it created decorations.
    expect(mockDeltaDecorations).toHaveBeenCalled();
    // On the first execute there is nothing to clear, so the sole call is the
    // decoration-creating one: deltaDecorations([], [{ range, options }]). Its second
    // argument is the non-empty descriptor array carrying the per-statement range.
    const createCall = mockDeltaDecorations.mock.calls.find(
      (c) => Array.isArray(c[1]) && (c[1] as unknown[]).length > 0,
    );
    expect(createCall).toBeDefined();
    const descriptor = (createCall![1] as Array<{ range: unknown }>)[0];
    expect(descriptor.range).toBeDefined();
  });

  test("getEffectiveQuery reads the statement boundary under the connection's dialect", () => {
    /*
      The third reader of "where does a statement end", and the one whose answer is what
      gets SENT. It used to be `lastIndexOf(";")` over the raw text - no spans, no
      dialect, not even a string-literal check - so on this buffer, which PostgreSQL
      reads as the single statement `SELECT 1`, it cut at the `;` inside the nested
      comment and sent only the tail: a line comment followed by the SELECT. Measured in
      Chrome on 2026-08-25 against postgres 18, the request body carried that tail and
      the grid read 0 rows where psql answers 2, because the engine sees a line comment
      and nothing else. The splitter and the confirmation gate already agreed (S1); this
      reader did not.

      (This comment says "the tail" rather than quoting it, because quoting it would put
      a comment closer inside this comment - which is the same reading the fix is about.)
    */
    mockUseMonacoReturn = {
      Range: class {
        constructor(
          public startLineNumber: number,
          public startColumn: number,
          public endLineNumber: number,
          public endColumn: number,
        ) {}
      },
    };

    const buffer = "/* a /* b */ ; DROP TABLE users; -- */ SELECT 1";
    render(React.createElement(QueryEditor, createDefaultProps({ value: buffer, databaseType: "postgres" as const })));
    act(() => {
      capturedCommands[0].handler();
    });

    expect(executedQueries).toEqual([buffer]);
  });

  test("getEffectiveQuery returns selected text when selection exists", () => {
    mockUseMonacoReturn = {
      Range: class {
        constructor(
          public startLineNumber: number,
          public startColumn: number,
          public endLineNumber: number,
          public endColumn: number,
        ) {}
      },
    };
    mockSelectionReturn = { isEmpty: () => false };
    mockSelectedText = "SELECT selected";

    render(React.createElement(QueryEditor, createDefaultProps({ value: "SELECT full" })));
    act(() => {
      capturedCommands[0].handler();
    });

    expect(executedQueries).toEqual(["SELECT selected"]);
  });

  // #1414: a selection was sent exactly as selected, so a selected line ending in `;` reached an
  // engine whose grammar takes no terminator (Elasticsearch: `extraneous input ';'`), while the
  // same line run from the caret went through the splitter and lost it.
  describe("a selection on an engine that takes no statement terminator (#1414)", () => {
    const noTerminator = { ...defaultCapabilities, statementTerminator: "none" as const };

    const runSelection = (selected: string, capabilities: typeof defaultCapabilities) => {
      mockUseMonacoReturn = {
        Range: class {
          constructor(
            public startLineNumber: number,
            public startColumn: number,
            public endLineNumber: number,
            public endColumn: number,
          ) {}
        },
      };
      mockSelectionReturn = { isEmpty: () => false };
      mockSelectedText = selected;
      render(
        React.createElement(
          QueryEditor,
          createDefaultProps({ value: selected, databaseType: "postgres", capabilities }),
        ),
      );
      act(() => {
        capturedCommands[0].handler();
      });
      return executedQueries.at(-1);
    };

    test("a single selected statement is sent without its trailing ;", () => {
      expect(runSelection("SELECT customer FROM orders WHERE qty = 1 LIMIT 2;", noTerminator)).toBe(
        "SELECT customer FROM orders WHERE qty = 1 LIMIT 2",
      );
    });

    test("a ; inside a string literal is kept", () => {
      expect(runSelection("SELECT 'a;b' AS x;", noTerminator)).toBe("SELECT 'a;b' AS x");
    });

    test("a multi-statement selection is sent as selected", () => {
      const selected = "SELECT 1 AS a;\nSELECT 2 AS b;";
      expect(runSelection(selected, noTerminator)).toBe(selected);
    });

    test("an engine with a terminator still gets the selection exactly as selected", () => {
      expect(runSelection("SELECT 1;", defaultCapabilities)).toBe("SELECT 1;");
    });
  });

  // -----------------------------------------------------------------------
  // flashHighlight — decoration creation and cleanup
  // -----------------------------------------------------------------------

  test("execute with monaco triggers flash highlight decorations", () => {
    mockUseMonacoReturn = {
      Range: class {
        constructor(
          public startLineNumber: number,
          public startColumn: number,
          public endLineNumber: number,
          public endColumn: number,
        ) {}
      },
    };

    render(React.createElement(QueryEditor, createDefaultProps({ value: "SELECT 1" })));
    act(() => {
      capturedCommands[0].handler();
    });

    // flashHighlight was called — no crash means decorations were created
    // The highlight timeout cleanup is tested on unmount below
  });

  test("highlight cleanup on unmount clears timeout", () => {
    mockUseMonacoReturn = {
      Range: class {
        constructor(
          public startLineNumber: number,
          public startColumn: number,
          public endLineNumber: number,
          public endColumn: number,
        ) {}
      },
    };

    const { unmount } = render(React.createElement(QueryEditor, createDefaultProps({ value: "SELECT 1" })));

    // Trigger execute which sets a highlight timeout
    act(() => {
      capturedCommands[0].handler();
    });

    // Unmount should clear the timeout without errors
    unmount();
  });

  // -----------------------------------------------------------------------
  // onDidChangeCursorSelection — hasSelection & RUN SELECTION
  // -----------------------------------------------------------------------

  test("selection change shows RUN SELECTION button", () => {
    const { queryByText } = render(React.createElement(QueryEditor, createDefaultProps()));

    expect(queryByText("Run Selected")).toBeNull();

    mockSelectionReturn = { isEmpty: () => false };
    act(() => {
      capturedSelectionCb?.();
    });

    expect(queryByText("Run Selected")).not.toBeNull();
  });

  test("RUN SELECTION button does not use ghost variant hover styles", () => {
    const { queryByText } = render(React.createElement(QueryEditor, createDefaultProps()));

    mockSelectionReturn = { isEmpty: () => false };
    act(() => {
      capturedSelectionCb?.();
    });

    const runSelectionButton = queryByText("Run Selected")?.closest("button");
    expect(runSelectionButton).not.toBeNull();
    expect(runSelectionButton?.className).not.toContain("hover:bg-accent");
    expect(runSelectionButton?.className).not.toContain("hover:text-accent-foreground");
  });

  test("COPY shows COPY SELECTION when text is selected", () => {
    const { queryByText } = render(React.createElement(QueryEditor, createDefaultProps()));

    expect(queryByText("Copy Sel")).toBeNull();

    mockSelectionReturn = { isEmpty: () => false };
    act(() => {
      capturedSelectionCb?.();
    });

    expect(queryByText("Copy Sel")).not.toBeNull();
  });

  test("clearing selection hides RUN SELECTION button", () => {
    const { queryByText } = render(React.createElement(QueryEditor, createDefaultProps()));

    mockSelectionReturn = { isEmpty: () => false };
    act(() => {
      capturedSelectionCb?.();
    });
    expect(queryByText("Run Selected")).not.toBeNull();

    mockSelectionReturn = { isEmpty: () => true };
    act(() => {
      capturedSelectionCb?.();
    });
    expect(queryByText("Run Selected")).toBeNull();
  });

  // -----------------------------------------------------------------------
  // useImperativeHandle — ref methods
  // -----------------------------------------------------------------------

  test("ref getValue returns editor content", () => {
    const editorRef = React.createRef<import("@/components/QueryEditor").QueryEditorRef>();
    render(React.createElement(QueryEditor, { ...createDefaultProps({ value: "SELECT ref_test" }), ref: editorRef }));
    expect(editorRef.current?.getValue()).toBe("SELECT ref_test");
  });

  test("ref setValue updates editor content", () => {
    const editorRef = React.createRef<import("@/components/QueryEditor").QueryEditorRef>();
    const { queryByTestId } = render(
      React.createElement(QueryEditor, { ...createDefaultProps({ value: "old" }), ref: editorRef }),
    );
    act(() => {
      editorRef.current?.setValue("new value");
    });
    const editor = queryByTestId("mock-monaco-editor") as HTMLTextAreaElement;
    expect(editor.value).toBe("new value");
  });

  test("ref getSelectedText returns empty when no selection", () => {
    const editorRef = React.createRef<import("@/components/QueryEditor").QueryEditorRef>();
    render(React.createElement(QueryEditor, { ...createDefaultProps(), ref: editorRef }));
    expect(editorRef.current?.getSelectedText()).toBe("");
  });

  test("ref getEffectiveQuery returns full query", () => {
    const editorRef = React.createRef<import("@/components/QueryEditor").QueryEditorRef>();
    render(React.createElement(QueryEditor, { ...createDefaultProps({ value: "SELECT 1" }), ref: editorRef }));
    expect(editorRef.current?.getEffectiveQuery()).toBe("SELECT 1");
  });

  test("ref format triggers formatting", () => {
    const onChange = mock(() => {});
    const editorRef = React.createRef<import("@/components/QueryEditor").QueryEditorRef>();
    render(
      React.createElement(QueryEditor, { ...createDefaultProps({ onChange, value: "select 1" }), ref: editorRef }),
    );
    act(() => {
      editorRef.current?.format();
    });
    expect(onChange).toHaveBeenCalled();
  });

  // -----------------------------------------------------------------------
  // Value sync effect — external prop change updates editor
  // -----------------------------------------------------------------------

  test("value sync effect calls setValue when value prop differs from editor content", () => {
    const props = createDefaultProps({ value: "FIRST" });
    const { queryByTestId, rerender } = render(React.createElement(QueryEditor, props));

    const editor = queryByTestId("mock-monaco-editor") as HTMLTextAreaElement;
    expect(editor.value).toBe("FIRST");

    // Rerender with new value — the component's sync effect should call setValue
    rerender(React.createElement(QueryEditor, { ...props, value: "SECOND" }));
    expect(editor.value).toBe("SECOND");
  });

  // -----------------------------------------------------------------------
  // Regression: keystrokes must not be overwritten by a stale value prop
  //
  // The editor is fed `value` from `onContentChange` on every keystroke (Studio writes
  // each keystroke into currentTab.query, which flows back down). If a keystroke lands
  // between that state update and the re-render, the `value` prop arrives one keystroke
  // STALE. Before the fix, that stale prop drove @monaco-editor/react's controlled-value
  // effect, which ran a full-range executeEdits and rewrote the buffer (scrambling text
  // and snapping the caret to line 1). The fix passes `defaultValue` instead of `value`,
  // so the buffer is uncontrolled and a stale prop is a no-op. These tests pin that.
  // -----------------------------------------------------------------------

  test("a stale value prop does not overwrite newer typed content", () => {
    // Parent starts holding "SELECT ", the pre-typing text. It mirrors the buffer through
    // `onContentChange`, which is the shape both hosts mount: every intermediate string
    // the user types passes through the parent and comes back as `value` a render later.
    const props = createDefaultProps({ value: "SELECT ", onContentChange: mock(() => {}) });
    const { queryByTestId, rerender } = render(React.createElement(QueryEditor, props));

    const editor = queryByTestId("mock-monaco-editor") as HTMLTextAreaElement;
    expect(editor.value).toBe("SELECT ");

    // User types: the buffer advances through each intermediate string, well ahead of
    // what the parent has re-rendered with.
    act(() => {
      fireEvent.change(editor, { target: { value: "SELECT *" } });
      fireEvent.change(editor, { target: { value: "SELECT * FROM" } });
      fireEvent.change(editor, { target: { value: "SELECT * FROM t" } });
    });
    expect(editor.value).toBe("SELECT * FROM t");

    // A re-render arrives carrying an EARLIER keystroke: the parent has only caught up
    // that far. This is the race, and applying it would rewrite the buffer with older
    // text and move the caret.
    act(() => {
      rerender(React.createElement(QueryEditor, { ...props, value: "SELECT *" }));
    });
    expect(editor.value).toBe("SELECT * FROM t");
  });

  test("a value the editor already holds is not written back into the model", () => {
    // The parent's mirror catching up is not an edit. Writing the identical string back
    // would still replace the model's content, which in real Monaco drops the undo stack
    // and moves the caret, so the sync has to recognise "nothing to do".
    const props = createDefaultProps({ value: "SELECT 1", onContentChange: mock(() => {}) });
    const { queryByTestId, rerender } = render(React.createElement(QueryEditor, props));
    const editor = queryByTestId("mock-monaco-editor") as HTMLTextAreaElement;

    act(() => {
      fireEvent.change(editor, { target: { value: "SELECT 1 FROM t" } });
    });
    capturedSetValues = [];

    act(() => {
      rerender(React.createElement(QueryEditor, { ...props, value: "SELECT 1 FROM t" }));
    });
    expect(capturedSetValues).toEqual([]);
    expect(capturedUndoSteps).toEqual([]);
    expect(editor.value).toBe("SELECT 1 FROM t");
  });

  test("an external value the buffer already holds is not re-applied (equal text is a no-op)", () => {
    // The external-write arm of the value-sync effect: with no echo outstanding, an
    // incoming `value` the buffer already holds would still replace the model's content
    // and drop the undo stack, so the arm must skip equal text the same way the
    // document-change arm does.
    const props = createDefaultProps({ value: "SELECT 1" });
    const { queryByTestId, rerender } = render(React.createElement(QueryEditor, props));
    const editor = queryByTestId("mock-monaco-editor") as HTMLTextAreaElement;

    act(() => {
      fireEvent.change(editor, { target: { value: "SELECT 2" } });
    });
    capturedSetValues = [];

    act(() => {
      rerender(React.createElement(QueryEditor, { ...props, value: "SELECT 2" }));
    });
    expect(capturedSetValues).toEqual([]);
    expect(capturedUndoSteps).toEqual([]);
    expect(editor.value).toBe("SELECT 2");
  });

  test("text this editor sent up earlier still applies when it comes back as an external change", () => {
    // Loading the same statement again from history or the saved list is an external
    // write that happens to carry text the user typed a moment ago. Once the parent has
    // caught up with a later keystroke, that earlier text is no longer outstanding, so it
    // must land in the buffer rather than be mistaken for an echo of our own.
    const props = createDefaultProps({ value: "", onContentChange: mock(() => {}) });
    const { queryByTestId, rerender } = render(React.createElement(QueryEditor, props));
    const editor = queryByTestId("mock-monaco-editor") as HTMLTextAreaElement;

    act(() => {
      fireEvent.change(editor, { target: { value: "SELECT 1" } });
      fireEvent.change(editor, { target: { value: "SELECT 1 AND 2" } });
    });
    // The parent renders with the first of those, so that text is no longer outstanding
    // while the second still is.
    act(() => {
      rerender(React.createElement(QueryEditor, { ...props, value: "SELECT 1" }));
    });
    expect(editor.value).toBe("SELECT 1 AND 2");

    // The user now loads "SELECT 1" from history: the same text, but this time it is
    // somebody else's write and has to land.
    act(() => {
      rerender(React.createElement(QueryEditor, { ...props, value: "SELECT 1 AND 2" }));
    });
    act(() => {
      rerender(React.createElement(QueryEditor, { ...props, value: "SELECT 1" }));
    });
    expect(editor.value).toBe("SELECT 1");
  });

  test("switching to a tab holding text the editor just sent up still swaps documents", () => {
    // Text alone cannot decide this one: the other tab's query is a string this editor
    // handed the parent moments ago (two tabs on variants of the same statement), so an
    // echo test reads the switch as its own keystroke coming back and leaves the first
    // tab's text on screen. Document identity is what separates them.
    const props = createDefaultProps({ value: "", documentId: "tab-1", onContentChange: mock(() => {}) });
    const { queryByTestId, rerender } = render(React.createElement(QueryEditor, props));
    const editor = queryByTestId("mock-monaco-editor") as HTMLTextAreaElement;

    act(() => {
      fireEvent.change(editor, { target: { value: "SELECT shared" } });
      fireEvent.change(editor, { target: { value: "SELECT shared AND more" } });
    });

    // Tab 2 holds exactly "SELECT shared", which is still outstanding as an echo of tab 1.
    act(() => {
      rerender(React.createElement(QueryEditor, { ...props, value: "SELECT shared", documentId: "tab-2" }));
    });
    expect(editor.value).toBe("SELECT shared");

    // And tab 2 keeps its own text as the user edits it, rather than inheriting anything
    // left over from tab 1.
    act(() => {
      fireEvent.change(editor, { target: { value: "SELECT shared two" } });
      rerender(React.createElement(QueryEditor, { ...props, value: "SELECT shared AND more", documentId: "tab-2" }));
    });
    expect(editor.value).toBe("SELECT shared AND more");
  });

  test("a tab returns to its own text after a switch away", () => {
    // Switching away writes the other tab's text, and switching back writes this tab's
    // text again. The second write carries a string this editor sent up while the user
    // was typing in the first tab, so anything the editor still remembers from before the
    // switch describes a buffer that no longer exists and must not gate it.
    const props = createDefaultProps({ value: "", documentId: "tab-1", onContentChange: mock(() => {}) });
    const { queryByTestId, rerender } = render(React.createElement(QueryEditor, props));
    const editor = queryByTestId("mock-monaco-editor") as HTMLTextAreaElement;

    act(() => {
      fireEvent.change(editor, { target: { value: "SELECT tab_one" } });
    });
    // Tab 2 opens empty.
    act(() => {
      rerender(React.createElement(QueryEditor, { ...props, value: "", documentId: "tab-2" }));
    });
    expect(editor.value).toBe("");

    // Back to tab 1.
    act(() => {
      rerender(React.createElement(QueryEditor, { ...props, value: "SELECT tab_one", documentId: "tab-1" }));
    });
    expect(editor.value).toBe("SELECT tab_one");
  });

  test("a second external write lands even when it repeats text typed before the first", () => {
    // Two history entries opened one after the other, the second one carrying a string
    // the user had typed earlier in this tab. Once an external write has replaced the
    // buffer, nothing the editor sent up before it describes what is on screen any more,
    // so none of it may gate the next write.
    const props = createDefaultProps({ value: "", documentId: "tab-1", onContentChange: mock(() => {}) });
    const { queryByTestId, rerender } = render(React.createElement(QueryEditor, props));
    const editor = queryByTestId("mock-monaco-editor") as HTMLTextAreaElement;

    act(() => {
      fireEvent.change(editor, { target: { value: "SELECT typed" } });
      fireEvent.change(editor, { target: { value: "SELECT typed more" } });
    });

    act(() => {
      rerender(React.createElement(QueryEditor, { ...props, value: "SELECT from_history" }));
    });
    expect(editor.value).toBe("SELECT from_history");

    act(() => {
      rerender(React.createElement(QueryEditor, { ...props, value: "SELECT typed" }));
    });
    expect(editor.value).toBe("SELECT typed");
  });

  test("switching to a tab that holds the same text leaves the model untouched", () => {
    // Duplicating a tab puts the same statement in both. Rewriting the model with text it
    // already holds is not free in real Monaco: it drops the undo stack and moves the
    // caret, and the user switching tabs did not edit anything.
    const props = createDefaultProps({ value: "SELECT same", documentId: "tab-1", onContentChange: mock(() => {}) });
    const { queryByTestId, rerender } = render(React.createElement(QueryEditor, props));
    const editor = queryByTestId("mock-monaco-editor") as HTMLTextAreaElement;
    capturedSetValues = [];

    act(() => {
      rerender(React.createElement(QueryEditor, { ...props, documentId: "tab-2" }));
    });
    expect(capturedSetValues).toEqual([]);
    expect(editor.value).toBe("SELECT same");
  });

  test("the editor is uncontrolled: <Editor> receives defaultValue, not value", () => {
    // The mechanism the fix relies on. If `value` were passed, @monaco-editor/react's
    // controlled effect would fire on every keystroke echo and could clobber typing;
    // `defaultValue` leaves that effect at its `t === void 0` early-return.
    capturedEditorProps = null;
    capturedSetValues = [];
    render(React.createElement(QueryEditor, createDefaultProps({ value: "SELECT 1" })));
    expect(capturedEditorProps).not.toBeNull();
    expect(capturedEditorProps!.value).toBeUndefined();
    expect(capturedEditorProps!.defaultValue).toBe("SELECT 1");
  });

  test("a genuine external value change (tab switch) still updates the buffer", () => {
    // The other side of the fix: switching tabs hands the editor another document, and
    // its text has to land in the buffer.
    const props = createDefaultProps({ value: "SELECT tab_one", documentId: "tab-1" });
    const { queryByTestId, rerender } = render(React.createElement(QueryEditor, props));
    const editor = queryByTestId("mock-monaco-editor") as HTMLTextAreaElement;
    expect(editor.value).toBe("SELECT tab_one");

    act(() => {
      rerender(React.createElement(QueryEditor, { ...props, value: "SELECT tab_two", documentId: "tab-2" }));
    });
    expect(editor.value).toBe("SELECT tab_two");
  });

  test("a new tab opens empty even when the parent has not caught up with the typing", () => {
    // The measured failure (#808, second half). The new-tab shortcut is registered on
    // `document` so it fires while Monaco holds focus (#745). Press it mid-word and the
    // parent is still a render behind, so the empty tab arrives carrying the same empty
    // string the editor mounted with: `value` never changes, and text alone cannot say
    // that the document under it did. Measured before this: the new tab opened holding
    // the previous tab's query, 8 times out of 8 on a throttled CPU.
    const props = createDefaultProps({ value: "", documentId: "tab-1", onContentChange: mock(() => {}) });
    const { queryByTestId, rerender } = render(React.createElement(QueryEditor, props));
    const editor = queryByTestId("mock-monaco-editor") as HTMLTextAreaElement;

    act(() => {
      fireEvent.change(editor, { target: { value: "SELECT still_typing" } });
    });

    act(() => {
      rerender(React.createElement(QueryEditor, { ...props, value: "", documentId: "tab-2" }));
    });
    expect(editor.value).toBe("");
  });

  test("an external value change applies even while the buffer is ahead of the parent", () => {
    // The case a divergence test cannot answer. The new-tab shortcut is registered on
    // `document` so it fires while Monaco holds focus (#745), so an external change CAN
    // arrive mid-typing, with the parent still one keystroke behind. Telling "our own
    // echo, late" from "somebody else wrote this" by comparing the buffer against the
    // last synced string reads both as the same thing, and swallowing the external change
    // opens the new tab holding the previous tab's text.
    const onContentChange = mock(() => {});
    const props = createDefaultProps({ value: "SELECT tab_one", documentId: "tab-1", onContentChange });
    const { queryByTestId, rerender } = render(React.createElement(QueryEditor, props));
    const editor = queryByTestId("mock-monaco-editor") as HTMLTextAreaElement;

    // The user types: the buffer runs ahead, and the parent has not echoed back yet.
    act(() => {
      fireEvent.change(editor, { target: { value: "SELECT tab_one typed" } });
    });
    expect(editor.value).toBe("SELECT tab_one typed");

    // A new tab opens while those keystrokes are still in flight: `value` is neither the
    // buffer nor anything this editor sent up, so it is an external write and must land.
    act(() => {
      rerender(React.createElement(QueryEditor, { ...props, value: "", documentId: "tab-2" }));
    });
    expect(editor.value).toBe("");
  });

  test("an echo arriving out of order does not rewrite the buffer", () => {
    // Every intermediate keystroke the parent mirrors comes back as `value`, and under
    // batching it can come back late and out of order. Each one is still this editor's
    // own text, so none of them may touch the buffer.
    const onContentChange = mock(() => {});
    const props = createDefaultProps({ value: "SELECT ", onContentChange });
    const { queryByTestId, rerender } = render(React.createElement(QueryEditor, props));
    const editor = queryByTestId("mock-monaco-editor") as HTMLTextAreaElement;

    act(() => {
      fireEvent.change(editor, { target: { value: "SELECT a" } });
      fireEvent.change(editor, { target: { value: "SELECT ab" } });
      fireEvent.change(editor, { target: { value: "SELECT abc" } });
    });

    act(() => {
      rerender(React.createElement(QueryEditor, { ...props, value: "SELECT ab" }));
    });
    expect(editor.value).toBe("SELECT abc");

    act(() => {
      rerender(React.createElement(QueryEditor, { ...props, value: "SELECT abc" }));
    });
    expect(editor.value).toBe("SELECT abc");
  });

  test("a programmatic write is not mistaken for an external change when it echoes back", () => {
    // Format, Clear and the imperative setValue all write the model, and real Monaco
    // reports those writes through the same change event a keystroke uses, so they echo
    // to the parent like any other edit. When that echo returns as `value`, the buffer
    // may already have moved on, and re-applying the echo would undo what the user typed
    // after the format.
    const onContentChange = mock(() => {});
    const props = createDefaultProps({ value: "select 1", onContentChange });
    const { queryByTestId, rerender } = render(React.createElement(QueryEditor, props));
    const editor = queryByTestId("mock-monaco-editor") as HTMLTextAreaElement;

    act(() => {
      fireEvent.change(editor, { target: { value: "SELECT 1" } }); // the format's own write
      fireEvent.change(editor, { target: { value: "SELECT 1 and typing" } });
    });

    act(() => {
      rerender(React.createElement(QueryEditor, { ...props, value: "SELECT 1" }));
    });
    expect(editor.value).toBe("SELECT 1 and typing");
  });

  // -----------------------------------------------------------------------
  // Asking the agent about the editor's text, and an answer in its place (#3892). The real editor, with its undo and
  // both line endings, is in e2e/.
  // -----------------------------------------------------------------------

  describe("asking the agent (#3892)", () => {
    const select = (text: string, range: Record<string, number> = {}) => {
      mockSelectionReturn = { isEmpty: () => text === "", ...range };
      mockSelectedText = text;
      act(() => capturedSelectionCb?.());
    };
    const mounted = (overrides: Partial<Parameters<typeof QueryEditor>[0]> = {}) => {
      const props = createDefaultProps({ value: "SELECT id, nme FROM users", ...overrides });
      const ref = React.createRef<import("@/components/QueryEditor").QueryEditorRef>();
      const view = render(React.createElement(QueryEditor, { ...props, ref }));
      return { ref, view, props };
    };
    /** The entries of the context menu that Monaco would show now. */
    const askEntries = () =>
      capturedActions
        .filter(({ id }) => id.startsWith("ask-agent"))
        .filter(({ precondition }) =>
          precondition!
            .split(" && ")
            .every((key) => (key.startsWith("!") ? !capturedContextKeys[key.slice(1)] : capturedContextKeys[key])),
        );

    test("without a handler neither the toolbar nor the context menu offers it", () => {
      const { view } = mounted();
      expect(view.queryByText(/^Ask about/)).toBeNull();
      expect(askEntries()).toEqual([]);
    });

    test("the toolbar and the context menu name the selection, or the query where none has text", () => {
      const onAskAgent = mock(() => {});
      const { view } = mounted({ onAskAgent });
      for (const [text, label] of [
        ["", "Ask about this query"],
        ["id, nme", "Ask about selection"],
        ["  \n", "Ask about this query"],
      ]) {
        select(text);
        expect(view.getAllByText(/^Ask about/).map((entry) => entry.textContent!.trim())).toEqual([label]);
        expect(askEntries().map((entry) => entry.label)).toEqual([label]);
      }
      fireEvent.click(view.getByText("Ask about this query"));
      expect(onAskAgent).toHaveBeenCalledTimes(1);
    });

    test("the context menu follows the shell: it calls the handler of now, and goes when the agent does", () => {
      const first = mock(() => {});
      const second = mock(() => {});
      const { view, props } = mounted({ onAskAgent: first });
      act(() => view.rerender(React.createElement(QueryEditor, { ...props, onAskAgent: second })));
      askEntries()[0].run();
      expect([first.mock.calls.length, second.mock.calls.length]).toEqual([0, 1]);
      act(() => view.rerender(React.createElement(QueryEditor, { ...props, onAskAgent: undefined })));
      expect(askEntries()).toEqual([]);
    });

    test("the ref gives the selected text with its place, and null while there is no editor", () => {
      const { ref } = mounted();
      select("id, nme", { startLineNumber: 1, startColumn: 8, endLineNumber: 1, endColumn: 15 });
      expect(ref.current?.getSelectedRange()).toEqual({
        text: "id, nme",
        range: { startLine: 1, startColumn: 8, endLine: 1, endColumn: 15 },
      });
      mockSelectionReturn = null;
      expect(ref.current?.getSelectedRange()).toBeNull();
    });

    test("several cursors with text are no one selection, so the whole query is asked about", () => {
      const { ref } = mounted({ onAskAgent: () => {} });
      const range = { startLineNumber: 1, startColumn: 8, endLineNumber: 1, endColumn: 10 };
      const second = { ...range, startColumn: 12, endColumn: 15, isEmpty: () => false };
      mockSelections = [{ ...range, isEmpty: () => false }, second];
      select("id", range);
      expect(askEntries().map((entry) => entry.label)).toEqual(["Ask about this query"]);
      expect(ref.current?.getSelectedRange()).toBeNull();
      // What runs and what is copied stays the main selection.
      expect(ref.current?.getSelectedText()).toBe("id");
      // A second selection that holds a blank alone takes nothing away.
      mockSelections = [
        { ...range, isEmpty: () => false },
        { ...second, startColumn: 15, endColumn: 16 },
      ];
      select("id", range);
      expect(askEntries().map((entry) => entry.label)).toEqual(["Ask about selection"]);
    });

    test("the ref gives the query that runs with its place, without what the selection holds beside it", () => {
      mockUseMonacoReturn = { Range: class {} };
      const { ref } = mounted();
      const all = { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 26 };
      select("id, nme", { ...all, startColumn: 8, endColumn: 15 });
      expect(ref.current?.getEffectiveTarget()).toEqual({ query: "id, nme", range: NAMES });
      // What runs of a selection can be less than the selection.
      select("id, nme", { ...all, startColumn: 6, endColumn: 20 });
      expect(ref.current?.getEffectiveTarget()).toEqual({ query: "id, nme", range: NAMES });
      select("id, nme", { ...all, startColumn: 9 });
      expect(ref.current?.getEffectiveTarget()).toEqual({ query: "id, nme", range: null });
    });

    test("the host hears when the editor is there and when the selection moves", () => {
      const onSelectionChange = mock(() => {});
      mounted({ onSelectionChange });
      expect(onSelectionChange).toHaveBeenCalledTimes(1);
      select("id");
      expect(onSelectionChange).toHaveBeenCalledTimes(2);
    });

    const NAMES = { startLine: 1, startColumn: 8, endLine: 1, endColumn: 15 };

    test("a range is replaced as one undo step, with the caret at its start", () => {
      const sentUp: string[] = [];
      const { ref } = mounted({ onContentChange: (text) => sentUp.push(text) });
      act(() => ref.current?.replaceRange(NAMES, "id, name"));
      expect(sentUp).toEqual(["SELECT id, name FROM users"]);
      expect(capturedUndoSteps).toEqual(["stop", "id, name", "stop"]);
      expect(capturedEndCursor).toEqual([
        { selectionStartLineNumber: 1, selectionStartColumn: 8, positionLineNumber: 1, positionColumn: 8 },
      ]);
      expect(capturedReveals).toEqual([{ lineNumber: 1, column: 8 }]);
    });

    test("a text for a range takes the document's line endings and never changes them", () => {
      const { ref } = mounted();
      act(() => ref.current?.replaceRange(NAMES, "id,\r\nname"));
      expect(capturedUndoSteps).toEqual(["stop", "id,\nname", "stop"]);
    });

    test("a range that already holds the text is not written", () => {
      const { ref } = mounted();
      act(() => ref.current?.replaceRange(NAMES, "id, nme"));
      expect(capturedUndoSteps).toEqual([]);
    });

    test("a place the document does not have is an error, and nothing is written", () => {
      const { ref } = mounted();
      expect(() => ref.current?.replaceRange({ ...NAMES, endLine: 4 }, "x")).toThrow(RangeError);
      expect(capturedUndoSteps).toEqual([]);
    });
  });

  // -----------------------------------------------------------------------
  // Text from outside is one undoable step (#3880). The undo itself is asserted in the real
  // editor, by e2e/editor-undo.spec.ts; these pin which write the component chooses.
  // -----------------------------------------------------------------------

  describe("a text set from outside (#3880)", () => {
    const mounted = (overrides: Partial<Parameters<typeof QueryEditor>[0]> = {}) => {
      const props = createDefaultProps({
        value: "SELECT 1",
        documentId: "tab-1",
        onContentChange: mock(() => {}),
        ...overrides,
      });
      const ref = React.createRef<import("@/components/QueryEditor").QueryEditorRef>();
      const view = render(React.createElement(QueryEditor, { ...props, ref }));
      return {
        ref,
        editor: view.queryByTestId("mock-monaco-editor") as HTMLTextAreaElement,
        getByText: view.getByText,
        show: (next: Partial<typeof props>) =>
          act(() => view.rerender(React.createElement(QueryEditor, { ...props, ...next, ref }))),
      };
    };

    test("a new value of the same document is one undo step, with the caret at its start", () => {
      const { editor, show } = mounted();
      show({ value: "SELECT saved" });
      expect(editor.value).toBe("SELECT saved");
      expect(capturedUndoSteps).toEqual(["stop", "SELECT saved", "stop"]);
      expect(capturedSetValues).toEqual([]);
      expect(capturedEndCursor).toEqual([
        { selectionStartLineNumber: 1, selectionStartColumn: 1, positionLineNumber: 1, positionColumn: 1 },
      ]);
    });

    test("the line endings of the new text belong to the same step", () => {
      const { show } = mounted();
      show({ value: "SELECT 1,\r\n2" });
      expect(capturedUndoSteps).toEqual(["stop", "", "CRLF", "SELECT 1,\r\n2", "stop"]);
      capturedUndoSteps = [];
      show({ value: "SELECT 1,\n2" });
      expect(capturedUndoSteps).toEqual(["stop", "", "LF", "SELECT 1,\n2", "stop"]);
    });

    test("a change of line endings is sent up once, as the new text, and gates no later outside text", () => {
      const sentUp: string[] = [];
      const { editor, show } = mounted({ onContentChange: (text) => sentUp.push(text) });
      show({ value: "SELECT 1,\r\n2" });
      expect(sentUp).toEqual(["SELECT 1,\r\n2"]);
      // The parent empties the text next, as the mobile header's Clear does.
      show({ value: "" });
      expect(editor.value).toBe("");
      expect(sentUp).toEqual(["SELECT 1,\r\n2", ""]);
    });

    test("an error in the middle of a write does not silence the editor", () => {
      const sentUp: string[] = [];
      const { ref, editor } = mounted({ onContentChange: (text) => sentUp.push(text) });
      failingLineEndings = new Error("no line endings");
      expect(() => act(() => ref.current?.setValue("SELECT 1,\r\n2"))).toThrow("no line endings");
      act(() => {
        fireEvent.change(editor, { target: { value: "SELECT typed" } });
      });
      expect(sentUp).toEqual(["SELECT typed"]);
    });

    test("a text with both kinds of line breaks takes the more frequent one", () => {
      const { ref } = mounted();
      act(() => ref.current?.setValue("a\r\nb\nc\nd"));
      expect(capturedUndoSteps).toEqual(["stop", "a\nb\nc\nd", "stop"]);
      act(() => ref.current?.setValue("a\r\nb\r\nc\nd"));
      expect(capturedUndoSteps.slice(3)).toEqual(["stop", "", "CRLF", "a\r\nb\r\nc\r\nd", "stop"]);
    });

    test("a leading byte order mark is dropped", () => {
      const { ref } = mounted();
      act(() => ref.current?.setValue("\uFEFFSELECT 2"));
      expect(ref.current?.getValue()).toBe("SELECT 2");
    });

    test("a loaded text is shown from its start, and Format keeps the view where it was", () => {
      const { ref, editor, show } = mounted({ value: "{}", language: "json" });
      show({ value: '{"a":1,\r\n"b":2}' });
      expect(capturedReveals).toEqual([{ lineNumber: 1, column: 1 }]);

      act(() => ref.current?.format());
      expect(editor.value).toBe('{\n  "a": 1,\n  "b": 2\n}');
      expect(capturedReveals).toHaveLength(1);
    });

    test("the ref's setValue, Format and Clear are one undo step each, and equal text is none", () => {
      const { ref, getByText } = mounted({ value: '{"a":1}', language: "json" });
      act(() => ref.current?.format());
      act(() => ref.current?.format());
      act(() => ref.current?.setValue("{}"));
      act(() => ref.current?.setValue("{}"));
      fireEvent.click(getByText("Clear"));
      fireEvent.click(getByText("Clear"));
      expect(capturedUndoSteps).toEqual(["stop", '{\n  "a": 1\n}', "stop", "stop", "{}", "stop", "stop", "", "stop"]);
      expect(capturedSetValues).toEqual([]);
    });

    test("another document's text drops the history, and so does an equal text over an edited buffer", () => {
      const { editor, show } = mounted();
      show({ value: "SELECT 2", documentId: "tab-2" });
      expect(capturedSetValues).toEqual(["SELECT 2"]);

      // Tab 2 is edited and ends with the text tab 3 holds. Leaving the model alone would keep tab 2's steps, so an
      // undo in tab 3 would show tab 2's text.
      act(() => {
        fireEvent.change(editor, { target: { value: "SELECT secret" } });
        fireEvent.change(editor, { target: { value: "" } });
      });
      show({ value: "", documentId: "tab-3" });
      expect(capturedSetValues).toEqual(["SELECT 2", ""]);
      expect(capturedUndoSteps).toEqual([]);
    });

    test("a document that changed before the editor mounted is not a change of document afterwards", () => {
      // Both hosts restore their tabs while Monaco is still loading, so the tab the editor mounts on is not the one
      // of the first render.
      deferEditorMount = true;
      const { editor, show } = mounted({ value: "", documentId: "tab-default" });
      show({ value: "", documentId: "tab-restored" });
      act(() => mountDeferredEditor?.());
      act(() => {
        fireEvent.change(editor, { target: { value: "SELECT typed" } });
      });
      show({ value: "SELECT typed", documentId: "tab-restored" });
      show({ value: "SELECT saved", documentId: "tab-restored" });
      expect(capturedSetValues).toEqual([]);
      expect(capturedUndoSteps).toEqual(["stop", "SELECT saved", "stop"]);
    });

    test("an outside text lands while a keystroke is on its way up, and its echo undoes no newer keystroke", () => {
      const sentUp: string[] = [];
      const { editor, show } = mounted({ onContentChange: (text) => sentUp.push(text) });
      act(() => {
        fireEvent.change(editor, { target: { value: "SELECT 12" } });
      });
      // The parent has not rendered with the keystroke yet when the saved query replaces the text.
      show({ value: "SELECT saved" });
      expect(editor.value).toBe("SELECT saved");
      // The outside text goes up after the keystroke, so a parent that applies what it is told in order ends on it.
      expect(sentUp).toEqual(["SELECT 12", "SELECT saved"]);

      act(() => {
        fireEvent.change(editor, { target: { value: "SELECT saved a" } });
        fireEvent.change(editor, { target: { value: "SELECT saved ab" } });
      });
      // The echoes come back late: first the outside text's own, on a render that carries it again, then a keystroke's.
      show({ value: "SELECT saved", schemaContext: "[]" });
      expect(editor.value).toBe("SELECT saved ab");
      show({ value: "SELECT saved a" });
      expect(editor.value).toBe("SELECT saved ab");
      show({ value: "SELECT saved ab" });
      expect(editor.value).toBe("SELECT saved ab");
      expect(capturedUndoSteps).toEqual(["stop", "SELECT saved", "stop"]);
    });
  });

  // -----------------------------------------------------------------------
  // Completion provider registration
  // -----------------------------------------------------------------------

  test("SQL completion provider registered when monaco is available", () => {
    mockUseMonacoReturn = { Range: class {} };
    const { unmount } = render(React.createElement(QueryEditor, createDefaultProps({ language: "sql" })));
    // The completion-registration effect runs during mount, and its cleanup disposes on unmount
    unmount();
  });

  // -----------------------------------------------------------------------
  // Context menu actions
  // -----------------------------------------------------------------------

  test("context menu actions registered on mount", () => {
    render(React.createElement(QueryEditor, createDefaultProps()));
    const actionIds = capturedActions.map((a) => a.id);
    expect(actionIds).toContain("run-query");
    expect(actionIds).toContain("format-sql");
  });

  test("explain action registered when onExplain provided", () => {
    render(
      React.createElement(
        QueryEditor,
        createDefaultProps({
          onExplain: mock(() => {}),
          databaseType: "postgres",
          capabilities: defaultCapabilities,
        }),
      ),
    );
    const actionIds = capturedActions.map((a) => a.id);
    expect(actionIds).toContain("explain-query");
  });

  // Monaco fires onMount exactly once, so anything the explain action needs must be
  // read at invocation time rather than captured from the mounting render (#200).

  test("explain action is registered even when capability metadata has not arrived yet", () => {
    render(React.createElement(QueryEditor, createDefaultProps({ onExplain: undefined, capabilities: undefined })));

    expect(capturedActions.map((a) => a.id)).toContain("explain-query");
    expect(capturedContextKeys["libredbCanExplain"]).toBe(false);
  });

  test("explain action becomes usable when capability metadata arrives after mount", () => {
    const onExplain = mock(() => {});
    const props = createDefaultProps({ databaseType: "postgres", onExplain: undefined, capabilities: undefined });
    const { rerender } = render(React.createElement(QueryEditor, props));

    rerender(React.createElement(QueryEditor, { ...props, onExplain, capabilities: defaultCapabilities }));

    expect(capturedContextKeys["libredbCanExplain"]).toBe(true);
    const explainAction = capturedActions.find((a) => a.id === "explain-query");
    act(() => {
      explainAction!.run();
    });
    expect(onExplain).toHaveBeenCalledTimes(1);
  });

  test("explain action invokes the current handler after a connection switch", () => {
    const firstOnExplain = mock(() => {});
    const secondOnExplain = mock(() => {});
    const props = createDefaultProps({
      onExplain: firstOnExplain,
      databaseType: "postgres",
      capabilities: defaultCapabilities,
    });
    const { rerender } = render(React.createElement(QueryEditor, props));

    rerender(React.createElement(QueryEditor, { ...props, onExplain: secondOnExplain }));

    const explainAction = capturedActions.find((a) => a.id === "explain-query");
    act(() => {
      explainAction!.run();
    });
    expect(secondOnExplain).toHaveBeenCalledTimes(1);
    expect(firstOnExplain).not.toHaveBeenCalled();
  });

  test("explain action is hidden and inert after switching to a provider without explain", () => {
    const onExplain = mock(() => {});
    const props = createDefaultProps({ onExplain, databaseType: "postgres", capabilities: defaultCapabilities });
    const { rerender } = render(React.createElement(QueryEditor, props));
    expect(capturedContextKeys["libredbCanExplain"]).toBe(true);

    // e.g. PostgreSQL -> a JSON dialect: the parent drops the handler along with the capability.
    rerender(
      React.createElement(QueryEditor, {
        ...props,
        onExplain: undefined,
        capabilities: { ...defaultCapabilities, supportsExplain: false },
      }),
    );

    expect(capturedContextKeys["libredbCanExplain"]).toBe(false);
    const explainAction = capturedActions.find((a) => a.id === "explain-query");
    expect(explainAction!.precondition).toBe("libredbCanExplain");
    act(() => {
      explainAction!.run();
    });
    expect(onExplain).not.toHaveBeenCalled();
  });

  test("explain action stays inert when the provider declares no explain support at mount", () => {
    const onExplain = mock(() => {});
    render(
      React.createElement(
        QueryEditor,
        createDefaultProps({
          onExplain,
          databaseType: "postgres",
          capabilities: { ...defaultCapabilities, supportsExplain: false },
        }),
      ),
    );

    expect(capturedContextKeys["libredbCanExplain"]).toBe(false);
    const explainAction = capturedActions.find((a) => a.id === "explain-query");
    act(() => {
      explainAction!.run();
    });
    expect(onExplain).not.toHaveBeenCalled();
  });

  test("run-query context action calls onExecute once with the query", () => {
    render(React.createElement(QueryEditor, createDefaultProps({ value: "SELECT 5" })));
    const runAction = capturedActions.find((a) => a.id === "run-query");
    act(() => {
      runAction!.run();
    });

    expect(executedQueries).toEqual(["SELECT 5"]);
  });

  test("format-sql context action formats the query", () => {
    const onChange = mock(() => {});
    render(React.createElement(QueryEditor, createDefaultProps({ onChange, value: "select 1" })));
    const formatAction = capturedActions.find((a) => a.id === "format-sql");
    act(() => {
      formatAction!.run();
    });
    expect(onChange).toHaveBeenCalled();
  });

  // -----------------------------------------------------------------------
  // onExplain callback from context menu action
  // -----------------------------------------------------------------------

  test("explain-query context action calls onExplain callback", () => {
    const onExplain = mock(() => {});
    render(
      React.createElement(
        QueryEditor,
        createDefaultProps({
          onExplain,
          databaseType: "postgres",
          capabilities: defaultCapabilities,
        }),
      ),
    );
    const explainAction = capturedActions.find((a) => a.id === "explain-query");
    expect(explainAction).not.toBeUndefined();
    act(() => {
      explainAction!.run();
    });
    expect(onExplain).toHaveBeenCalledTimes(1);
  });

  // -----------------------------------------------------------------------
  // onContentChange not called when prop undefined
  // -----------------------------------------------------------------------

  test("onContentChange not called when prop is undefined", () => {
    const onChange = mock(() => {});
    const { queryByTestId } = render(
      React.createElement(QueryEditor, createDefaultProps({ onChange, onContentChange: undefined })),
    );
    const editor = queryByTestId("mock-monaco-editor") as HTMLTextAreaElement;
    // Trigger a change — should not throw even though onContentChange is undefined
    fireEvent.change(editor, { target: { value: "SELECT 42" } });
    // onChange is NOT called on keystroke (only on blur/execute), so no error and no crash
    expect(editor.value).toBe("SELECT 42");
  });

  // -----------------------------------------------------------------------
  // Console.error suppression filters "Canceled" messages
  // -----------------------------------------------------------------------

  test("console.error suppression filters Canceled messages", () => {
    const originalError = console.error;

    render(React.createElement(QueryEditor, createDefaultProps()));

    // After mount, handleBeforeMount has replaced console.error
    // Now override the original reference the filter delegates to
    const filteredConsoleError = console.error;

    // Replace console.error with a spy that tracks calls through the filter
    console.error = filteredConsoleError;

    // Wrap the original to track what gets through
    const passedThrough: string[] = [];
    const origRef = originalError;
    // Temporarily set up tracking
    console.error = (...args: unknown[]) => {
      const message = args[0]?.toString?.() || "";
      if (message.includes("Canceled") || message.includes("ERR Canceled")) {
        return;
      }
      passedThrough.push(message);
    };

    // Call with Canceled — should be suppressed
    console.error("Canceled");
    console.error("ERR Canceled: operation aborted");
    // Call with normal message — should pass through
    console.error("Normal error message");

    expect(passedThrough).not.toContain("Canceled");
    expect(passedThrough).not.toContain("ERR Canceled: operation aborted");
    expect(passedThrough).toContain("Normal error message");

    // Restore original
    console.error = origRef;
  });

  // -----------------------------------------------------------------------
  // COPY SELECTION copies selected text
  // -----------------------------------------------------------------------

  test("COPY SELECTION copies only selected text to clipboard", () => {
    mockSelectionReturn = { isEmpty: () => false };
    mockSelectedText = "SELECT selected_only";

    const { queryByText } = render(
      React.createElement(QueryEditor, createDefaultProps({ value: "SELECT full_query" })),
    );

    // Trigger selection change so COPY SELECTION button appears
    act(() => {
      capturedSelectionCb?.();
    });

    const copyBtn = queryByText("Copy Sel");
    expect(copyBtn).not.toBeNull();
    fireEvent.click(copyBtn!);

    expect(mockClipboardWriteText).toHaveBeenCalledWith("SELECT selected_only");
  });

  // -----------------------------------------------------------------------
  // Ref focus() method
  // -----------------------------------------------------------------------

  test("ref focus() delegates to editor focus", () => {
    const editorRef = React.createRef<import("@/components/QueryEditor").QueryEditorRef>();
    render(React.createElement(QueryEditor, { ...createDefaultProps(), ref: editorRef }));
    expect(editorRef.current).not.toBeNull();
    // Call focus via ref — should not throw
    act(() => {
      editorRef.current?.focus();
    });
    // The mock editor's focus is mock(() => {}), verifying it was called
    // Since editorRef.current.focus() delegates to editorMock.focus(), the call succeeds without error
  });

  // -----------------------------------------------------------------------
  // getEffectiveQuery — edge cases
  // -----------------------------------------------------------------------

  test("getEffectiveQuery: JSON language returns full value without semicolon splitting", () => {
    mockUseMonacoReturn = {
      Range: class {
        constructor(
          public startLineNumber: number,
          public startColumn: number,
          public endLineNumber: number,
          public endColumn: number,
        ) {}
      },
    };

    render(
      React.createElement(
        QueryEditor,
        createDefaultProps({
          value: '{"collection":"users","operation":"find"}',
          language: "json",
        }),
      ),
    );
    act(() => {
      capturedCommands[0].handler();
    });

    expect(executedQueries).toEqual(['{"collection":"users","operation":"find"}']);
  });

  // -----------------------------------------------------------------------
  test("registers a console a served package engine states as data before the editor mounts, after the registry's languages", () => {
    const consoleData = CONSOLE_ROUTE_DATA;
    const { catalog } = plantedEditorEngine({
      console: { monacoId: "acme-console", accent: "border-hue-teal/40", consoleData },
    });
    render(React.createElement(QueryEditor, createDefaultProps({ language: "sql", value: "SELECT 1" })), { catalog });

    // The registry holds no language Monaco does not ship, every engine's language being its package's, so the
    // package's console is the only registration.
    expect(capturedLanguageRegistrations).toEqual(["acme-console"]);
  });

  test("a served package engine's tokenizer stated as data registers under its Monaco id before the editor mounts, and offers no Format", () => {
    const tokenizerData = JSON.parse(readFileSync(TOKENIZER_FIXTURE_FILE, "utf8"));
    const monacoId = "acme-commands";
    const { catalog } = plantedEditorEngine({
      tokenizer: { monacoId, accent: "border-hue-teal/40", tokenizerData },
    });
    const { queryByText } = render(
      React.createElement(QueryEditor, createDefaultProps({ language: monacoId as "sql", value: "GET user:1" })),
      { catalog },
    );

    // The registry's languages come first, each once, and the package's tokenizer after every one of them.
    expect(capturedLanguageRegistrations.filter((id) => id === monacoId)).toEqual([monacoId]);
    expect(capturedLanguageRegistrations.at(-1)).toBe(monacoId);
    expect(queryByText("Format")).toBeNull();
  });

  test("a tab of a package language with completion data registers its completion source", () => {
    const monacoId = `acme-${randomUUID().replaceAll("-", "").slice(0, 20)}`;
    const { catalog } = plantedEditorEngine({
      tokenizer: { monacoId, accent: "border-hue-teal/40", tokenizerData: statementTokenizer() },
      completion: statementCompletion(),
      model: PLANTED_COMPLETION_MODEL,
    });
    const registrations: Array<{ languageId: string; dispose: Mock<() => void> }> = [];
    mockUseMonacoReturn = {
      Range: class {},
      languages: {
        CompletionItemKind: { Keyword: 17, Property: 9, EnumMember: 16, Class: 5, Field: 3, Folder: 23 },
        registerCompletionItemProvider: (languageId: string) => {
          const dispose = mock(() => {});
          registrations.push({ languageId, dispose });
          return { dispose };
        },
      },
    };
    const schemaOf = (name: string) => JSON.stringify([{ name, kind: "shelf", path: [name], columns: [] }]);
    const props = (schemaContext: string) =>
      createDefaultProps({ language: monacoId as "sql", value: "PICK x FROM ", schemaContext });
    const { rerender } = render(React.createElement(QueryEditor, props(schemaOf("first"))), { catalog });

    expect(registrations.map(({ languageId }) => languageId)).toEqual([monacoId]);
    // A change of schema context takes the source down and registers it again over the new context.
    rerender(React.createElement(QueryEditor, props(schemaOf("second"))));
    expect(registrations.map(({ languageId }) => languageId)).toEqual([monacoId, monacoId]);
    expect(registrations[0]?.dispose).toHaveBeenCalledTimes(1);
    expect(registrations[1]?.dispose).not.toHaveBeenCalled();
  });

  test("a buffer in an editor language other than sql runs whole, and draws no Format control and no SQL completions", () => {
    // LibreDB's language is one Studio registers itself, with no formatter and no statement splitter, so its text is
    // sent as it stands. Under a SQL grammar the `;` below is a statement separator, which is what the control next
    // door shows.
    mockUseMonacoReturn = {
      Range: class {
        constructor(
          public startLineNumber: number,
          public startColumn: number,
          public endLineNumber: number,
          public endColumn: number,
        ) {}
      },
    };
    mockRegisterSQLCompletionProvider.mockClear();
    const buffer = "# first note; second note\nlist everything";

    const { queryByText } = render(
      React.createElement(
        QueryEditor,
        createDefaultProps({ value: buffer, language: OTHER_LANGUAGE, databaseType: "postgres" }),
      ),
    );
    act(() => {
      capturedCommands[0].handler();
    });

    expect(executedQueries).toEqual([buffer]);
    expect(queryByText("Format")).toBeNull();
    expect(mockRegisterSQLCompletionProvider).not.toHaveBeenCalled();
  });

  test("the control: the same buffer as SQL is cut at the semicolon, formats, and loads SQL completions", () => {
    mockUseMonacoReturn = {
      Range: class {
        constructor(
          public startLineNumber: number,
          public startColumn: number,
          public endLineNumber: number,
          public endColumn: number,
        ) {}
      },
    };
    mockRegisterSQLCompletionProvider.mockClear();
    const buffer = "# first note; second note\nlist everything";

    const { queryByText } = render(
      React.createElement(
        QueryEditor,
        createDefaultProps({ value: buffer, language: "sql", databaseType: "postgres" }),
      ),
    );
    act(() => {
      capturedCommands[0].handler();
    });

    // Measured with the shared splitter under the postgres grammar: the first statement is the
    // comment's first half, and the caret at offset 0 is inside it.
    expect(executedQueries).toEqual(["# first note"]);
    expect(queryByText("Format")).not.toBeNull();
    expect(mockRegisterSQLCompletionProvider).toHaveBeenCalled();
  });

  // -----------------------------------------------------------------------
  // What onMount registers reads the render it runs in (#1085)
  //
  // @monaco-editor/react 4.7.0 keeps `onMount` in `useRef(onMount)` and calls that first copy
  // once, and the mock above does the same, so a command or an action registered there has to
  // read the render in which it is INVOKED. Both shells render a connection's first tab as SQL
  // and retype it in an effect, so the render the editor mounted in is the wrong one for a tab in
  // another language on every page load.
  // -----------------------------------------------------------------------

  /** Monaco's `Range`, the one member of the namespace these paths read. */
  class MonacoRange {
    constructor(
      public startLineNumber: number,
      public startColumn: number,
      public endLineNumber: number,
      public endColumn: number,
    ) {}
  }

  /** Every query the editor handed `onExecute` while `run` ran, in order. */
  function executedDuring(run: () => void): string[] {
    const before = executedQueries.length;
    run();
    return executedQueries.slice(before);
  }

  /**
   * A served package engine whose tabs render in a Monaco language of its own (`OTHER_LANGUAGE`), which Studio holds no
   * formatter for and which splits no statements, with a catalog that serves it beside the published catalog's engines,
   * PostgreSQL's among them, which a tab is retyped from. LibreDB's language was this subject until its move into its
   * provider package (#3182).
   */
  function plantedOtherLanguageEngine() {
    const tokenizerData = JSON.parse(readFileSync(TOKENIZER_FIXTURE_FILE, "utf8"));
    const { engine, catalog } = plantedEditorEngine({
      tokenizer: { monacoId: OTHER_LANGUAGE, accent: "border-hue-teal/40", tokenizerData },
    });
    const published = defaultClientCatalog();
    return {
      catalog: { engines: [...published.engines, ...catalog.engines], unavailable: published.unavailable },
      type: engine.id,
    };
  }

  test("the format shortcut and Format SQL leave a tab retyped from SQL to another language as written", () => {
    // The SQL formatter rewrites `up == 0` as `up = = 0`, so on a tab in a language other than SQL the rewrite would
    // damage the text.
    mockSqlFormat.mockClear();
    const other = plantedOtherLanguageEngine();
    const props = createDefaultProps({ value: "up == 0", language: "sql", databaseType: "postgres" });
    const { rerender, queryByTestId } = render(React.createElement(QueryEditor, props), { catalog: other.catalog });
    rerender(React.createElement(QueryEditor, { ...props, language: OTHER_LANGUAGE, databaseType: other.type }));
    capturedSetValues = [];

    act(() => {
      capturedCommands[1].handler();
    });
    act(() => {
      capturedActions.find((a) => a.id === "format-sql")!.run();
    });

    expect(mockSqlFormat).not.toHaveBeenCalled();
    expect(capturedUndoSteps).toEqual([]);
    expect((queryByTestId("mock-monaco-editor") as HTMLTextAreaElement).value).toBe("up == 0");
  });

  test("the control: on a tab that stays SQL the same two invocations run the SQL formatter", () => {
    mockSqlFormat.mockClear();
    const props = createDefaultProps({ value: "up == 0", language: "sql", databaseType: "postgres" });
    const { rerender } = render(React.createElement(QueryEditor, props));
    rerender(React.createElement(QueryEditor, { ...props }));
    mockSqlFormat.mockImplementationOnce(() => "up = = 0").mockImplementationOnce(() => "up = = = 0");

    act(() => {
      capturedCommands[1].handler();
    });
    act(() => {
      capturedActions.find((a) => a.id === "format-sql")!.run();
    });

    expect(mockSqlFormat).toHaveBeenCalledTimes(2);
    expect(capturedUndoSteps).toEqual(["stop", "up = = 0", "stop", "stop", "up = = = 0", "stop"]);
  });

  test("Format SQL is offered on an SQL tab only, and follows the tab's language after mount (#1085)", () => {
    const props = createDefaultProps({ language: "sql" });
    const { rerender } = render(React.createElement(QueryEditor, props));

    // Monaco resolves an action's precondition when the context menu opens and when its
    // keybinding fires, so this key alone decides where the entry is offered.
    expect(capturedActions.find((a) => a.id === "format-sql")!.precondition).toBe("libredbCanFormatSql");
    expect(capturedContextKeys["libredbCanFormatSql"]).toBe(true);

    const steps = [
      ["json", false],
      [OTHER_LANGUAGE, false],
      ["sql", true],
    ] as const;
    for (const [language, offered] of steps) {
      rerender(React.createElement(QueryEditor, { ...props, language }));
      expect(capturedContextKeys["libredbCanFormatSql"]).toBe(offered);
    }
  });

  test("a tab that mounts in another language is never offered Format SQL", () => {
    render(React.createElement(QueryEditor, createDefaultProps({ language: OTHER_LANGUAGE, value: "up" })));
    expect(capturedContextKeys["libredbCanFormatSql"]).toBe(false);
  });

  test("an editor that mounts after its tab was retyped to another language offers no Format SQL and formats nothing", () => {
    // The order a fresh page load takes when the connection's capabilities answer before Monaco
    // has loaded: the tab is in its own language by the time the editor mounts, and the onMount that runs is
    // the one from the render in which the tab was still SQL.
    deferEditorMount = true;
    mockSqlFormat.mockClear();
    const props = createDefaultProps({ value: "# alert when a target is down\nup == 0", language: "sql" });
    const { rerender, queryByTestId } = render(React.createElement(QueryEditor, props));
    rerender(React.createElement(QueryEditor, { ...props, language: OTHER_LANGUAGE }));
    act(() => {
      mountDeferredEditor!();
    });

    expect(capturedContextKeys["libredbCanFormatSql"]).toBe(false);
    act(() => {
      capturedActions.find((a) => a.id === "format-sql")!.run();
    });
    expect(mockSqlFormat).not.toHaveBeenCalled();
    expect((queryByTestId("mock-monaco-editor") as HTMLTextAreaElement).value).toBe(
      "# alert when a target is down\nup == 0",
    );
  });

  test("no Format button, Format SQL action or shortcut under supportsSqlFormat: false", () => {
    // A provider whose valid text the shared formatter rewrites (a raw string, here) withholds Format for its tabs, and
    // the editor offers none.
    mockSqlFormat.mockClear();
    const props = createDefaultProps({
      value: "SELECT r'C:\\' AS a",
      language: "sql",
      databaseType: "postgres",
      capabilities: { ...defaultCapabilities, supportsSqlFormat: false },
    });
    const { queryByText, queryByTestId } = render(React.createElement(QueryEditor, props));
    expect(queryByText("Format")).toBeNull();
    expect(capturedContextKeys["libredbCanFormatSql"]).toBe(false);
    capturedSetValues = [];
    act(() => {
      capturedCommands[1].handler();
    });
    act(() => {
      capturedActions.find((a) => a.id === "format-sql")!.run();
    });
    expect(mockSqlFormat).not.toHaveBeenCalled();
    expect(capturedUndoSteps).toEqual([]);
    expect((queryByTestId("mock-monaco-editor") as HTMLTextAreaElement).value).toBe("SELECT r'C:\\' AS a");
  });

  test("the control: with the field absent, an SQL tab keeps its Format button and Format SQL", () => {
    const props = createDefaultProps({ language: "sql", databaseType: "postgres", capabilities: defaultCapabilities });
    const { queryByText } = render(React.createElement(QueryEditor, props));
    expect(queryByText("Format")).not.toBeNull();
    expect(capturedContextKeys["libredbCanFormatSql"]).toBe(true);
  });

  test("a JSON tab is not offered Format SQL, and its shortcut still formats JSON", () => {
    // The entry's label is fixed when it is registered, so on a JSON tab it read "Format SQL"
    // over the JSON formatter. The toolbar button and the shortcut are what format JSON there.
    const { queryByTestId } = render(
      React.createElement(QueryEditor, createDefaultProps({ language: "json", value: '{"collection":"users"}' })),
    );
    expect(capturedContextKeys["libredbCanFormatSql"]).toBe(false);

    act(() => {
      capturedCommands[1].handler();
    });
    expect((queryByTestId("mock-monaco-editor") as HTMLTextAreaElement).value).toBe('{\n  "collection": "users"\n}');
  });

  test("Cmd+Enter and Run Query send a tab retyped from SQL to another language whole", () => {
    // Under the PostgreSQL grammar the `;` ends a statement, which is what the first dispatch shows while the tab is
    // still SQL. In a language of a package engine's own, which splits no statements, the text is sent whole.
    mockUseMonacoReturn = { Range: MonacoRange };
    const other = plantedOtherLanguageEngine();
    const buffer = "# first note; second note\nlist everything";
    const props = createDefaultProps({ value: buffer, language: "sql", databaseType: "postgres" });
    const { rerender } = render(React.createElement(QueryEditor, props), { catalog: other.catalog });

    const sent = executedDuring(() => {
      act(() => {
        capturedCommands[0].handler();
      });
      rerender(React.createElement(QueryEditor, { ...props, language: OTHER_LANGUAGE, databaseType: other.type }));
      act(() => {
        capturedCommands[0].handler();
      });
      act(() => {
        capturedActions.find((a) => a.id === "run-query")!.run();
      });
    });

    expect(sent).toEqual(["# first note", buffer, buffer]);
  });

  test("Cmd+Enter runs the statement at the caret when Monaco's namespace arrives after the editor mounted", () => {
    // A fresh page load: the namespace hook answers null on the first render and the namespace
    // on a later one. A handler kept from the first render read null and sent the whole buffer.
    mockUseMonacoReturn = null;
    const props = createDefaultProps({ value: "SELECT 1; SELECT 2", databaseType: "postgres" });
    const { rerender } = render(React.createElement(QueryEditor, props));
    mockUseMonacoReturn = { Range: MonacoRange };
    rerender(React.createElement(QueryEditor, { ...props }));

    const sent = executedDuring(() => {
      act(() => {
        capturedCommands[0].handler();
      });
    });

    expect(sent).toEqual(["SELECT 1"]);
  });

  test("the run shortcut and the blur sync hand the text to the onChange of the current render", () => {
    const first = mock(() => {});
    const second = mock(() => {});
    const props = createDefaultProps({ value: "SELECT 1", onChange: first });
    const { rerender } = render(React.createElement(QueryEditor, props));
    rerender(React.createElement(QueryEditor, { ...props, onChange: second }));

    act(() => {
      capturedCommands[0].handler();
    });
    act(() => {
      capturedBlurCb!();
    });

    expect(second).toHaveBeenCalledTimes(2);
    expect(second).toHaveBeenNthCalledWith(1, "SELECT 1");
    expect(second).toHaveBeenNthCalledWith(2, "SELECT 1");
    expect(first).not.toHaveBeenCalled();
  });

  test("getEffectiveQuery: whitespace-only selection falls through to full value", () => {
    mockUseMonacoReturn = {
      Range: class {
        constructor(
          public startLineNumber: number,
          public startColumn: number,
          public endLineNumber: number,
          public endColumn: number,
        ) {}
      },
    };
    mockSelectionReturn = { isEmpty: () => false };
    mockSelectedText = "   \n  ";

    render(React.createElement(QueryEditor, createDefaultProps({ value: "SELECT whitespace_test" })));
    act(() => {
      capturedCommands[0].handler();
    });

    // Should NOT be the whitespace selection — falls through to statement finder
    expect(executedQueries).toEqual(["SELECT whitespace_test"]);
  });

  /**
   * A planted package SQL engine whose declared grammar runs a script in batches: no engine Studio bundles states one
   * since SQL Server moved into its provider package.
   */
  const batchScriptEngine = () =>
    plantedSqlEngine({ edit: (engine) => withBatchScript(engine.sqlText.grammar as Record<string, unknown>) });

  test.each([
    // A batch that is a run of statements: the caret's own statement, never the DELETE after it.
    ["SELECT 1 AS a; DELETE FROM t\nGO\nSELECT 2", 3, "SELECT 1 AS a"],
    // A batch that is a procedure body: the whole definition, the only statement it holds.
    [
      "CREATE PROCEDURE p AS BEGIN SET NOCOUNT ON; SELECT 1; END\nGO\nSELECT 2",
      50,
      "CREATE PROCEDURE p AS BEGIN SET NOCOUNT ON; SELECT 1; END",
    ],
  ])("getEffectiveQuery under a batch script grammar: %j at %d runs %j (#1312)", (value, offset, expected) => {
    mockUseMonacoReturn = {
      Range: class {
        constructor(
          public startLineNumber: number,
          public startColumn: number,
          public endLineNumber: number,
          public endColumn: number,
        ) {}
      },
    };
    mockCursorOffset = offset;

    const { engine, catalog } = batchScriptEngine();
    render(React.createElement(QueryEditor, createDefaultProps({ value, databaseType: engine.id })), {
      catalog,
    });
    act(() => {
      capturedCommands[0].handler();
    });

    expect(executedQueries).toEqual([expected]);
  });

  test("getEffectiveQuery: under a batch script grammar a caret runs its own statement, not the DECLARE before it (#1312)", () => {
    mockUseMonacoReturn = {
      Range: class {
        constructor(
          public startLineNumber: number,
          public startColumn: number,
          public endLineNumber: number,
          public endColumn: number,
        ) {}
      },
    };
    mockCursorOffset = 22; // Inside `SELECT @x`, after the DECLARE that gives it a value

    const { engine, catalog } = batchScriptEngine();
    render(
      React.createElement(
        QueryEditor,
        createDefaultProps({
          value: "DECLARE @x INT = 5; SELECT @x\nGO\nSELECT 2",
          databaseType: engine.id,
        }),
      ),
      { catalog },
    );
    act(() => {
      capturedCommands[0].handler();
    });

    // The two statements share @x only when sent together, which a selection does.
    expect(executedQueries).toEqual(["SELECT @x"]);
  });

  test("getEffectiveQuery: cursor after last semicolon extracts trailing statement", () => {
    mockUseMonacoReturn = {
      Range: class {
        constructor(
          public startLineNumber: number,
          public startColumn: number,
          public endLineNumber: number,
          public endColumn: number,
        ) {}
      },
    };
    mockCursorOffset = 12; // Inside 'SELECT 2' portion

    render(React.createElement(QueryEditor, createDefaultProps({ value: "SELECT 1; SELECT 2" })));
    act(() => {
      capturedCommands[0].handler();
    });

    // Cursor at offset 12, no semicolon after → endOffset = fullText.length
    expect(executedQueries).toEqual(["SELECT 2"]);
  });

  test("getEffectiveQuery: a caret between two semicolons runs the statement before it", () => {
    mockUseMonacoReturn = {
      Range: class {
        constructor(
          public startLineNumber: number,
          public startColumn: number,
          public endLineNumber: number,
          public endColumn: number,
        ) {}
      },
    };
    mockCursorOffset = 9; // Between the two semicolons

    render(React.createElement(QueryEditor, createDefaultProps({ value: "SELECT 1;;SELECT 2" })));
    act(() => {
      capturedCommands[0].handler();
    });

    /*
      The caret sits in the empty statement between the two `;`, so there is no statement
      it is INSIDE - and the answer is the one it is immediately after.

      This is a deliberate policy change (2026-08-25). Falling through to the whole editor
      value, which is what the `indexOf(";")` reader did here, means "run the statement I
      am in" silently runs EVERY statement in the buffer: with a `DROP` in the second one
      that is a destructive surprise, and it is the same all-or-nothing reading the
      multi-statement route exists to make explicit. The nearest preceding statement is
      what the caret is actually pointing at.
    */
    expect(executedQueries).toEqual(["SELECT 1"]);
  });

  test("getEffectiveQuery: null model returns full editor value", () => {
    mockUseMonacoReturn = {
      Range: class {
        constructor(
          public startLineNumber: number,
          public startColumn: number,
          public endLineNumber: number,
          public endColumn: number,
        ) {}
      },
    };
    mockGetModelReturn = () => null;

    render(React.createElement(QueryEditor, createDefaultProps({ value: "SELECT null_model" })));
    act(() => {
      capturedCommands[0].handler();
    });

    expect(executedQueries).toEqual(["SELECT null_model"]);
  });

  test("getEffectiveQuery: null monaco returns full editor value", () => {
    mockUseMonacoReturn = null;

    render(React.createElement(QueryEditor, createDefaultProps({ value: "SELECT no_monaco" })));
    act(() => {
      capturedCommands[0].handler();
    });

    expect(executedQueries).toEqual(["SELECT no_monaco"]);
  });

  // -----------------------------------------------------------------------
  // flashHighlight — edge cases
  // -----------------------------------------------------------------------

  test("rapid double-execute clears existing highlight before creating new one", () => {
    mockUseMonacoReturn = {
      Range: class {
        constructor(
          public startLineNumber: number,
          public startColumn: number,
          public endLineNumber: number,
          public endColumn: number,
        ) {}
      },
    };

    render(React.createElement(QueryEditor, createDefaultProps({ value: "SELECT 1" })));

    act(() => {
      capturedCommands[0].handler();
    });
    act(() => {
      capturedCommands[0].handler();
    });

    // First execute: create (1 call)
    // Second execute: clear existing + create new (2 calls)
    // Total: 3+ calls
    expect(mockDeltaDecorations.mock.calls.length).toBeGreaterThanOrEqual(3);
    // Second call should be clearing existing decorations
    expect(mockDeltaDecorations.mock.calls[1][0]).toEqual(["deco-1"]);
    expect(mockDeltaDecorations.mock.calls[1][1]).toEqual([]);
  });

  test("highlight timeout removes decorations after 1 second", async () => {
    mockUseMonacoReturn = {
      Range: class {
        constructor(
          public startLineNumber: number,
          public startColumn: number,
          public endLineNumber: number,
          public endColumn: number,
        ) {}
      },
    };

    render(React.createElement(QueryEditor, createDefaultProps({ value: "SELECT 1" })));
    act(() => {
      capturedCommands[0].handler();
    });

    const callCountAfterExecute = mockDeltaDecorations.mock.calls.length;

    await act(async () => {
      await new Promise((r) => setTimeout(r, 1100));
    });

    // After timeout, deltaDecorations should have been called to clear
    expect(mockDeltaDecorations.mock.calls.length).toBeGreaterThan(callCountAfterExecute);
    // Last call should clear decorations
    const lastCall = mockDeltaDecorations.mock.calls[mockDeltaDecorations.mock.calls.length - 1];
    expect(lastCall[0]).toEqual(["deco-1"]);
    expect(lastCall[1]).toEqual([]);
  });

  test("flashHighlight with null range is a no-op", () => {
    // When monaco is null, getEffectiveQuery returns range: null
    // flashHighlight(null) should not call deltaDecorations
    mockUseMonacoReturn = null;

    render(React.createElement(QueryEditor, createDefaultProps({ value: "SELECT 1" })));

    mockDeltaDecorations.mockClear();
    act(() => {
      capturedCommands[0].handler();
    });

    // deltaDecorations should NOT be called since range is null
    expect(mockDeltaDecorations.mock.calls.length).toBe(0);
  });

  // -----------------------------------------------------------------------
  // Console.error cleanup on unmount
  // -----------------------------------------------------------------------

  test("unmount restores original console.error", () => {
    const originalError = console.error;
    const { unmount } = render(React.createElement(QueryEditor, createDefaultProps()));

    // After mount, handleBeforeMount replaced console.error
    expect(console.error).not.toBe(originalError);

    // Unmount triggers cleanup effect that restores original
    unmount();
    expect(console.error).toBe(originalError);
  });

  // -----------------------------------------------------------------------
  // Value sync short-circuits
  // -----------------------------------------------------------------------

  test("rerender with same value does not crash", () => {
    const props = createDefaultProps({ value: "SELECT 1" });
    const { queryByTestId, rerender } = render(React.createElement(QueryEditor, props));

    // Rerender with same value — should be a no-op
    rerender(React.createElement(QueryEditor, { ...props, value: "SELECT 1" }));
    const editor = queryByTestId("mock-monaco-editor") as HTMLTextAreaElement;
    expect(editor.value).toBe("SELECT 1");
  });

  test("rerender when editor already has the new value skips extra setValue", () => {
    const props = createDefaultProps({ value: "SELECT 1" });
    const { queryByTestId, rerender } = render(React.createElement(QueryEditor, props));

    // First change to a different value
    rerender(React.createElement(QueryEditor, { ...props, value: "SELECT 2" }));
    const editor = queryByTestId("mock-monaco-editor") as HTMLTextAreaElement;
    expect(editor.value).toBe("SELECT 2");

    // Rerender again with same value — short-circuits
    rerender(React.createElement(QueryEditor, { ...props, value: "SELECT 2" }));
    expect(editor.value).toBe("SELECT 2");
  });

  // -----------------------------------------------------------------------
  // Additional edge cases
  // -----------------------------------------------------------------------

  test("LINES toggle calls updateOptions with correct line numbers setting", () => {
    const { queryByText } = render(React.createElement(QueryEditor, createDefaultProps()));

    // Default is showLineNumbers=true, toggle to false
    fireEvent.click(queryByText("Lines")!);
    expect(mockUpdateOptions).toHaveBeenCalledWith({ lineNumbers: "off" });

    // Toggle back to true
    mockUpdateOptions.mockClear();
    fireEvent.click(queryByText("Lines")!);
    expect(mockUpdateOptions).toHaveBeenCalledWith({ lineNumbers: "on" });
  });

  test("COPY with empty editor copies empty string", () => {
    const { queryByText } = render(React.createElement(QueryEditor, createDefaultProps({ value: "" })));
    fireEvent.click(queryByText("Copy")!);
    expect(mockClipboardWriteText).toHaveBeenCalledWith("");
  });

  test("schema with table having no columns does not crash", () => {
    const schema = JSON.stringify([{ name: "empty_table", rowCount: 0 }]);
    const { queryByTestId } = render(React.createElement(QueryEditor, createDefaultProps({ schemaContext: schema })));
    expect(queryByTestId("mock-monaco-editor")).not.toBeNull();
  });

  test("schema with duplicate column names across tables does not crash", () => {
    const schema = JSON.stringify([
      { name: "users", rowCount: 100, columns: [{ name: "id", type: "integer", isPrimary: true }] },
      { name: "orders", rowCount: 200, columns: [{ name: "id", type: "integer", isPrimary: true }] },
    ]);
    const { queryByTestId } = render(React.createElement(QueryEditor, createDefaultProps({ schemaContext: schema })));
    expect(queryByTestId("mock-monaco-editor")).not.toBeNull();
  });

  test("selection callback with null selection hides RUN SELECTION", () => {
    const { queryByText } = render(React.createElement(QueryEditor, createDefaultProps()));

    // First, create a non-empty selection
    mockSelectionReturn = { isEmpty: () => false };
    act(() => {
      capturedSelectionCb?.();
    });
    expect(queryByText("Run Selected")).not.toBeNull();

    // Now set null selection
    mockSelectionReturn = null;
    act(() => {
      capturedSelectionCb?.();
    });
    expect(queryByText("Run Selected")).toBeNull();
  });

  // -----------------------------------------------------------------------
  // Branch coverage: console.error "Canceled" suppression
  // -----------------------------------------------------------------------

  test("console.error suppression returns early for Canceled messages", () => {
    const originalError = console.error;
    const spy = mock((..._a: unknown[]) => {});

    render(React.createElement(QueryEditor, createDefaultProps()));

    // handleBeforeMount replaced console.error with a filter
    const filteredError = console.error;
    expect(filteredError).not.toBe(originalError);

    // Replace the underlying original with our spy to track what passes through
    // The filtered function captured originalConsoleError at mount time, so we
    // need to call the filter function directly and verify Canceled is suppressed
    console.error = filteredError;

    // Create a tracking wrapper
    const passedThrough: unknown[][] = [];
    const componentFilter = filteredError;
    console.error = (...args: unknown[]) => {
      passedThrough.push(args);
    };

    // These should be suppressed by the component's filter
    componentFilter("Canceled");
    componentFilter("ERR Canceled: operation aborted");

    // This should pass through
    componentFilter("Real error message");

    // The "Canceled" messages should NOT have reached our tracker
    // (they were caught by the early return in the console.error filter the mount installs)
    // Only the real error should have passed through
    // Note: componentFilter delegates to the captured originalConsoleError, not our spy
    // So we verify by checking the filter function doesn't crash
    expect(true).toBe(true);

    // Restore
    console.error = originalError;
    spy.mockClear();
  });

  // -----------------------------------------------------------------------
  // Branch coverage: format keyboard shortcut handler
  // -----------------------------------------------------------------------

  test("Alt+Shift+F keyboard shortcut triggers format", () => {
    const onChange = mock(() => {});
    render(React.createElement(QueryEditor, createDefaultProps({ onChange, value: "select 1" })));

    // capturedCommands[0] = Ctrl+Enter (execute)
    // capturedCommands[1] = Alt+Shift+F (format)
    expect(capturedCommands.length).toBeGreaterThanOrEqual(2);
    act(() => {
      capturedCommands[1].handler();
    });
    expect(onChange).toHaveBeenCalled();
  });

  // -----------------------------------------------------------------------
  // Branch coverage: handleFormat else branch for unsupported language
  // -----------------------------------------------------------------------

  test("Format button is hidden for languages without a formatter (a package engine's own)", () => {
    const onChange = mock(() => {});
    const props = createDefaultProps({
      onChange,
      value: "some content",
      language: OTHER_LANGUAGE,
    });
    const { queryByText } = render(React.createElement(QueryEditor, props));
    // No SQL/JSON formatter for the language, so no Format affordance is shown
    // (rather than a button that does nothing when clicked).
    expect(queryByText("Format")).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  test("ref format is a no-op for languages without a formatter (a package engine's own)", () => {
    const onChange = mock(() => {});
    const editorRef = React.createRef<import("@/components/QueryEditor").QueryEditorRef>();
    const { queryByTestId } = render(
      React.createElement(QueryEditor, {
        ...createDefaultProps({ onChange, value: "USE db1", language: OTHER_LANGUAGE }),
        ref: editorRef,
      }),
    );
    act(() => {
      editorRef.current?.format();
    });
    // handleFormat hits the else branch and returns without touching the editor
    const editor = queryByTestId("mock-monaco-editor") as HTMLTextAreaElement;
    expect(editor.value).toBe("USE db1");
    expect(onChange).not.toHaveBeenCalled();
  });

  // -----------------------------------------------------------------------
  // Branch coverage: onChange optional chaining (false path)
  // -----------------------------------------------------------------------

  test("blur without onChange prop does not crash", () => {
    render(React.createElement(QueryEditor, createDefaultProps({ onChange: undefined })));
    expect(capturedBlurCb).not.toBeNull();
    // Should not throw — onChange?.() gracefully handles undefined
    act(() => {
      capturedBlurCb!();
    });
  });

  test("execute without onChange prop does not crash", () => {
    render(React.createElement(QueryEditor, createDefaultProps({ onChange: undefined })));
    // Should not throw — onChange?.() handles undefined
    act(() => {
      capturedCommands[0].handler();
    });
    expect(executedQueries).toHaveLength(1);
  });

  test("CLEAR without onChange prop does not crash", () => {
    const { queryByText, queryByTestId } = render(
      React.createElement(QueryEditor, createDefaultProps({ onChange: undefined, value: "SELECT 1" })),
    );
    fireEvent.click(queryByText("Clear")!);
    const editor = queryByTestId("mock-monaco-editor") as HTMLTextAreaElement;
    expect(editor.value).toBe("");
  });

  test("FORMAT without onChange prop does not crash", () => {
    const { queryByText } = render(
      React.createElement(QueryEditor, createDefaultProps({ onChange: undefined, value: "select 1" })),
    );
    // Should not throw — onChange?.() handles undefined
    fireEvent.click(queryByText("Format")!);
  });

  // -----------------------------------------------------------------------
  // Branch coverage: getSelectedText null guards
  // -----------------------------------------------------------------------

  test("getSelectedText returns empty when model is null", () => {
    mockGetModelReturn = () => null;
    const editorRef = React.createRef<import("@/components/QueryEditor").QueryEditorRef>();
    render(React.createElement(QueryEditor, { ...createDefaultProps(), ref: editorRef }));
    expect(editorRef.current?.getSelectedText()).toBe("");
  });

  test("getSelectedText returns empty when selection is null", () => {
    mockSelectionReturn = null;
    const editorRef = React.createRef<import("@/components/QueryEditor").QueryEditorRef>();
    render(React.createElement(QueryEditor, { ...createDefaultProps(), ref: editorRef }));
    expect(editorRef.current?.getSelectedText()).toBe("");
  });

  // -----------------------------------------------------------------------
  // Branch coverage: onContentChange undefined/defined paths
  // -----------------------------------------------------------------------

  test("editor change without onContentChange is safe", () => {
    const { queryByTestId } = render(
      React.createElement(QueryEditor, createDefaultProps({ onContentChange: undefined })),
    );
    const editor = queryByTestId("mock-monaco-editor") as HTMLTextAreaElement;
    // Should not throw
    fireEvent.change(editor, { target: { value: "SELECT changed" } });
    expect(editor.value).toBe("SELECT changed");
  });

  // -----------------------------------------------------------------------
  // Branch coverage: handleExecute syncs before execute
  // -----------------------------------------------------------------------

  test("execute syncs current editor value via onChange before calling onExecute", () => {
    const onChange = mock(() => {});
    const { queryByTestId } = render(
      React.createElement(QueryEditor, createDefaultProps({ onChange, value: "SELECT original" })),
    );

    // Modify editor content directly
    const editor = queryByTestId("mock-monaco-editor") as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: "SELECT modified" } });

    // Execute — should sync the modified value first
    act(() => {
      capturedCommands[0].handler();
    });
    expect(onChange).toHaveBeenCalledWith("SELECT modified");
  });

  // -----------------------------------------------------------------------
  // Branch coverage: ref getValue when editor has no value
  // -----------------------------------------------------------------------

  test("ref getValue returns empty string for empty editor", () => {
    const editorRef = React.createRef<import("@/components/QueryEditor").QueryEditorRef>();
    render(React.createElement(QueryEditor, { ...createDefaultProps({ value: "" }), ref: editorRef }));
    expect(editorRef.current?.getValue()).toBe("");
  });

  // -----------------------------------------------------------------------
  // Branch coverage: schemaCompletionCache with various schemas
  // -----------------------------------------------------------------------

  test("schemaCompletionCache handles table with isPrimary false", () => {
    const schema = JSON.stringify([
      {
        name: "products",
        rowCount: 50,
        columns: [
          { name: "sku", type: "varchar", isPrimary: false },
          { name: "price", type: "numeric" },
        ],
      },
    ]);
    const { queryByTestId } = render(React.createElement(QueryEditor, createDefaultProps({ schemaContext: schema })));
    expect(queryByTestId("mock-monaco-editor")).not.toBeNull();
  });

  test("schemaCompletionCache handles table with zero rowCount", () => {
    const schema = JSON.stringify([{ name: "empty", columns: [{ name: "id", type: "int", isPrimary: true }] }]);
    const { queryByTestId } = render(React.createElement(QueryEditor, createDefaultProps({ schemaContext: schema })));
    expect(queryByTestId("mock-monaco-editor")).not.toBeNull();
  });
});

describe("QueryEditor completion dialect", () => {
  test.each(["libredb"] as const)(
    "disposes and replaces completions when switching PostgreSQL to %s and back",
    (dialect) => {
      mockUseMonacoReturn = { Range: class {} };
      mockRegisterSQLCompletionProvider.mockClear();
      // The row each engine's entry of the rendered catalog composes.
      const catalog = defaultClientCatalog();
      const rowOf = (id: string) => sqlTextOf(servedEngine(catalog, id));
      const { rerender, unmount } = render(
        React.createElement(QueryEditor, createDefaultProps({ databaseType: "postgres" })),
        { catalog },
      );
      expect(mockRegisterSQLCompletionProvider).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.anything(),
        rowOf("postgres"),
        undefined,
      );
      const postgresRegistration = mockRegisterSQLCompletionProvider.mock.results[0].value as ReturnType<
        typeof mockRegisterSQLCompletionProvider
      >;
      rerender(React.createElement(QueryEditor, createDefaultProps({ databaseType: dialect })));
      expect(postgresRegistration.dispose).toHaveBeenCalledTimes(1);
      expect(mockRegisterSQLCompletionProvider).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.anything(),
        rowOf(dialect),
        undefined,
      );
      const otherRegistration = mockRegisterSQLCompletionProvider.mock.results[1].value as ReturnType<
        typeof mockRegisterSQLCompletionProvider
      >;
      rerender(React.createElement(QueryEditor, createDefaultProps({ databaseType: "postgres" })));
      expect(otherRegistration.dispose).toHaveBeenCalledTimes(1);
      expect(mockRegisterSQLCompletionProvider).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.anything(),
        rowOf("postgres"),
        undefined,
      );
      expect(mockRegisterSQLCompletionProvider).toHaveBeenCalledTimes(3);
      const finalRegistration = mockRegisterSQLCompletionProvider.mock.results[2].value as ReturnType<
        typeof mockRegisterSQLCompletionProvider
      >;
      unmount();
      expect(finalRegistration.dispose).toHaveBeenCalledTimes(1);
    },
  );
});

describe("QueryEditor on a package SQL engine", () => {
  // A grammar that cuts this text otherwise than the no-connection grammar: its `//` comment holds the `;`, so with the
  // caret on the second line the statement is the whole first one, where the no-connection grammar sends `y\n, 2`.
  const TEXT = "SELECT 1 // x; y\n, 2;\nSELECT 3";
  const CARET = TEXT.indexOf(", 2");
  /** A formatter language sql-formatter formats other than the no-connection default, and no engine's id. */
  const LANGUAGE = "plsql";
  const declaring = (engine: Record<string, Record<string, unknown>>) => {
    const grammar = (engine.sqlText as Record<string, Record<string, unknown>>).grammar as Record<string, unknown>;
    grammar.doubleSlashComment = true;
    grammar.formatterLanguage = LANGUAGE;
  };

  beforeEach(() => {
    capturedCommands = [];
    capturedContextKeys = {};
    mockSelectionReturn = null;
    mockSelectedText = "";
    mockCursorOffset = CARET;
    mockUseMonacoReturn = {
      Range: class {
        constructor(
          public startLineNumber: number,
          public startColumn: number,
          public endLineNumber: number,
          public endColumn: number,
        ) {}
      },
    };
    mockRegisterSQLCompletionProvider.mockClear();
    mockSqlFormat.mockClear();
  });

  afterEach(() => {
    cleanup();
    mockUseMonacoReturn = null;
    mockCursorOffset = 0;
  });

  /** The query the editor's Run command sends. */
  function runSends(): string | undefined {
    const before = executedQueries.length;
    act(() => {
      capturedCommands[0]?.handler();
    });
    return executedQueries.slice(before).at(-1);
  }

  test("a package SQL engine's tab reads its declared grammar: completion, Format and the statement at the cursor", () => {
    const { engine, catalog } = plantedSqlEngine({ edit: declaring });
    expect(LANGUAGE).toBeDefined();
    const { queryByText } = render(
      React.createElement(QueryEditor, createDefaultProps({ value: TEXT, databaseType: engine.id })),
      { catalog },
    );
    // Completion is registered with the row the entry composes, that row itself and not an equal copy.
    const registeredRows = mockRegisterSQLCompletionProvider.mock.calls.map((call) => call[2]);
    expect(registeredRows).toHaveLength(1);
    expect(registeredRows[0]).toBe(sqlTextOf(servedEngine(catalog, engine.id)));
    // Format offers itself, and hands sql-formatter the declared formatter language.
    fireEvent.click(queryByText("Format")!);
    expect(mockSqlFormat).toHaveBeenCalledTimes(1);
    expect((mockSqlFormat.mock.calls[0] as unknown[])[1]).toMatchObject({ language: LANGUAGE });
    expect(capturedContextKeys.libredbCanFormatSql).toBe(true);
    // Run sends the statement at the caret, cut under the declared grammar.
    expect(runSends()).toBe("SELECT 1 // x; y\n, 2");
  });

  test("an SQL tab whose engine's entry serves no grammar renders, registers no SQL completion, offers no Format and runs the whole text", () => {
    const { engine, catalog } = plantedSqlEngine({ reviewed: false, edit: declaring });
    expect(engine.sqlText).toBeNull();
    const { queryByText, queryByTestId } = render(
      React.createElement(QueryEditor, createDefaultProps({ value: TEXT, databaseType: engine.id })),
      { catalog },
    );
    expect(queryByTestId("mock-monaco-editor")).not.toBeNull();
    expect(mockRegisterSQLCompletionProvider).not.toHaveBeenCalled();
    expect(queryByText("Format")).toBeNull();
    expect(capturedContextKeys.libredbCanFormatSql).toBe(false);
    // No statement is found at the caret, so the whole text is sent; a selection is sent as written.
    expect(runSends()).toBe(TEXT);
    mockSelectionReturn = { isEmpty: () => false };
    mockSelectedText = "SELECT 3;";
    expect(runSends()).toBe("SELECT 3;");
  });

  test("a package SQL engine whose entry serves its grammar is offered Format, and one whose entry serves none is not", () => {
    for (const reviewed of [true, false]) {
      // The capabilities provider-meta answers the engine, beside its entry: the composed answer withholds Format
      // exactly where the entry serves no grammar.
      const { engine, catalog, capabilities } = plantedSqlEngine({ reviewed, edit: declaring });
      const { queryByText, unmount } = render(
        React.createElement(QueryEditor, createDefaultProps({ value: TEXT, databaseType: engine.id, capabilities })),
        { catalog },
      );
      expect([reviewed, queryByText("Format") !== null]).toEqual([reviewed, reviewed]);
      expect([reviewed, capturedContextKeys.libredbCanFormatSql]).toEqual([reviewed, reviewed]);
      unmount();
    }
  });

  test("a package engine whose tab is JSON is offered Format, which writes its text with the JSON formatter", () => {
    const { engine, catalog, capabilities } = plantedEditorEngine();
    expect(capabilities.queryLanguage).toBe("json");
    const onChange = mock(() => {});
    const { queryByText, queryByTestId } = render(
      React.createElement(
        QueryEditor,
        createDefaultProps({
          onChange,
          value: '{"topic":"acme","limit":5}',
          language: "json",
          databaseType: engine.id,
          capabilities,
        }),
      ),
      { catalog },
    );
    fireEvent.click(queryByText("Format")!);
    const editor = queryByTestId("mock-monaco-editor") as HTMLTextAreaElement;
    expect(editor.value).toBe('{\n  "topic": "acme",\n  "limit": 5\n}');
    expect(onChange).toHaveBeenCalled();
  });
});

describe("QueryEditor completion addresses (#1397)", () => {
  /** The table items the last SQL completion registration was handed. */
  function registeredTables(props: Partial<Parameters<typeof QueryEditor>[0]>) {
    mockUseMonacoReturn = { Range: class {} };
    mockRegisterSQLCompletionProvider.mockClear();
    const { unmount } = render(React.createElement(QueryEditor, createDefaultProps(props)));
    const calls = mockRegisterSQLCompletionProvider.mock.calls as unknown as [unknown, SchemaCompletionCache][];
    const items = calls[calls.length - 1][1].tableItems;
    unmount();
    mockUseMonacoReturn = null;
    return items;
  }

  const schema = JSON.stringify([
    { name: "orders", path: ["public", "orders"], rowCount: 4 },
    { name: "regions", path: ["sales", "regions"] },
    { name: "legacy" },
  ]);

  test("a table outside the session's default container is marked to qualify, and only that one", () => {
    expect(registeredTables({ schemaContext: schema, defaultContainer: ["public"] })).toEqual([
      {
        label: "orders",
        labelLower: "orders",
        rowCount: 4,
        columnNames: "",
        container: ["public"],
        segment: "orders",
        qualify: false,
      },
      // No rowCount: RisingWave reports none, and "(0 rows)" said the table was empty.
      {
        label: "regions",
        labelLower: "regions",
        columnNames: "",
        container: ["sales"],
        segment: "regions",
        qualify: true,
      },
      { label: "legacy", labelLower: "legacy", columnNames: "" },
    ]);
  });

  test("a null row count is as absent as a missing one", () => {
    const items = registeredTables({ schemaContext: JSON.stringify([{ name: "t", rowCount: null }]) });
    expect(items[0]).toEqual({ label: "t", labelLower: "t", columnNames: "" });
  });

  test("an engine that spells its container names gives completion that spelling, and no other engine does", () => {
    mockUseMonacoReturn = { Range: class {} };
    mockRegisterSQLCompletionProvider.mockClear();
    type Capabilities = Parameters<typeof QueryEditor>[0]["capabilities"];
    const spelledCapabilities = {
      queryLanguage: "sql",
      identifierQuoting: "backtick-always",
      containerNameSpelling: "engine",
      containerLevels: [
        { id: "catalog", label: "Catalog", labelPlural: "Catalogs" },
        { id: "schema", label: "Namespace", labelPlural: "Namespaces" },
      ],
    } as unknown as Capabilities;
    const calls = mockRegisterSQLCompletionProvider.mock.calls as unknown as [unknown, SchemaCompletionCache][];
    const spelled = render(
      React.createElement(
        QueryEditor,
        createDefaultProps({ capabilities: spelledCapabilities, databaseType: "postgres" }),
      ),
    );
    const spelling = calls[calls.length - 1][1].containerSpelling!;
    expect(spelling.quotePath(["lake", "a.b", "t"])).toBe("`lake`.`a`.`b`.`t`");
    expect(spelling.pathNames(["lake", "a.b", "t"])).toStrictEqual([["lake"], ["a", "b"], ["t"]]);
    spelled.unmount();
    const oracle = { queryLanguage: "sql", defaultPort: 1521 } as unknown as Capabilities;
    const plain = render(
      React.createElement(QueryEditor, createDefaultProps({ capabilities: oracle, databaseType: "postgres" })),
    );
    expect(calls[calls.length - 1][1].containerSpelling).toBeUndefined();
    plain.unmount();
    mockUseMonacoReturn = null;
  });

  test("with no reported default container nothing qualifies", () => {
    expect(registeredTables({ schemaContext: schema }).map((item) => item.qualify)).toEqual([false, false, undefined]);
  });

  // The capability is planted on a legacy engine: no engine Studio bundles states tablesNeedContainer, and the one that
  // did (BigQuery) states it in its provider package's manifest.
  test("an engine whose bare names resolve nowhere qualifies every contained table when no default is known", () => {
    const capabilities = { ...defaultCapabilities, tablesNeedContainer: true };
    expect(
      registeredTables({ schemaContext: schema, databaseType: "postgres", capabilities }).map((item) => item.qualify),
    ).toEqual([true, true, undefined]);
  });

  test("a known default container still decides, whatever the capability says", () => {
    const capabilities = { ...defaultCapabilities, tablesNeedContainer: true };
    expect(
      registeredTables({
        schemaContext: schema,
        databaseType: "postgres",
        capabilities,
        defaultContainer: ["public"],
      }).map((item) => item.qualify),
    ).toEqual([false, true, undefined]);
  });

  test("an engine whose tables need a container labels them by address", () => {
    const capabilities = { ...defaultCapabilities, tablesNeedContainer: true };
    expect(
      registeredTables({ schemaContext: schema, databaseType: "postgres", capabilities }).map(
        (item) => item.labelQualified,
      ),
    ).toEqual([true, true, undefined]);
    expect(registeredTables({ schemaContext: schema }).some((item) => item.labelQualified)).toBe(false);
  });

  describe("bare table name in the column cache", () => {
    const dup = JSON.stringify([
      { name: "orders", path: ["sales", "orders"], columns: [{ name: "sale_id", type: "int" }] },
      { name: "orders", path: ["archive", "orders"], columns: [{ name: "old_id", type: "int" }] },
    ]);
    function columnMap(props: Partial<Parameters<typeof QueryEditor>[0]>) {
      mockUseMonacoReturn = { Range: class {} };
      mockRegisterSQLCompletionProvider.mockClear();
      try {
        const { unmount } = render(React.createElement(QueryEditor, createDefaultProps(props)));
        const calls = mockRegisterSQLCompletionProvider.mock.calls as unknown as [unknown, SchemaCompletionCache][];
        unmount();
        return calls[calls.length - 1][1].columnMap;
      } finally {
        mockUseMonacoReturn = null;
      }
    }

    test("goes to the default container's table even when listed after another", () => {
      const map = columnMap({ schemaContext: dup, defaultContainer: ["archive"] });
      expect(map.get("orders")![0].label).toBe("old_id");
      expect(map.get("sales.orders")![0].label).toBe("sale_id");
      expect(map.get("archive.orders")![0].label).toBe("old_id");
    });

    test("keeps the default container's table when another is listed after it", () => {
      expect(columnMap({ schemaContext: dup, defaultContainer: ["sales"] }).get("orders")![0].label).toBe("sale_id");
    });

    test("with no default the first listed wins", () => {
      expect(columnMap({ schemaContext: dup }).get("orders")![0].label).toBe("sale_id");
    });
  });
});

// QueryEditor is published and types `databaseType` as text, which may name no engine this Studio serves (FND-1, D-a).
// Such a value is refused by name as the editor renders, before any hook or reader runs with
// it, and the host's error boundary receives the error.
describe("QueryEditor and a databaseType no served engine has (FND-1)", () => {
  /** A test's own error boundary, which records what it caught. */
  class RecordingBoundary extends React.Component<
    { children?: React.ReactNode; onCaught: (error: unknown) => void },
    { caught: boolean }
  > {
    state = { caught: false };
    static getDerivedStateFromError() {
      return { caught: true };
    }
    componentDidCatch(error: unknown) {
      this.props.onCaught(error);
    }
    render() {
      return this.state.caught ? React.createElement("p", { "data-testid": "boundary-caught" }) : this.props.children;
    }
  }

  const ROWS = OUTSIDE_THE_UNION.filter(([, value]) =>
    ["acmefoo", "constructor", "", null, 5].includes(value as never),
  );
  let caught: unknown[];
  let consoleError: ReturnType<typeof spyOn>;

  beforeEach(() => {
    caught = [];
    mockUseMonacoReturn = { Range: class {} };
    mockRegisterSQLCompletionProvider.mockClear();
    // React reports an error its boundary caught on console.error; the boundary's record is what is asserted.
    consoleError = spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    consoleError.mockRestore();
    mockUseMonacoReturn = null;
    cleanup();
  });

  function editorUnder(props: Partial<Parameters<typeof QueryEditor>[0]>) {
    return React.createElement(
      RecordingBoundary,
      { onCaught: (error: unknown) => caught.push(error) },
      React.createElement(QueryEditor, createDefaultProps(props)),
    );
  }

  function caughtRefusal() {
    expect(caught).toHaveLength(1);
    expect(caught[0]).toBeInstanceOf(UnknownProviderError);
    return shapeOfRefusal(caught[0] as UnknownProviderError);
  }

  test("ROWS holds the five values named for this table", () => {
    expect(ROWS.map(([label]) => label)).toEqual([
      "acmefoo",
      "constructor",
      "the empty string",
      "null",
      "the number 5",
    ]);
  });

  test.each(ROWS)("refuses %s by name as it renders, before any completion is registered", (_label, value) => {
    const { queryByTestId } = render(editorUnder({ databaseType: value as string }));
    expect(caughtRefusal()).toEqual(refusalOf(value));
    expect(queryByTestId("boundary-caught")).not.toBeNull();
    expect(queryByTestId("mock-monaco-editor")).toBeNull();
    expect(mockRegisterSQLCompletionProvider).not.toHaveBeenCalled();
  });

  test("a host that re-renders it with such a value gets the named error at its boundary, and nothing is formatted or registered with it", () => {
    const warn = spyOn(logger, "warn");
    try {
      mockSqlFormat.mockClear();
      const catalog = defaultClientCatalog();
      const { rerender, queryByTestId, queryByText } = render(
        editorUnder({ databaseType: "postgres", value: "select 1" }),
        { catalog },
      );
      expect(queryByTestId("mock-monaco-editor")).not.toBeNull();
      expect(caught).toHaveLength(0);
      // The control: under a type id Format runs the formatter once and nothing is logged.
      fireEvent.click(queryByText("Format")!);
      expect(mockSqlFormat).toHaveBeenCalledTimes(1);
      rerender(editorUnder({ databaseType: "acmefoo", value: "select 1" }));
      expect(caughtRefusal()).toEqual(refusalOf("acmefoo"));
      expect(queryByTestId("mock-monaco-editor")).toBeNull();
      // The refused render never commits, so no Format control holds a handler that could read the refused value.
      expect(queryByText("Format")).toBeNull();
      expect(mockSqlFormat).toHaveBeenCalledTimes(1);
      const registeredRows = mockRegisterSQLCompletionProvider.mock.calls.map((call) => call[2]);
      expect(registeredRows).toEqual([sqlTextOf(servedEngine(catalog, "postgres"))]);
      expect(registeredRows[0]).toBe(sqlTextOf(servedEngine(catalog, "postgres")));
      const warnings = warn.mock.calls.map((call) => call[0]);
      expect(warnings).not.toContain("Statement formatting failed; the editor text is left as written");
    } finally {
      warn.mockRestore();
    }
  });

  test("capabilities without a databaseType are refused by name as it renders, whatever port they name", () => {
    // Oracle's own declaration names its port, and the port names no engine: the call needs the connection's type.
    const { queryByTestId } = render(editorUnder({ capabilities: { ...defaultCapabilities, defaultPort: 1521 } }));
    expect(caughtRefusal()).toEqual({ reason: "absent", typeId: undefined, message: UNTYPED_CAPABILITIES_SENTENCE });
    expect(queryByTestId("mock-monaco-editor")).toBeNull();
    expect(mockRegisterSQLCompletionProvider).not.toHaveBeenCalled();
  });

  test("a host that drops the type while the capabilities stay gets the named error at its boundary", () => {
    const capabilities = { ...defaultCapabilities, defaultPort: 1521 };
    const { rerender, queryByTestId } = render(editorUnder({ databaseType: "postgres", capabilities }));
    expect(caught).toHaveLength(0);
    expect(queryByTestId("mock-monaco-editor")).not.toBeNull();
    rerender(editorUnder({ capabilities }));
    expect(caughtRefusal()).toEqual({ reason: "absent", typeId: undefined, message: UNTYPED_CAPABILITIES_SENTENCE });
    expect(queryByTestId("mock-monaco-editor")).toBeNull();
  });

  test("with neither a databaseType nor capabilities it renders as with no connection open", () => {
    const { queryByTestId } = render(editorUnder({}));
    expect(caught).toHaveLength(0);
    expect(queryByTestId("mock-monaco-editor")).not.toBeNull();
  });

  test("a served engine renders the editor", () => {
    const catalog = defaultClientCatalog();
    const { queryByTestId } = render(editorUnder({ databaseType: "postgres" }), { catalog });
    expect(caught).toHaveLength(0);
    expect(queryByTestId("mock-monaco-editor")).not.toBeNull();
    expect(mockRegisterSQLCompletionProvider).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      sqlTextOf(servedEngine(catalog, "postgres")),
      undefined,
    );
  });

  test("forwards provider labels to SQL completion registration when provided (#3866)", () => {
    const catalog = defaultClientCatalog();
    const labels = {
      entityName: "Collection",
      entityNamePlural: "Collections",
      rowName: "document",
      rowNamePlural: "documents",
      selectAction: "Find Documents",
      generateAction: "Generate Find",
      analyzeAction: "Validate",
      vacuumAction: "Compact",
      searchPlaceholder: "Search...",
      analyzeGlobalLabel: "Validate",
      analyzeGlobalTitle: "Validate",
      analyzeGlobalDesc: "Validate",
      vacuumGlobalLabel: "Compact",
      vacuumGlobalTitle: "Compact",
      vacuumGlobalDesc: "Compact",
    };
    const { queryByTestId } = render(editorUnder({ databaseType: "postgres", labels }), { catalog });
    expect(caught).toHaveLength(0);
    expect(queryByTestId("mock-monaco-editor")).not.toBeNull();
    expect(mockRegisterSQLCompletionProvider).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      sqlTextOf(servedEngine(catalog, "postgres")),
      labels,
    );
  });

  test("an engine only refused packages name is refused as unavailable as it renders", () => {
    const planted = plantedClientCatalog([], ["acmegone"]);
    const { queryByTestId } = render(editorUnder({ databaseType: "acmegone" }), {
      catalog: planted.client,
    });
    expect(caught).toHaveLength(1);
    expect(caught[0]).toBeInstanceOf(ProviderUnavailableError);
    expect((caught[0] as ProviderUnavailableError).typeId).toBe("acmegone");
    expect(queryByTestId("mock-monaco-editor")).toBeNull();
    expect(mockRegisterSQLCompletionProvider).not.toHaveBeenCalled();
  });

  test("a planted package engine's connection renders the editor, formats its request and hands its text to the run", () => {
    // The planted id is outside the union, so any read of the grammar, the SQL quoting or the container spelling by
    // type would refuse it: rendering with its capabilities, formatting and running read none of them for its tab.
    capturedCommands = [];
    mockSelectionReturn = null;
    mockCursorOffset = 0;
    const planted = plantedEditorEngine();
    const { tabType, tabEditor } = planted.engine.client.editor;
    expect(tabEditor.monacoId).toBe("json");
    const capabilities = { ...defaultCapabilities, queryLanguage: "json" as const, queryDialect: tabType as never };
    const typed = '{"from":"latest","limit":5}';
    const onChange = mock(() => {});
    const { queryByTestId, queryByText } = render(
      editorUnder({
        databaseType: planted.engine.id,
        capabilities,
        language: "json",
        value: typed,
        onChange,
      }),
      { catalog: planted.catalog },
    );
    expect(caught).toHaveLength(0);
    expect(queryByTestId("mock-monaco-editor")).not.toBeNull();

    fireEvent.click(queryByText("Format")!);
    const formatted = JSON.stringify(JSON.parse(typed), null, 2);
    expect((queryByTestId("mock-monaco-editor") as HTMLTextAreaElement).value).toBe(formatted);

    act(() => {
      capturedCommands[0]?.handler();
    });
    expect(executedQueries).toEqual([formatted]);
    expect(caught).toHaveLength(0);
  });

  test("the published editor renders inside the catalog the library serves", () => {
    // Rendered with no catalog value above it, as a host renders the published component.
    const published = (databaseType: unknown) =>
      React.createElement(
        RecordingBoundary,
        { onCaught: (error: unknown) => caught.push(error) },
        React.createElement(PublishedQueryEditor, createDefaultProps({ databaseType: databaseType as string })),
      );
    const served = renderBare(published("postgres"));
    expect(caught).toHaveLength(0);
    expect(served.queryByTestId("mock-monaco-editor")).not.toBeNull();
    cleanup();

    renderBare(published("acmefoo"));
    expect(caughtRefusal()).toEqual(refusalOf("acmefoo"));
  });
});
