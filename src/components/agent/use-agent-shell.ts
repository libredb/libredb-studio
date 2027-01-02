"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { type AgentRunConnection, catalogField } from "@/hooks/use-connection-payload";
import type { StorageFlushResult } from "@/hooks/use-storage-sync";
import { useIsMobile } from "@/hooks/use-mobile";
import { columnValuesOf, type MaskingRules } from "@/lib/agent/column-values-masking";
import type { AgentColumnValuesRequest } from "@/lib/agent/column-values-request";
import { railLanguageOf } from "@/lib/agent/posture";
import { readStatementTables } from "@/lib/agent/statement-tables";
import { type ClientCatalog, engineOf } from "@/lib/catalog/client-catalog";
import type { DatabaseConnection } from "@/lib/types";
import { agentTarget, type AgentTarget, connectionOfId, serverIdOf } from "./agent-target";
import type { ConversationStore } from "./conversation-store";
import type { ConversationPlace } from "./conversation-wire";
import type { TurnReading } from "./fold-turn";
import type { AgentSheet } from "./PanelFrame";
import { ResultRows } from "./result-rows";
import { type AgentSide, useAgentSide } from "./use-agent-side";
import { useConversation } from "./use-conversation";

interface ShellState {
  /** Whether this server answers questions at all. */
  readonly enabled: boolean;
  /** Whether it has no model yet, which an administrator is told in the panel's place. */
  readonly lacksModel: boolean;
  readonly person: string | null;
  readonly connection: DatabaseConnection | null;
  /** How the server knows the open connection, or why it does not. */
  readonly resolved: AgentRunConnection | null;
  readonly catalog: string | undefined;
  readonly connections: readonly DatabaseConnection[];
  readonly engineCatalog: ClientCatalog;
  readonly saveOwnConnections: (connectionId: string) => Promise<StorageFlushResult>;
  /** The person's masking rules as they are at the call. */
  readonly readMasking: () => MaskingRules;
}

export interface AgentShell {
  readonly conversation: ConversationStore;
  readonly rows: ResultRows;
  readonly target: AgentTarget | null;
  /** The open database, null while there is none that the server knows. */
  readonly open: ConversationPlace | null;
  /** The open database where something can be asked, null otherwise. */
  readonly place: ConversationPlace | null;
  readonly nameOf: (connectionId: string) => string | null;
  /** What a question here asks for of the values of columns, null for none. */
  readonly columnValues: () => AgentColumnValuesRequest | null;
  /** The panel under 768 px. */
  readonly sheet: AgentSheet;
  /** The panel beside the editor. */
  readonly side: AgentSide;
  /** Opens the panel where it is, closed or hidden. */
  readonly show: () => void;
}

/** What the shell holds for the agent above both of the panel's places, so that a change of width loses nothing. */
export function useAgentShell({
  enabled,
  lacksModel,
  person,
  connection,
  resolved,
  catalog,
  connections,
  engineCatalog,
  saveOwnConnections,
  readMasking,
}: ShellState): AgentShell {
  const [rows] = useState(() => new ResultRows());
  const target = useMemo(
    () => agentTarget(connection, resolved, engineCatalog, catalog),
    [connection, resolved, engineCatalog, catalog],
  );
  const connectionId = enabled && connection !== null && resolved !== null ? serverIdOf(connection, resolved) : null;
  const open = useMemo(
    () => (connectionId === null ? null : { connectionId, ...catalogField(catalog) }),
    [connectionId, catalog],
  );
  const asks = target !== null && target.engine !== null && resolved !== null && resolved.id !== null;
  const place = asks ? open : null;
  const containerLevels = target?.engine?.agentContainers?.levels.length ?? 0;
  const readingOf = useCallback(
    (id: string): TurnReading => {
      const engine = engineOf(engineCatalog, connectionOfId(connections, id)?.type);
      if (engine === null) return {};
      const words = engine.agentRail?.readings;
      return {
        ...(words === undefined ? {} : { words }),
        ...(engine.agentContainers === null ? {} : { levels: engine.agentContainers.levels }),
        // A language declared as data has no reader of the tables its queries name.
        ...(railLanguageOf(engine)?.module === "sql" ? { tablesOf: readStatementTables } : {}),
      };
    },
    [engineCatalog, connections],
  );
  const sendsColumnValues = connection?.agentColumnValues === true;
  const columnValues = useCallback(() => {
    if (!sendsColumnValues) return null;
    const answer = columnValuesOf(readMasking());
    return "request" in answer ? answer.request : null;
  }, [sendsColumnValues, readMasking]);
  const conversation = useConversation(
    useMemo(
      () => ({ person, place: open, asks, saveOwnConnections, columnValues, containerLevels, readingOf }),
      [person, open, asks, saveOwnConnections, columnValues, containerLevels, readingOf],
    ),
  );
  const nameOf = useCallback((id: string) => connectionOfId(connections, id)?.name ?? null, [connections]);

  const isMobile = useIsMobile();
  const [isSheetOpen, setSheetOpen] = useState(false);
  // A sheet that is open while the window grows is over: the panel stands beside the editor then.
  useEffect(() => {
    if (!isMobile) return;
    return () => setSheetOpen(false);
  }, [isMobile]);
  const sheet = useMemo(() => ({ open: isSheetOpen && isMobile, onOpenChange: setSheetOpen }), [isSheetOpen, isMobile]);
  const side = useAgentSide(lacksModel);
  const { onHiddenChange } = side;
  const show = useCallback(() => {
    if (isMobile) setSheetOpen(true);
    else onHiddenChange(false);
  }, [isMobile, onHiddenChange]);

  return { conversation, rows, target, open, place, nameOf, columnValues, sheet, side, show };
}
