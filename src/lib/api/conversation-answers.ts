import { NextResponse } from "next/server";

/**
 * The one answer to a conversation that does not exist, that is another person's, or that is asked for with the runtime
 * off (#3890). Every route that takes a conversation's id gives it from here, so none of them can tell the three apart.
 */
export function noSuchConversation(): NextResponse {
  return NextResponse.json({ error: "No such conversation" }, { status: 404 });
}

/** The answer to a question that is asked, or resumed, while another one of its conversation is being answered. */
export function questionAtWork(workingRunId: string): NextResponse {
  return NextResponse.json(
    { error: "A question of this conversation is still being answered", workingRunId },
    { status: 409 },
  );
}

/** The answer to the resume of a paused question that a later one went on without. */
export function continuedWithout(): NextResponse {
  return NextResponse.json(
    { error: "A later question continued this conversation, so this one cannot be resumed. Ask it again." },
    { status: 409 },
  );
}
