import { NextResponse } from "next/server";

/**
 * The one answer to a conversation that does not exist, that is another person's, or that is asked for with the runtime
 * off (#3890). Every route that takes a conversation's id gives it from here, so none of them can tell the three apart.
 */
export function noSuchConversation(): NextResponse {
  return NextResponse.json({ error: "No such conversation" }, { status: 404 });
}
