import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { AgentConversationItem } from "@/lib/agent/conversations";
import { AGENT_HISTORY_MAX_CONVERSATIONS } from "@/lib/agent/execution-policy";
import {
  type ConversationPage,
  type ConversationPlace,
  listConversations,
  sentenceOf,
  type WantedConversations,
} from "./conversation-wire";
import { BUTTONS, conversationLine, dayName, HISTORY, placeName } from "./copy";
import { ACTIONS, describeFailure } from "./failure-copy";
import type { AgentTurnFailure } from "./turn-types";
import { useNow } from "./use-now";

const MARKS: Partial<Readonly<Record<string, string>>> = { working: HISTORY.working, failed: HISTORY.failed };

const timeOf = (atMs: number): string =>
  new Date(atMs).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

const NOTHING: ConversationPage = { conversations: [], nextCursor: null };

interface ListProps {
  /** The open database and its name, null where none is open that the server knows. */
  readonly open: { readonly place: ConversationPlace; readonly name: string } | null;
  /** What a connection is called, null for one that is no longer here. */
  readonly nameOf: (connectionId: string) => string | null;
  /** Opens a conversation, and answers why it cannot be opened, or null. */
  readonly onOpen: (id: string, signal: AbortSignal) => Promise<AgentTurnFailure | null>;
}

/**
 * The person's conversations by day, newest first: those about the open database, then those about the others. Pressing
 * one opens it in the panel.
 */
export function ConversationList({ open, nameOf, onOpen }: ListProps) {
  const [words, setWords] = useState("");
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="agent-conversations">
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
      <Groups
        // Another open database has other groups, and gives up an opening that is still on its way.
        key={open === null ? "" : JSON.stringify([open.place.connectionId, open.place.catalog])}
        sought={words.trim().toLocaleLowerCase()}
        open={open}
        nameOf={nameOf}
        onOpen={onOpen}
      />
    </div>
  );
}

/** One reading of the list, a page at a time, for as long as the component lives. */
function useReading(first: WantedConversations | null) {
  const [wanted] = useState(first);
  const [page, setPage] = useState(NOTHING);
  const [reading, setReading] = useState(wanted !== null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [request, setRequest] = useState<{ readonly cursor: string | null }>({ cursor: null });

  useEffect(() => {
    if (wanted === null) return;
    const controller = new AbortController();
    listConversations(wanted, request.cursor, controller.signal).then(
      (answer) => {
        if (controller.signal.aborted) return;
        setReading(false);
        if ("refusal" in answer) {
          setRefusal(sentenceOf(answer.refusal) ?? HISTORY.unread);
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
  }, [wanted, request]);

  const read = (cursor: string | null): void => {
    if (reading) return;
    setReading(true);
    setRefusal(null);
    setRequest({ cursor });
  };
  const { conversations, nextCursor } = page;
  return {
    conversations,
    reading,
    refusal,
    /** Reads what was refused again. */
    again: () => read(request.cursor),
    /** Reads the next page. Undefined while there is none to ask for. */
    showOlder: nextCursor === null || reading || refusal !== null ? undefined : () => read(nextCursor),
    isCut: nextCursor === null && conversations.length >= AGENT_HISTORY_MAX_CONVERSATIONS,
  };
}

type Reading = ReturnType<typeof useReading>;

function Groups({ sought, open, nameOf, onOpen }: ListProps & { readonly sought: string }) {
  const here = useReading(open === null ? "all" : { place: open.place, others: false });
  const others = useReading(open === null ? null : { place: open.place, others: true });
  const [notOpened, setNotOpened] = useState<{ readonly id: string; readonly sentence: string } | null>(null);
  /** The one asked for last, so that a slow answer does not take the place of a later one. */
  const asked = useRef<AbortController | null>(null);
  useEffect(() => () => asked.current?.abort(), []);

  const press = async (id: string): Promise<void> => {
    asked.current?.abort();
    const controller = new AbortController();
    asked.current = controller;
    setNotOpened(null);
    const failure = await onOpen(id, controller.signal).catch(() => null);
    if (failure === null || controller.signal.aborted) return;
    const { sentence } = describeFailure(failure, { connection: "", model: "" });
    setNotOpened({ id, sentence: failure.cause === "conversation-gone" ? HISTORY.gone : sentence });
  };

  const isFound = ({ question }: AgentConversationItem) => question.toLocaleLowerCase().includes(sought);
  const placeOf = ({ connectionId, catalog }: AgentConversationItem) =>
    placeName(nameOf(connectionId) ?? HISTORY.connectionGone, catalog);
  const readings = [here, others];
  const isReading = readings.some(({ reading }) => reading);
  const refusals = new Set(readings.map(({ refusal }) => refusal).filter((refusal) => refusal !== null));
  const isSettled = ({ reading, refusal }: Reading) => !reading && refusal === null;
  const group = (heading: string | null, reading: Reading) => {
    const { conversations, showOlder, isCut } = reading;
    // Only the open database's group says that it has none: the others' is not drawn then, and one list says it below.
    const isHere = heading !== null && reading === here;
    return (
      <Group
        heading={heading}
        conversations={conversations.filter(isFound)}
        aboutOf={isHere ? null : placeOf}
        notOpened={notOpened}
        onPress={(id) => void press(id)}
      >
        {isHere && conversations.length === 0 && isSettled(reading) && <p>{HISTORY.emptyHere}</p>}
        {showOlder !== undefined && <ListButton label={BUTTONS.showOlder} onPress={showOlder} />}
        {isCut && <p>{HISTORY.older}</p>}
      </Group>
    );
  };

  const found = readings.map(({ conversations }) => conversations.some(isFound));
  // What has the words may be on a page that is not read yet.
  const mayMatch = (index: number) => found[index] || (sought !== "" && readings[index].showOlder !== undefined);
  const isEmpty = open === null && here.conversations.length === 0;

  return (
    <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 pb-3">
      {open === null ? (
        group(null, here)
      ) : (
        <>
          {(sought === "" || mayMatch(0)) && group(open.name, here)}
          {mayMatch(1) && group(HISTORY.others, others)}
        </>
      )}
      <div className="space-y-1.5 px-2 text-xs text-fg-secondary">
        <output className="block">
          {isReading
            ? HISTORY.reading
            : readings.every(isSettled) &&
              (isEmpty ? HISTORY.empty : sought !== "" && !found.includes(true) && HISTORY.noMatch)}
        </output>
        {refusals.size > 0 && (
          <>
            {[...refusals].map((refusal) => (
              <p key={refusal} role="alert">
                {refusal}
              </p>
            ))}
            <ListButton
              label={ACTIONS["check-again"]}
              onPress={() => {
                for (const { refusal, again } of readings) if (refusal !== null) again();
              }}
            />
          </>
        )}
      </div>
    </div>
  );
}

/** The conversations of one reading under their days, with what `children` says of the older ones. */
function Group({
  heading,
  conversations,
  aboutOf,
  notOpened,
  onPress,
  children,
}: {
  /** Null where the list has no groups. */
  readonly heading: string | null;
  readonly conversations: readonly AgentConversationItem[];
  /** What a conversation is about, null where the heading says it. */
  readonly aboutOf: ((item: AgentConversationItem) => string) | null;
  readonly notOpened: { readonly id: string; readonly sentence: string } | null;
  readonly onPress: (id: string) => void;
  readonly children: React.ReactNode;
}) {
  const nowMs = useNow(60_000);
  const days = new Map<string, AgentConversationItem[]>();
  for (const item of conversations) {
    const day = dayName(item.updatedAtMs, nowMs);
    days.set(day, [...(days.get(day) ?? []), item]);
  }
  const DayHeading = heading === null ? "h3" : "h4";
  const content = (
    <>
      {[...days].map(([day, items]) => (
        <section key={day} aria-label={day}>
          <DayHeading className="px-2 pb-1 text-xs text-fg-tertiary">{day}</DayHeading>
          <ul>
            {items.map((item) => (
              <Item
                key={item.id}
                item={item}
                about={aboutOf === null ? null : aboutOf(item)}
                refused={notOpened?.id === item.id ? notOpened.sentence : null}
                onOpen={() => onPress(item.id)}
              />
            ))}
          </ul>
        </section>
      ))}
      <div className="space-y-1.5 px-2 text-xs text-fg-secondary empty:hidden">{children}</div>
    </>
  );
  if (heading === null) return content;
  return (
    <section aria-label={heading} className="space-y-3">
      <h3 className="break-words px-2 text-xs font-medium text-fg">{heading}</h3>
      {content}
    </section>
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
  about,
  refused,
  onOpen,
}: {
  readonly item: AgentConversationItem;
  readonly about: string | null;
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
          {conversationLine(about, questionCount, timeOf(updatedAtMs))}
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
