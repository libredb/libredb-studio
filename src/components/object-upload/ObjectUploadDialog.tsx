"use client";

import { formatBytes } from "@libredb/provider-sdk/values";
import { Upload } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { TypedConfirmField } from "@/components/typed-confirm";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Spinner } from "@/components/ui/spinner";
import { useReturnFocus } from "@/hooks/use-return-focus";
import { objectPathLabel } from "@/lib/db/object-path";
import type { DatabaseConnection } from "@/lib/types";
import { runUpload, type UploadStep } from "./run-upload";
import { UPLOAD_STOPPED } from "./upload-requests";

/** What a file is asked to be uploaded to. */
export interface ObjectUploadRequest {
  readonly connection: DatabaseConnection;
  readonly kind: string;
  /** The object whose place the file takes, or the folder in which the reader names a new one. */
  readonly target: { readonly path: readonly string[] } | { readonly folder: string };
  /** Told the object's full name once the file is stored, or may be, and then after each look at what is there. */
  readonly onWritten: (name: string) => void;
}

/** The steps the reader leaves by Cancel only: there is something to end first. */
const RUNNING: ReadonlySet<UploadStep["at"]> = new Set(["looking", "sending", "stuck", "finishing"]);

const NO_NAME_TO_TYPE =
  "Replacing an object asks for the connection's name to be typed, but this connection has no name. Give it one first.";

/**
 * The dialog that puts one file of the reader's computer under an object's name (#3874). It is mounted for one request
 * and draws the steps of `runUpload` (src/components/object-upload/run-upload.ts), which holds everything about what is
 * sent, when, and what the reader is asked first.
 */
export function ObjectUploadDialog({ request, onClose }: { request: ObjectUploadRequest; onClose: () => void }) {
  const { connection, kind, target } = request;
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState("folder" in target ? target.folder : objectPathLabel(target.path));
  const [step, setStep] = useState<UploadStep>({ at: "file" });
  const run = useRef<AbortController | null>(null);
  const gone = useRef<AbortController | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const nameId = useId();
  const returnFocus = useReturnFocus();
  // A dialog that goes away with its page's view, not by its own buttons, leaves nothing running behind it.
  useEffect(
    () => () => {
      run.current?.abort();
      gone.current?.abort();
    },
    [],
  );

  const running = RUNNING.has(step.at);
  const choosing = step.at === "file";

  const choose = (chosen: File | undefined) => {
    if (chosen === undefined || !choosing) return;
    if ("folder" in target) {
      // Another file takes the place of the first one's name, and a name of the reader's own stays.
      if (file === null) setName(`${name}${chosen.name}`);
      else if (name.endsWith(file.name)) setName(`${name.slice(0, -file.name.length)}${chosen.name}`);
    }
    setFile(chosen);
    setStep({ at: "file" });
  };

  const start = () => {
    if (file === null || name === "") return;
    const path = "folder" in target ? [name] : target.path;
    const { signal } = (run.current = new AbortController());
    gone.current = new AbortController();
    void runUpload({
      connection,
      object: { path, kind },
      file,
      signal,
      gone: gone.current.signal,
      onStep: setStep,
      onWritten: () => request.onWritten(name),
    });
  };

  return (
    <Dialog open onOpenChange={() => (step.at === "confirm" ? run.current?.abort() : onClose())}>
      <DialogContent
        className="border-hairline-strong bg-surface text-fg sm:max-w-lg"
        // Each step has a button of its own to leave by.
        showCloseButton={false}
        onEscapeKeyDown={(event) => running && event.preventDefault()}
        onInteractOutside={(event) => event.preventDefault()}
        {...returnFocus}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Upload aria-hidden strokeWidth={1.5} className="h-4 w-4 text-brand" />
            {"folder" in target ? "Upload a file" : "Replace with a file"}
          </DialogTitle>
          <DialogDescription className="break-all text-fg-tertiary">
            {file === null
              ? "folder" in target
                ? "Choose one file of this computer."
                : `Choose the file that takes the place of ${name}.`
              : `${file.name}, ${formatBytes(file.size)}${file.type === "" ? "" : `, ${file.type}`}`}
          </DialogDescription>
        </DialogHeader>

        <input
          ref={picker}
          type="file"
          // The button below is what is seen, focused and announced.
          hidden
          data-testid="object-upload-file"
          onChange={(event) => {
            choose(event.target.files?.[0]);
            // The same file chosen again is a choice too: it may have changed since.
            event.target.value = "";
          }}
        />
        {choosing && (
          <Button
            type="button"
            variant="outline"
            className="h-20 border-dashed border-hairline-strong dark:border-hairline-strong"
            data-testid="object-upload-choose"
            onClick={() => picker.current?.click()}
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault();
              choose(event.dataTransfer.files[0]);
            }}
          >
            {file === null ? "Choose a file, or drop one here" : "Choose another file"}
          </Button>
        )}

        {file !== null && (
          <Field className="gap-2">
            <FieldLabel htmlFor={nameId} className="font-normal text-fg-secondary">
              Full name
            </FieldLabel>
            <Input
              id={nameId}
              value={name}
              onChange={(event) => setName(event.target.value)}
              readOnly={!choosing || !("folder" in target)}
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              className="border-hairline-strong bg-panel font-mono text-xs dark:border-hairline-strong dark:bg-panel"
            />
          </Field>
        )}

        <StepBody
          // A new question draws a new field: what was typed for the object before it says nothing about this one.
          key={step.at === "confirm" ? `confirm-${String(step.changed)}-${step.there?.size}` : step.at}
          step={step}
          size={file?.size ?? 0}
          connectionName={connection.name}
          onStart={file === null || name === "" ? undefined : start}
          onStop={() => run.current?.abort()}
          onClose={onClose}
        />
      </DialogContent>
    </Dialog>
  );
}

interface StepBodyProps {
  readonly step: UploadStep;
  /** The file's size in bytes. */
  readonly size: number;
  readonly connectionName: string;
  /** Absent while there is no file, or no name for it. */
  readonly onStart: (() => void) | undefined;
  readonly onStop: () => void;
  readonly onClose: () => void;
}

/** What a step says, and the buttons it leaves by. */
function StepBody({ step, size, connectionName, onStart, onStop, onClose }: StepBodyProps) {
  const [typed, setTyped] = useState(false);
  const stop = (
    <Button type="button" variant="outline" onClick={onStop}>
      Cancel
    </Button>
  );
  const close = (label: string) => (
    <Button type="button" variant="outline" onClick={onClose}>
      {label}
    </Button>
  );

  switch (step.at) {
    case "file":
      return (
        <>
          {step.told === UPLOAD_STOPPED ? (
            <output className="text-sm text-fg-secondary">{step.told}</output>
          ) : (
            step.told !== undefined && (
              <p role="alert" className="text-sm break-words text-danger">
                {step.told}
              </p>
            )
          )}
          <DialogFooter>
            {close(step.told === undefined ? "Cancel" : "Close")}
            <Button type="button" disabled={onStart === undefined} onClick={onStart}>
              Upload
            </Button>
          </DialogFooter>
        </>
      );
    case "confirm": {
      const { there, changed, onYes } = step;
      const unnamed = there !== null && connectionName === "";
      return (
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            // Enter in the field submits the form even while the button is disabled.
            if (there === null) onYes();
            else if (typed) onYes(connectionName);
          }}
        >
          <div role="alert" className="grid gap-1 text-sm break-words text-fg-secondary">
            {changed && <p>Something else was written under this name meanwhile, so your file was not stored.</p>}
            <p>
              {there === null
                ? "Nothing is there now."
                : `An object of ${formatBytes(there.size)} is there. ${there.replaced}`}
            </p>
            {unnamed && <p>{NO_NAME_TO_TYPE}</p>}
          </div>
          {there !== null && !unnamed && (
            <TypedConfirmField expected={connectionName} match="exact" onMatchChange={setTyped} />
          )}
          <DialogFooter>
            {stop}
            {there === null ? (
              <Button type="submit">Upload</Button>
            ) : (
              <Button type="submit" variant="destructive" disabled={!typed}>
                Replace
              </Button>
            )}
          </DialogFooter>
        </form>
      );
    }
    case "sending":
    case "stuck":
      return (
        <>
          <Progress
            aria-label="Bytes sent"
            value={(step.sent / Math.max(size, 1)) * 100}
            data-testid="object-upload-progress"
          />
          <p className="text-sm text-fg-secondary">{`${formatBytes(step.sent)} of ${formatBytes(size)} sent.`}</p>
          {step.at === "stuck" && (
            <p role="alert" className="text-sm break-words text-danger">
              {`The next part did not arrive. ${step.told}`}
            </p>
          )}
          <DialogFooter>
            {stop}
            {step.at === "stuck" && (
              <Button type="button" onClick={step.onAgain}>
                Send it again
              </Button>
            )}
          </DialogFooter>
        </>
      );
    case "looking":
    case "finishing":
    case "stopping":
      return (
        <>
          <Waiting for={step.at} />
          {/* A finish is not taken back. A stop goes on without its dialog. */}
          {step.at !== "finishing" && <DialogFooter>{step.at === "looking" ? stop : close("Close")}</DialogFooter>}
        </>
      );
    case "unsure":
      return (
        <>
          <p role="alert" className="text-sm break-words text-danger">
            {step.told}
          </p>
          {step.now !== undefined && <output className="text-sm break-words text-fg-secondary">{step.now}</output>}
          {step.onLook === undefined && <Waiting for="looking" />}
          <DialogFooter>
            {close("Close")}
            {/* Not `disabled`, which would drop the focus it was pressed with. */}
            <Button
              type="button"
              className="aria-disabled:opacity-50"
              aria-disabled={step.onLook === undefined}
              onClick={step.onLook}
            >
              Look at what is there
            </Button>
          </DialogFooter>
        </>
      );
    case "stored":
      return (
        <>
          <output className="grid gap-1 text-sm break-words text-fg-secondary">
            <span>{`Stored, ${formatBytes(step.size)}.`}</span>
            {step.notices.map((notice) => (
              <span key={notice}>{notice}</span>
            ))}
          </output>
          <DialogFooter>{close("Close")}</DialogFooter>
        </>
      );
  }
}

const WAITS = {
  looking: "Looking at what is there.",
  finishing: "Every part is sent. The server is putting the file together.",
  stopping: "Stopping the upload. Closing this does not interrupt that.",
} as const;

/** What the reader waits for. */
function Waiting({ for: what }: { readonly for: keyof typeof WAITS }) {
  return (
    <output className="flex items-center gap-2 text-sm text-fg-secondary">
      <Spinner aria-hidden />
      {WAITS[what]}
    </output>
  );
}
