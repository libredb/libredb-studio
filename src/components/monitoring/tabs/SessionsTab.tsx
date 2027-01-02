"use client";

import React, { Fragment, useState } from "react";
import { Users, Skull, Activity, Clock, LoaderCircle } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useReturnFocus } from "@/hooks/use-return-focus";
import {
  offersSessionTermination,
  type MonitoringData,
  type ActiveSessionDetails,
  type ProviderCapabilities,
  type ProviderLabels,
} from "@/lib/db/types";
import { sessionActivityFigure } from "@/lib/session-activity";
import { PanelUnavailable } from "../PanelUnavailable";
import { SessionSender, SessionSenderLine, SessionSenderNotice } from "../SessionSender";

interface SessionsTabProps {
  data: MonitoringData | null;
  loading: boolean;
  onKillSession: (pid: number | string) => Promise<boolean>;
  isAdmin?: boolean;
  /**
   * The connected provider's own labels. Absent while /api/db/provider-meta is in
   * flight, so every read of it stays optional.
   */
  labels?: ProviderLabels;
  /**
   * The connected provider's capabilities. Terminate renders only where they declare `kill`
   * (#1424), and none renders while they are undefined.
   */
  capabilities?: ProviderCapabilities;
}

export function SessionsTab({ data, loading, onKillSession, isAdmin = true, labels, capabilities }: SessionsTabProps) {
  const [killingPid, setKillingPid] = useState<number | string | null>(null);
  const [confirmKill, setConfirmKill] = useState<ActiveSessionDetails | null>(null);
  const confirmKillReturnFocus = useReturnFocus();

  if (loading && !data) {
    return <SessionsSkeleton />;
  }

  const sessions = data?.activeSessions ?? [];
  // The route refuses `kill` to a non-admin and to every engine that does not declare it (#1424).
  const offersTerminate = isAdmin && offersSessionTermination(capabilities);
  // A list in which no statement names its sender looks as if there were no such column.
  const namesSenders = sessions.some((session) => session.sender !== undefined);

  // A panel whose read failed is absent from the payload with its own message under
  // `errors`, and that is a different fact from an empty answer: rendering it as data
  // would claim a measurement the engine refused to make. The whole-dashboard error state
  // is not right either - the other panels answered - so this panel alone carries the
  // engine's own sentence. See MonitoringData in src/lib/db/types.ts.
  const sessionsUnavailable = data?.activeSessions === undefined ? data?.errors?.activeSessions : undefined;

  // The four summary cards and the card title count the same absent panel, so they read
  // N/A rather than 0 when the engine refused the question. Zero sessions IS a
  // measurement and still reads 0 - the two must not look alike.
  const count = (activity: "active" | "idle" | "idle-in-transaction" | "waiting"): string =>
    sessionActivityFigure(sessions, activity, sessionsUnavailable !== undefined);

  const activeCount = count("active");
  const idleCount = count("idle");
  const idleInTxCount = count("idle-in-transaction");
  const waitingCount = count("waiting");

  const handleKillClick = (session: ActiveSessionDetails) => {
    setConfirmKill(session);
  };

  const handleConfirmKill = async () => {
    if (!confirmKill) return;

    setKillingPid(confirmKill.pid);
    setConfirmKill(null);

    await onKillSession(confirmKill.pid);

    setKillingPid(null);
  };

  const getStateBadge = (state: string) => {
    switch (state) {
      case "active":
        return <Badge className="bg-hue-green-tint">Active</Badge>;
      case "idle":
        return <Badge variant="secondary">Idle</Badge>;
      case "idle in transaction":
        return <Badge className="bg-hue-yellow-tint">Idle in TX</Badge>;
      case "idle in transaction (aborted)":
        return <Badge variant="destructive">Aborted TX</Badge>;
      default:
        return <Badge variant="outline">{state}</Badge>;
    }
  };

  return (
    <div className="p-3 sm:p-6 space-y-4 sm:space-y-6">
      {/* Stats Cards */}
      <div className="grid grid-cols-4 gap-2 sm:gap-4">
        <Card className="p-0">
          <CardHeader className="flex flex-row items-center justify-between space-y-0 p-2 sm:p-4 pb-1 sm:pb-2">
            <CardTitle className="text-xs sm:text-xs font-medium text-muted-foreground">Active</CardTitle>
            <Activity strokeWidth={1.5} className="h-3 w-3 sm:h-4 sm:w-4 text-hue-green" />
          </CardHeader>
          <CardContent className="p-2 sm:p-4 pt-0">
            <div className="text-lg sm:text-2xl font-medium" data-testid="session-stat-active">
              {activeCount}
            </div>
          </CardContent>
        </Card>

        <Card className="p-0">
          <CardHeader className="flex flex-row items-center justify-between space-y-0 p-2 sm:p-4 pb-1 sm:pb-2">
            <CardTitle className="text-xs sm:text-xs font-medium text-muted-foreground">Idle</CardTitle>
            <Clock strokeWidth={1.5} className="h-3 w-3 sm:h-4 sm:w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent className="p-2 sm:p-4 pt-0">
            <div className="text-lg sm:text-2xl font-medium" data-testid="session-stat-idle">
              {idleCount}
            </div>
          </CardContent>
        </Card>

        <Card className="p-0">
          <CardHeader className="flex flex-row items-center justify-between space-y-0 p-2 sm:p-4 pb-1 sm:pb-2">
            <CardTitle className="text-xs sm:text-xs font-medium text-muted-foreground">In TX</CardTitle>
            <Clock
              className={`h-3 w-3 sm:h-4 sm:w-4 ${idleInTxCount !== "0" && !sessionsUnavailable ? "text-hue-yellow" : "text-muted-foreground"}`}
            />
          </CardHeader>
          <CardContent className="p-2 sm:p-4 pt-0">
            <div className="text-lg sm:text-2xl font-medium" data-testid="session-stat-in-tx">
              {idleInTxCount}
            </div>
          </CardContent>
        </Card>

        <Card className="p-0">
          <CardHeader className="flex flex-row items-center justify-between space-y-0 p-2 sm:p-4 pb-1 sm:pb-2">
            <CardTitle className="text-xs sm:text-xs font-medium text-muted-foreground">Wait</CardTitle>
            <Users
              className={`h-3 w-3 sm:h-4 sm:w-4 ${waitingCount !== "0" && !sessionsUnavailable ? "text-hue-orange" : "text-muted-foreground"}`}
            />
          </CardHeader>
          <CardContent className="p-2 sm:p-4 pt-0">
            <div className="text-lg sm:text-2xl font-medium" data-testid="session-stat-wait">
              {waitingCount}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Sessions Table */}
      <Card className="p-0">
        <CardHeader className="p-3 sm:p-4">
          <CardTitle className="text-xs sm:text-xs font-medium flex items-center gap-2">
            <Users strokeWidth={1.5} className="h-3 w-3 sm:h-4 sm:w-4" />
            {sessionsUnavailable ? "Sessions" : `Sessions (${sessions.length})`}
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0 sm:p-4 sm:pt-0">
          {sessionsUnavailable ? (
            <PanelUnavailable message={sessionsUnavailable} />
          ) : sessions.length === 0 ? (
            <div className="text-center py-8 text-muted-foreground">
              <Users strokeWidth={1.5} className="h-8 w-8 mx-auto mb-2 opacity-50" />
              {/* An engine whose offered list is something other than sessions says what an
                  empty answer means in its own words (`ProviderLabels.sessionsEmptyState`,
                  for example a warehouse's running statements). Absent label = the default
                  sentence, which is true for a list of sessions. */}
              <p className="text-xs">{labels?.sessionsEmptyState ?? "No active sessions found."}</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs w-[60px]">PID</TableHead>
                    <TableHead className="text-xs">User</TableHead>
                    <TableHead className="text-xs">State</TableHead>
                    {namesSenders && <TableHead className="text-xs hidden lg:table-cell">Sender</TableHead>}
                    <TableHead className="text-xs hidden md:table-cell">Query</TableHead>
                    <TableHead className="text-xs">Time</TableHead>
                    <TableHead className="text-xs hidden lg:table-cell">Wait</TableHead>
                    <TableHead className="text-right text-xs w-12">Act</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {sessions.map((session) => (
                    <Fragment key={session.pid}>
                      <TableRow className={session.sender && "max-lg:border-b-0"}>
                        <TableCell className="font-mono text-xs sm:text-xs py-2">{session.pid}</TableCell>
                        <TableCell className="py-2">
                          <div className="flex flex-col">
                            <span className="font-medium text-xs truncate max-w-[60px] sm:max-w-[100px]">
                              {session.user}
                            </span>
                            {session.applicationName && (
                              <span className="text-xs text-muted-foreground truncate max-w-[60px] sm:max-w-[100px] hidden sm:block">
                                {session.applicationName}
                              </span>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="py-2">{getStateBadge(session.state)}</TableCell>
                        {namesSenders && (
                          <TableCell className="hidden lg:table-cell py-2">
                            <SessionSender session={session} />
                          </TableCell>
                        )}
                        <TableCell className="font-mono text-xs hidden md:table-cell py-2">
                          <TooltipProvider>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <div className="max-w-[150px] lg:max-w-[250px] truncate cursor-help">
                                  {session.query || "-"}
                                </div>
                              </TooltipTrigger>
                              <TooltipContent side="bottom" className="max-w-lg">
                                <pre className="text-xs whitespace-pre-wrap">{session.query || "No query"}</pre>
                              </TooltipContent>
                            </Tooltip>
                          </TooltipProvider>
                        </TableCell>
                        <TableCell className="py-2">
                          <Badge
                            variant={
                              session.durationMs > 60000
                                ? "destructive"
                                : session.durationMs > 10000
                                  ? "outline"
                                  : "secondary"
                            }
                            className="text-xs sm:text-xs"
                          >
                            {session.duration}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground hidden lg:table-cell py-2">
                          {session.waitEventType ? `${session.waitEventType}` : "-"}
                        </TableCell>
                        <TableCell className="text-right py-2">
                          {offersTerminate && session.terminable !== false ? (
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-6 w-6 sm:h-8 sm:w-8 text-destructive hover:text-destructive hover:bg-destructive/10 dark:hover:bg-destructive/10"
                              onClick={() => handleKillClick(session)}
                              aria-label={`Terminate session ${session.pid}`}
                              disabled={killingPid === session.pid}
                            >
                              {killingPid === session.pid ? (
                                <LoaderCircle strokeWidth={1.5} className="h-3 w-3 sm:h-4 sm:w-4 animate-spin" />
                              ) : (
                                <Skull strokeWidth={1.5} className="h-3 w-3 sm:h-4 sm:w-4" />
                              )}
                            </Button>
                          ) : (
                            <span className="text-xs text-muted-foreground">-</span>
                          )}
                        </TableCell>
                      </TableRow>
                      {session.sender && (
                        <TableRow className="lg:hidden">
                          <TableCell colSpan={6} className="max-w-0 pt-0 pb-2">
                            <SessionSenderLine session={session} />
                          </TableCell>
                        </TableRow>
                      )}
                    </Fragment>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Confirm Kill Dialog */}
      <AlertDialog open={!!confirmKill} onOpenChange={() => setConfirmKill(null)}>
        <AlertDialogContent {...confirmKillReturnFocus}>
          <AlertDialogHeader>
            <AlertDialogTitle>Terminate Session?</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to terminate session{" "}
              <span className="font-mono font-medium">{confirmKill?.pid}</span>?
              <br />
              <br />
              User: <span className="font-medium">{confirmKill?.user}</span>
              <br />
              State: <span className="font-medium">{confirmKill?.state}</span>
              <SessionSenderNotice session={confirmKill ?? undefined} valueClassName="font-medium" />
              <br />
              <br />
              This action will forcefully end the connection and may cause data loss if the session has uncommitted
              transactions.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleConfirmKill}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Terminate
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function SessionsSkeleton() {
  return (
    <div className="p-6 space-y-6">
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        {[...Array(4)].map((_, i) => (
          <Card key={i}>
            <CardHeader className="pb-2">
              <Skeleton className="h-4 w-16" />
            </CardHeader>
            <CardContent>
              <Skeleton className="h-8 w-12" />
            </CardContent>
          </Card>
        ))}
      </div>
      <Card>
        <CardHeader>
          <Skeleton className="h-5 w-32" />
        </CardHeader>
        <CardContent>
          <div className="space-y-2">
            {[...Array(5)].map((_, i) => (
              <Skeleton key={i} className="h-12 w-full" />
            ))}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
