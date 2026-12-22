"use client";

import { appFetch } from "@/lib/config/base-path";
import { useState, useCallback, useRef } from "react";
import type { DatabaseConnection } from "@/lib/types";
import { useToast } from "@/hooks/use-toast";
import { ApiErrorCode } from "@/lib/api/error-codes";
import { NO_ACTIVE_TRANSACTION } from "@/lib/db/errors";
import { buildConnectionPayload, catalogField } from "./use-connection-payload";

/**
 * Whether a refused answer of `POST /api/db/transaction` says the transaction the editor holds is gone: a 409
 * TRANSACTION_CREDENTIAL_CHANGED, after which Studio rolled it back because the caller's access changed
 * (docs/GOVERNANCE.md#per-user-providers), or a 400 QUERY_ERROR whose sentence is `NO_ACTIVE_TRANSACTION`, which the
 * provider answers after it rolled the transaction back on its own five-minute timer and the route answers under
 * governance for a caller who owns no transaction there, or a 503 TRANSACTION_LOST, after which the provider holds no
 * transaction because the database session it ran on ended. No other refusal says so by its code: whether a COMMIT or
 * ROLLBACK that failed ended the transaction is the answer's `inTransaction`, which `handleTransaction` reads.
 */
export function transactionGone(answer: { code?: unknown; error?: unknown }): boolean {
  return (
    answer.code === ApiErrorCode.TRANSACTION_CREDENTIAL_CHANGED ||
    answer.code === ApiErrorCode.TRANSACTION_LOST ||
    (answer.code === ApiErrorCode.QUERY_ERROR && answer.error === NO_ACTIVE_TRANSACTION)
  );
}

interface UseTransactionControlParams {
  activeConnection: DatabaseConnection | null;
  /** A server-level connection's active database (#1530), locked while a transaction is open. */
  catalog?: string;
}

export function useTransactionControl({ activeConnection, catalog }: UseTransactionControlParams) {
  const [transactionActive, setTransactionActive] = useState(false);
  const [playgroundMode, setPlaygroundMode] = useState(false);
  // The server answered BEGIN without reporting any transaction state (`stateReported: false`
  // from the route), so nothing Studio reads can confirm what a ROLLBACK discarded.
  const [stateUnreported, setStateUnreported] = useState(false);
  const { toast } = useToast();
  // How many transactions the BEGIN button has opened, which tells the one open now from one opened before it.
  const begunRef = useRef(0);

  const handleTransaction = useCallback(
    async (action: "begin" | "commit" | "rollback") => {
      if (!activeConnection) return;
      // A COMMIT or ROLLBACK ends only the transaction it was pressed in. By the time it is answered the user may have
      // begun another one, on another connection or in another database of this one, and that one is still open.
      const pressedIn = begunRef.current;
      const begunSince = () => begunRef.current !== pressedIn;

      try {
        const res = await appFetch("/api/db/transaction", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...buildConnectionPayload(activeConnection),
            ...catalogField(catalog),
            action,
          }),
        });

        const data = await res.json();
        if (!res.ok) {
          // A COMMIT or ROLLBACK that fails can end the transaction all the same: an engine rolls back a transaction
          // whose COMMIT it refuses, as for a deferred constraint. `inTransaction: false` is the state the server read
          // after the failure. The title says it, since the engine's sentence often names only the cause and what runs
          // next is saved on its own.
          const ended = !begunSince() && (data.inTransaction === false || transactionGone(data));
          if (ended) setTransactionActive(false);
          toast({
            title: ended ? "Transaction Ended" : "Transaction Error",
            description: data.error,
            variant: "destructive",
          });
          return;
        }

        if (action === "begin") {
          const unreported = data.stateReported === false;
          begunRef.current += 1;
          setTransactionActive(true);
          setStateUnreported(unreported);
          toast({
            title: "Transaction Started",
            description: unreported
              ? "BEGIN sent. This server does not report transaction state, so Studio cannot verify that the transaction is open or notice a statement that ends it. Queries run on this connection until you COMMIT or ROLLBACK."
              : "BEGIN — all queries will run in this transaction until you COMMIT or ROLLBACK.",
          });
        } else if (action === "commit") {
          if (!begunSince()) setTransactionActive(false);
          toast(
            stateUnreported
              ? {
                  title: "Commit Sent",
                  description: "This server does not report transaction state, so Studio cannot verify what was saved.",
                }
              : { title: "Transaction Committed", description: "All changes have been saved." },
          );
        } else if (action === "rollback") {
          if (!begunSince()) setTransactionActive(false);
          toast(
            stateUnreported
              ? {
                  title: "Rollback Sent",
                  description:
                    "This server does not report transaction state, so Studio cannot verify what was discarded.",
                }
              : { title: "Transaction Rolled Back", description: "All changes have been discarded." },
          );
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : "Unknown error";
        toast({ title: "Transaction Error", description: msg, variant: "destructive" });
      }
    },
    [activeConnection, toast, stateUnreported, catalog],
  );

  const resetTransactionState = useCallback(() => {
    setTransactionActive(false);
    setPlaygroundMode(false);
    setStateUnreported(false);
  }, []);

  // The server ended the transaction itself (a COMMIT typed in it, or a statement the engine
  // commits implicitly), so there is nothing left for COMMIT or ROLLBACK to act on.
  const markTransactionEnded = useCallback(() => setTransactionActive(false), []);

  // A migration's transaction Studio could not roll back is this user's to end, like one BEGIN opened.
  const markTransactionOpened = useCallback(() => {
    begunRef.current += 1;
    setTransactionActive(true);
    setStateUnreported(false);
  }, []);

  return {
    transactionActive,
    playgroundMode,
    setPlaygroundMode,
    handleTransaction,
    resetTransactionState,
    markTransactionEnded,
    markTransactionOpened,
  };
}
