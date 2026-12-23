"use client";

import { type Ref, type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useStableCallback } from "@/hooks/use-stable-callback";
import type { useToast } from "@/hooks/use-toast";
import {
  attachFailedQuery,
  type Attaching,
  attachObject,
  attachPlanned,
  attachResult,
  type SelectedText,
  type TabText,
} from "@/lib/agent/attach";
import type { AgentEntry } from "@/lib/agent/entry-points";
import type { ClientCatalog, ClientEngine } from "@/lib/catalog/client-catalog";
import { clientFenceTags } from "@/lib/catalog/client-fence-tags";
import { lineCommentMarks } from "@/lib/catalog/editor-facts";
import type { DatabaseObject } from "@/lib/db/types";
import type { TextRange } from "@/lib/editor/text-range";
import type { QueryTab } from "@/lib/types";
import type { AgentPanelHandle } from "./AgentPanel";
import { alreadyThere, changedSince, NOTHING_ATTACHED, replaced } from "./copy";
import { EditorDesk, type ReplaceOutcome } from "./editor-desk";

/** What this needs of the mounted query editor (`QueryEditorRef`). */
interface MountedEditor {
  readonly getSelectedRange: () => SelectedText | null;
  readonly getValue: () => string;
  readonly replaceRange: (range: TextRange, text: string) => void;
  readonly focus: () => void;
}

interface EntriesState {
  /** Whether the agent can be asked about the open connection. Without it there is no entry at all. */
  readonly offered: boolean;
  readonly tabs: readonly QueryTab[];
  readonly currentTab: QueryTab;
  readonly engine: ClientEngine | null;
  readonly catalog: ClientCatalog;
  readonly editor: RefObject<MountedEditor | null>;
  readonly toast: ReturnType<typeof useToast>["toast"];
  /** Opens the panel where it is a sheet. */
  readonly show: () => void;
  /** Makes a tab the one in front, with the editor in view. */
  readonly bringToFront: (tabId: string) => void;
}

/** The controls of Studio that lead to the agent. One that has nothing to be about, or no agent, is undefined. */
export interface AgentEntries {
  /** The selection, or the whole tab. */
  readonly askAboutEditor?: () => void;
  readonly askAboutTab?: () => void;
  readonly ask?: () => void;
  readonly fixError?: () => void;
  readonly makeFaster?: () => void;
  readonly askAboutResult?: () => void;
  readonly askAboutObject?: (object: DatabaseObject, objectKind: string) => void;
  readonly desk: EditorDesk;
  readonly panel: Ref<AgentPanelHandle>;
  /** How often the box was asked for, which then gets the focus. */
  readonly asks: number;
}

const textOf = ({ id, name, query }: QueryTab): TabText => ({ id, name, text: query });
const isQueryTab = ({ source }: QueryTab): boolean => source === undefined;

const SAID: Readonly<Record<ReplaceOutcome, (tab: string) => string>> = {
  replaced,
  same: alreadyThere,
  changed: changedSince,
};

/**
 * What leads from Studio's surfaces into the conversation, and from an answer back into the editor (#3892). What is
 * attached is read at the press, and every function keeps its identity, because the surfaces it reaches are memoized.
 */
export function useAgentEntries({
  offered,
  tabs,
  currentTab,
  engine,
  catalog,
  editor,
  toast,
  show,
  bringToFront,
}: EntriesState): AgentEntries {
  const panel = useRef<AgentPanelHandle>(null);
  const [asks, setAsks] = useState(0);

  const enter = useStableCallback((entry: AgentEntry, attaching: Attaching) => {
    const refusal =
      attaching !== null && "refusal" in attaching
        ? attaching.refusal
        : (panel.current?.ask(entry, attaching?.attachment ?? null) ?? null);
    if (refusal !== null) toast({ title: NOTHING_ATTACHED, description: refusal, variant: "destructive" });
    show();
    setAsks((count) => count + 1);
  });

  const front = useStableCallback((tabId: string) => flushSync(() => bringToFront(tabId)));
  const onReplaced = useStableCallback((outcome: ReplaceOutcome, tab: string) => {
    toast({
      title: SAID[outcome](tab),
      ...(outcome === "changed" ? { variant: "destructive" } : {}),
    });
    // The button that was pressed is gone once the text has changed, and Undo is the editor's.
    if (outcome !== "changed") editor.current?.focus();
  });
  const [desk] = useState(
    () =>
      new EditorDesk({
        selection: () => editor.current?.getSelectedRange() ?? null,
        value: () => editor.current?.getValue() ?? "",
        replaceRange: (range, text) => editor.current?.replaceRange(range, text),
        bringToFront: front,
        onReplaced,
      }),
  );
  const language = useMemo(
    () => (engine === null ? null : { fenceTags: clientFenceTags(catalog), commentMarks: lineCommentMarks(engine) }),
    [engine, catalog],
  );
  useEffect(() => {
    desk.use({
      tabs: tabs.filter(isQueryTab).map(textOf),
      front: isQueryTab(currentTab) ? textOf(currentTab) : null,
      language,
    });
  }, [desk, tabs, currentTab, language]);

  const { failedRun, explainedRun, resultQuery } = currentTab;
  const askAboutEditor = useStableCallback(() => enter("ask", desk.attach()));
  const askAboutTab = useStableCallback(() => enter("ask", desk.attachTab()));
  const ask = useStableCallback(() => enter("ask", null));
  const fixError = useStableCallback(() => {
    if (failedRun !== undefined) enter("fix-error", attachFailedQuery(textOf(currentTab), failedRun));
  });
  const makeFaster = useStableCallback(() => {
    if (explainedRun !== undefined) enter("make-faster", attachPlanned(textOf(currentTab), explainedRun));
  });
  const askAboutResult = useStableCallback(() => {
    if (resultQuery !== undefined) enter("ask", attachResult(textOf(currentTab), resultQuery));
  });
  const askAboutObject = useStableCallback((object: DatabaseObject, objectKind: string) =>
    enter("ask", attachObject(object.path, objectKind)),
  );

  if (!offered) return { desk, panel, asks };
  return {
    askAboutEditor,
    askAboutTab,
    ask,
    ...(failedRun === undefined ? {} : { fixError }),
    ...(explainedRun === undefined ? {} : { makeFaster }),
    ...(resultQuery === undefined ? {} : { askAboutResult }),
    askAboutObject,
    desk,
    panel,
    asks,
  };
}
