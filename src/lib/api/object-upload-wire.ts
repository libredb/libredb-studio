/**
 * @file What the upload route (`POST /api/db/objects/upload`) answers, as the page reads it. Types only.
 */

/** What a look answers: what is there, the bounds of a file and the token a write is sent with, or why there is none. */
export type UploadLook =
  | { readonly refused: string }
  | {
      readonly token: string;
      /** The object that is there, by its size and one sentence on what becomes of it, or null for none. */
      readonly there: { readonly size: number; readonly replaced: string } | null;
      /** The most bytes the file may hold. */
      readonly maxBytes: number;
      /** The most bytes of a whole, and of each part of a larger file. */
      readonly partBytes: number;
    };

/** The object is not the one the look answered, and nothing was written. */
interface UploadTargetChanged {
  readonly changed: true;
}

/** The write was sent and its outcome is not known, in one sentence. */
interface UploadNotConfirmed {
  readonly unconfirmed: string;
}

/** What a begin answers: the token every later request of the upload is sent with. */
export type UploadBeginning = { readonly token: string } | UploadTargetChanged | UploadNotConfirmed;

/** What a whole and a finish answer: the file is stored, with what the reader is told beside it, or one of the two above. */
export type UploadWritten =
  { readonly size: number; readonly notices: readonly string[] } | UploadTargetChanged | UploadNotConfirmed;
