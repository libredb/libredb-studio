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
import { agentTarget, type AgentTarget, connectionOfId } from "./agent-target";
import type { ConversationStore } from "./conversation-store";
import type { ConversationPlace } from "./conversation-wire";
import type { TurnReading } from "./fold-turn";
import type { AgentSheet } from "./PanelFrame";
import { ResultRows } from "./result-rows";
import { useConversation } from "./use-conversation";

interface ShellState {
  /** Whether this server answers questions at all. */
  readonly enabled: boolean;
  readonly person: string | null;
  readonly connection: DatabaseConnection | null;
  /** How the server knows the open connection, or why it does not. */
  readonly resolved: AgentRunConnection | null;
  readonly catalog: string | undefined;
  readonly connections: readonly DatabaseConnection[];
  readonly engineCatalog: ClientCatalog;
  readonly saveOwnConnections: () => Promise<StorageFlushResult>;
  /** The person's masking rules as they are at the call. */
  readonly readMasking: () => MaskingRules;
}

export interface AgentShell {
  readonly conversation: ConversationStore;
  readonly rows: ResultRows;
  readonly target: AgentTarget | null;
  readonly place: ConversationPlace | null;
  readonly nameOf: (connectionId: string) => string | null;
  /** What a question here asks for of the values of columns, null for none. */
  readonly columnValues: () => AgentColumnValuesRequest | null;
  /** The panel under 768 px. Beside the editor it is always open. */
  readonly sheet: AgentSheet;
  /** Opens the panel where it is a sheet. */
  readonly show: () => void;
}

/** What the shell holds for the agent above both of the panel's places, so that a change of width loses nothing. */
export function useAgentShell({
  enabled,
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
  const target = useMemo(() => agentTarget(connection, resolved, engineCatalog), [connection, resolved, engineCatalog]);
  const connectionId = enabled && target !== null && target.engine !== null ? (resolved?.id ?? null) : null;
  const place = useMemo(
    () => (connectionId === null ? null : { connectionId, ...catalogField(catalog) }),
    [connectionId, catalog],
  );
  const readingOf = useCallback(
    (id: string): TurnReading => {
      const engine = engineOf(engineCatalog, connectionOfId(connections, id)?.type);
      if (engine === null) return {};
      const words = engine.agentRail?.readings;
      return {
        ...(words === undefined ? {} : { words }),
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
      () => ({ person, place, saveOwnConnections, columnValues, readingOf }),
      [person, place, saveOwnConnections, columnValues, readingOf],
    ),
  );
  const nameOf = useCallback((id: string) => connectionOfId(connections, id)?.name ?? null, [connections]);

  const isMobile = useIsMobile();
  const [open, setOpen] = useState(false);
  // A sheet that is open while the window grows is over: the panel stands beside the editor then.
  useEffect(() => {
    if (!isMobile) return;
    return () => setOpen(false);
  }, [isMobile]);
  const sheet = useMemo(() => ({ open: open && isMobile, onOpenChange: setOpen }), [open, isMobile]);
  const show = useCallback(() => setOpen(isMobile), [isMobile]);

  return { conversation, rows, target, place, nameOf, columnValues, sheet, show };
}
