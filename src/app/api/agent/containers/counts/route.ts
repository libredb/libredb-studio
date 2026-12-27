import { answerContainerCounts } from "@/lib/api/agent-container-lists";

/** How many tables and views some of them hold, as far as the agent's own user can count them. */
export async function POST(req: Request) {
  return answerContainerCounts(req);
}
