import {
  memo,
  type Ref,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { AdminLink } from "@/components/admin/AdminLink";
import { Button } from "@/components/ui/button";
import type { MissingAgent } from "@/hooks/use-agent-capability";
import { useStableCallback } from "@/hooks/use-stable-callback";
import { operationsWorkflowOpens } from "@/lib/agent/agent-manifest";
import type { AgentAttachment } from "@/lib/agent/attachments";
import type { AgentColumnValuesRequest } from "@/lib/agent/column-values-request";
import { type AgentEntry, entryDecision } from "@/lib/agent/entry-points";
import type { ClientAgentContainers } from "@/lib/catalog/client-catalog";
import { AGENT_CHOSEN_CONTAINERS_MAX } from "@/lib/db/inventory-bounds";
import { objectPathLabel, pathKey } from "@/lib/db/object-path";
import type { AgentTarget } from "./agent-target";
import { type ContainerChoice, outsideChoice, toggled } from "./chosen-containers";
import { Composer } from "./Composer";
import { Conversation } from "./Conversation";
import { ConversationList } from "./ConversationList";
import type { ConversationStore } from "./conversation-store";
import { type AskedQuestion, type ConversationPlace, failureOfCause, nowNamed, samePlace } from "./conversation-wire";
import {
  aboutClosed,
  alsoCover,
  askedAt,
  boxPlaceholder,
  BUTTONS,
  CONNECTION_GONE,
  continuesDay,
  CORRECT_PLACEHOLDER,
  dayName,
  GOES_TO_UNREAD,
  HISTORY,
  ITS_CONNECTION,
  namesNoDatabase,
  nameTheModelWrote,
  NO_CONNECTION,
  outsideTheChoice,
  PERSON_UNREAD,
  placeName,
  TOO_MANY_ATTACHED,
} from "./copy";
import { describeFailure } from "./failure-copy";
import { FirstOpen } from "./FirstOpen";
import { type AgentActions, Notice } from "./Notice";
import { type AgentSheet, PanelFrame } from "./PanelFrame";
import { PanelStrip } from "./PanelStrip";
import { permissionChoices, permissionInForce } from "./permissions";
import type { ResultRows } from "./result-rows";
import type { TurnHost } from "./Turn";
import type { AgentSide } from "./use-agent-side";
import { useDraft, useShownConversation } from "./use-conversation";
import { useModelWindow } from "./use-model-window";
import { useNow } from "./use-now";
import { WindowNotice } from "./WindowNotice";

const headerButton = "h-7 px-2 text-xs font-normal text-fg-secondary aria-disabled:opacity-50";

/** What the shell asks of the panel for a control elsewhere in Studio (#3892). */
export interface AgentPanelHandle {
  /**
   * Attaches `attachment` to the next question, or sends the entry's own question with it, by `entryDecision`. A
   * conversation about another database gives way to the one of the open database first. Answers why nothing was
   * attached, null where it was or there was nothing to attach.
   */
  readonly ask: (entry: AgentEntry, attachment: AgentAttachment | null) => string | null;
}

/** What the panel calls a model whose name it could not read. */
const SOME_MODEL = "the model";

/** What a sentence is said about before there is a conversation. */
const NOTHING_ASKED = { connection: ITS_CONNECTION, model: SOME_MODEL };

/** What a question here can be limited to, what it is, and the dialog that changes it. */
interface Limits {
  readonly containers: ClientAgentContainers;
  readonly choice: ContainerChoice;
  readonly isChoosing: boolean;
  readonly onChoosing: (isChoosing: boolean) => void;
}

/** The box of the conversation. It alone draws again when somebody types. */
function Ask({
  conversation,
  place,
  limits,
  ...box
}: {
  readonly conversation: ConversationStore;
  readonly place: ConversationPlace;
  /** Null where a question cannot be limited. */
  readonly limits: Limits | null;
  readonly onSend: (asked: AskedQuestion) => void;
} & Omit<Parameters<typeof Composer>[0], "draft" | "chooser" | "onChange" | "onChoose" | "onSend">) {
  const draft = useDraft(conversation);
  const { onSend, permission, working } = box;
  const outside =
    limits === null || working
      ? []
      : outsideChoice(limits.choice, draft.attachments, place, limits.containers.levels.length);
  return (
    <>
      {limits !== null &&
        outside.map(({ name, standsIn, container }) => {
          const above = nameTheModelWrote(objectPathLabel(standsIn));
          const wider = container === null ? null : toggled(limits.choice, container);
          return (
            <Line key={pathKey(name)} says={outsideTheChoice(nameTheModelWrote(objectPathLabel(name)), above)}>
              {wider !== null && wider.length <= AGENT_CHOSEN_CONTAINERS_MAX && (
                <LineButton
                  label={alsoCover(above)}
                  onPress={() => {
                    conversation.chooseContainers(wider);
                    box.box.current?.focus();
                  }}
                />
              )}
            </Line>
          );
        })}
      <Composer
        {...box}
        draft={draft}
        chooser={
          limits === null
            ? undefined
            : {
                about: `${place.connectionId} ${place.catalog ?? ""}`,
                containers: limits.containers,
                choice: limits.choice,
                open: limits.isChoosing,
                reads: conversation,
                onOpenChange: limits.onChoosing,
                onChoose: conversation.chooseContainers,
              }
        }
        onChange={conversation.writeDraft}
        onChoose={conversation.choose}
        onSend={() => onSend({ question: draft.text, permission, attachments: draft.attachments })}
      />
    </>
  );
}

/** One conversation with the agent: its questions and answers, the box, and the list of the others in their place. */
export const AgentPanel = memo(function AgentPanel({
  conversation,
  rows,
  target,
  open,
  place,
  table,
  host,
  nameOf,
  asks,
  columnValues,
  sheet,
  side,
  isPersonUnread,
  openPlace,
  onSignIn,
  onAttach,
  ref,
}: {
  readonly conversation: ConversationStore;
  readonly rows: ResultRows;
  /** The open connection, null while there is none. */
  readonly target: AgentTarget | null;
  /** The database that is open beside the panel, null while there is none that the server knows. */
  readonly open: ConversationPlace | null;
  /** Where the next question goes, null where nothing can be asked. */
  readonly place: ConversationPlace | null;
  /** A table to suggest a question about. */
  readonly table: string | null;
  readonly host: TurnHost;
  readonly nameOf: (connectionId: string) => string | null;
  /** How often something outside the panel asked for the box, which then gets the focus. */
  readonly asks: number;
  /** What a question on the open connection asks for of the values of columns, null for none. */
  readonly columnValues: () => AgentColumnValuesRequest | null;
  readonly sheet?: AgentSheet;
  /** Where the panel stands beside the editor, in place of `sheet`. */
  readonly side?: AgentSide;
  /** It could not be read who is signed in, so nothing can be sent on this page. */
  readonly isPersonUnread: boolean;
  /** Opens the database of a conversation, or answers why the open one has to stay. */
  readonly openPlace: (place: ConversationPlace) => string | null;
  readonly onSignIn: () => void;
  /** Attaches what the editor of `host` offers. */
  readonly onAttach?: () => void;
  readonly ref?: Ref<AgentPanelHandle>;
}) {
  const shown = useShownConversation(conversation);
  const chosen = useSyncExternalStore(conversation.subscribeToDraft, () => conversation.permission());
  const choice = useSyncExternalStore(conversation.subscribeToDraft, conversation.containers);
  const [isChoosing, setChoosing] = useState(false);
  const isKnown = useSyncExternalStore(conversation.subscribeToDraft, conversation.knowsPerson);
  const last = shown.turns.at(-1);
  const window = useModelWindow(last === undefined ? "" : `${last.turn.runId} ${last.turn.state}`);
  const [listed, setListed] = useState(false);
  /** The answer that is being corrected, by its question. */
  const [corrected, setCorrected] = useState<string | null>(null);
  const nowMs = useNow(60_000);
  const box = useRef<HTMLTextAreaElement>(null);
  const historyButton = useRef<HTMLButtonElement>(null);
  const reason = useId();
  const unread = useId();
  const servedAsk = useRef(0);

  const focusBox = useCallback(() => box.current?.focus(), []);
  const isOpen = sheet?.open ?? side?.isHidden !== true;
  useEffect(() => {
    if (!isOpen || servedAsk.current === asks) return;
    servedAsk.current = asks;
    setListed(false);
    // After the sheet has given the focus to its first button.
    const timer = setTimeout(focusBox);
    return () => clearTimeout(timer);
  }, [asks, isOpen, focusBox]);

  const answer = window.answer === null || window.answer === "unreadable" ? null : window.answer;
  const model = answer?.model ?? SOME_MODEL;
  const details = answer?.asked === undefined ? undefined : askedAt(answer.model, answer.asked.address);
  const engine = target?.engine ?? null;
  const choices = useMemo(
    () => (engine === null || target === null ? [] : permissionChoices(engine, target.name)),
    [engine, target],
  );
  // One the server has lost has no id any more, and its answers are still on the screen.
  const isElsewhere = (shown.id !== null || last !== undefined) && !samePlace(shown.place, open);
  // Recorded before its connection named one, so there is no database to open for it.
  const isUnnamed = isElsewhere && nowNamed(shown.place, open);
  const isAsking = place !== null && target !== null && !isElsewhere;
  const working = last?.turn.state === "working";
  // While a question is answered the menu says what that one may do, and is changed for the next one after it.
  const asked = last?.turn.permission;
  const permission = working ? permissionInForce(choices, asked, chosen) : permissionInForce(choices, chosen, asked);
  // The server's activity is read without the schema.
  const containers = isAsking && permission !== "server-activity" ? (engine?.agentContainers ?? null) : null;
  // Closed for good, as the menu beside it: it would come back over what the person does after the answer.
  if (isChoosing && (containers === null || working)) setChoosing(false);
  const canSend = isKnown && !shown.sending && !shown.opening && !window.tooSmall;
  const connection = shown.place === null ? null : nameOf(shown.place.connectionId);
  const about = connection === null ? null : placeName(connection, shown.place?.catalog);
  const isUnread = shown.id !== null && !shown.opening && last === undefined;

  /** Sends a question that is not in the box, which it gets back when the server does not take it. */
  const sendOrOffer = async (asked: AskedQuestion): Promise<void> => {
    if (!(await conversation.send(asked))) conversation.offer({ text: asked.question, attachments: asked.attachments });
  };
  const askAgain = useStableCallback(async () => {
    if (last === undefined) return false;
    focusBox();
    return conversation.send({ question: last.turn.question, permission, attachments: last.attached });
  });
  const askFrom = useStableCallback<Parameters<AgentPanelHandle["ask"]>, string | null>((entry, attachment) => {
    conversation.openHere();
    if (attachment === null) return null;
    // As they are after that, which the render on the screen may not be.
    const { turns, sending, opening } = conversation.snapshot();
    const latest = turns.at(-1)?.turn;
    const draft = conversation.draft();
    const decision = entryDecision(entry, {
      draft,
      answering: latest?.state === "working",
      canSend: isKnown && !sending && !opening && !window.tooSmall,
    });
    if (decision === "attach") return conversation.attach(attachment) ? null : TOO_MANY_ATTACHED;
    setCorrected(null);
    const permission = permissionInForce(choices, conversation.permission(), latest?.permission);
    void sendOrOffer({ question: decision.send, permission, attachments: [attachment] });
    return null;
  });
  useImperativeHandle(ref, () => ({ ask: askFrom }), [askFrom]);
  // A query of a conversation about another database has no way to the editor, where it would run on the open one.
  const hostHere = useMemo(
    () => (isElsewhere ? { masking: host.masking, onShowRows: host.onShowRows } : host),
    [host, isElsewhere],
  );
  const suggestOnly = useStableCallback(() => {
    if (last !== undefined && shown.trouble === null) {
      conversation.offer({ text: last.turn.question, attachments: last.attached });
    }
    conversation.choose("suggest-only");
    focusBox();
  });
  const { checkAgain, tooSmall } = window;
  const actions = useMemo((): AgentActions => {
    if (!isAsking) return { "sign-in": onSignIn };
    return {
      ...(isKnown ? { "ask-again": askAgain } : {}),
      "suggest-only": suggestOnly,
      "sign-in": onSignIn,
      ...(containers === null ? {} : { "choose-again": () => setChoosing(true) }),
      // The notice above the box has the button while the window is too small.
      ...(tooSmall ? {} : { "check-again": checkAgain }),
    };
  }, [isAsking, isKnown, askAgain, suggestOnly, onSignIn, containers, tooSmall, checkAgain]);
  const correct = useStableCallback(() => {
    setCorrected(last?.turn.runId ?? null);
    focusBox();
  });

  const send = (asked: AskedQuestion): void => {
    setCorrected(null);
    void conversation.send(asked);
  };
  const startNew = (): void => {
    if (shown.sending) return;
    conversation.startNew();
    setListed(false);
    setTimeout(focusBox);
  };
  const closeList = useCallback((): void => {
    setListed(false);
    setTimeout(() => historyButton.current?.focus());
  }, [setListed]);

  // After every hook: what leads here from the editor attaches to the conversation of a hidden panel too.
  if (side?.isHidden === true) return <PanelStrip side={side} last={last} />;

  const buttons = (
    <>
      <Button
        ref={historyButton}
        type="button"
        variant="ghost"
        size="sm"
        className={headerButton}
        onClick={() => (listed ? closeList() : setListed(true))}
      >
        {listed ? BUTTONS.back : BUTTONS.history}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className={headerButton}
        aria-disabled={shown.sending}
        onClick={startNew}
      >
        {BUTTONS.new}
      </Button>
    </>
  );

  if (listed) {
    return (
      <PanelFrame about={HISTORY.title} buttons={buttons} sheet={sheet} side={side} onEscape={closeList}>
        <ConversationList
          open={open === null || target === null ? null : { place: open, name: target.name }}
          nameOf={nameOf}
          onOpen={async (id, signal) => {
            const failure = await conversation.open(id, openPlace, signal);
            if (failure === null) {
              setListed(false);
              setTimeout(focusBox);
            }
            return failure;
          }}
        />
      </PanelFrame>
    );
  }

  const refusals = target === null ? [NO_CONNECTION] : target.refusals;
  const lastAskedAtMs = last?.turn.state === "working" ? null : (last?.startedAtMs ?? null);
  const day = lastAskedAtMs === null ? HISTORY.today : dayName(lastAskedAtMs, nowMs);

  return (
    <PanelFrame about={(isElsewhere ? about : target?.name) ?? null} buttons={buttons} sheet={sheet} side={side}>
      <Conversation
        shown={shown}
        connection={about ?? ITS_CONNECTION}
        model={model}
        rows={rows}
        host={hostHere}
        actions={actions}
        canChoose={containers !== null}
        fix={tooSmall ? undefined : answer?.fix}
        details={details}
        onCorrect={isAsking ? correct : undefined}
      >
        {refusals.map((sentence) => (
          <p key={sentence} className="break-words text-sm text-fg-secondary">
            {sentence}
          </p>
        ))}
        {isAsking && refusals.length === 0 && shown.id === null && (
          <FirstOpen
            connection={target.name}
            // The table it would name may be outside what was chosen.
            table={containers === null || choice === null ? table : null}
            permission={permission}
            hasActivity={engine !== null && operationsWorkflowOpens(engine)}
            model={model}
            window={window}
            sendsColumnValues={engine?.declaredColumnValues === true && columnValues() !== null}
            onAsk={
              canSend
                ? (question) => {
                    send({ question, permission, attachments: [] });
                    focusBox();
                  }
                : undefined
            }
          />
        )}
      </Conversation>
      {shown.trouble !== null && (
        <div className="border-t border-hairline px-3 py-2">
          <Notice
            failure={shown.trouble}
            connection={target?.name ?? ITS_CONNECTION}
            model={model}
            keeps={false}
            details={details}
            actions={{
              ...actions,
              "ask-again": undefined,
              "check-again": shown.id === null ? undefined : conversation.readAgain,
            }}
          />
        </div>
      )}
      {isElsewhere && (
        <Line
          says={
            connection === null
              ? CONNECTION_GONE
              : isUnnamed
                ? namesNoDatabase(connection, open?.catalog)
                : aboutClosed(placeName(connection, shown.place?.catalog))
          }
        />
      )}
      {!isElsewhere && last !== undefined && refusals.map((sentence) => <Line key={sentence} says={sentence} />)}
      {isAsking && day !== HISTORY.today && (
        <Line says={continuesDay(day)}>
          <LineButton label={BUTTONS.startNew} onPress={startNew} />
        </Line>
      )}
      {isAsking && (
        <>
          {isUnread && shown.trouble?.cause === "conversation-not-read" && <Line says={GOES_TO_UNREAD} />}
          {isPersonUnread && <Line id={unread} says={PERSON_UNREAD} />}
          <WindowNotice id={reason} view={window} onRoom={focusBox} />
          <Ask
            conversation={conversation}
            place={place}
            limits={
              containers === null
                ? null
                : {
                    containers,
                    choice: working ? (last?.turn.containers ?? null) : choice,
                    isChoosing,
                    onChoosing: setChoosing,
                  }
            }
            box={box}
            placeholder={
              corrected !== null && corrected === last?.turn.runId
                ? CORRECT_PLACEHOLDER
                : boxPlaceholder(target.name, last !== undefined)
            }
            choices={choices}
            permission={permission}
            working={working}
            stopping={shown.stopping}
            canSend={canSend}
            describedBy={[isPersonUnread && unread, tooSmall && reason].filter(Boolean).join(" ") || undefined}
            editor={host.editor}
            onAttach={onAttach}
            onSend={send}
            onStop={() => void conversation.stop()}
          />
        </>
      )}
    </PanelFrame>
  );
});

function Line({
  id,
  says,
  children,
}: {
  readonly id?: string;
  readonly says: string;
  readonly children?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline px-3 py-2 text-xs text-fg-secondary">
      <span id={id} className="min-w-0 break-words">
        {says}
      </span>
      {children}
    </div>
  );
}

function LineButton({ label, onPress }: { readonly label: string; readonly onPress: () => void }) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="h-auto min-h-7 min-w-0 max-w-full whitespace-normal px-2.5 text-xs [overflow-wrap:anywhere]"
      onClick={onPress}
    >
      {label}
    </Button>
  );
}

/** What an administrator sees while no model is set up, or its settings are not known. Nobody else is shown a panel then. */
export function AgentNotSetUp({
  cause,
  details,
  sheet,
  side,
}: MissingAgent & { readonly sheet?: AgentSheet; readonly side?: AgentSide }) {
  if (side?.isHidden === true) return <PanelStrip side={side} />;
  const failure = failureOfCause(cause);
  return (
    <PanelFrame about={null} sheet={sheet} side={side}>
      <div className="p-3">
        {cause === "model-not-set-up" ? (
          <div className="space-y-2" data-testid="agent-set-up">
            <h3 className="text-sm font-medium text-fg">{describeFailure(failure, NOTHING_ASKED).sentence}</h3>
            <p className="break-words text-sm text-fg-secondary">{details}</p>
            <Button asChild variant="outline" size="sm" className="h-7 px-2.5 text-xs">
              <AdminLink to="settings">{BUTTONS.setUpModel}</AdminLink>
            </Button>
          </div>
        ) : (
          <Notice failure={failure} {...NOTHING_ASKED} keeps={false} announced={false} details={details} actions={{}} />
        )}
      </div>
    </PanelFrame>
  );
}
