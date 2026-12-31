import { NextResponse } from "next/server";
import { windowFix } from "@/lib/agent/context/window/ranges";
import { modelWindowAnswer } from "@/lib/agent/model-window";
import { agentOff } from "@/lib/api/agent-off";
import { sessionRequiredBody } from "@/lib/api/session-ended";
import { getSession } from "@/lib/auth";
import { lockedBy, settingsUpToDate } from "@/lib/settings/values";

/**
 * GET /api/agent/window: how many tokens the configured model is served with, for the panel's model line (#3883).
 *
 * A route of its own because `GET /api/agent/config` decides whether the panel exists and must not wait for a model
 * server. It never loads a model: one that is not in its server's memory is answered `notLoaded`, and its window is
 * read when a question starts.
 *
 * The session is verified with `getSession` and not with `guardRoute`, as in `/api/agent/config`: the `ai` bucket would
 * spend the person's questions on rendering a panel. What bounds the cost is that the answer is kept for
 * `WINDOW_ANSWER_TTL_MS` per process, so a caller in a loop reaches the model server once in that time.
 *
 * `fix`, present below 32,768 tokens, says how to raise the window (#3884). It is chosen here, because the role, which
 * server answered and where the setting came from are known here.
 *
 * `asked`, the address and the paths, is for an administrator: it names a server inside the operator's network.
 */

export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getSession();
  if (!session) {
    return NextResponse.json(sessionRequiredBody("Authentication required"), { status: 401 });
  }
  await settingsUpToDate();
  const off = agentOff();
  if (off !== null) return off;

  const { asked, server, ...answer } = await modelWindowAnswer();
  const isAdministrator = session.role === "admin";
  const settingInEnvironment = lockedBy("LLM_CONTEXT_WINDOW") !== null;
  const fix =
    "window" in answer ? windowFix(answer.window, { isAdministrator, settingInEnvironment, server }) : undefined;
  return NextResponse.json({
    ...answer,
    ...(fix === undefined ? {} : { fix }),
    ...(isAdministrator ? { asked } : {}),
  });
}
