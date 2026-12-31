/**
 * One upload, from the press of its button to its end (#3874): a look at what is there, the reader's yes where it asks
 * for one, and the file, whole or in parts. `onStep` is told each step for the dialog to draw
 * (src/components/object-upload/ObjectUploadDialog.tsx), and a step that waits for the reader carries what their answer
 * is given to.
 *
 * WHAT IS WRITTEN IS WHAT WAS AGREED TO. A name with nothing under it takes the press. Whatever else is there, or came
 * there while the file was on its way, is shown first, and the file goes on only after a new yes.
 *
 * AN UPLOAD IN PARTS IS ENDED: finished, or given up when it fails, when the reader stops it and when the page goes
 * away, since its parts would stay on the server and nobody could name them any more. One is left as it is: where the
 * answer of its finish was lost, the server may still be making the file from the parts, and the reader is told of both.
 */
import { formatBytes } from "@libredb/provider-sdk/values";
import type { UploadLook, UploadWritten } from "@/lib/api/object-upload-wire";
import type { DatabaseConnection } from "@/lib/types";
import {
  type BegunUpload,
  beginUpload,
  lookAt,
  putWhole,
  UPLOAD_STOPPED,
  type UploadableObject,
  type UploadConsent,
  UploadFileUnreadable,
  UploadRefusal,
} from "./upload-requests";

type Looked = Exclude<UploadLook, { readonly refused: string }>;

/** What is told beside a finish whose end is not known. */
const PARTS_MAY_BE_LEFT = "If the file is not stored, its parts may still be on the server.";

/** Where an upload stands. */
export type UploadStep =
  /** Nothing runs and nothing was stored: the file is chosen here, beside why the last try ended. */
  | { readonly at: "file"; readonly told?: string }
  | { readonly at: "looking" }
  /** The reader is asked before `there`, or a name with nothing under it, takes the file. */
  | {
      readonly at: "confirm";
      readonly there: Looked["there"];
      /** Whether something else was there when the reader last agreed, and nothing was written for that reason. */
      readonly changed: boolean;
      /** The reader's yes, with the connection's name where an object is replaced. */
      readonly onYes: (typed?: string) => void;
    }
  /** The file is on its way, `sent` bytes of it known to be there. */
  | { readonly at: "sending"; readonly sent: number }
  /** A part did not arrive, and is sent again when the reader asks for it. */
  | { readonly at: "stuck"; readonly sent: number; readonly told: string; readonly onAgain: () => void }
  | { readonly at: "finishing" }
  | { readonly at: "stopping" }
  /**
   * The file may be stored, or may still arrive. `onLook` looks what is there, absent while a look runs, and `now` says
   * what the last one found.
   */
  | { readonly at: "unsure"; readonly told: string; readonly now?: string; readonly onLook?: () => void }
  | { readonly at: "stored"; readonly size: number; readonly notices: readonly string[] };

export interface UploadJob {
  readonly connection: DatabaseConnection;
  readonly object: UploadableObject;
  readonly file: File;
  /** Aborted when the reader stops the upload, or leaves its dialog. */
  readonly signal: AbortSignal;
  /** Aborted when the dialog has gone, and with it whoever a look would be told to. */
  readonly gone: AbortSignal;
  readonly onStep: (step: UploadStep) => void;
  /** Told once the file is stored, or may be, and then after each look at what is there. */
  readonly onWritten: () => void;
}

/** Runs `job` to its last step, and never rejects. */
export async function runUpload(job: UploadJob): Promise<void> {
  const warn = (event: BeforeUnloadEvent) => event.preventDefault();
  window.addEventListener("beforeunload", warn);
  try {
    job.onStep(await lastStep(job));
  } catch (error) {
    job.onStep({ at: "file", told: sentenceOf(error, job.signal) });
  } finally {
    window.removeEventListener("beforeunload", warn);
  }
}

/** Why an upload ended with nothing stored. */
function sentenceOf(error: unknown, signal: AbortSignal): string {
  if (signal.aborted && !(error instanceof UploadRefusal)) return UPLOAD_STOPPED;
  return error instanceof Error ? error.message : String(error);
}

/** The step `job` ends at where its file is stored or may be. It rejects where nothing was stored. */
async function lastStep(job: UploadJob): Promise<UploadStep> {
  const { connection, file, signal, onStep } = job;
  onStep({ at: "looking" });
  let look = await looked(job);
  let consent = look.there === null ? { token: look.token } : await agreed(job, look, false);
  for (;;) {
    onStep({ at: "sending", sent: 0 });
    if (file.size <= look.partBytes) {
      // oxlint-disable-next-line no-await-in-loop -- a next turn is a new yes to what this one answered.
      const written = await putWhole(connection, file, consent, signal);
      if (!("changed" in written)) return ended(job, written);
    } else {
      // oxlint-disable-next-line no-await-in-loop -- as above.
      const begun = await begunFor(job, look.partBytes, consent);
      if ("unconfirmed" in begun) throw new UploadRefusal(begun.unconfirmed);
      if ("send" in begun) return sentInParts(job, begun);
    }
    // oxlint-disable-next-line no-await-in-loop -- as above.
    look = await looked(job);
    // oxlint-disable-next-line no-await-in-loop -- as above.
    consent = await agreed(job, look, true);
  }
}

/** Begins `job`'s upload. A stop meanwhile is drawn at once, and carried out once the upload can be named. */
async function begunFor({ connection, file, signal, onStep }: UploadJob, partBytes: number, consent: UploadConsent) {
  const stopping = () => onStep({ at: "stopping" });
  signal.addEventListener("abort", stopping);
  try {
    return await beginUpload(connection, { file, partBytes }, consent, signal);
  } finally {
    signal.removeEventListener("abort", stopping);
  }
}

/** What is under the name now. It rejects where the name takes no file, or not this one. */
async function looked({ connection, object, file, signal }: UploadJob): Promise<Looked> {
  const look = await lookAt(connection, object, signal);
  if ("refused" in look) throw new UploadRefusal(look.refused);
  if (file.size <= look.maxBytes) return look;
  throw new UploadRefusal(
    `This file has ${formatBytes(file.size)}, and at most ${formatBytes(look.maxBytes)} can be uploaded here.`,
  );
}

/** The reader's yes to what `look` answered. */
async function agreed({ signal, onStep }: UploadJob, look: Looked, changed: boolean): Promise<UploadConsent> {
  const confirmation = await answered<string | undefined>(signal, (onYes) =>
    onStep({ at: "confirm", there: look.there, changed, onYes }),
  );
  return { token: look.token, confirmation };
}

/** The answer the reader gives to what `ask` shows them. It rejects once they stop the upload instead. */
async function answered<Answer>(
  signal: AbortSignal,
  ask: (give: (answer?: Answer) => void) => void,
): Promise<Answer | undefined> {
  signal.throwIfAborted();
  const { promise, resolve, reject } = Promise.withResolvers<Answer | undefined>();
  const stop = () => reject(signal.reason as Error);
  signal.addEventListener("abort", stop);
  ask(resolve);
  try {
    return await promise;
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

/** Sends an upload's parts and finishes it, or gives it up. */
async function sentInParts(job: UploadJob, upload: BegunUpload): Promise<UploadStep> {
  const { signal, onStep } = job;
  window.addEventListener("pagehide", upload.leave);
  try {
    await partsSent(job, upload);
    let again: UploadConsent | undefined;
    for (;;) {
      onStep({ at: "finishing" });
      // oxlint-disable-next-line no-await-in-loop -- a next turn is a new yes to what this one answered.
      const written = await upload.finish(again);
      if ("unconfirmed" in written) return ended(job, { unconfirmed: `${written.unconfirmed} ${PARTS_MAY_BE_LEFT}` });
      if (!("changed" in written)) return ended(job, written);
      // oxlint-disable-next-line no-await-in-loop -- as above.
      again = await agreed(job, await looked(job), true);
    }
  } catch (error) {
    onStep({ at: "stopping" });
    const left = await upload.abort();
    throw new UploadRefusal([sentenceOf(error, signal), left].filter(Boolean).join(" "), { cause: error });
  } finally {
    window.removeEventListener("pagehide", upload.leave);
  }
}

/** Sends every part, asking the reader before one that did not arrive is sent again. */
async function partsSent({ signal, onStep }: UploadJob, upload: BegunUpload): Promise<void> {
  let sent = 0;
  const moved = (bytes: number) => {
    sent = bytes;
    onStep({ at: "sending", sent });
  };
  for (;;) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- a next turn goes on where this one was stopped.
      await upload.send(signal, moved);
      return;
    } catch (error) {
      if (signal.aborted || error instanceof UploadFileUnreadable) throw error;
      const told = sentenceOf(error, signal);
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await answered(signal, (onAgain) => onStep({ at: "stuck", sent, told, onAgain: () => onAgain() }));
      moved(sent);
    }
  }
}

/**
 * The last step of a write that was carried out, or may have been. The server may still be at one whose answer was lost,
 * so nothing is looked for by itself: what is there then would be read as what became of the file.
 */
function ended(job: UploadJob, written: Exclude<UploadWritten, { readonly changed: true }>): UploadStep {
  job.onWritten();
  if (!("unconfirmed" in written)) return { at: "stored", ...written };
  const unsure = { at: "unsure", told: written.unconfirmed } as const;
  const onLook = () => {
    job.onStep(unsure);
    void nowThere(job).then((now) => {
      if (job.gone.aborted) return;
      job.onWritten();
      job.onStep({ ...unsure, now, onLook });
    });
  };
  return { ...unsure, onLook };
}

/** What is under `job`'s name now, in one sentence, or why that is not known. */
async function nowThere({ connection, object, file, gone }: UploadJob): Promise<string> {
  try {
    // Not the job's own signal: the reader may have ended the write by it.
    const look = await lookAt(connection, object, gone);
    if ("refused" in look) return `Studio could not look. ${look.refused}`;
    if (look.there === null) return "Nothing is there yet.";
    return `An object of ${formatBytes(look.there.size)} is there, and your file has ${formatBytes(file.size)}.`;
  } catch (error) {
    return `Studio could not look. ${(error as Error).message}`;
  }
}
