import React from "react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import type { ActiveSessionDetails } from "@/lib/db/types";
import { runsItsStatement, senderLabel } from "@/lib/session-activity";
import { cn } from "@/lib/utils";

interface SessionSenderProps {
  session: ActiveSessionDetails;
}

/** `children` with everything the statement's comment says behind it, one tag a line as it was written. */
function WithTags({ session, children }: SessionSenderProps & { children: React.ReactElement }) {
  const tags = session.sender?.tags.map(({ key, value }) => `${key}: ${value}`) ?? [];
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>{children}</TooltipTrigger>
        <TooltipContent side="bottom" className="max-w-lg">
          <pre className="text-xs whitespace-pre-wrap break-words">
            {[...tags, "", "Written in the statement by its sender. Not verified."].join("\n")}
          </pre>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/**
 * Who a session's statement says sent it, in a cell of its own: the name over the part. A session that does not run its
 * statement says so first, since that sender may have gone long ago. Draws nothing for a session without a sender.
 */
export function SessionSender({ session }: SessionSenderProps) {
  const { sender } = session;
  if (sender === undefined) return null;
  const isRunning = runsItsStatement(session);
  return (
    <WithTags session={session}>
      <div className="flex flex-col max-w-[180px] text-xs cursor-help">
        {!isRunning && <span className="text-muted-foreground">last statement</span>}
        {sender.name !== undefined && (
          <span className={cn("truncate", isRunning ? "font-medium" : "text-muted-foreground")}>{sender.name}</span>
        )}
        {sender.part !== undefined && <span className="truncate text-muted-foreground">{sender.part}</span>}
      </div>
    </WithTags>
  );
}

/** What a sender is said to be where no column title says it. */
function senderTitle(session: ActiveSessionDetails): string {
  return runsItsStatement(session) ? "Sender: " : "Sender of last statement: ";
}

/** The same on one line, for a row of its own under the session where the list has no room for a column. */
export function SessionSenderLine({ session }: SessionSenderProps) {
  if (session.sender === undefined) return null;
  return (
    <WithTags session={session}>
      <div className="truncate text-xs text-muted-foreground cursor-help">
        {senderTitle(session)}
        {senderLabel(session.sender)}
      </div>
    </WithTags>
  );
}

/**
 * The lines on the sender in the dialog that ends a session, behind its state; nothing for a session without one.
 * Anybody who can send a statement can write any name into it, and a pool gives one session to several senders in turn,
 * so the dialog says both before the session is ended.
 */
export function SessionSenderNotice({
  session,
  valueClassName,
}: {
  session: ActiveSessionDetails | undefined;
  valueClassName: string;
}) {
  if (session?.sender === undefined) return null;
  return (
    <>
      <br />
      {senderTitle(session)}
      <span className={cn("break-words", valueClassName)}>{senderLabel(session.sender)}</span>
      {session.applicationName && (
        <>
          <br />
          Application name: <span className={cn("break-words", valueClassName)}>{session.applicationName}</span>
        </>
      )}
      <br />
      The statement names its sender itself, and this is not verified. The session may run another statement by now.
    </>
  );
}
