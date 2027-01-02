"use client";

import { useCallback, useRef } from "react";
import { requestEngines } from "@/components/admin/engines/engines-request";
import { lineOf } from "@/components/engines-not-in-use/adding-model";
import { notAddableText, OUT_OF_DATE, runningText, waitsText } from "@/components/engines-not-in-use/adding-texts";
import { useEngineCatalog } from "@/hooks/use-client-catalog";
import { useToast } from "@/hooks/use-toast";
import { engineRefusal } from "@/lib/catalog/client-catalog";
import { unavailableConnectionNotice } from "@/lib/connection-availability";
import { notInUseFact } from "@/lib/db/type-id-sentences";
import type { DatabaseConnection } from "@/lib/types";

type Select = (connection: DatabaseConnection) => boolean;

/** How long a refused pick waits for what the server says of its engine; after that it says what the page knows. */
const ANSWER_MS = 2_000;

/** One notice at a time: a second pick replaces what the first one said. */
const PICK_TOAST = "engine-not-in-use";

/** `select` as the lists call it: an administrator who picks a connection of an engine not in use is offered to add it. */
export function useConnectionPick({
  select,
  isAdmin,
  onAddEngine,
}: {
  readonly select: Select;
  readonly isAdmin: boolean;
  /** Opens the connection dialog at the engine named; absent where no connection can be made. */
  readonly onAddEngine: ((name: string) => void) | undefined;
}): Select {
  const engineCatalog = useEngineCatalog();
  const { toast } = useToast();
  const picks = useRef(0);
  return useCallback(
    (connection) => {
      picks.current += 1;
      const pick = picks.current;
      const refusal = engineRefusal(engineCatalog, connection.type);
      if (refusal?.reason !== "not-in-use" || !isAdmin) return select(connection);
      void (async () => {
        const read = await requestEngines({ signal: AbortSignal.timeout(ANSWER_MS) });
        if (pick !== picks.current) return;
        const say = (
          sentence: string,
          more: { title?: string; action?: { label: string; onClick: () => void } } = {},
        ) =>
          toast({
            ...unavailableConnectionNotice(connection, { ...refusal, sentence }),
            variant: "destructive",
            id: PICK_TOAST,
            ...more,
          });
        if (!read.ok) return say(refusal.sentence);
        const { access } = read.body;
        const line = lineOf(read.body, refusal.typeId);
        const fact = notInUseFact(refusal.name);
        if (line.kind === "waits") return say(waitsText(line.names));
        if (line.kind === "running") return say(runningText(refusal.name), { title: OUT_OF_DATE });
        if (!access.writable) return say(`${fact} ${notAddableText(access, read.body)}`);
        if (line.kind === "none" || onAddEngine === undefined) return say(refusal.sentence);
        return say(fact, { action: { label: "Add engine", onClick: () => onAddEngine(refusal.name) } });
      })();
      return false;
    },
    [engineCatalog, select, isAdmin, onAddEngine, toast],
  );
}
