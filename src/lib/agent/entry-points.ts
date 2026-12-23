/**
 * What a control of Studio that leads to the agent does when it is pressed (#3892). One function decides it for all of
 * them, and whether they are drawn at all.
 */

/** A label that begins with "Ask", and the two that are a whole request: "Fix with agent" and "Make it faster". */
export type AgentEntry = "ask" | "fix-error" | "make-faster";

const REQUESTS: Readonly<Record<Exclude<AgentEntry, "ask">, string>> = {
  "fix-error": "Fix this error.",
  "make-faster": "Make this query faster.",
};

export interface AgentEntryState {
  /** Whether this server answers questions at all. */
  readonly enabled: boolean;
  /** The open connection, null for none. A refusal says why the agent cannot open it. */
  readonly target: { readonly refusals: readonly string[] } | null;
  /** The question that is not sent yet. */
  readonly draft: { readonly text: string; readonly attachments: readonly unknown[] };
  readonly answering: boolean;
  /** False while a question is on its way, and where the model's window is too small to ask at all. */
  readonly canSend: boolean;
}

/**
 * Null where the entry is not drawn. "attach" puts what it is about beside the box, gives the box the focus and leaves
 * the sending to the person. `send` is the question that goes at once, with the attachment and under the permission that
 * is chosen: an entry never brings one of its own.
 *
 * What the person has already put together, text or attachments, is never sent by a press on something else.
 */
export function entryDecision(
  entry: AgentEntry,
  { enabled, target, draft, answering, canSend }: AgentEntryState,
): "attach" | { readonly send: string } | null {
  if (!enabled || target === null || target.refusals.length > 0) return null;
  const composing = draft.text.trim() !== "" || draft.attachments.length > 0;
  return entry === "ask" || composing || answering || !canSend ? "attach" : { send: REQUESTS[entry] };
}
