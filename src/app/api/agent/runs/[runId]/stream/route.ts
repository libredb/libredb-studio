import type { AgentFollowedEntry } from "@/lib/agent/run-follow";
import { readerEntry, streamedLedgerEntry } from "@/lib/agent/streamed-entry";
import { accessAgentRun } from "@/lib/api/agent-run-access";

/**
 * The run's timeline: everything already recorded, then everything that follows,
 * until the run ends and the ledger closes (#329 T9).
 *
 * Newline-delimited JSON rather than Server-Sent Events. The entries ARE JSON
 * objects — one ledger line each — so NDJSON carries them with no framing to
 * invent, and the reader is a `fetch` the panel already has a session cookie for,
 * where SSE's `EventSource` would buy reconnection this stream does not want
 * (a reconnect must resume at an index, which is what the ledger's own cursor is
 * for).
 *
 * Between the ledger's lines go those of the answer's text while it is written, `answer-text` and `answer-text-end`,
 * and the notes on the work (`AgentRunNote`), from the beginning on every request (`followRun`). They are no ledger
 * entries, and a reader skips a kind it does not know.
 *
 * One entry is not sent as recorded: a capture's inventory goes with its objects counted and not listed
 * (`streamedLedgerEntry`), because no reader of the timeline reads one and they are over a megabyte on a large schema.
 * What the model's server said when it failed the run goes to an administrator only (`readerEntry`).
 */

type RunParams = { params: Promise<{ runId: string }> };

export async function GET(req: Request, { params }: RunParams) {
  const { runId } = await params;
  const access = await accessAgentRun({
    route: "GET /api/agent/runs/[runId]/stream",
    bucket: "query",
    request: req,
    runId,
  });
  if ("response" in access) return access.response;

  const entries = await access.service.follow(runId);
  const encoder = new TextEncoder();
  const body = entries.pipeThrough(
    new TransformStream<AgentFollowedEntry, Uint8Array>({
      transform(entry, controller) {
        controller.enqueue(
          encoder.encode(`${JSON.stringify(readerEntry(streamedLedgerEntry(entry), access.session.role))}\n`),
        );
      },
    }),
  );

  return new Response(body, {
    headers: {
      "content-type": "application/x-ndjson; charset=utf-8",
      "cache-control": "no-store",
      // Reverse proxies that buffer by default would hold the timeline until the
      // run ended, which is exactly when it stops being interesting.
      "x-accel-buffering": "no",
    },
  });
}
