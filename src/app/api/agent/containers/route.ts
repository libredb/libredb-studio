import { answerContainerLists } from "@/lib/api/agent-container-lists";

/** The schemas or databases a question can be limited to, as the agent's own user is listed them. */
export async function POST(req: Request) {
  return answerContainerLists(req);
}
