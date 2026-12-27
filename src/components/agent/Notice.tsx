import { Info, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { factSentence } from "./copy";
import {
  ACTIONS,
  type AgentFailureAction,
  ASK_ADMINISTRATOR,
  describeFailure,
  HOW_TO_FIX,
  KEPT_BELOW,
  modelErrorHeading,
  PACKAGE_WORDS,
  serverSaid,
} from "./failure-copy";
import { Fold } from "./Fold";
import type { AgentTurnFact, AgentTurnFailure } from "./turn-types";

/**
 * What the server knows and the model's text does not say. Set apart from that text by a mark and a smaller size, and
 * never folded.
 */
export function FactLines({
  facts,
  canChoose = false,
  also = null,
}: {
  readonly facts: readonly AgentTurnFact[];
  /** Whether the button the schemas are chosen with stands under the box, which a fact may send the person to. */
  readonly canChoose?: boolean;
  /** One more, in Studio's own words, that is no fact of the turn's own record. */
  readonly also?: string | null;
}) {
  const sentences = [...facts.map((fact) => factSentence(fact, canChoose)), ...(also === null ? [] : [also])];
  if (sentences.length === 0) return null;
  return (
    <ul className="space-y-1">
      {sentences.map((sentence, index) => (
        <li key={index} className="flex items-start gap-1.5 text-xs text-fg-secondary">
          <Info aria-hidden strokeWidth={1.5} className="mt-px size-3.5 shrink-0" />
          <span className="min-w-0 break-words">{sentence}</span>
        </li>
      ))}
    </ul>
  );
}

/** Words of a database, a check or a provider package, which are never Studio's own. */
export function Quoted({ children }: { readonly children: string }) {
  return (
    <blockquote className="mt-1 whitespace-pre-wrap break-words border-l-2 border-hairline-strong pl-2 text-xs text-fg-secondary">
      {children}
    </blockquote>
  );
}

/** What can be done about a failure where it is shown. An action that can be refused answers whether it was taken. */
export type AgentActions = Partial<
  Readonly<Record<Exclude<AgentFailureAction, "details">, () => void | Promise<boolean>>>
>;

/** An action that asks a new question or leaves the panel happens once; the others can be pressed again. */
const REPEATABLE: ReadonlySet<AgentFailureAction> = new Set(["check-again", "choose-again"]);

function ActionButton({
  action,
  onPress,
}: {
  readonly action: AgentFailureAction;
  readonly onPress: () => void | Promise<boolean>;
}) {
  const [pressed, setPressed] = useState(false);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      // Not `disabled`, which would drop the focus of the person who pressed it.
      aria-disabled={pressed}
      className="h-7 px-2.5 text-xs aria-disabled:opacity-50"
      onClick={() => {
        if (pressed) return;
        setPressed(!REPEATABLE.has(action));
        void onPress()?.then((taken) => setPressed(taken));
      }}
    >
      {ACTIONS[action]}
    </Button>
  );
}

/** The failures that were announced. The list of conversations takes the place of a notice, which then comes back. */
const ANNOUNCED = new WeakSet<AgentTurnFailure>();

/** Why there is no answer, and the one thing to do about it. */
export function Notice({
  failure,
  connection,
  model,
  keeps,
  announced = true,
  fix,
  details,
  actions,
}: {
  readonly failure: AgentTurnFailure;
  readonly connection: string;
  readonly model: string;
  /** Whether something the question read stands under the notice. */
  readonly keeps: boolean;
  /** False for a question that had already ended when the page read it: it is not news. */
  readonly announced?: boolean;
  /** How the server says to repair the model's window, where it does. */
  readonly fix?: string;
  /** What only an administrator is told about the model settings. Anyone else is sent to one. */
  readonly details?: string;
  /** What the panel can do here. An action it cannot do is not offered. */
  readonly actions: AgentActions;
}) {
  const [isNews] = useState(() => announced && !ANNOUNCED.has(failure));
  useEffect(() => {
    ANNOUNCED.add(failure);
  }, [failure]);
  const { sentence, action } = describeFailure(failure, { connection, model });
  // The address belongs to a failure of the settings; the error to every failure the model's server caused.
  const address = action === "details" ? details : undefined;
  const { modelError } = failure;
  const answered = details === undefined ? null : serverSaid(failure);
  const onPress = action === null || action === "details" ? undefined : actions[action];
  return (
    <div className="space-y-1.5" data-testid="agent-notice">
      <div className="flex items-start gap-1.5 text-sm text-fg">
        <TriangleAlert aria-hidden strokeWidth={1.5} className="mt-0.5 size-4 shrink-0 text-warning-bright" />
        <p role={isNews ? "alert" : undefined} className="min-w-0 break-words">
          {sentence}
        </p>
      </div>
      {failure.packageSentence !== null && (
        <div className="text-xs text-fg-tertiary">
          {PACKAGE_WORDS}
          <Quoted>{failure.packageSentence}</Quoted>
        </div>
      )}
      {keeps && <p className="text-xs text-fg-secondary">{KEPT_BELOW}</p>}
      {action === "details" && address === undefined && modelError === null && (
        <p className="text-xs text-fg-secondary">{ASK_ADMINISTRATOR}</p>
      )}
      {(address !== undefined || modelError !== null || answered !== null) && (
        <Fold label={ACTIONS.details}>
          <div className="space-y-1 break-words text-xs text-fg-secondary">
            {address !== undefined && <p>{address}</p>}
            {answered !== null && <Quoted>{answered}</Quoted>}
            {modelError !== null && (
              <div>
                {modelErrorHeading(modelError)}
                <Quoted>{modelError.message}</Quoted>
              </div>
            )}
          </div>
        </Fold>
      )}
      {fix !== undefined && (
        <Fold label={HOW_TO_FIX}>
          <p className="break-words text-xs text-fg-secondary">{fix}</p>
        </Fold>
      )}
      {action !== null && onPress !== undefined && <ActionButton action={action} onPress={onPress} />}
    </div>
  );
}
