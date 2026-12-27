import { answerContainerLists } from "@/lib/api/agent-container-lists";

/** The schemas or databases a question can be limited to, as the agent's own user is listed them. */
export const POST = (req: Request) => answerContainerLists(req);
