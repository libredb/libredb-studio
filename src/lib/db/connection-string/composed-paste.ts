/**
 * An engine's declared paste with each fact the declaration may leave out composed once at its none: the catch-all
 * flag, false where the paste claims no generic transport scheme, and a URL form's query parameter, null where only the
 * URL's password carries the password. The one reading of those facts, for the paste rows the browser and the VS Code
 * extension's backend walk (./index), Studio's reader over a URL form (./url-form) and the server catalog's check of
 * overlapping claims (`claimedPrefixes` in src/lib/db/server-catalog-compose.ts).
 *
 * Leaf module: it imports the SDK's generated types only.
 */
import type { ConnectionStringPaste, ConnectionStringUrlForm } from "@libredb/provider-sdk/manifest";

/** A declared URL form with its query parameter composed: null where the form names none. */
export interface ComposedUrlForm extends Omit<ConnectionStringUrlForm, "queryParameter"> {
  readonly queryParameter: string | null;
}

/** A declared paste with its catch-all flag and its URL form's query parameter composed. */
export interface ComposedPaste extends Omit<NonNullable<ConnectionStringPaste>, "catchAll" | "urlForm"> {
  readonly catchAll: boolean;
  readonly urlForm?: ComposedUrlForm;
}

/** `paste`, a paste an engine declares, with each fact it may leave out composed at its none. Frozen. */
export function composePaste(paste: NonNullable<ConnectionStringPaste>): ComposedPaste {
  const { catchAll, urlForm, ...stated } = paste;
  return Object.freeze({
    ...stated,
    catchAll: catchAll ?? false,
    ...(urlForm === undefined
      ? {}
      : { urlForm: Object.freeze({ ...urlForm, queryParameter: urlForm.queryParameter ?? null }) }),
  });
}
