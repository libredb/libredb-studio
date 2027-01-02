import {
  readScreenAnswer,
  type ScreenFailure,
  type ScreenRead,
  unexpected,
  unreachable,
} from "@/components/admin/providers/screen-answer";
import { appFetch } from "@/lib/config/base-path";
import type { EnginesAnswer } from "@/lib/provider-install/engines-answer-types";

/** One request of /api/admin/engines, its answer read. */
export async function requestEngines(init?: RequestInit): Promise<ScreenRead<EnginesAnswer>> {
  try {
    const read = await readScreenAnswer<EnginesAnswer>(await appFetch("/api/admin/engines", init));
    return read.ok && !Array.isArray(read.body.rows) ? { ok: false, failure: unexpected(read.status) } : read;
  } catch (error) {
    return { ok: false, failure: unreachable(error) };
  }
}

/** The same for a change, `body` being what the route takes. */
export const postEngines = (body: object) =>
  requestEngines({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

/** Whether a change that failed this way was not saved: it was refused, or Studio says that it wrote nothing. */
export function isNotSaved({ status, nothingSaved }: ScreenFailure): boolean {
  return nothingSaved === true || (status !== null && status >= 400 && status < 500);
}

export const NOT_CONFIRMED = "Studio did not confirm the save, and the saved choice is as it was.";
