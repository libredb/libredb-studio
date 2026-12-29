/**
 * @file The run routes' confirmation result, the part of the server's confirmation gate a browser reads.
 *
 * A run request whose `confirmation` is `ASK_AS_RESULT` is gated exactly as one sent with `"ask"`, and where the gate
 * asks, it is answered 200 with a `RunConfirmationResultBody` instead of the 428 that `"ask"` gets
 * (`gateHttpRun` in src/lib/api/run-confirmation.ts). A browser logs every 4xx answer as a console error, which no
 * script can stop, so Studio's editor asks this way and a confirmed write never reads as an error. This module holds no
 * server code, so the editor imports it.
 */
import type { RunConfirmationOffer } from "@/lib/api/run-confirmation";

/** The `confirmation` field value a run route answers with a 200 result where the gate asks. */
export const ASK_AS_RESULT = "ask-as-result";

/**
 * The 200 result of a request sent with `ASK_AS_RESULT` that the gate asks about: nothing ran, and the request is sent
 * again with the offer's token, as after a 428. `message` is the 428's sentence.
 */
export interface RunConfirmationResultBody {
  readonly outcome: "confirmation-required";
  readonly message: string;
  readonly confirmation: RunConfirmationOffer;
}

/** Whether a run route's 200 body is the confirmation result rather than the run's own answer, with a token to send. */
export function isRunConfirmationResult(body: unknown): body is RunConfirmationResultBody {
  if (!isConfirmationOutcome(body)) return false;
  const { confirmation } = body as { confirmation?: unknown };
  return (
    typeof confirmation === "object" &&
    confirmation !== null &&
    typeof (confirmation as { token?: unknown }).token === "string"
  );
}

/**
 * Whether a run route's 200 body says it asks for a confirmation, whatever its offer holds: such a body is never the
 * run's own answer, so a caller that cannot send its token back ends the run instead of reading it as a result.
 */
export function isConfirmationOutcome(
  body: unknown,
): body is { readonly outcome: "confirmation-required"; readonly message?: unknown } {
  return (
    typeof body === "object" && body !== null && (body as { outcome?: unknown }).outcome === "confirmation-required"
  );
}
