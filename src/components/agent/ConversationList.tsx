import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { AgentConversationItem } from "@/lib/agent/conversations";
import { AGENT_HISTORY_MAX_CONVERSATIONS } from "@/lib/agent/execution-policy";
import { type ConversationPage, listConversations } from "./conversation-wire";
import { BUTTONS, conversationLine, dayName, HISTORY } from "./copy";
import { ACTIONS, describeFailure } from "./failure-copy";
import type { AgentTurnFailure } from "./turn";
import { useNow } from "./use-now";

const MARKS: Partial<Readonly<Record<string, string>>> = { working: HISTORY.working, failed: HISTORY.failed };

const timeOf = (atMs: number): string =>
  new Date(atMs).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

const NOTHING: ConversationPage = { conversations: [], nextCursor: null };

/** The person's conversations by day, newest first. Pressing one opens it in the panel. */
export function ConversationList({
  nameOf,
  onOpen,
  onEscape,
}: {
  /** What a connection is called, null for one that is no longer here. */
  readonly nameOf: (connectionId: string) => string | null;
  /** Opens a conversation, and answers why it cannot be opened, or null. */
  readonly onOpen: (id: string, signal: AbortSignal) => Promise<AgentTurnFailure | null>;
  readonly onEscape: () => void;
}) {
  const [page, setPage] = useState(NOTHING);
  const [reading, setReading] = useState(true);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [notOpened, setNotOpened] = useState<{ readonly id: string; readonly sentence: string } | null>(null);
  const [words, setWords] = useState("");
  const list = useRef<HTMLDivElement>(null);
  /** The one asked for last, so that a slow answer does not take the place of a later one. */
  const asked = useRef<AbortController | null>(null);
  const [request, setRequest] = useState<{ readonly cursor: string | null }>({ cursor: null });

  useEffect(() => {
    const controller = new AbortController();
    listConversations(request.cursor, controller.signal).then(
      (answer) => {
        if (controller.signal.aborted) return;
        setReading(false);
        if ("refusal" in answer) {
          const { cause, sentence } = answer.refusal;
          const said =
            cause === "session-ended" ? describeFailure(answer.refusal, { connection: "", model: "" }) : null;
          setRefusal(said?.sentence ?? sentence ?? HISTORY.unread);
          return;
        }
        const { conversations, nextCursor } = answer.value;
        setPage((before) => {
          const known = new Set(before.conversations.map(({ id }) => id));
          return {
            conversations: [...before.conversations, ...conversations.filter(({ id }) => !known.has(id))],
            nextCursor,
          };
        });
      },
      // Aborted: the list was left.
      () => {},
    );
    return () => controller.abort();
  }, [request]);
  useEffect(() => () => asked.current?.abort(), []);
  useEffect(() => {
    const element = list.current;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") onEscape();
    };
    element?.addEventListener("keydown", onKeyDown);
    return () => element?.removeEventListener("keydown", onKeyDown);
  }, [onEscape]);

  const read = (cursor: string | null): void => {
    if (reading) return;
    setReading(true);
    setRefusal(null);
    setRequest({ cursor });
  };

  const open = async (id: string): Promise<void> => {
    asked.current?.abort();
    const controller = new AbortController();
    asked.current = controller;
    setNotOpened(null);
    const failure = await onOpen(id, controller.signal).catch(() => null);
    if (failure === null || controller.signal.aborted) return;
    const { sentence } = describeFailure(failure, { connection: "", model: "" });
    setNotOpened({ id, sentence: failure.cause === "conversation-gone" ? HISTORY.gone : sentence });
  };

  const { conversations, nextCursor } = page;
  const nowMs = useNow(60_000);
  const days = useMemo(() => {
    const sought = words.trim().toLocaleLowerCase();
    const found = conversations.filter(({ question }) => question.toLocaleLowerCase().includes(sought));
    const byDay = new Map<string, AgentConversationItem[]>();
    for (const item of found) {
      const day = dayName(item.updatedAtMs, nowMs);
      byDay.set(day, [...(byDay.get(day) ?? []), item]);
    }
    return [...byDay];
  }, [conversations, words, nowMs]);

  return (
    <div ref={list} className="flex min-h-0 flex-1 flex-col" data-testid="agent-conversations">
      <div className="px-3 py-2">
        <Input
          autoFocus
          type="search"
          aria-label={HISTORY.find}
          placeholder={HISTORY.find}
          value={words}
          onChange={(event) => setWords(event.target.value)}
          className="h-8 px-2.5"
        />
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 pb-3">
        {days.map(([day, items]) => (
          <section key={day} aria-label={day}>
            <h3 className="px-2 pb-1 text-xs text-fg-tertiary">{day}</h3>
            <ul>
              {items.map((item) => (
                <Item
                  key={item.id}
                  item={item}
                  connection={nameOf(item.connectionId) ?? HISTORY.connectionGone}
                  refused={notOpened?.id === item.id ? notOpened.sentence : null}
                  onOpen={() => void open(item.id)}
                />
              ))}
            </ul>
          </section>
        ))}
        <div className="space-y-1.5 px-2 text-xs text-fg-secondary">
          <output className="block">
            {reading
              ? HISTORY.reading
              : refusal === null && days.length === 0 && (conversations.length === 0 ? HISTORY.empty : HISTORY.noMatch)}
          </output>
          {refusal !== null && (
            <>
              <p role="alert">{refusal}</p>
              <ListButton label={ACTIONS["check-again"]} onPress={() => read(request.cursor)} />
            </>
          )}
          {refusal === null && !reading && nextCursor !== null && (
            <ListButton label={BUTTONS.showOlder} onPress={() => read(nextCursor)} />
          )}
          {nextCursor === null && conversations.length >= AGENT_HISTORY_MAX_CONVERSATIONS && <p>{HISTORY.older}</p>}
        </div>
      </div>
    </div>
  );
}

function ListButton({ label, onPress }: { readonly label: string; readonly onPress: () => void }) {
  return (
    <Button type="button" variant="outline" size="sm" className="h-7 px-2.5 text-xs" onClick={onPress}>
      {label}
    </Button>
  );
}

function Item({
  item: { question, questionCount, updatedAtMs, state },
  connection,
  refused,
  onOpen,
}: {
  readonly item: AgentConversationItem;
  readonly connection: string;
  readonly refused: string | null;
  readonly onOpen: () => void;
}) {
  const mark = MARKS[state];
  return (
    <li>
      <button type="button" onClick={onOpen} className="w-full rounded-md px-2 py-1.5 text-left hover:bg-fill">
        <span className="flex items-start justify-between gap-2">
          <span className="line-clamp-2 min-w-0 break-words text-sm text-fg">{question}</span>
          {mark !== undefined && <span className="shrink-0 pt-0.5 text-xs text-fg-secondary">{mark}</span>}
        </span>
        <span className="block truncate text-xs text-fg-tertiary">
          {conversationLine(connection, questionCount, timeOf(updatedAtMs))}
        </span>
      </button>
      {refused !== null && (
        <p role="alert" className="px-2 pb-1.5 text-xs text-fg-secondary">
          {refused}
        </p>
      )}
    </li>
  );
}
