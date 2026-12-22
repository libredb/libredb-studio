/**
 * The published embedded workspace's editor runs the statement at the caret: Cmd/Ctrl+Enter and the editor's "Run
 * Query" entry hand it to the host's `onQueryExecute` once, through the path the toolbar's RUN takes, and with two
 * workspaces on one page only the one whose editor received the command runs (#3740).
 *
 * The editor is the real `QueryEditor` over a Monaco double that keeps each mounted editor's buffer, caret, commands
 * and actions, so a case invokes the command Monaco would run for the key press or the menu entry. The engine is
 * planted (tests/helpers/planted-sql-engine.ts), no engine id of Studio's, and its SQL text is what splits the
 * buffer at the caret. The panel library is replaced as embedded-unavailable-connection.test.tsx replaces it. Every
 * wait is on a signal the page or the host gives, never on a timer.
 */
import "../../setup-dom";
import "../../helpers/mock-navigation";

import { afterEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { setupFramerMotionMock } from "../../helpers/mock-monaco";
import { publishedLibraryPackageEngines } from "../../helpers/planted-client-catalog";
import { plantedSqlEngine } from "../../helpers/planted-sql-engine";
import { monacoKeybinding, SHORTCUTS } from "@/lib/keyboard-shortcuts";

setupFramerMotionMock();

/** One mounted editor of the double: its buffer, its caret as an offset, and what QueryEditor registered on it. */
interface MountedEditor {
  buffer: string;
  caret: number;
  commands: { keybinding: number; handler: () => void }[];
  actions: { id: string; run: () => void }[];
}

/** Every editor the double mounted, in mount order. */
const mounted: MountedEditor[] = [];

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
  editor: { defineTheme: () => {} },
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
  }) {
    // Monaco reads the first render's text and handlers once, at mount.
    const first = React.useRef({
      defaultValue: props.defaultValue,
      beforeMount: props.beforeMount,
      onMount: props.onMount,
    });
    React.useEffect(() => {
      const state: MountedEditor = { buffer: first.current.defaultValue ?? "", caret: 0, commands: [], actions: [] };
      mounted.push(state);
      const positionAt = (offset: number) => ({ lineNumber: 1, column: offset + 1 });
      const editor = {
        getValue: () => state.buffer,
        setValue: (next: string) => {
          state.buffer = next;
        },
        getSelection: () => null,
        getPosition: () => positionAt(state.caret),
        getModel: () => ({
          getValue: () => state.buffer,
          getValueInRange: () => "",
          getOffsetAt: (position: { column: number }) => position.column - 1,
          getPositionAt: positionAt,
        }),
        deltaDecorations: () => [],
        onDidBlurEditorText: () => {},
        onDidChangeCursorSelection: () => {},
        addCommand: (keybinding: number, handler: () => void) => {
          state.commands.push({ keybinding, handler });
        },
        addAction: (action: { id: string; run: () => void }) => {
          state.actions.push(action);
        },
        createContextKey: () => ({ set: () => {}, get: () => false, reset: () => {} }),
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

/** The handler QueryEditor bound to Cmd/Ctrl+Enter on `editor`. */
function executeCommand(editor: MountedEditor): () => void {
  const keybinding = monacoKeybinding(SHORTCUTS.executeQuery, MONACO);
  const command = editor.commands.find((candidate) => candidate.keybinding === keybinding);
  if (command === undefined) throw new Error("the editor bound no command to the execute shortcut");
  return command.handler;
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
});

describe("the embedded editor's run command (#3740)", () => {
  test("Cmd/Ctrl+Enter hands the statement at the caret to the host once", async () => {
    const { ran, run } = answeringHost();
    render(workspace("one", run));
    await waitFor(() => expect(mounted).toHaveLength(1));
    typeBuffer(mounted[0]);

    await act(async () => executeCommand(mounted[0])());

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

  test("with two workspaces on one page, only the one whose editor received the command runs", async () => {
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
    typeBuffer(mounted[1]);

    await act(async () => executeCommand(mounted[1])());

    await waitFor(() => expect(second.ran).toEqual([["second", "SELECT 2"]]));
    expect(first.ran).toEqual([]);
  });
});
