"use client";

import React, { useRef, useEffect, useState, useMemo, forwardRef, useImperativeHandle } from "react";
import { SHORTCUTS, shortcutLabel, monacoKeybinding } from "@/lib/keyboard-shortcuts";
import Editor from "@monaco-editor/react";
import type * as Monaco from "monaco-editor";
import { Zap, LoaderCircle, TextAlignStart, Trash2, Copy, Play, Hash } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  EDITOR_LANGUAGES,
  type EditorLanguage,
  declaredConsoleLanguages,
  declaredEngineCompletions,
  declaredTokenizerLanguages,
  formatterForLanguage,
  registerEditorCompletions,
  registerEditorLanguages,
} from "@/lib/db/editor-language";
import type { EditorLanguageContribution, EditorSchemaObject } from "@/lib/db/editor-language/types";
import type { SchemaCompletionCache, SchemaColumnItem } from "@/lib/editor/sql-completions";
import { configureMonacoLoader } from "@/lib/editor/monaco-loader";
import { defineStudioThemes, STUDIO_THEME_DARK, STUDIO_THEME_LIGHT } from "@/lib/editor/monaco-theme";
import { useEffectiveTheme } from "@/hooks/use-effective-theme";
import { useMonacoInstance } from "@/hooks/use-monaco-instance";
import { offsetsOf, rangeBetween, type TextRange } from "@/lib/editor/text-range";
import { logger } from "@/lib/logger";
import { connectionEngineRefusal, engineRefusalError, servedEngine } from "@/lib/catalog/client-catalog";
import { useEngineCatalog } from "@/hooks/use-client-catalog";
import { setLineNumbersPreference, useLineNumbersPreference } from "@/hooks/use-line-numbers-preference";
import { AskAgentButton } from "@/components/ask-agent-button";
import { writeToClipboard } from "@/components/copy-button";
import { toast } from "sonner";
import { cursorTarget, selectionTarget } from "@/lib/sql/run-target";
import { sqlTextOf } from "@/lib/db/sql-grammar";
import { containerSpellingOf, generatorRefusalFor, quoteIdentifier } from "@/lib/query-generators";

// Serve Monaco from our own origin rather than @monaco-editor/react's jsdelivr default.
// Runs at module load so it is in place before the first <Editor> mounts.
configureMonacoLoader();

// Context key gating the "Explain Plan" context-menu action. Monaco evaluates an action's
// precondition when the menu opens, so the key — not the mounting render — decides whether
// the affordance is offered (see the explain-capability gate below).
const CAN_EXPLAIN_CONTEXT_KEY = "libredbCanExplain";

// Context key gating the "Format SQL" context-menu action and its keybinding, on the same
// principle: the action's label is fixed when onMount registers it, so the key decides where the
// entry is offered, which is an SQL tab only (see the format gate below).
const CAN_FORMAT_SQL_CONTEXT_KEY = "libredbCanFormatSql";

// Context keys of the two entries that ask the agent (#3892): whether there is an agent to ask, and whether the
// selection holds text. An action's label is fixed at registration, so each label is an entry of its own.
const CAN_ASK_AGENT_CONTEXT_KEY = "libredbCanAskAgent";
const SELECTS_TEXT_CONTEXT_KEY = "libredbSelectsText";

const ASK_ABOUT_SELECTION = "Ask about selection";
const ASK_ABOUT_QUERY = "Ask about this query";

const textRangeOf = (range: Monaco.IRange): TextRange => ({
  startLine: range.startLineNumber,
  startColumn: range.startColumn,
  endLine: range.endLineNumber,
  endColumn: range.endColumn,
});

export interface QueryEditorRef {
  getSelectedText: () => string;
  /**
   * The selected text with its place in the document, which is empty at a bare caret. Null before the editor is there, and
   * where several cursors select text: those are no one part of the document.
   */
  getSelectedRange: () => { readonly text: string; readonly range: TextRange } | null;
  getEffectiveQuery: () => string;
  /** The same query with its place in the document, null where that is not known. */
  getEffectiveTarget: () => { readonly query: string; readonly range: TextRange | null };
  getValue: () => string;
  setValue: (value: string) => void;
  /**
   * Writes `text` over a part of the document as one undoable edit, in the document's own line endings. The caret goes to
   * its start.
   *
   * @throws {RangeError} The document has no such place.
   */
  replaceRange: (range: TextRange, text: string) => void;
  focus: () => void;
  format: () => void;
}

export interface QueryEditorProps {
  /** Initial value for the editor. Changes to this prop will update the editor content. */
  value: string;
  /**
   * Which document `value` belongs to, so that switching documents is an event and not a
   * string comparison. Both hosts pass the open tab's id, which no tab of another connection has.
   *
   * Without it the editor cannot see a switch to a tab whose text happens to equal the
   * string it was already holding, and a new tab therefore opens showing the previous
   * tab's text (#808): the parent mirrors typing one render behind, so at the moment a
   * new empty tab arrives `value` can still be the empty string it started as, and a
   * prop that never changed cannot announce anything.
   *
   * It also bounds undo: a new `value` under the same id is one undoable edit, and a new id
   * drops the history, so one document's text is never reachable from another (#3880).
   *
   * Optional, for a host that renders a single document and so never switches: omitting it
   * leaves the text-only reconciliation below in charge. A host that shows more than one
   * document must pass it, or an undo in one brings back the text of another.
   */
  documentId?: string;
  /** Optional callback for value changes. Only called on blur, execute, or explicit sync - NOT on every keystroke. */
  onChange?: (val: string) => void;
  /** Called when content changes in real-time. Use sparingly as it triggers on every keystroke. */
  onContentChange?: (val: string) => void;
  onExplain?: () => void;
  /**
   * Runs the statement this editor resolves to: the selection, else the statement at the caret, else the whole text.
   * Called by Cmd/Ctrl+Enter, the "Run Query" context-menu entry and the Run Selected button, after `onChange` has
   * been handed the current text. Each shell passes its own run, and the key is bound to this editor alone, so with two
   * editors on one page the key runs only in the one that has focus.
   */
  onExecute?: (query: string) => void;
  /**
   * Asks the agent about the selection, or about the whole text where the selection holds none. The host reads both from
   * the ref. Without it neither the toolbar nor the context menu offers it.
   */
  onAskAgent?: () => void;
  /** Called when the selection or the caret has moved, and once when the editor is there: then the ref reads it. */
  onSelectionChange?: () => void;
  language?: EditorLanguage;
  /**
   * The connected engine, whose catalog entry's SQL text decides how an SQL tab completes, formats and where its
   * statement ends: the grammar row the entry composes (`sqlTextOf`), and none where the entry serves no SQL text,
   * its grammar reviewed by no register row: then the tab registers no SQL completion, offers no Format and runs a
   * selection as written or the whole text.
   *
   * Optional, and a caller that omits it gets the compatibility reading - the same
   * stated default every reader in `src/lib/sql/` applies to a dialect-less call.
   * A value the page's engine catalog does not serve (`useEngineCatalog`; the published component renders inside the
   * catalog the library serves) is refused by name as the editor renders: it throws `UnknownProviderError`, or
   * `ProviderUnavailableError` for an engine only refused packages name, before any hook or reader runs with it, so
   * the host's error boundary receives it. On an SQL tab it also decides the SQL engine's own identifier quoting that
   * completion writes, so `capabilities` handed without it are refused the same way, with a sentence that says the
   * call needs the connection's type; with neither, the editor reads as with no connection open. A tab in another
   * language reads no grammar and no SQL quoting by it.
   */
  databaseType?: string;
  schemaContext?: string;
  /** The connection's declaration, handed with its `databaseType`. */
  capabilities?: import("@/lib/db/types").ProviderCapabilities;
  /** The connected provider's own labels, read for object and row nouns in SQL completion details (`entityWords`). */
  labels?: import("@/lib/db/types").ProviderLabels;
  /**
   * The container the session resolves a bare name in, as the object inventory reported it.
   * A table outside it completes to its qualified address (#1397); absent, every table keeps
   * the bare name it always had, because a default nobody reported cannot be assumed.
   */
  defaultContainer?: readonly string[];
}

/**
 * What the Format button's tooltip names, for each language that has a formatter: JSON for a JSON request, a
 * request of its dialect for a language whose registry row carries a console or whose console the page's catalog
 * states as data, read from `declared` (vector-family spec 3.5; the dialect id is the engine's name in lower case, and
 * the noun is that name capitalised and "request"), and SQL for the rest, the only other formatter. Read from the rows,
 * so no engine is named here.
 */
function formatTitleNoun(
  language: QueryEditorProps["language"],
  declared: Readonly<Record<string, EditorLanguageContribution>>,
): string {
  if (language === "json") return "JSON";
  const consoleSpec = [...Object.values(EDITOR_LANGUAGES), ...Object.values(declared)].find(
    (editor) => editor.monacoId === language,
  )?.console?.spec;
  if (consoleSpec === undefined) return "SQL";
  return `${consoleSpec.id.charAt(0).toUpperCase()}${consoleSpec.id.slice(1)} request`;
}

// Static editor options - defined outside component to prevent re-creation on every render
const getEditorOptions = (showLineNumbers: boolean) => ({
  minimap: { enabled: false },
  fontSize: 13,
  fontFamily: '"JetBrains Mono", "Fira Code", Menlo, Monaco, Consolas, monospace',
  lineNumbers: showLineNumbers ? ("on" as const) : ("off" as const),
  roundedSelection: true,
  scrollBeyondLastLine: false,
  readOnly: false,
  automaticLayout: true,
  padding: { top: 12 },
  cursorSmoothCaretAnimation: "on" as const,
  cursorBlinking: "smooth" as const,
  smoothScrolling: true,
  contextmenu: true,
  renderLineHighlight: "all" as const,
  bracketPairColorization: { enabled: true },
  guides: { indentation: true },
  scrollbar: {
    vertical: "visible" as const,
    horizontal: "visible" as const,
    verticalScrollbarSize: 8,
    horizontalScrollbarSize: 8,
  },
  fontLigatures: true,
  suggestOnTriggerCharacters: true,
  quickSuggestions: {
    other: true,
    comments: false,
    strings: true,
  },
  parameterHints: {
    enabled: true,
  },
});

/**
 * `text` as Monaco's `setValue` reads one: without a leading byte order mark, and with one kind of line break, the more
 * frequent one where it holds both. `eol` is that kind, or null for a text with no line break.
 */
function modelText(text: string): { text: string; eol: "\n" | "\r\n" | null } {
  const unmarked = text.replace(/^\uFEFF/, "");
  const breaks = unmarked.match(/\r\n|\r|\n/g);
  if (breaks === null) return { text: unmarked, eol: null };
  const eol = breaks.filter((lineBreak) => lineBreak !== "\n").length > breaks.length / 2 ? "\r\n" : "\n";
  return { text: unmarked.replace(/\r\n|\r|\n/g, eol), eol };
}

/**
 * Writes `newText` over the document in `editor` as one step of its undo history: an undo brings back the text that was
 * there and a redo writes the new one again, where Monaco's `setValue` drops the history (#3880). A text the buffer
 * already holds writes nothing.
 *
 * The caret goes to the start of the new text, where `setValue` puts it, so a run with no selection still means the
 * first statement of a text that was just loaded. An edit leaves the view in place, so it is moved there
 * too, unless `keepView` is set.
 *
 * `silently` runs the steps in the middle of the write, whose texts are nobody's: no change may be reported for them.
 */
function replaceText(
  editor: Monaco.editor.IStandaloneCodeEditor,
  monaco: typeof Monaco,
  newText: string,
  { keepView, silently }: { keepView: boolean; silently: (steps: () => void) => void },
): void {
  const model = editor.getModel();
  const { text, eol } = modelText(newText);
  if (model === null || model.getValue() === text) return;

  const start = model.getFullModelRange().getStartPosition();
  const write = (next: string) =>
    editor.executeEdits(
      "query-editor",
      [{ range: model.getFullModelRange(), text: next }],
      [monaco.Selection.fromPositions(start)],
    );
  editor.pushUndoStop();
  // An edit writes its line breaks with the model's own endings, so a text with other ones changes those first, or the
  // buffer would hold another text than the caller's: LF turned into CRLF on Windows, and CRLF into LF elsewhere.
  // An undo step holds offsets, and a change of endings moves every offset after a line break, so an undo or a redo
  // of an edit beside such a change cuts the text at the wrong place. An empty buffer has no line break to move.
  if (eol !== null && model.getEOL() !== eol) {
    silently(() => {
      write("");
      model.pushEOL(monaco.editor.EndOfLineSequence[eol === "\n" ? "LF" : "CRLF"]);
    });
  }
  write(text);
  editor.pushUndoStop();
  if (!keepView) editor.revealPosition(start);
}

/**
 * Writes `newText` over `range` alone, as one step of the undo history.
 *
 * It never changes the document's line endings, as `replaceText` does for a whole text: that empties the buffer on the
 * way and would rewrite every line around the range. The new text takes the document's endings instead.
 */
function replacePart(
  editor: Monaco.editor.IStandaloneCodeEditor,
  monaco: typeof Monaco,
  { startLine, startColumn, endLine, endColumn }: TextRange,
  newText: string,
): void {
  const model = editor.getModel();
  if (model === null) return;
  const range = new monaco.Range(startLine, startColumn, endLine, endColumn);
  // Monaco moves a place outside the document to the nearest one inside it and writes there.
  const held = model.validateRange(range);
  if (
    held.startLineNumber !== startLine ||
    held.startColumn !== startColumn ||
    held.endLineNumber !== endLine ||
    held.endColumn !== endColumn
  ) {
    throw new RangeError(
      `The document has no place from line ${startLine}, column ${startColumn} to line ${endLine}, column ${endColumn}.`,
    );
  }
  const text = newText.replace(/\r\n|\r|\n/g, model.getEOL());
  if (model.getValueInRange(range) === text) return;
  const start = { lineNumber: startLine, column: startColumn };
  editor.pushUndoStop();
  editor.executeEdits("query-editor", [{ range, text }], [monaco.Selection.fromPositions(start)]);
  editor.pushUndoStop();
  editor.revealPosition(start);
}

export const QueryEditor = forwardRef<QueryEditorRef, QueryEditorProps>(
  (
    {
      value,
      documentId,
      onChange,
      onContentChange,
      onExplain,
      onExecute,
      onAskAgent,
      onSelectionChange,
      language = "sql",
      databaseType,
      schemaContext,
      capabilities,
      labels,
      defaultContainer,
    },
    ref,
  ) => {
    // Before every other hook and reader, so a value the page's catalog does not serve never reaches a grammar, a
    // completion or a policy profile (FND-1), and capabilities without a type never reach completion's quoting. The
    // catalog read is the one hook before the throw, and the throw is the same on every render that has the values,
    // so the hook order never changes.
    const engineCatalog = useEngineCatalog();
    const refusal = connectionEngineRefusal(engineCatalog, databaseType, capabilities);
    if (refusal !== null) throw engineRefusalError(refusal);
    // The SQL readers (the grammar, the SQL quoting and container spelling) run only for an SQL tab: no other
    // language's completion, formatter or run target reads them.
    const sqlTab = language === "sql";
    // The SQL tab's grammar row: the one the served engine's catalog entry composes, once per entry (`sqlTextOf`), the
    // no-connection row with no connection, and null where the entry serves no SQL text or the tab is not SQL.
    const sqlText = sqlTab
      ? sqlTextOf(databaseType === undefined ? undefined : servedEngine(engineCatalog, databaseType))
      : null;
    // The consoles the served engines of the page's catalog state as data, composed once per catalog value: registered
    // before the editor mounts, and read for such a tab's formatter and its Format button's title.
    const declaredConsoles = useMemo(() => declaredConsoleLanguages(engineCatalog), [engineCatalog]);
    // The tokenizers the served engines state as data, composed once per catalog value, registered before the editor
    // mounts and read for such a tab's completion source; a tokenizer row has no formatter, so its tab has no Format
    // button.
    const declaredTokenizers = useMemo(() => declaredTokenizerLanguages(engineCatalog), [engineCatalog]);
    // The completion tables the served engines state beside one of Studio's languages, composed once per catalog
    // value: each completes its own engine's tab in that language, which Studio's language keeps drawing and
    // formatting.
    const engineCompletions = useMemo(() => declaredEngineCompletions(engineCatalog), [engineCatalog]);
    const monaco = useMonacoInstance();
    const editorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
    // The mounted editor's text, replaced as one undoable step. Set with `editorRef`, at mount.
    const replaceTextRef = useRef<((text: string, options?: { keepView: boolean }) => void) | null>(null);
    // The same for a part of the text.
    const replacePartRef = useRef<((range: TextRange, text: string) => void) | null>(null);
    // True while `replaceText` is between two texts, when a change is nobody's text and is not reported.
    const midWriteRef = useRef(false);
    const [hasSelection, setHasSelection] = useState(false);
    // Whether the selection holds more than blanks: a blank one is no text to ask about.
    const [selectsText, setSelectsText] = useState(false);

    // Both themes are defined in `beforeMount`, from `@/lib/editor/monaco-theme`; this only picks
    // which is applied.
    // Monaco re-reads the `theme` prop on change, so the switch needs no remount.
    const editorTheme = useEffectiveTheme() === "light" ? STUDIO_THEME_LIGHT : STUDIO_THEME_DARK;

    // Explain capability gate, shared by the toolbar button and the context-menu action.
    const canExplain = Boolean(onExplain) && Boolean(capabilities?.supportsExplain);
    // The context-menu action is registered once, in onMount, so it must not close over the
    // mounting render: `onExplain` is undefined until /api/db/provider-meta resolves, and it
    // changes again on every connection switch. Both the handler and the visibility key are
    // therefore read at invocation time (#200).
    const explainHandlerRef = useRef<(() => void) | undefined>(canExplain ? onExplain : undefined);
    const canExplainKeyRef = useRef<Monaco.editor.IContextKey<boolean> | null>(null);

    useEffect(() => {
      explainHandlerRef.current = canExplain ? onExplain : undefined;
      // Null until the editor mounts; onMount seeds the key from the ref instead.
      canExplainKeyRef.current?.set(canExplain);
    }, [canExplain, onExplain]);

    // Format gate for the "Format SQL" context-menu action (#1085). Its label is fixed at
    // registration, so it is offered on an SQL tab only: a JSON tab formats through its toolbar
    // button and the shortcut, and a tab in a language with no formatter has none. It also asks
    // the dialect registry, as the toolbar does, so the entry is never offered where SQL's record
    // gives no formatter, nor where the engine's entry serves no grammar to name the formatter's language from. Read
    // at invocation time for the reason the explain gate above gives.
    const canFormatSql =
      language === "sql" &&
      sqlText !== null &&
      capabilities?.supportsSqlFormat !== false &&
      formatterForLanguage(language, declaredConsoles) !== undefined;
    const canFormatSqlRef = useRef(canFormatSql);
    const canFormatSqlKeyRef = useRef<Monaco.editor.IContextKey<boolean> | null>(null);

    useEffect(() => {
      canFormatSqlRef.current = canFormatSql;
      // Null until the editor mounts; onMount seeds the key from the ref instead.
      canFormatSqlKeyRef.current?.set(canFormatSql);
    }, [canFormatSql]);

    // The agent's entries in the context menu, read at invocation time for the same reason (#3892).
    const askAgentRef = useRef(onAskAgent);
    const selectionChangeRef = useRef(onSelectionChange);
    useEffect(() => {
      selectionChangeRef.current = onSelectionChange;
    }, [onSelectionChange]);
    const canAskAgentKeyRef = useRef<Monaco.editor.IContextKey<boolean> | null>(null);

    useEffect(() => {
      askAgentRef.current = onAskAgent;
      // Null until the editor mounts; onMount seeds the key from the ref instead.
      canAskAgentKeyRef.current?.set(onAskAgent !== undefined);
    }, [onAskAgent]);

    // Line numbers toggle. The store keeps the default SSR-stable and applies the stored
    // value at hydration, so there is no local default left that could overwrite it.
    const showLineNumbers = useLineNumbersPreference();

    /*
      Every text this editor has handed up through `onContentChange` and has not yet seen
      come back down as `value`, oldest first, plus the document they belong to.

      The parent mirrors the buffer: it writes each change into the tab's query and feeds
      that straight back in as `value`, one render behind. An incoming `value` is
      therefore one of two completely different things, and only one of them may touch
      the model:

        - OUR OWN text, arriving late. Writing it back rewrites the buffer with an older
          string and moves the caret, which is the "typing scrambles, cursor jumps to
          line 1" bug (#808).
        - Somebody ELSE's text: another tab, a query loaded from history or the saved
          list, a generated statement. That has to land.

      An outstanding text is ours by construction, so this tells them apart by identity.
      Asking instead whether the buffer has moved since the last sync can only infer it,
      and an external write that arrives while the user is typing looks exactly like a
      late echo under that reading.

      Two equal strings need no tie-break: if an external write happens to carry text this
      editor just sent up, applying it or skipping it leaves the same buffer.
    */
    const echoesRef = useRef<{ documentId?: string; values: string[] }>({ documentId, values: [] });

    // The ONE path that pushes an external value change into the model, now that
    // <Editor> is uncontrolled (defaultValue) and the library's own controlled-value
    // effect stays at its early return.
    useEffect(() => {
      const editor = editorRef.current;
      if (!editor) {
        // Monaco is still loading, and it will mount on the document of the latest render. Remembering an earlier one
        // would make the first outside text after the mount look like a change of document, which drops the history.
        echoesRef.current = { documentId, values: [] };
        return;
      }

      const echoes = echoesRef.current;

      // A different document is in front of the user now: its text is authoritative
      // whatever the buffer holds, and nothing the editor sent up belongs to it.
      if (documentId !== echoes.documentId) {
        echoesRef.current = { documentId, values: [] };
        // `setValue` on purpose: it drops the undo history, which holds the other document's text. So a text the
        // buffer already holds is written too when there is a history to drop, and only then.
        const model = editor.getModel();
        if (value !== editor.getValue() || model?.canUndo() || model?.canRedo()) editor.setValue(value);
        return;
      }

      const echoIndex = echoes.values.indexOf(value);
      if (echoIndex !== -1) {
        // Ours, arriving late. Drop it and everything older with it: the parent moves
        // through our texts in order, so a render carrying one of those cannot follow.
        echoes.values.splice(0, echoIndex + 1);
        return;
      }

      // Nobody here wrote this, so it came from outside: a query loaded from history or
      // the saved list, a generated statement. It replaces the buffer, which makes every
      // outstanding echo a description of text that no longer exists.
      //
      // The write is one undoable step (#3880), and equal text is a no-op. The change event it
      // raises sends the text up like any other, AFTER a keystroke that was still on its way:
      // a parent that applies what it is told in order therefore ends on the outside text.
      echoes.values = [];
      replaceTextRef.current?.(value);
    }, [value, documentId]);

    // Update editor options when line numbers toggle changes
    useEffect(() => {
      if (editorRef.current) {
        editorRef.current.updateOptions({ lineNumbers: showLineNumbers ? "on" : "off" });
      }
    }, [showLineNumbers]);

    const parsedSchema = useMemo((): EditorSchemaObject[] => {
      if (!schemaContext) return [];
      try {
        return JSON.parse(schemaContext);
      } catch (e) {
        logger.warn("Failed to parse the schema context; the editor completes without it", {
          route: "QueryEditor",
          error: e instanceof Error ? e.message : String(e),
        });
        return [];
      }
    }, [schemaContext]);

    // Pre-compute schema-based completion items for faster lookups
    const schemaCompletionCache = useMemo((): SchemaCompletionCache => {
      const tableItems: SchemaCompletionCache["tableItems"] = [];
      const columnMap = new Map<string, SchemaColumnItem[]>();
      const allColumns = new Map<string, SchemaColumnItem>();

      const defaultKey = defaultContainer === undefined ? undefined : JSON.stringify(defaultContainer);
      parsedSchema.forEach((table) => {
        const tableLower = table.name.toLowerCase();
        const path = table.path;
        const container = path && path.length > 0 ? path.slice(0, -1) : undefined;
        tableItems.push({
          label: table.name,
          labelLower: tableLower,
          // Absent stays absent: the detail line says "(0 rows)" only for a measured zero (#1397).
          // `== null` so a null count from the JSON is as absent as a missing one.
          ...(table.rowCount == null ? {} : { rowCount: table.rowCount }),
          columnNames: table.columns?.map((c) => c.name).join(", ") || "",
          ...(container === undefined
            ? {}
            : {
                container,
                segment: path![path!.length - 1],
                qualify:
                  container.length > 0 &&
                  (defaultKey === undefined
                    ? capabilities?.tablesNeedContainer === true
                    : JSON.stringify(container) !== defaultKey),
                ...(capabilities?.tablesNeedContainer ? { labelQualified: true } : {}),
              }),
        });

        const tableColumns: SchemaColumnItem[] = [];
        table.columns?.forEach((col) => {
          const colItem: SchemaColumnItem = {
            label: col.name,
            labelLower: col.name.toLowerCase(),
            type: col.type,
            isPrimary: col.isPrimary || false,
            tableName: table.name,
          };
          tableColumns.push(colItem);

          // Only store first occurrence for global column suggestions
          if (!allColumns.has(col.name)) {
            allColumns.set(col.name, colItem);
          }
        });
        // A bare name belongs to the default container's table; otherwise the first one listed.
        const inDefault = defaultKey !== undefined && JSON.stringify(container) === defaultKey;
        if (inDefault || !columnMap.has(tableLower)) columnMap.set(tableLower, tableColumns);
        // Also by full path, so `dataset.table` finds this table when other datasets reuse its name.
        if (path && path.length > 1) columnMap.set(path.join(".").toLowerCase(), tableColumns);
      });

      // The served engine whose entry completion quotes names by: past the gate above, capabilities come with a type the
      // page's catalog serves.
      const engine = capabilities === undefined || !sqlTab ? null : servedEngine(engineCatalog, databaseType);
      return {
        tableItems,
        columnMap,
        allColumns,
        // An engine whose SQL forms Studio does not run (only a provider package's can name such forms) gets no quoting
        // and no container spelling, so completion writes each name as the schema spells it, as it does before the
        // capabilities answer; every generated statement for it is refused by name elsewhere.
        ...(engine === null || capabilities === undefined || generatorRefusalFor(engine, capabilities) !== null
          ? {}
          : {
              quoteSegment: (segment: string) => quoteIdentifier(segment, engine, capabilities),
              // Only an engine that spells a container segment itself has one; every other engine
              // keeps writing a qualified name segment by segment.
              containerSpelling: containerSpellingOf(engine, capabilities),
            }),
      };
    }, [parsedSchema, defaultContainer, databaseType, capabilities, sqlTab, engineCatalog]);

    // The formatter of the tab's language, from its editor language row: SQL's, the JSON one every JSON engine
    // shares, a console's, one a console the page's catalog states as data takes where a route of it takes a
    // body, or none, in which case the toolbar draws no Format button and the shortcut does nothing.
    // A provider that declares `supportsSqlFormat: false` gets none either, so its tabs show no Format button and the
    // shortcut does nothing, and so does an SQL tab whose engine's entry serves no grammar to name the formatter's
    // language from.
    const formatter =
      capabilities?.supportsSqlFormat === false || (sqlTab && sqlText === null)
        ? undefined
        : formatterForLanguage(language, declaredConsoles);

    const handleFormat = () => {
      if (!editorRef.current) return;
      const currentValue = editorRef.current.getValue();
      if (!currentValue) return;
      if (formatter === undefined) return;

      try {
        // The connection's grammar names the SQL formatter's language (one engine's keeps QUALIFY a
        // clause, SF-041); only the SQL formatter reads it.
        const formatted = formatter(currentValue, sqlText?.grammar);
        // The person is reading the place they format, so the view stays there.
        replaceTextRef.current?.(formatted, { keepView: true });
        onChange?.(formatted);
      } catch (e) {
        logger.warn("Statement formatting failed; the editor text is left as written", {
          route: "QueryEditor",
          error: e instanceof Error ? e.message : String(e),
        });
      }
    };

    const getSelectedText = () => {
      if (!editorRef.current) return "";
      const selection = editorRef.current.getSelection();
      const model = editorRef.current.getModel();
      if (!selection || !model) return "";
      return model.getValueInRange(selection);
    };

    const getSelectedRange = () => {
      const editor = editorRef.current;
      const selection = editor?.getSelection();
      const model = editor?.getModel();
      if (!editor || !selection || !model) return null;
      const withText = (editor.getSelections() ?? []).filter((each) => model.getValueInRange(each).trim() !== "");
      if (withText.length > 1) return null;
      return {
        text: model.getValueInRange(selection),
        range: textRangeOf(selection),
      };
    };

    const getEffectiveQuery = () => {
      const editorValue = editorRef.current?.getValue() || "";
      if (!editorRef.current || !monaco) return { query: editorValue, range: null };

      const model = editorRef.current.getModel();
      if (!model) return { query: editorValue, range: null };

      // The rule is `runTarget`'s, in `src/lib/sql/run-target.ts`, which the VS Code channel's `query/target` shares.
      // `selectionTarget` and `cursorTarget` read the grammar only under the `sql` editor language, so another tab's
      // rule carries none, and so does an SQL tab whose engine's entry serves none: its selection is sent as written
      // and its whole text otherwise.
      const rule = {
        editorLanguage: language,
        statementTerminator: capabilities?.statementTerminator,
        grammar: sqlText?.grammar ?? null,
      };

      // 1. A non-blank selection.
      const selection = editorRef.current.getSelection();
      if (selection) {
        const query = selectionTarget(model.getValueInRange(selection), rule);
        if (query !== null) return { query, range: selection };
      }

      // 2. No selection: the statement the cursor is in, under the `sql` editor language.
      const position = editorRef.current.getPosition();
      if (position) {
        const current = cursorTarget(model.getValue(), model.getOffsetAt(position), rule);
        if (current) {
          const startPos = model.getPositionAt(current.start);
          const endPos = model.getPositionAt(current.end);
          const range = new monaco.Range(startPos.lineNumber, startPos.column, endPos.lineNumber, endPos.column);
          return { query: current.sql, range };
        }
      }

      return { query: editorValue, range: null };
    };

    const getEffectiveTarget = () => {
      const { query, range } = getEffectiveQuery();
      const text = editorRef.current?.getModel()?.getValue();
      const place = range === null || text === undefined ? null : offsetsOf(text, textRangeOf(range));
      if (place === null || text === undefined) return { query, range: null };
      // A selection can hold more than the query that is sent of it, such as its terminator.
      const start = text.indexOf(query, place.start);
      const end = start + query.length;
      return { query, range: start === -1 || end > place.end ? null : rangeBetween(text, start, end) };
    };

    // Track active highlight timeout to prevent race conditions
    const highlightTimeoutRef = useRef<NodeJS.Timeout | null>(null);
    const activeDecorationsRef = useRef<string[]>([]);

    const flashHighlight = (range: Monaco.Range | null) => {
      if (!editorRef.current || !monaco || !range) return;

      // Clear any existing highlight first
      if (highlightTimeoutRef.current) {
        clearTimeout(highlightTimeoutRef.current);
        highlightTimeoutRef.current = null;
      }
      if (activeDecorationsRef.current.length > 0 && editorRef.current) {
        editorRef.current.deltaDecorations(activeDecorationsRef.current, []);
        activeDecorationsRef.current = [];
      }

      // Create new decoration
      const decorations = editorRef.current.deltaDecorations(
        [],
        [
          {
            range: range,
            options: {
              isWholeLine: false,
              className: "executed-query-highlight",
              inlineClassName: "executed-query-inline-highlight",
            },
          },
        ],
      );
      activeDecorationsRef.current = decorations;

      // Schedule removal with ref tracking for safe cleanup
      highlightTimeoutRef.current = setTimeout(() => {
        if (editorRef.current && activeDecorationsRef.current.length > 0) {
          editorRef.current.deltaDecorations(activeDecorationsRef.current, []);
          activeDecorationsRef.current = [];
        }
        highlightTimeoutRef.current = null;
      }, 1000);
    };

    // Cleanup highlight timeout on unmount
    useEffect(() => {
      return () => {
        if (highlightTimeoutRef.current) {
          clearTimeout(highlightTimeoutRef.current);
        }
      };
    }, []);

    useImperativeHandle(ref, () => ({
      getSelectedText,
      getSelectedRange,
      getEffectiveQuery: () => getEffectiveQuery().query,
      getEffectiveTarget,
      getValue: () => editorRef.current?.getValue() || "",
      setValue: (newValue: string) => replaceTextRef.current?.(newValue),
      replaceRange: (range: TextRange, text: string) => replacePartRef.current?.(range, text),
      focus: () => editorRef.current?.focus(),
      format: handleFormat,
    }));

    const handleCopy = () => {
      // `writeToClipboard` rather than `navigator.clipboard` directly (B43): that API is
      // absent over plain HTTP off loopback, which several distribution channels are.
      // This button carries no label of its own to flip, so a failure has to be said out
      // loud or it is not said at all. It cannot be a `CopyButton`: the text lives in the
      // editor ref, so there is no `text` prop that would still be current at click time.
      const textToCopy = getSelectedText() || editorRef.current?.getValue() || "";
      void writeToClipboard(textToCopy).then((copied) => {
        if (!copied) toast.error("Could not copy the query — select the text and copy it yourself");
      });
    };

    const handleClear = () => {
      if (editorRef.current) {
        replaceTextRef.current?.("");
        onChange?.("");
      }
    };

    // Store original console.error for cleanup
    const originalConsoleErrorRef = useRef<typeof console.error | null>(null);

    // Cleanup console.error override on unmount
    useEffect(() => {
      return () => {
        if (originalConsoleErrorRef.current) {
          console.error = originalConsoleErrorRef.current;
          originalConsoleErrorRef.current = null;
        }
      };
    }, []);

    const handleBeforeMount = (monacoInstance: typeof Monaco) => {
      // Every language Monaco does not ship, from the editor language registry, then each console and each tokenizer a
      // served package engine states as data in the page's catalog, each idempotent, so a tab of any of them highlights
      // as its own language instead of as JSON or SQL. The rows are the only input, so nothing here names a language.
      registerEditorLanguages(monacoInstance);
      registerEditorLanguages(monacoInstance, declaredConsoles);
      registerEditorLanguages(monacoInstance, declaredTokenizers);

      // Suppress Monaco's "Canceled" errors in console (with cleanup tracking)
      if (!originalConsoleErrorRef.current) {
        originalConsoleErrorRef.current = console.error;
        const originalConsoleError = console.error;
        console.error = (...args: unknown[]) => {
          const message = args[0]?.toString?.() || "";
          if (message.includes("Canceled") || message.includes("ERR Canceled")) {
            return; // Suppress Monaco cancellation errors
          }
          originalConsoleError.apply(console, args as Parameters<typeof console.error>);
        };
      }

      // Both themes come from one owner so this mount and the read-only source viewer
      // paint identically (#789).
      defineStudioThemes(monacoInstance);
    };

    // The completion source of the tab's language, from its registry row: SQL's on the connected engine's grammar row,
    // none where its entry serves none, each console language's own, a package
    // language's completion table stated as data from its tokenizer row, and the table the connected engine states
    // beside one of Studio's languages. Registered again whenever the schema context or the connection changes, and
    // taken down when the language does.
    useEffect(() => {
      if (!monaco) return;
      const disposable = registerEditorCompletions(
        monaco,
        language,
        {
          schemaCache: schemaCompletionCache,
          schemaObjects: parsedSchema,
          databaseType,
          sqlText,
          capabilities,
          labels,
        },
        declaredTokenizers,
        engineCompletions,
      );
      return () => disposable?.dispose();
    }, [
      monaco,
      language,
      schemaCompletionCache,
      parsedSchema,
      databaseType,
      sqlText,
      capabilities,
      labels,
      declaredTokenizers,
      engineCompletions,
    ]);

    // Every model change reaches here: a keystroke, and equally the writes Format, Clear
    // and the imperative setValue make, since Monaco reports those through the same
    // change event. All of them are this editor's own text, so all of them are recorded
    // before they go up, and none of them may come back down into the buffer. The one
    // exception is a step in the middle of such a write: recorded, its empty text would be
    // taken for a late echo when a parent really empties the document (#3880).
    const handleEditorChange = (val: string | undefined) => {
      if (midWriteRef.current) return;
      const newValue = val || "";
      if (onContentChange) {
        echoesRef.current.values.push(newValue);
        onContentChange(newValue);
      }
    };

    // Sync to parent on blur (when user leaves the editor)
    const handleEditorBlur = () => {
      if (editorRef.current) {
        const currentValue = editorRef.current.getValue();
        onChange?.(currentValue);
      }
    };

    const handleExecute = () => {
      // Sync current content to parent before executing
      if (editorRef.current) {
        const currentValue = editorRef.current.getValue();
        onChange?.(currentValue);
      }

      const { query, range } = getEffectiveQuery();
      flashHighlight(range);
      onExecute?.(query);
    };

    /*
      The handlers onMount hands to Monaco, read when a shortcut or a menu entry is INVOKED
      (#1085). `@monaco-editor/react` keeps `onMount` in `useRef(onMount)` and calls that first
      copy once, so a closure registered there ran with the mounting render's `language`,
      `databaseType`, `monaco` and `onChange` for as long as the editor lived, which is what #200
      found for Explain. Both shells mount the editor on an SQL tab and retype it in an effect
      once the connection's capabilities are known, so for a tab whose language is not SQL the mounting render was
      the wrong one on every page load: in both, Shift+Alt+F and "Format SQL" ran the SQL
      formatter over a metrics query (`up == 0` became `up = = 0`, and the write dropped the undo
      history then). For Cmd+Enter, after a remount under an SQL dialect, it cut an expression at a `;`
      inside its `#` comment, and on an SQL tab the same closure held the `monaco === null` of a
      fresh load, so Cmd+Enter sent the whole buffer rather than the statement at the caret. The
      execute handler reads `onExecute` the same way, so a shell that hands a new run on every
      render is the one Cmd+Enter calls.

      Refreshed after every commit and not during render, like the latest-value refs in
      `use-query-execution.ts`: every reader is a callback that runs after a commit, and the
      `useRef` initializer already holds the first render's handlers.
    */
    const latestHandlersRef = useRef({ execute: handleExecute, format: handleFormat, blur: handleEditorBlur });
    useEffect(() => {
      latestHandlersRef.current = { execute: handleExecute, format: handleFormat, blur: handleEditorBlur };
    });

    return (
      <div className="h-full w-full flex flex-col bg-canvas relative overflow-hidden group">
        {/* Dynamic Pro Toolbar - Hidden on mobile */}
        <div className="hidden md:flex items-center gap-1 px-4 py-1.5 bg-surface border-b border-hairline overflow-x-auto no-scrollbar scroll-smooth">
          {hasSelection && (
            <Button
              variant="default"
              size="sm"
              // `text-white` is the label ON a blue button, not the top of the
              // text ramp: it must stay white in the light theme too.
              className="h-7 text-xs font-medium text-white bg-brand-solid hover:bg-brand-solid-hover hover:text-white gap-2 shadow-[0_0_10px_rgba(37,99,235,0.3)] animate-in fade-in zoom-in duration-200"
              onClick={handleExecute}
            >
              <Play strokeWidth={1.5} className="w-3 h-3 fill-current" /> Run Selected
            </Button>
          )}

          {formatter !== undefined && (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 text-xs font-medium text-fg-muted hover:text-fg-bright gap-2"
              onClick={handleFormat}
              title={`Format ${formatTitleNoun(language, declaredConsoles)} (${shortcutLabel(SHORTCUTS.formatQuery)})`}
            >
              <TextAlignStart strokeWidth={1.5} className="w-3 h-3" /> Format
            </Button>
          )}

          <Button
            variant="ghost"
            size="sm"
            className="h-7 text-xs font-medium text-fg-muted hover:text-fg-bright gap-2"
            onClick={handleCopy}
          >
            <Copy strokeWidth={1.5} className="w-3 h-3" /> {hasSelection ? "Copy Sel" : "Copy"}
          </Button>

          {onAskAgent && (
            <AskAgentButton label={selectsText ? ASK_ABOUT_SELECTION : ASK_ABOUT_QUERY} onPress={onAskAgent} />
          )}

          <Button
            variant="ghost"
            size="sm"
            className="h-7 text-xs font-medium text-fg-muted hover:text-danger gap-2"
            onClick={handleClear}
          >
            <Trash2 strokeWidth={1.5} className="w-3 h-3" /> Clear
          </Button>

          <div className="h-4 w-px bg-fill" />

          <Button
            variant="ghost"
            size="sm"
            className={cn(
              "h-7 text-xs font-medium gap-2",
              showLineNumbers ? "text-fg-secondary" : "text-fg-muted hover:text-fg-bright",
            )}
            onClick={() => setLineNumbersPreference(!showLineNumbers)}
            title={showLineNumbers ? "Hide line numbers" : "Show line numbers"}
          >
            <Hash strokeWidth={1.5} className="w-3 h-3" /> Lines
          </Button>

          <div className="flex-1" />

          <div className="flex items-center gap-2 opacity-50 hover:opacity-100 transition-opacity">
            {canExplain && (
              <Button
                variant="ghost"
                size="sm"
                // The base absorbed this button's old hover value when the -500 text
                // drift collapsed amber-500 onto the token, so the hover has to step
                // up to keep any feedback of its own (#402).
                className="h-7 text-xs font-medium text-warning hover:text-warning-bright gap-2"
                onClick={onExplain}
              >
                <Zap strokeWidth={1.5} className="w-3 h-3" /> Explain
              </Button>
            )}
            <kbd className="px-1.5 py-0.5 rounded bg-raised border border-hairline text-[0.5625rem] text-fg-subtle font-mono">
              {shortcutLabel(SHORTCUTS.executeQuery)}
            </kbd>
          </div>
        </div>

        {/* min-h-0: the flex item must shrink below Monaco's rendered height, else the editor can never shrink (#94) */}
        <div className="flex-1 relative min-h-0">
          <Editor
            height="100%"
            language={language}
            theme={editorTheme}
            // `defaultValue`, not `value`: this editor owns its buffer, and the model is
            // never driven by a prop. `@monaco-editor/react`'s controlled-`value` effect
            // runs an `executeEdits` over the FULL model range whenever the prop differs
            // from the buffer, and the prop is the parent's mirror of our own text, one
            // render behind. A keystroke landing inside that window therefore made the
            // library rewrite the whole buffer with older text and snap the caret to
            // (1,1): the "typing scrambles / cursor jumps" bug (#808), easiest to hit
            // where a render is slow. Passing `defaultValue` leaves that effect at its
            // `t === void 0` early return, which makes the effect above the single place
            // an outside change can reach the model.
            defaultValue={value}
            beforeMount={handleBeforeMount}
            onChange={handleEditorChange}
            loading={
              <div className="h-full w-full bg-canvas flex items-center justify-center">
                <LoaderCircle strokeWidth={1.5} className="w-6 h-6 animate-spin text-fg-subtle" />
              </div>
            }
            onMount={(editor, monaco) => {
              editorRef.current = editor;
              const silently = (steps: () => void) => {
                midWriteRef.current = true;
                try {
                  steps();
                } finally {
                  midWriteRef.current = false;
                }
              };
              replaceTextRef.current = (text, { keepView } = { keepView: false }) =>
                replaceText(editor, monaco, text, { keepView, silently });
              replacePartRef.current = (range, text) => replacePart(editor, monaco, range, text);

              // Sync to parent when editor loses focus
              editor.onDidBlurEditorText(() => {
                latestHandlersRef.current.blur();
              });

              const selectsTextKey = editor.createContextKey<boolean>(SELECTS_TEXT_CONTEXT_KEY, false);
              editor.onDidChangeCursorSelection(() => {
                const selection = editor.getSelection();
                const isSelected = selection ? !selection.isEmpty() : false;
                const holdsText = (getSelectedRange()?.text ?? "").trim() !== "";
                setHasSelection(isSelected);
                setSelectsText(holdsText);
                selectsTextKey.set(holdsText);
                selectionChangeRef.current?.();
              });

              // Monaco's `addCommand` binds its key for every editor on the page unless a context names one
              // editor, and a key press runs the last binding that holds in the focused editor, so without a
              // context the key in any editor would run the command of the editor mounted last. This context
              // holds only while this editor has focus, as an action's keybinding does.
              const thisEditorOnly = `editorId == '${editor.getId()}'`;

              // Add custom keyboard shortcut
              editor.addCommand(
                monacoKeybinding(SHORTCUTS.executeQuery, monaco),
                () => {
                  latestHandlersRef.current.execute();
                },
                thisEditorOnly,
              );

              // Add format shortcut. Not gated by the format key: a JSON tab formats through it,
              // and on a tab with no formatter the current handleFormat returns. A command and not
              // the format action's keybinding alone for that reason: the action's precondition
              // excludes the tabs this command still formats.
              editor.addCommand(
                monacoKeybinding(SHORTCUTS.formatQuery, monaco),
                () => {
                  latestHandlersRef.current.format();
                },
                thisEditorOnly,
              );

              // Context Menu Actions
              editor.addAction({
                id: "run-query",
                label: "Run Query",
                keybindings: [monacoKeybinding(SHORTCUTS.executeQuery, monaco)],
                contextMenuGroupId: "navigation",
                contextMenuOrder: 1,
                run: () => latestHandlersRef.current.execute(),
              });

              canExplainKeyRef.current = editor.createContextKey<boolean>(
                CAN_EXPLAIN_CONTEXT_KEY,
                Boolean(explainHandlerRef.current),
              );
              editor.addAction({
                id: "explain-query",
                label: "Explain Plan",
                precondition: CAN_EXPLAIN_CONTEXT_KEY,
                contextMenuGroupId: "navigation",
                contextMenuOrder: 2,
                run: () => explainHandlerRef.current?.(),
              });

              canAskAgentKeyRef.current = editor.createContextKey<boolean>(
                CAN_ASK_AGENT_CONTEXT_KEY,
                askAgentRef.current !== undefined,
              );
              for (const [id, label, selects] of [
                ["ask-agent-selection", ASK_ABOUT_SELECTION, SELECTS_TEXT_CONTEXT_KEY],
                ["ask-agent-query", ASK_ABOUT_QUERY, `!${SELECTS_TEXT_CONTEXT_KEY}`],
              ]) {
                editor.addAction({
                  id,
                  label,
                  precondition: `${CAN_ASK_AGENT_CONTEXT_KEY} && ${selects}`,
                  contextMenuGroupId: "navigation",
                  contextMenuOrder: 3,
                  run: () => askAgentRef.current?.(),
                });
              }

              canFormatSqlKeyRef.current = editor.createContextKey<boolean>(
                CAN_FORMAT_SQL_CONTEXT_KEY,
                canFormatSqlRef.current,
              );
              editor.addAction({
                id: "format-sql",
                label: "Format SQL",
                precondition: CAN_FORMAT_SQL_CONTEXT_KEY,
                keybindings: [monacoKeybinding(SHORTCUTS.formatQuery, monaco)],
                contextMenuGroupId: "modification",
                contextMenuOrder: 1,
                run: () => latestHandlersRef.current.format(),
              });
              selectionChangeRef.current?.();
            }}
            options={getEditorOptions(showLineNumbers)}
          />
        </div>
      </div>
    );
  },
);

QueryEditor.displayName = "QueryEditor";
