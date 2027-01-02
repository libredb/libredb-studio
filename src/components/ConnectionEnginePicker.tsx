"use client";

import { type ReactElement, type ReactNode, type Ref, useImperativeHandle, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { EngineLocation } from "@libredb/provider-sdk/manifest";
import { Input } from "@/components/ui/input";
import type { ConnectionForm } from "@/hooks/use-connection-form";
import type { EngineNotInUse } from "@/lib/catalog/client-catalog";
import { type EngineMatch, searchEngines } from "@/lib/catalog/engine-search";
import { unusedSearchSentence } from "@/lib/catalog/engines-not-in-use";
import { cn } from "@/lib/utils";

type PickerEngine = ConnectionForm["dbTypes"][number];

/** The heading of each location's group in the engine picker, where its declaration places an engine. */
const LOCATION_HEADINGS: Readonly<Record<EngineLocation, string>> = { external: "External", embedded: "Embedded" };

export interface ConnectionEnginePickerHandle {
  /**
   * Escape pressed on `target`: clears a search text, else closes a list Change opened, and answers true; false when
   * neither is there to undo. Closing the list gives the focus to Change only where `target` is inside the picker; a
   * focus elsewhere stays where it is.
   */
  escape(target: EventTarget | null): boolean;
}

/**
 * The connection dialog's engine picker: the engines the page's catalog serves, grouped by location under a search,
 * with a prompt while a new connection names no engine, or a line saying that there is none to choose. Once an engine is
 * chosen one row names it in place of the list, so its form starts on screen, and `Change` opens the list again under
 * the row.
 */
export function ConnectionEnginePicker({
  ref,
  engines,
  unused,
  type,
  locked,
  onChoose,
  unusedList,
  initialQuery = "",
}: {
  readonly ref?: Ref<ConnectionEnginePickerHandle>;
  readonly engines: ConnectionForm["dbTypes"];
  /** The engines on the server that are not in use: a search that finds no other is answered with their names. */
  readonly unused: readonly EngineNotInUse[];
  readonly type: string | null;
  /** An existing connection's engine cannot change: the row alone. */
  readonly locked: boolean;
  /** Called only with an engine other than the chosen one. */
  readonly onChoose: (type: string) => void;
  /** Draws the engines not in use for somebody who can add one, all or those the search text finds. */
  readonly unusedList?: (query: string) => ReactNode;
  /** The search text the dialog opens with. */
  readonly initialQuery?: string;
}): ReactElement {
  /** Whether Change opened the list under the chosen engine's row. */
  const [reopened, setReopened] = useState(false);
  const [query, setQuery] = useState(initialQuery);
  const pickerRef = useRef<HTMLDivElement | null>(null);
  const rowRef = useRef<HTMLDivElement | null>(null);
  const changeRef = useRef<HTMLButtonElement | null>(null);

  const closeList = () => {
    setReopened(false);
    setQuery("");
  };

  // A type that changed by any path, a card, a paste or the dialog's own reset, closes the list, during render and not
  // in an effect, so the list is never painted open over another engine's form.
  const [lastType, setLastType] = useState(type);
  if (type !== lastType) {
    setLastType(type);
    closeList();
  }

  /** Closes a list Change opened without a choice: the focus was in what is taken away, or on Change itself. */
  const closeReopened = () => {
    flushSync(closeList);
    changeRef.current?.focus();
  };

  const choose = (engine: string) => {
    // Flushed, so the row and the form under it are drawn when the focus and the scroll reach for them: the pressed
    // card is gone with the list, and the page would otherwise be left with no focus at all.
    flushSync(() => {
      if (engine !== type) onChoose(engine);
      closeList();
    });
    changeRef.current?.focus({ preventScroll: true });
    rowRef.current?.scrollIntoView({ block: "start" });
  };

  useImperativeHandle(ref, () => ({
    escape(target) {
      if (query !== "") {
        setQuery("");
        return true;
      }
      if (!reopened) return false;
      // A focus in another box, or on the dialog itself after a click on blank space, loses nothing: it stays there.
      if (target instanceof Node && pickerRef.current?.contains(target)) closeReopened();
      else closeList();
      return true;
    },
  }));

  const chosen = engines.find((engine) => engine.value === type);
  const listed = !locked && (type === null || reopened);
  const matches = listed ? searchEngines(engines, query) : [];

  /**
   * The list's groups: each run of one location in the order `engines` lists them, which is the external engines and
   * then the embedded ones. A location no engine found has draws no group.
   */
  const groups: { location: EngineLocation; matches: EngineMatch<PickerEngine>[] }[] = [];
  for (const match of matches) {
    const last = groups.at(-1);
    if (last?.location === match.engine.location) last.matches.push(match);
    else groups.push({ location: match.engine.location, matches: [match] });
  }

  return (
    <div ref={pickerRef} data-testid="connection-engine-picker" className="space-y-3">
      {type === null && (
        <p id="engine-prompt" className="text-xs text-fg-muted">
          {engines.length === 0 ? "No engine is in use on this server." : "Choose the engine this connection is for."}
        </p>
      )}
      {chosen !== undefined && (
        <div
          ref={rowRef}
          className="flex items-center gap-2 px-3 py-2 scroll-mt-4 rounded-lg border bg-brand-solid/10 border-brand-tint/50"
        >
          <chosen.icon className={cn("w-3.5 h-3.5 shrink-0", chosen.color)} />
          <span
            id="engine-chosen-name"
            data-testid="connection-engine-chosen-name"
            className="text-xs font-medium text-fg"
          >
            {chosen.label}
          </span>
          {!locked && (
            <button
              ref={changeRef}
              type="button"
              onClick={() => (reopened ? closeReopened() : setReopened(true))}
              aria-label="Change engine"
              aria-describedby="engine-chosen-name"
              aria-expanded={reopened}
              className="ml-auto -mr-2 -my-1 text-xs font-medium text-brand hover:text-brand-bright transition-colors px-2 py-1 rounded-md hover:bg-brand-tint/10"
            >
              Change
            </button>
          )}
        </div>
      )}
      {listed && (
        <>
          <Input
            type="search"
            id="engine-search"
            aria-label="Search engines"
            placeholder="Search by engine or compatible product"
            autoComplete="off"
            spellCheck={false}
            // Only a list Change opened: a new connection's dialog opens with the focus where it always was.
            autoFocus={type !== null}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="h-10 bg-panel dark:bg-panel border-hairline focus:border-brand-tint/50 transition-all text-xs"
          />
          {/* Mounted while the list is, and empty until nothing matches, so a screen reader announces the sentence. */}
          <output className="text-xs text-fg-muted">
            {query !== "" && matches.length === 0
              ? (unusedSearchSentence(unused, query, unusedList !== undefined) ??
                `No engine or compatible product matches "${query}".`)
              : ""}
          </output>
        </>
      )}
      {groups.map((group) => (
        <fieldset key={group.location} aria-labelledby={`engine-group-${group.location}`} className="space-y-2">
          <p id={`engine-group-${group.location}`} className="text-xs font-medium text-fg-muted">
            {LOCATION_HEADINGS[group.location]}
          </p>
          <div className="grid grid-cols-2 gap-3">
            {group.matches.map(({ engine, product }) => (
              <button
                key={engine.value}
                onClick={() => choose(engine.value)}
                /*
                 * WHICH ENGINE IS CHOSEN IS SAID, not only drawn. The chosen card is a tint and a
                 * glow and nothing else, so a screen reader was told of a grid of buttons and nothing
                 * about which one is active - found by reading the accessibility tree of the dialog.
                 */
                aria-pressed={type === engine.value}
                className={cn(
                  "flex flex-col items-center justify-center p-3 md:p-4 rounded-xl border transition-all duration-200 gap-2 group",
                  type === engine.value
                    ? "bg-brand-solid/10 border-brand-tint/50 shadow-[0_0_20px_rgba(59,130,246,0.1)]"
                    : "bg-panel border-hairline hover:border-hairline-strong hover:bg-raised",
                )}
              >
                <engine.icon
                  className={cn(
                    "w-6 h-6 mb-1 transition-transform group-hover:scale-110",
                    type === engine.value ? engine.color : "text-fg-subtle",
                  )}
                />
                <span className={cn("text-xs font-medium", type === engine.value ? "text-fg" : "text-fg-muted")}>
                  {engine.label}
                </span>
                {product !== undefined && <span className="text-xs text-fg-muted">serves {product}</span>}
              </button>
            ))}
          </div>
        </fieldset>
      ))}
      {listed && unusedList?.(query)}
    </div>
  );
}
