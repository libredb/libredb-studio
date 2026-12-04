"use client";

import { useRef, useState } from "react";
import { FileInput } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { CONNECTION_IMPORT_TEXT_MAX_BYTES } from "@libredb/provider-sdk/calls";
import {
  CONNECTION_IMPORT_TEXT_TOO_LARGE,
  type ConnectionImportDeclaration,
  type ConnectionImporter,
  type ConnectionImportResult,
  type ImportedContext,
  type ServerImportReader,
} from "@/lib/connection-import";

/** The test id of the action that opens the import; scripts/check-lib-closure.mjs looks for it in the built package. */
export const CONNECTION_IMPORT_ACTION_ID = "connection-import-open";

const LOAD_FAILED = "The import could not be loaded. Close it and open it again to retry.";
const READ_FAILED = "The import could not read the text, so nothing was filled.";
const NOTHING_FOUND = "No entry was found in the text.";
/** What the dialog says, before Read, of an import read on the server: the text leaves the browser. */
const SENT_TO_SERVER =
  "Read sends this text to this LibreDB Studio server, which reads it with the engine's provider package and keeps none of it.";

/** Whether `text` is over the UTF-8 bytes an import reads, unencoded where its length already says so. */
function overTextBound(text: string): boolean {
  // Every UTF-16 code unit encodes to at least one byte, so a longer text is over the bound unencoded.
  if (text.length > CONNECTION_IMPORT_TEXT_MAX_BYTES) return true;
  return new TextEncoder().encode(text).length > CONNECTION_IMPORT_TEXT_MAX_BYTES;
}

/**
 * An importer's result copied into plain lists, or undefined when it is not in the shape an importer is declared to
 * return: the panel draws it, so a malformed one is a failed read rather than a render that throws. Each entry is read
 * as data again by the form that fills from it.
 */
function readResult(out: unknown): ConnectionImportResult | undefined {
  if (typeof out !== "object" || out === null) return undefined;
  const { contexts, refusals } = out as Record<string, unknown>;
  if (!Array.isArray(contexts) || !Array.isArray(refusals)) return undefined;
  if (!refusals.every((refusal) => typeof refusal === "string")) return undefined;
  return { contexts: [...contexts], refusals: [...refusals] };
}

type Reader =
  | { readonly state: "loading" }
  | { readonly state: "ready"; readonly importer: ConnectionImporter }
  | { readonly state: "failed" };

/** Why a read filled nothing: the fixed sentence of a failed read, or a sentence the server refused the text with. */
type ReadRefusal = { readonly kind: "failed" } | { readonly kind: "refused"; readonly sentence: string };

/**
 * The connection dialog's import, drawn for an engine whose form, composed from its catalog entry (`connectionFormOf`
 * in src/lib/db/connection-form.ts), holds `connectionImport`: an action that opens a paste box, reads the pasted text,
 * and lists the entries found, one button each, to fill the form from.
 *
 * Where the import runs in the browser, the panel loads the declared parser the first time it opens and reads the text
 * in the tab: nothing is sent, logged or stored. Where it runs on the server, the panel says under the box that Read
 * sends the text to this server, refuses a text over `CONNECTION_IMPORT_TEXT_MAX_BYTES` before anything is sent, and
 * hands the text to `readOnServer`, the dialog's post to src/app/api/connections/import/route.ts; a reading that
 * arrives after the import closed or read again is dropped. Nothing is logged or stored in the browser either way.
 *
 * The pasted text is dropped as soon as it is read, and the entries as soon as one fills the form or the import closes;
 * an entry the form refuses leaves them listed, so another can be chosen without pasting the text again.
 */
export function ConnectionImportPanel({
  declaration,
  readOnServer,
  onApply,
}: {
  readonly declaration: ConnectionImportDeclaration;
  /** Reads a text on the server, for an import that runs there; a browser import never calls it. */
  readonly readOnServer: ServerImportReader;
  /** Fills the form from one entry; false when the form refused it, which keeps the import open on its entries. */
  readonly onApply: (context: ImportedContext) => boolean;
}) {
  const [open, setOpen] = useState(false);
  const [reader, setReader] = useState<Reader | null>(null);
  const [text, setText] = useState("");
  const [result, setResult] = useState<ConnectionImportResult | null>(null);
  const [readRefusal, setReadRefusal] = useState<ReadRefusal | null>(null);
  const [sending, setSending] = useState(false);
  // Counts the reads sent and the closes, so a reading that arrives after either is dropped unread.
  const readCount = useRef(0);

  const close = () => {
    readCount.current += 1;
    setOpen(false);
    setText("");
    setResult(null);
    setReadRefusal(null);
    setSending(false);
  };

  const toggle = () => {
    if (open) {
      close();
      return;
    }
    setOpen(true);
    // An import read on the server loads nothing.
    if (declaration.runs === "server") return;
    // Loaded once; a load that failed is tried again on the next open.
    if (reader !== null && reader.state !== "failed") return;
    setReader({ state: "loading" });
    declaration.load().then(
      (importer) => setReader({ state: "ready", importer }),
      () => setReader({ state: "failed" }),
    );
  };

  const readInBrowser = (pasted: string) => {
    if (reader?.state !== "ready") return;
    try {
      const read = readResult(reader.importer(pasted));
      setResult(read ?? null);
      setReadRefusal(read === undefined ? { kind: "failed" } : null);
    } catch {
      // An importer is declared never to throw. One that does may quote the text, a credential included, in its
      // error, so the error is dropped unread and never logged.
      setResult(null);
      setReadRefusal({ kind: "failed" });
    }
  };

  const readOnServerSide = (pasted: string) => {
    setResult(null);
    if (overTextBound(pasted)) {
      setReadRefusal({ kind: "refused", sentence: CONNECTION_IMPORT_TEXT_TOO_LARGE });
      return;
    }
    setReadRefusal(null);
    setSending(true);
    readCount.current += 1;
    const sent = readCount.current;
    const settle = (read: ConnectionImportResult | null, refusal: ReadRefusal | null) => {
      if (readCount.current !== sent) return;
      setSending(false);
      setResult(read);
      setReadRefusal(refusal);
    };
    readOnServer(pasted).then(
      (reading) => {
        if (reading.kind !== "read") {
          settle(null, reading.kind === "refused" ? reading : { kind: "failed" });
          return;
        }
        const read = readResult(reading.result);
        settle(read ?? null, read === undefined ? { kind: "failed" } : null);
      },
      // A rejected send is a failed read; its error can quote what was sent, so it is dropped unread.
      () => settle(null, { kind: "failed" }),
    );
  };

  const read = () => {
    const pasted = text;
    setText("");
    if (declaration.runs === "server") readOnServerSide(pasted);
    else readInBrowser(pasted);
  };

  const readable = declaration.runs === "server" ? !sending : reader?.state === "ready";

  const apply = (context: ImportedContext) => {
    if (onApply(context)) close();
  };

  return (
    <div className="space-y-2">
      <button
        type="button"
        data-testid={CONNECTION_IMPORT_ACTION_ID}
        aria-expanded={open}
        onClick={toggle}
        className="flex items-center gap-1.5 text-xs font-medium text-brand hover:text-brand-bright transition-colors px-2 py-1 rounded-md hover:bg-brand-tint/10"
      >
        <FileInput strokeWidth={1.5} className="w-3 h-3" />
        {declaration.label}
      </button>
      {open && (
        <div className="p-3 rounded-lg border border-brand-tint/20 bg-brand-tint/5 space-y-2">
          <Label htmlFor="connection-import-text" className="text-xs font-medium text-brand">
            Paste the text to import
          </Label>
          <textarea
            id="connection-import-text"
            data-testid="connection-import-text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={6}
            spellCheck={false}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            className="w-full rounded-md bg-panel border border-hairline focus:border-brand-tint/50 text-xs font-mono p-2"
          />
          {declaration.runs === "server" && (
            <p data-testid="connection-import-disclosure" className="text-xs text-fg-muted">
              {SENT_TO_SERVER}
            </p>
          )}
          {declaration.runs === "browser" && reader?.state === "failed" && (
            <p role="alert" data-testid="connection-import-error" className="text-xs text-danger">
              {LOAD_FAILED}
            </p>
          )}
          {readRefusal !== null && (
            <p role="alert" data-testid="connection-import-error" className="text-xs text-danger">
              {readRefusal.kind === "refused" ? readRefusal.sentence : READ_FAILED}
            </p>
          )}
          <Button
            size="sm"
            type="button"
            data-testid="connection-import-read"
            disabled={!readable || text.trim() === ""}
            onClick={read}
            className="bg-brand-solid hover:bg-brand-solid-hover text-white h-9 px-4 text-xs font-medium"
          >
            Read
          </Button>
          {result !== null && result.refusals.length > 0 && (
            <ul data-testid="connection-import-refusals" className="space-y-1 text-xs text-warning">
              {result.refusals.map((refusal, index) => (
                // oxlint-disable-next-line react/no-array-index-key -- two refusals can read the same; the list is read-only and rebuilt whole on every read.
                <li key={index}>{refusal}</li>
              ))}
            </ul>
          )}
          {result !== null && result.contexts.length === 0 && result.refusals.length === 0 && (
            <p data-testid="connection-import-empty" className="text-xs text-fg-muted">
              {NOTHING_FOUND}
            </p>
          )}
          {result !== null && result.contexts.length > 0 && (
            <fieldset className="flex flex-col gap-1">
              <legend className="sr-only">Entries found</legend>
              {result.contexts.map((context, index) => (
                <button
                  // oxlint-disable-next-line react/no-array-index-key -- two entries can share a name; the list is read-only and rebuilt whole on every read.
                  key={index}
                  type="button"
                  data-testid="connection-import-context"
                  onClick={() => apply(context)}
                  className="text-left text-xs px-2 py-1.5 rounded-md border border-hairline bg-panel hover:bg-raised"
                >
                  Fill the form from {context.name}
                </button>
              ))}
            </fieldset>
          )}
        </div>
      )}
    </div>
  );
}
