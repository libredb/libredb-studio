/**
 * The published embedded workspace's editor runs the statement at the caret: Cmd/Ctrl+Enter, the editor's "Run Query"
 * entry, Run Selected and the toolbar's RUN hand the host's `onQueryExecute` the same statement once, and with two
 * workspaces on one page a key press runs or formats only in the editor that has focus (#3740).
 *
 * The editor is the real `QueryEditor` over a Monaco double that keeps each mounted editor's buffer, caret, selection,
 * context keys and actions, and one page-wide list of keybindings, as Monaco's standalone keybinding service does:
 * `addCommand` adds a binding for every editor on the page unless its context names one editor (`editorId == '<id>'`),
 * an action's keybinding holds only in its own editor and only while its precondition does, and a key press runs the
 * last binding that holds in the focused editor (monaco-editor's standaloneCodeEditor.js, `addCommand` and
 * `addAction`). A case presses a key in one editor, or invokes the menu entry Monaco would run. The engine is
 * planted (tests/helpers/planted-sql-engine.ts), no engine id of Studio's, and its SQL text is what splits the
 * buffer at the caret. The panel library is replaced as embedded-unavailable-connection.test.tsx replaces it. Every
 * wait is on a signal the page or the host gives, never on a timer.
 */
import "../../setup-dom";
import "../../helpers/mock-navigation";

import { afterEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { setupFramerMotionMock } from "../../helpers/mock-monaco";
import { publishedLibraryPackageEngines } from "../../helpers/planted-client-catalog";
import { plantedSqlEngine } from "../../helpers/planted-sql-engine";
import { monacoKeybinding, SHORTCUTS } from "@/lib/keyboard-shortcuts";

setupFramerMotionMock();

/**
 * One mounted editor of the double: its id, its buffer, its caret and selection as offsets, its context keys, the
 * actions QueryEditor registered on it, and `type`, which writes the buffer as a keystroke does.
 */
interface MountedEditor {
  id: string;
  buffer: string;
  caret: number;
  selection: { start: number; end: number } | null;
  contextKeys: Map<string, unknown>;
  actions: { id: string; run: () => void }[];
  type: (text: string) => void;
  /** Reports the current selection, as Monaco's cursor-selection event does. */
  selectionChanged: () => void;
}

/** One keybinding of the page: the editor its context names (none for every editor), its precondition, its run. */
interface Keybinding {
  keybinding: number;
  editorId: string | undefined;
  precondition: string | undefined;
  run: () => void;
}

/** Every editor the double mounted, in mount order. */
const mounted: MountedEditor[] = [];

/** Every keybinding of the page, in registration order, as Monaco's one keybinding service holds them. */
const keybindings: Keybinding[] = [];

/** The context `addCommand` may carry: the one form QueryEditor writes, which Monaco reads as "only in this editor". */
const EDITOR_CONTEXT = /^editorId == '([^']+)'$/;

/** The Monaco namespace the double hands QueryEditor, at mount and through the loader its instance hook reads. */
const MONACO = {
  KeyMod: { CtrlCmd: 2048, Alt: 512, Shift: 1024 },
  KeyCode: { Enter: 3, KeyF: 36, KeyK: 41, KeyX: 54 },
  Range: class {
    constructor(
      public startLineNumber: number,
      public startColumn: number,
      public endLineNumber: number,
      public endColumn: number,
    ) {}
  },
  Selection: { fromPositions: (start: { lineNumber: number; column: number }) => start },
  editor: { defineTheme: () => {}, EndOfLineSequence: { LF: 0, CRLF: 1 } },
  languages: {
    getLanguages: () => [] as { id: string }[],
    register: () => {},
    setMonarchTokensProvider: () => {},
    setTokensProvider: () => {},
    setLanguageConfiguration: () => {},
    registerCompletionItemProvider: () => ({ dispose: () => {} }),
  },
};

mock.module("@monaco-editor/react", () => {
  // oxlint-disable-next-line typescript/no-require-imports
  const React = require("react");
  function MockEditor(props: {
    defaultValue?: string;
    beforeMount?: (monaco: unknown) => void;
    onMount?: (editor: unknown, monaco: unknown) => void;
    onChange?: (value: string) => void;
  }) {
    // A keystroke reports to the current render's `onChange`.
    const latest = React.useRef(props);
    // oxlint-disable-next-line react/immutability -- the stand-in keeps the latest render's props for a keystroke to read
    latest.current = props;
    // Monaco reads the first render's text and handlers once, at mount.
    const first = React.useRef({
      defaultValue: props.defaultValue,
      beforeMount: props.beforeMount,
      onMount: props.onMount,
    });
    React.useEffect(() => {
      let selectionListener = () => {};
      const state: MountedEditor = {
        id: `vs.editor.ICodeEditor:${mounted.length + 1}`,
        buffer: first.current.defaultValue ?? "",
        caret: 0,
        selection: null,
        contextKeys: new Map(),
        actions: [],
        type: (text: string) => {
          state.buffer = text;
          latest.current.onChange?.(text);
        },
        selectionChanged: () => selectionListener(),
      };
      mounted.push(state);
      const positionAt = (offset: number) => ({ lineNumber: 1, column: offset + 1 });
      const editor = {
        getId: () => state.id,
        getValue: () => state.buffer,
        setValue: (next: string) => {
          state.type(next);
        },
        revealPosition: () => {},
        getScrollTop: () => 0,
        getScrollLeft: () => 0,
        setScrollPosition: () => {},
        pushUndoStop: () => true,
        // QueryEditor writes an outside text as one edit over the whole text (#3880).
        executeEdits: (_source: string, edits: { text: string }[]) => {
          state.type(edits[0].text);
          return true;
        },
        getSelection: () => {
          const selection = state.selection;
          return selection === null ? null : { ...selection, isEmpty: () => selection.start === selection.end };
        },
        getPosition: () => positionAt(state.caret),
        getModel: () => ({
          getValue: () => state.buffer,
          getValueInRange: (range: { start: number; end: number }) => state.buffer.slice(range.start, range.end),
          getOffsetAt: (position: { column: number }) => position.column - 1,
          getPositionAt: positionAt,
          getFullModelRange: () => ({ getStartPosition: () => positionAt(0) }),
          getEOL: () => "\n",
          canUndo: () => false,
          canRedo: () => false,
        }),
        deltaDecorations: () => [],
        onDidBlurEditorText: () => {},
        onDidChangeCursorSelection: (listener: () => void) => {
          selectionListener = listener;
        },
        addCommand: (keybinding: number, handler: () => void, context?: string) => {
          if (context === undefined) {
            keybindings.push({ keybinding, editorId: undefined, precondition: undefined, run: handler });
            return;
          }
          const scoped = EDITOR_CONTEXT.exec(context);
          if (scoped === null) throw new Error(`the double reads no command context but one editor's: ${context}`);
          keybindings.push({ keybinding, editorId: scoped[1], precondition: undefined, run: handler });
        },
        addAction: (action: { id: string; keybindings?: number[]; precondition?: string; run: () => void }) => {
          state.actions.push(action);
          for (const keybinding of action.keybindings ?? []) {
            keybindings.push({ keybinding, editorId: state.id, precondition: action.precondition, run: action.run });
          }
        },
        createContextKey: (key: string, initial: unknown) => {
          state.contextKeys.set(key, initial);
          return {
            set: (value: unknown) => state.contextKeys.set(key, value),
            get: () => state.contextKeys.get(key),
            reset: () => state.contextKeys.delete(key),
          };
        },
        focus: () => {},
        updateOptions: () => {},
      };
      first.current.beforeMount?.(MONACO);
      first.current.onMount?.(editor, MONACO);
    }, []);
    return React.createElement("div", { "data-testid": "monaco-editor" });
  }
  return {
    default: MockEditor,
    Editor: MockEditor,
    DiffEditor: () => React.createElement("div"),
    loader: { init: () => Promise.resolve(MONACO), config: () => {}, __getMonacoInstance: () => MONACO },
  };
});

mock.module("@/components/ui/resizable", () => {
  // oxlint-disable-next-line typescript/no-require-imports
  const React = require("react");
  return {
    ResizablePanelGroup: ({ children }: Record<string, unknown>) => React.createElement("div", null, children),
    ResizablePanel: ({ children }: Record<string, unknown>) => React.createElement("div", null, children),
    ResizableHandle: () => React.createElement("div", null),
  };
});

const PLANTED = plantedSqlEngine();
mock.module("@/workspace/library-package-engines", () => ({
  LIBRARY_PACKAGE_ENGINES: Object.freeze([...publishedLibraryPackageEngines(), PLANTED.engine]),
}));
const { StudioWorkspace } = await import("@/exports/workspace");
import type { WorkspaceConnection, WorkspaceObjectReader } from "@/exports/workspace";
import type { WorkspaceQueryResult } from "@/workspace/types";

/** The buffer every case runs over, and the caret inside its second statement. */
const BUFFER = "SELECT 1;\nSELECT 2;\nSELECT 3";
const CARET_IN_SECOND = BUFFER.indexOf("SELECT 2") + 3;

const reader: WorkspaceObjectReader = {
  listContainers: async () => [],
  countObjects: async () => ({}),
  listObjects: async () => [],
};

/** A connection of the planted engine under `id`. */
const connection = (id: string): WorkspaceConnection => ({
  id,
  name: id,
  type: PLANTED.engine.id,
  capabilities: PLANTED.capabilities,
});

/** A host that records every statement it is handed and answers each with one row. */
function answeringHost() {
  const ran: [string, string][] = [];
  const run = async (id: string, sql: string): Promise<WorkspaceQueryResult> => {
    ran.push([id, sql]);
    return { rows: [{ n: 1 }], fields: ["n"], rowCount: 1, executionTime: 1 };
  };
  return { ran, run };
}

/** The workspace over one connection `id`, its runs handed to `run`. */
function workspace(id: string, run: (id: string, sql: string) => Promise<WorkspaceQueryResult>) {
  return (
    <StudioWorkspace
      connections={[connection(id)]}
      onQueryExecute={run}
      onSchemaFetch={async () => []}
      onObjectsFetch={reader}
    />
  );
}

/** Puts BUFFER in `editor` with the caret in its second statement. */
function typeBuffer(editor: MountedEditor): void {
  editor.buffer = BUFFER;
  editor.caret = CARET_IN_SECOND;
}

/** Puts BUFFER in `editor` as typed, the caret at its start and the selection over its third statement. */
function selectThird(editor: MountedEditor): void {
  editor.type(BUFFER);
  editor.caret = 0;
  editor.selection = { start: BUFFER.indexOf("SELECT 3"), end: BUFFER.length };
  editor.selectionChanged();
}

/**
 * Presses `shortcut` with focus in `editor`: runs the last keybinding of the page that holds there, as Monaco's
 * keybinding resolver does, and nothing when none holds.
 */
function pressKey(editor: MountedEditor, shortcut: (typeof SHORTCUTS)[keyof typeof SHORTCUTS]): void {
  const keybinding = monacoKeybinding(shortcut, MONACO);
  const holding = keybindings.filter(
    (candidate) =>
      candidate.keybinding === keybinding &&
      (candidate.editorId === undefined || candidate.editorId === editor.id) &&
      (candidate.precondition === undefined || editor.contextKeys.get(candidate.precondition) === true),
  );
  holding.at(-1)?.run();
}

/** The editor's "Run Query" context-menu entry on `editor`. */
function runQueryAction(editor: MountedEditor): () => void {
  const action = editor.actions.find((candidate) => candidate.id === "run-query");
  if (action === undefined) throw new Error("the editor registered no Run Query action");
  return action.run;
}

afterEach(() => {
  cleanup();
  mounted.length = 0;
  keybindings.length = 0;
});

describe("the embedded editor's run command (#3740)", () => {
  test("Cmd/Ctrl+Enter hands the statement at the caret to the host once", async () => {
    const { ran, run } = answeringHost();
    render(workspace("one", run));
    await waitFor(() => expect(mounted).toHaveLength(1));
    typeBuffer(mounted[0]);

    await act(async () => pressKey(mounted[0], SHORTCUTS.executeQuery));

    await waitFor(() => expect(ran).toEqual([["one", "SELECT 2"]]));
  });

  test("the editor's Run Query entry hands the statement at the caret to the host once", async () => {
    const { ran, run } = answeringHost();
    render(workspace("one", run));
    await waitFor(() => expect(mounted).toHaveLength(1));
    typeBuffer(mounted[0]);

    await act(async () => runQueryAction(mounted[0])());

    await waitFor(() => expect(ran).toEqual([["one", "SELECT 2"]]));
  });

  test("with two workspaces on one page, Cmd/Ctrl+Enter runs only the workspace whose editor has focus", async () => {
    const first = answeringHost();
    const second = answeringHost();
    render(
      <>
        {workspace("first", first.run)}
        {workspace("second", second.run)}
      </>,
    );
    await waitFor(() => expect(mounted).toHaveLength(2));
    typeBuffer(mounted[0]);
    mounted[1].buffer = "SELECT 4;\nSELECT 5";
    mounted[1].caret = 0;

    await act(async () => pressKey(mounted[0], SHORTCUTS.executeQuery));
    await waitFor(() => expect(first.ran).toEqual([["first", "SELECT 2"]]));
    expect(second.ran).toEqual([]);

    await act(async () => pressKey(mounted[1], SHORTCUTS.executeQuery));
    await waitFor(() => expect(second.ran).toEqual([["second", "SELECT 4"]]));
    expect(first.ran).toEqual([["first", "SELECT 2"]]);
  });

  test("with two workspaces on one page, the format shortcut formats only the editor that has focus", async () => {
    const first = answeringHost();
    const second = answeringHost();
    render(
      <>
        {workspace("first", first.run)}
        {workspace("second", second.run)}
      </>,
    );
    await waitFor(() => expect(mounted).toHaveLength(2));
    await act(async () => mounted[0].type("select 1 as from_first"));
    await act(async () => mounted[1].type("select 1 as from_second"));

    await act(async () => pressKey(mounted[0], SHORTCUTS.formatQuery));

    expect(mounted[0].buffer).not.toBe("select 1 as from_first");
    expect(mounted[1].buffer).toBe("select 1 as from_second");
  });

  test("with two workspaces on one page, the format shortcut formats only the focused editor on a tab Format SQL is not offered on", async () => {
    const first = answeringHost();
    const second = answeringHost();
    render(
      <>
        {workspace("first", first.run)}
        {workspace("second", second.run)}
      </>,
    );
    await waitFor(() => expect(mounted).toHaveLength(2));
    expect(mounted[0].contextKeys.get("libredbCanFormatSql")).toBe(true);
    // A tab the Format SQL action is not offered on, such as a JSON tab: the command alone carries the key there.
    mounted[0].contextKeys.set("libredbCanFormatSql", false);
    mounted[1].contextKeys.set("libredbCanFormatSql", false);
    await act(async () => mounted[0].type("select 1 as from_first"));
    await act(async () => mounted[1].type("select 1 as from_second"));

    await act(async () => pressKey(mounted[0], SHORTCUTS.formatQuery));

    expect(mounted[0].buffer).not.toBe("select 1 as from_first");
    expect(mounted[1].buffer).toBe("select 1 as from_second");
  });

  test("RUN hands the host the statement at the caret, as Cmd/Ctrl+Enter does", async () => {
    const { ran, run } = answeringHost();
    const view = render(workspace("one", run));
    await waitFor(() => expect(mounted).toHaveLength(1));
    await act(async () => mounted[0].type(BUFFER));
    mounted[0].caret = CARET_IN_SECOND;

    await act(async () => pressKey(mounted[0], SHORTCUTS.executeQuery));
    await waitFor(() => expect(ran).toEqual([["one", "SELECT 2"]]));
    await act(async () => fireEvent.click(view.getByText("RUN")));

    await waitFor(() => expect(ran).toHaveLength(2));
    expect(ran).toEqual([
      ["one", "SELECT 2"],
      ["one", "SELECT 2"],
    ]);
  });

  test("RUN hands the host the selection, as Cmd/Ctrl+Enter does", async () => {
    const { ran, run } = answeringHost();
    const view = render(workspace("one", run));
    await waitFor(() => expect(mounted).toHaveLength(1));
    await act(async () => selectThird(mounted[0]));

    await act(async () => pressKey(mounted[0], SHORTCUTS.executeQuery));
    await waitFor(() => expect(ran).toEqual([["one", "SELECT 3"]]));
    await act(async () => fireEvent.click(view.getByText("RUN")));

    await waitFor(() => expect(ran).toHaveLength(2));
    expect(ran).toEqual([
      ["one", "SELECT 3"],
      ["one", "SELECT 3"],
    ]);
  });

  test("Run Selected hands the host the selected text once", async () => {
    const { ran, run } = answeringHost();
    const view = render(workspace("one", run));
    await waitFor(() => expect(mounted).toHaveLength(1));
    await act(async () => selectThird(mounted[0]));

    await act(async () => fireEvent.click(view.getByText("Run Selected")));

    await waitFor(() => expect(ran).toEqual([["one", "SELECT 3"]]));
  });

  test("a host that hands a new onQueryExecute after mount is the one Cmd/Ctrl+Enter calls", async () => {
    const mounting = answeringHost();
    const current = answeringHost();
    const view = render(workspace("one", mounting.run));
    await waitFor(() => expect(mounted).toHaveLength(1));
    view.rerender(workspace("one", current.run));
    typeBuffer(mounted[0]);

    await act(async () => pressKey(mounted[0], SHORTCUTS.executeQuery));

    await waitFor(() => expect(current.ran).toEqual([["one", "SELECT 2"]]));
    expect(mounting.ran).toEqual([]);
  });
});
