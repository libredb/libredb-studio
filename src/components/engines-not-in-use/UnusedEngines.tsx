"use client";

import { ChevronRight } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { LoadAgain } from "@/components/admin/settings/SettingsNotices";
import { useKeptFocus } from "@/components/admin/settings/use-kept-focus";
import { Button } from "@/components/ui/button";
import type { AddingView, AddNote, EngineAdding } from "@/hooks/use-engine-adding";
import { adminSectionPath } from "@/lib/admin-sections";
import type { EngineNotInUse } from "@/lib/catalog/client-catalog";
import type { EngineMatch, SearchableEngine } from "@/lib/catalog/engine-search";
import { searchUnused } from "@/lib/catalog/engines-not-in-use";
import { withBasePath } from "@/lib/config/base-path";
import { cn } from "@/lib/utils";
import { inUseByNow, lineOf, restartStops } from "./adding-model";
import {
  ADDED_LATER,
  asksText,
  MOVED,
  notAddableText,
  outOfDateText,
  unusedCountText,
  waitsText,
} from "./adding-texts";

/**
 * What holds for every engine not in use: that they are not read yet, why none can be added, or when an added one can be
 * used. Once the server uses one of `unused`, those the page lists, loading the page again is what helps, whichever was
 * looked for.
 */
function stateText(view: AddingView, unused: readonly EngineNotInUse[]): string {
  if (view.kind === "failed") return `The engines could not be read: ${view.sentence}`;
  if (view.kind !== "ready") return "Reading the engines...";
  const { answer } = view;
  const byNow = inUseByNow(answer, unused);
  if (byNow.length > 0) return outOfDateText(byNow);
  return answer.access.writable ? ADDED_LATER : notAddableText(answer.access, answer);
}

/** Why the engine of `note` was not added, or null where it says something else. */
function noteText(note: AddNote | null): string | null {
  if (note?.kind === "moved") return MOVED;
  return note?.kind === "failed" ? `Not added: ${note.sentence}` : null;
}

/**
 * What a screen reader hears of the engines not in use. Drawn once and as long as the dialog is open, since a list and
 * the line of a pasted address can stand in it at once, and a failure leaves the keyboard on its button.
 */
export function AddingAnnouncements({ adding, unused }: { adding: EngineAdding; unused: readonly EngineNotInUse[] }) {
  return (
    <>
      <output className="sr-only">{noteText(adding.note)}</output>
      <output className="sr-only">{adding.view.kind !== "unread" && stateText(adding.view, unused)}</output>
    </>
  );
}

/** The engines not in use below the cards: one closed row with their number, or those a search text finds. */
export function UnusedEngines({
  adding,
  unused,
  query,
}: {
  adding: EngineAdding;
  unused: readonly EngineNotInUse[];
  query: string;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const id = useId();
  const matches = searchUnused(unused, query);
  if (query !== "") {
    return matches.length > 0 && <EngineLines adding={adding} unused={unused} matches={matches} hasHeading />;
  }
  return (
    <div>
      <button
        type="button"
        aria-expanded={isOpen}
        aria-controls={isOpen ? id : undefined}
        onClick={() => setIsOpen(!isOpen)}
        className="flex min-h-11 w-full items-center gap-2 rounded-md text-left text-xs font-medium text-fg-secondary hover:text-fg"
      >
        <ChevronRight
          aria-hidden
          strokeWidth={1.5}
          className={cn("size-3.5 transition-transform", isOpen && "rotate-90")}
        />
        {unusedCountText(unused.length)}
      </button>
      {isOpen && (
        <div id={id}>
          <EngineLines adding={adding} unused={unused} matches={matches} />
        </div>
      )}
    </div>
  );
}

/** The engine a pasted address is for. */
export function PastedEngine({
  adding,
  unused,
  engine,
}: {
  adding: EngineAdding;
  unused: readonly EngineNotInUse[];
  engine: string;
}) {
  const matches = searchUnused(unused, "").filter((match) => match.engine.value === engine);
  return <EngineLines adding={adding} unused={unused} matches={matches} hasHeading />;
}

/** One line for each of `matches`, each with what can be done for it, under what holds for all of `unused`. */
function EngineLines({
  adding,
  unused,
  matches,
  hasHeading = false,
}: {
  adding: EngineAdding;
  unused: readonly EngineNotInUse[];
  matches: readonly EngineMatch<SearchableEngine>[];
  hasHeading?: boolean;
}) {
  const { view, isBusy, read } = adding;
  const id = useId();
  const keepFocus = useKeptFocus(isBusy);
  const isUnread = view.kind === "unread";
  useEffect(() => {
    if (isUnread) void read();
  }, [isUnread, read]);
  const isFailed = view.kind === "failed";
  const isOutOfDate = view.kind === "ready" && inUseByNow(view.answer, unused).length > 0;

  return (
    <div className="text-xs leading-relaxed text-fg-secondary">
      {hasHeading && !isOutOfDate && <p className="pb-1 font-medium text-fg-muted">Not in use</p>}
      <p id={id} tabIndex={-1} className={cn("break-words outline-none", isFailed && "text-danger")}>
        {stateText(view, unused)}
      </p>
      {isFailed && (
        <LoadAgain
          isBusy={isBusy}
          className="max-md:h-11"
          onClick={() => {
            keepFocus(id);
            void read();
          }}
        />
      )}
      {!isOutOfDate && (
        <ul aria-label="Engines not in use">
          {matches.map(({ engine, product }) => (
            <EngineLine
              key={engine.value}
              id={`${id}-${engine.value}`}
              engine={engine}
              product={product}
              adding={adding}
              keepFocus={(...ids) => keepFocus(...ids, id)}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

/** The page with every engine, beside the dialog, so that what was typed here stays. */
const AllEngines = () => (
  <a
    href={withBasePath(adminSectionPath("providers"))}
    target="_blank"
    rel="noreferrer"
    className="inline-flex items-center text-brand hover:underline max-md:min-h-11"
  >
    All engines
  </a>
);

const SMALL = "h-11 px-4 text-xs md:h-8 aria-disabled:cursor-default aria-disabled:opacity-50";

function EngineLine({
  id,
  engine,
  product,
  adding,
  keepFocus,
}: {
  id: string;
  engine: SearchableEngine;
  product: string | undefined;
  adding: EngineAdding;
  keepFocus: (...ids: readonly string[]) => void;
}) {
  const { view, isBusy } = adding;
  const answer = view.kind === "ready" ? view.answer : null;
  const line = answer === null ? null : lineOf(answer, engine.value);
  const note = adding.note?.engine === engine.value ? adding.note : null;
  const isAdding = note?.kind === "adding";
  const isAsked = note?.kind === "asks" || (isAdding && note.wasAsked);
  const add = (
    <Button
      id={isAsked ? undefined : `${id}-add`}
      type="button"
      variant="outline"
      aria-label={`${isAdding ? "Adding" : "Add"} ${engine.label}`}
      aria-disabled={isBusy}
      className={SMALL}
      onClick={() => {
        if (isBusy) return;
        keepFocus(`${id}-text`, `${id}-add`);
        adding.add(engine.value);
      }}
    >
      {isAdding ? "Adding..." : "Add"}
    </Button>
  );
  const text =
    line?.kind === "waits"
      ? waitsText(line.names)
      : isAsked && answer !== null
        ? asksText(restartStops(answer), answer)
        : noteText(note);
  return (
    <li className="border-b border-hairline py-1 last:border-b-0 md:py-0.5">
      <div className="flex min-h-11 items-center gap-3 md:min-h-9">
        <span className="min-w-0 flex-1 break-words text-fg">
          {engine.label}
          {product !== undefined && <span className="block text-fg-muted">serves {product}</span>}
        </span>
        {line?.kind === "waits" && <span className="shrink-0 text-fg-muted">Added</span>}
        {line?.kind === "addable" && !isAsked && add}
      </div>
      {text !== null && (
        <p
          id={note?.kind === "moved" || note?.kind === "failed" ? undefined : `${id}-text`}
          tabIndex={-1}
          className={cn("scroll-mb-16 pb-2 break-words outline-none", note?.kind === "failed" && "text-danger")}
        >
          {text} {line?.kind === "waits" && <AllEngines />}
        </p>
      )}
      {line?.kind === "addable" && isAsked && (
        <div className="flex items-center gap-2 pb-2">
          {add}
          {!isAdding && (
            <Button
              type="button"
              variant="ghost"
              aria-label={`Cancel adding ${engine.label}`}
              className={SMALL}
              onClick={() => {
                keepFocus(`${id}-add`);
                adding.cancel();
              }}
            >
              Cancel
            </Button>
          )}
          <AllEngines />
        </div>
      )}
    </li>
  );
}
