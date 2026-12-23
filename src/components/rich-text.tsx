import type { ReactNode } from "react";
import { PencilLine } from "lucide-react";
import { CopyButton } from "@/components/copy-button";
import { PipeTableView, readPipeTable } from "@/components/rich-text-table";
import { useEngineCatalog } from "@/hooks/use-client-catalog";
import { clientFenceTags } from "@/lib/catalog/client-fence-tags";
import { isQueryFenceTag } from "@/lib/sql/fence-tags";
import { cn } from "@/lib/utils";

/**
 * Renders the inline markup an LLM emits — `**bold**` and `` `code` `` — as React nodes.
 *
 * Security: this replaces two string-concatenating renderers whose output was passed to
 * dangerouslySetInnerHTML. The input is LLM output derived from database identifiers and
 * monitoring data, both of which an attacker can influence, so it must never reach an HTML
 * parser. Returning React nodes makes escaping structural rather than a step someone can
 * forget to apply.
 *
 * Expects a single line: neither pattern is matched with the `s` flag, so no marker can
 * pair across a newline. Every caller splits its input on `\n` before calling this per line.
 */
export function renderInline(text: string): ReactNode[] {
  // One pass over both markers rather than one pass each, so a line holding both
  // renders them in the order they appear instead of in the order the passes ran.
  const pattern = /\*\*(.*?)\*\*|`([^`]+)`/g;
  const nodes: ReactNode[] = [];
  let cursor = 0;
  let key = 0;
  let match = pattern.exec(text);

  while (match !== null) {
    if (match.index > cursor) {
      nodes.push(text.slice(cursor, match.index));
    }

    nodes.push(
      match[1] === undefined ? (
        <code key={key} className="rounded bg-fill px-1 font-mono text-[0.9em] text-fg-secondary">
          {match[2]}
        </code>
      ) : (
        <strong key={key} className="text-fg">
          {match[1]}
        </strong>
      ),
    );

    key += 1;
    cursor = match.index + match[0].length;
    match = pattern.exec(text);
  }

  if (cursor < text.length) {
    nodes.push(text.slice(cursor));
  }

  return nodes;
}

/** A heading line: the hash marks, then at least one space, then what it says. The line may end in CRLF. */
const HEADING_LINE = /^(#{1,6})\s+(.*)\r?$/;

/** A bullet: a dash or asterisk followed by a space, which `**bold**` cannot be. The line may end in CRLF. */
const BULLET_LINE = /^\s*[-*]\s+(.*)\r?$/;

/** A numbered item: its number, a full stop or a bracket, a space, and what it says. The line may end in CRLF. */
const NUMBERED_LINE = /^\s*(\d{1,9})[.)]\s+(\S.*?)\r?$/;

/**
 * A fence line: three backticks, and whatever the model called the block.
 *
 * The info string may hold no backtick, and that restriction is doing real work rather
 * than following the spec for its own sake. CommonMark forbids it so that a whole fence
 * written on ONE line — ```` ```sql SELECT 1``` ```` — is not read as an opener; without
 * the rule, that single line opens a block nothing closes and the entire rest of the
 * plan is swallowed into it. One malformed line would take the whole output with it, so
 * such a line is left as the ordinary prose it renders as today.
 */
const FENCE_LINE = /^\s*```([^`]*)$/;

export interface ProseOptions {
  /**
   * Puts a fenced statement into the host's editor. Absent where the host has no
   * editor to put one in, and the control is then not rendered — the rule every
   * affordance in the agent rail follows.
   *
   * The control is offered for a block whose tag the page's engine catalog reads as a
   * query tag (`clientFenceTags` of `useEngineCatalog()`), so a provider package's id and
   * its declared aliases offer it the moment the catalog serves the package. A host that
   * passes this renders inside the engine catalog value every Studio page and the
   * library render; a host that passes none reads no catalog.
   */
  readonly onApplySql?: (sql: string) => void;
  /**
   * A statement the surface AROUND this prose is already displaying verbatim, whose
   * fenced block is therefore not printed here a second time.
   *
   * Measured in Chrome on 2026-08-21. A plan run's closing prose is the text its
   * statement was read OUT of, so the statement is inside it — and every surface that
   * rendered that prose reprinted the statement at full weight: the answer card showed
   * the statement, then the same statement again inside its own "Why this statement"
   * fold, and the transcript entry a few hundred pixels below printed it a third time.
   * One draft, three copies, each with its own clipboard.
   *
   * Keyed on the TEXT and not on a flag, deliberately: the recorded deliverable is read
   * out of this prose by `readPlanStatement`, which joins and trims a fence's lines
   * exactly as `closeFence` below does, so the block that matches is the block the
   * ledger took — and every OTHER block still renders, because a second block is not a
   * second copy of anything.
   *
   * Several where the surface shows several, each the one block it is.
   *
   * It suppresses one BLOCK and never a word of prose. The text around it is rendered
   * unchanged, and a caller's "Copy all" takes the string the model wrote rather than
   * this rendering of it, so nothing here narrows what a user can carry away.
   */
  readonly cardedStatement?: string | readonly string[];
  /**
   * `reading` for prose that is itself what the person came for, the agent's answer: body text at 14 px, a code block at
   * 12 px and nothing smaller. Absent, prose is set as a note beside something else.
   */
  readonly size?: ProseSize;
}

type ProseSize = "note" | "reading";

/** The classes of each size. */
const PROSE_CLASSES: Readonly<Record<ProseSize, { body: string; heading: string; code: string; control: string }>> = {
  note: {
    body: "text-xs leading-relaxed text-fg-tertiary",
    heading: "text-xs font-medium text-fg-secondary",
    code: "text-[0.625rem]",
    control: "text-[0.625rem]",
  },
  reading: {
    body: "text-sm leading-relaxed text-fg",
    heading: "text-sm font-medium text-fg",
    code: "text-xs",
    control: "text-xs",
  },
};

/** A statement as the ledger takes it out of a fence, without a last semicolon, which one copy of two can lack. */
const statementText = (code: string): string => code.trim().replace(/;$/, "").trimEnd();

/**
 * One fenced block: the model's text as typed, and what a reader may do with it.
 *
 * The controls sit UNDER the block rather than floating over its corner. A plan's SQL
 * is often wider than the rail, so the block scrolls sideways; a control pinned inside
 * it would sit on top of the text a user is reading, and one pinned outside the scroll
 * would drift away from it.
 */
function CodeBlock({
  code,
  tag,
  size,
  onApplySql,
}: {
  readonly code: string;
  readonly tag: string | undefined;
  readonly size: ProseSize;
  readonly onApplySql: ((sql: string) => void) | undefined;
}) {
  const classes = PROSE_CLASSES[size];
  return (
    <div className="mt-1">
      {/*
        `bg-sunken`, not the `bg-black/40` this replaced: a fenced block is a
        RECESSED surface, not a scrim. A translucent black stays black over a
        light page, which would leave the one dark rectangle on the card.
      */}
      <pre
        className={cn(
          "overflow-x-auto rounded bg-sunken p-1.5 font-mono text-fg-secondary whitespace-pre",
          classes.code,
        )}
      >
        {code}
      </pre>
      <div className="mt-0.5 flex items-center gap-1">
        {onApplySql !== undefined && <ApplyControl code={code} tag={tag} onApplySql={onApplySql} />}
        <CopyButton text={code} testId="prose-code-copy" className={classes.control} />
      </div>
    </div>
  );
}

/**
 * A block's "Open in new tab" control, rendered only where the host offers an editor: offered when the page's engine
 * catalog reads the block's tag as a query tag, and nothing otherwise.
 *
 * @throws {EngineCatalogOutsideProviderError} Rendered outside an engine catalog value.
 */
function ApplyControl({
  code,
  tag,
  onApplySql,
}: {
  readonly code: string;
  readonly tag: string | undefined;
  readonly onApplySql: (sql: string) => void;
}) {
  const catalog = useEngineCatalog();
  if (!isQueryFenceTag(tag, clientFenceTags(catalog))) return null;
  return (
    <button
      type="button"
      data-testid="prose-code-apply"
      onClick={() => onApplySql(code)}
      className="flex items-center gap-1 px-1.5 py-0.5 rounded text-[0.625rem] text-fg-tertiary hover:bg-fill hover:text-fg transition-colors"
    >
      <PencilLine strokeWidth={1.5} className="w-3 h-3" />
      Open in new tab
    </button>
  );
}

/**
 * Renders a block of model prose (#373 review).
 *
 * Measured in plan mode against a live model: the closing statement came back as
 * markdown — `### Step 1: Schema Integrity`, `* **What to inspect:** …` — and the rail
 * rendered it into one paragraph as literal characters. Plan mode's entire output is
 * one such block, so the mode read as broken.
 *
 * Three properties, in the order they matter:
 *
 *  - **No HTML parser, ever.** It is the same rule `renderInline` above was written
 *    for: this is text a model wrote after reading a database, and it reaches the page
 *    as React nodes so that escaping is structural. There is no `dangerouslySetInnerHTML`
 *    on this path and no markdown library that could produce one.
 *  - **Only what the models actually emit**, which is headings, bullets, numbered lists,
 *    tables, bold, paragraphs, inline code and fenced blocks. Not a markdown engine: no
 *    links and no images. Anything else stays the characters the model typed, which is
 *    the honest rendering of text this build does not interpret.
 *  - **A fenced block is verbatim, and it is the reason this reads fences at all**
 *    (#389). Plan mode is toolless, so its entire output is one of these blocks, and a
 *    plan worth having contains SQL. Without fence handling that SQL arrived as
 *    paragraphs of literal backticks with its whitespace collapsed — unreadable, and
 *    with no way to get it into the editor. Nothing inside a fence is read as prose:
 *    a `-` there is a minus sign and a `*` is a star, because that is what the model
 *    typed and a code block is the one place markup must not be interpreted.
 *  - **Every heading renders at ONE level**, whatever the hash count. The heading
 *    outline of the page belongs to the application; a model's hash count is a claim
 *    about the structure of its own answer, not about this document, and letting it
 *    emit an `h1` inside a timeline entry would let untrusted text pose as chrome.
 *
 * Callers are expected to render the result inside a container that keeps the quoting
 * boundary visible, because prose being READABLE must not make it look like the
 * application speaking.
 */
export function renderProse(text: string, options: ProseOptions = {}): ReactNode[] {
  const blocks: ReactNode[] = [];
  /** The list being collected: its items, and the number of its first one where it is numbered. */
  let list: { readonly start: number | null; readonly items: string[] } | null = null;
  let key = 0;
  /** The fence being collected, or null outside one. */
  let fence: { readonly tag: string | undefined; readonly lines: string[] } | null = null;

  const classes = PROSE_CLASSES[options.size ?? "note"];

  const closeList = (): void => {
    if (list === null) return;
    // Grouped rather than emitted per line: a `li` outside a list is not a list, and a
    // model writes its bullets as consecutive lines.
    const items = list.items.map((item, index) => (
      // Position IS the identity here: the list is rebuilt whole from one string,
      // so there is no reordering for an index key to get wrong.
      <li key={index} className={classes.body}>
        {renderInline(item)}
      </li>
    ));
    blocks.push(
      list.start === null ? (
        <ul key={key} className="list-disc space-y-0.5 pl-4">
          {items}
        </ul>
      ) : (
        <ol key={key} start={list.start} className="list-decimal space-y-0.5 pl-6">
          {items}
        </ol>
      ),
    );
    key += 1;
    list = null;
  };

  /** Adds an item to the open list of its sort, or to a new one. */
  const addItem = (item: string, number: number | null): void => {
    if (list !== null && (list.start === null) !== (number === null)) closeList();
    list ??= { start: number, items: [] };
    list.items.push(item);
  };

  const { cardedStatement = [] } = options;
  const carded = new Set(
    (typeof cardedStatement === "string" ? [cardedStatement] : cardedStatement).map(statementText),
  );

  const closeFence = (): void => {
    if (fence === null) return;
    const code = fence.lines.join("\n");
    // A fence with nothing in it is not a code block, for the same reason a heading
    // with nothing after it is not a heading: it would render an empty box offering a
    // copy of nothing. And the one block the caller is already showing verbatim is not
    // printed either — see `cardedStatement`.
    if (code.trim().length > 0 && !carded.has(statementText(code))) {
      blocks.push(
        <CodeBlock
          key={key}
          code={code}
          tag={fence.tag}
          size={options.size ?? "note"}
          onApplySql={options.onApplySql}
        />,
      );
      key += 1;
    }
    fence = null;
  };

  const lines = text.split("\n");
  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at];
    const marker = FENCE_LINE.exec(line);
    if (fence !== null) {
      // Inside a fence NOTHING is prose — including a line that looks like a bullet or
      // a heading — so this branch comes before every other reading of the line.
      if (marker === null) fence.lines.push(line);
      else closeFence();
      continue;
    }
    if (marker !== null) {
      closeList();
      const tag = marker[1].trim().toLowerCase();
      fence = { tag: tag.length === 0 ? undefined : tag, lines: [] };
      continue;
    }

    const bullet = BULLET_LINE.exec(line);
    if (bullet !== null) {
      addItem(bullet[1], null);
      continue;
    }
    const numbered = NUMBERED_LINE.exec(line);
    if (numbered !== null) {
      addItem(numbered[2], Number(numbered[1]));
      continue;
    }
    closeList();

    const table = readPipeTable(lines, at);
    if (table !== null) {
      blocks.push(<PipeTableView key={key} table={table} className={classes.body} inline={renderInline} />);
      key += 1;
      at += table.lines - 1;
      continue;
    }

    // `trimStart` rather than `trim`: the space after the hashes is what makes a
    // heading a heading — `#1` and `#orders` are ordinary words a model writes — and
    // trimming the end first would turn a bare `### ` into a line that never matched.
    const heading = HEADING_LINE.exec(line.trimStart());
    const title = heading === null ? "" : heading[2].trim();
    if (heading !== null) {
      // A heading with nothing after it is not a heading; rendering one would put an
      // empty landmark in front of a screen reader.
      if (title.length > 0) {
        blocks.push(
          <h4 key={key} className={cn("mt-2", classes.heading)}>
            {renderInline(title)}
          </h4>,
        );
        key += 1;
      }
      continue;
    }

    if (line.trim().length === 0) continue;
    blocks.push(
      <p key={key} className={classes.body}>
        {renderInline(line)}
      </p>,
    );
    key += 1;
  }

  closeList();
  // A fence the model never closed still renders what it holds: a run cut off at its
  // turn limit or its deadline ends mid-block, and the statement it had written by then
  // is the half the user came for.
  closeFence();
  return blocks;
}
