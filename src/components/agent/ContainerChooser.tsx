import { ChevronDown, ChevronRight } from "lucide-react";
import { type ReactNode, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { ClientAgentContainers } from "@/lib/catalog/client-catalog";
import { AGENT_CHOSEN_CONTAINERS_MAX } from "@/lib/db/inventory-bounds";
import { objectPathLabel, pathKey } from "@/lib/db/object-path";
import { choiceLabel, type ContainerChoice, isBelow, isChosen, isCovered, toggled } from "./chosen-containers";
import { type ContainerList, ContainerLists, type ContainerReads } from "./container-lists";
import { type ContainerRow, containerRows } from "./container-rows";
import {
  BUTTONS,
  type ChooserWords,
  chooserWords,
  containerHolds,
  isUncounted,
  lockedWhileAnswered,
  NAMES,
  nameTheModelWrote,
  onlyIn,
  SOME_UNCOUNTED,
} from "./copy";
import { ACTIONS } from "./failure-copy";
import { Quoted } from "./Notice";
import { isComposing } from "./composing-key";
import { onTouchKeyboard } from "./touch-keyboard";

/** What the next questions are asked about, beside the permission menu, and the dialog that changes it. */
export function ContainerChooser({
  about,
  containers,
  choice,
  locked,
  open,
  reads,
  onOpenChange,
  onChoose,
}: {
  /** The open database. What the dialog has read is of this one, so another one is read anew. */
  readonly about: string;
  readonly containers: ClientAgentContainers;
  /** What the next question covers, or the one that is being answered. */
  readonly choice: ContainerChoice;
  /** A question is being answered with this one, so it is not changed now. */
  readonly locked: boolean;
  readonly open: boolean;
  readonly reads: ContainerReads;
  readonly onOpenChange: (open: boolean) => void;
  readonly onChoose: (choice: ContainerChoice) => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const label = choiceLabel(choice, containers);
  return (
    <>
      <Button
        ref={button}
        type="button"
        variant="ghost"
        size="sm"
        data-testid="agent-containers"
        aria-label={`${NAMES.containers}: ${locked ? lockedWhileAnswered(label) : label}`}
        aria-haspopup="dialog"
        // Not `disabled`, so that it can say why.
        aria-disabled={locked}
        title={label}
        className="h-7 min-w-0 shrink gap-1 px-1.5 text-xs font-normal text-fg-secondary has-[>svg]:px-1.5 aria-disabled:opacity-50"
        onClick={() => onOpenChange(!locked)}
      >
        <span className="truncate">{label}</span>
        <ChevronDown aria-hidden strokeWidth={1.5} className="size-3.5" />
      </Button>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          className="gap-3 p-4 sm:max-w-md"
          onOpenAutoFocus={(event) => {
            if (!onTouchKeyboard()) return;
            event.preventDefault();
            (event.currentTarget as HTMLElement).focus();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            button.current?.focus();
          }}
        >
          <Chooser
            key={about}
            containers={containers}
            choice={choice}
            label={label}
            reads={reads}
            onChoose={onChoose}
            onDone={() => onOpenChange(false)}
          />
        </DialogContent>
      </Dialog>
    </>
  );
}

/** What is in the dialog. It lives as long as the dialog is open, and with it everything that was read. */
function Chooser({
  containers,
  choice,
  label,
  reads,
  onChoose,
  onDone,
}: {
  readonly containers: ClientAgentContainers;
  readonly choice: ContainerChoice;
  readonly label: string;
  readonly reads: ContainerReads;
  readonly onChoose: (choice: ContainerChoice) => void;
  readonly onDone: () => void;
}) {
  const field = useRef<HTMLInputElement>(null);
  const [first] = useState(choice);
  const [lists] = useState(() => new ContainerLists(reads, first));
  const read = useSyncExternalStore(lists.subscribe, lists.snapshot);
  const [search, setSearch] = useState("");
  const [pressed, setPressed] = useState<ReadonlyMap<string, boolean>>(new Map());
  useEffect(() => lists.open(), [lists]);

  const depth = containers.levels.length;
  const words = useMemo(() => chooserWords(containers.levels), [containers]);
  const { rows, total, notListed, unread, unreadable } = useMemo(
    () => containerRows({ read, depth, first, search, pressed }),
    [read, depth, first, search, pressed],
  );
  const drawn = rows.filter((row) => row.kind === "container");
  useEffect(() => {
    // A count is asked for once, so one below a database that could not be listed waits until it is.
    lists.count(
      rows.flatMap((row) =>
        row.kind === "container" && row.missing !== "gone" && row.missing !== "unlisted" && row.path.length === depth
          ? [row.path]
          : [],
      ),
    );
  }, [lists, rows, depth]);

  const isSearching = search.trim() !== "";
  const isFull = (choice?.length ?? 0) >= AGENT_CHOSEN_CONTAINERS_MAX;
  const look = (): void => {
    if (isSearching) void lists.look(unread);
  };
  // The pressed button goes away with what it asked for, and would take the focus with it. A field that is focused calls
  // up a keyboard on the glass; there the dialog takes the focus itself.
  const toField = (): void => {
    if (!onTouchKeyboard()) field.current?.focus();
  };
  const counts = drawn.flatMap(({ path }) => read.counts.get(pathKey(path)) ?? []);
  const uncounted = counts.filter(isUncounted);
  const reason =
    uncounted.flatMap((each) => ("failure" in each ? [each.failure] : [])).at(0) ??
    read.countsRefused?.sentence ??
    null;
  const says = [
    ...(isFull ? [words.full(AGENT_CHOSEN_CONTAINERS_MAX)] : []),
    ...(total > drawn.length ? [words.shown(drawn.length, total)] : []),
    ...(notListed > 0 ? [words.notListed(notListed)] : []),
    ...(read.looking > 0 ? [words.lookingIn(read.looking)] : []),
    ...(isSearching && unreadable > 0 ? [words.unreadable(unreadable)] : []),
    ...(uncounted.length > 0 || read.countsRefused !== null ? [SOME_UNCOUNTED] : []),
  ];

  return (
    <>
      <DialogHeader className="gap-1.5 pr-6 text-left">
        <DialogTitle className="text-sm font-medium">{words.title}</DialogTitle>
        <DialogDescription className="text-xs">{words.about}</DialogDescription>
      </DialogHeader>
      <Input
        ref={field}
        type="text"
        value={search}
        aria-label={words.search}
        placeholder={words.search}
        className="h-8 text-sm"
        onChange={(event) => {
          setSearch(event.target.value);
          setPressed(new Map());
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !isComposing(event)) look();
        }}
      />
      <ul
        aria-label={words.title}
        className="h-[min(20rem,45dvh)] overflow-y-auto rounded-md border border-hairline py-1"
      >
        <Row
          name={choiceLabel(null, containers)}
          isTicked={choice === null}
          isLocked={choice === null}
          isDimmed={false}
          onPress={() => onChoose(null)}
        />
        {read.top.state !== "read" ? (
          <Unlisted
            list={read.top}
            words={words}
            level={0}
            onCheckAgain={() => {
              toField();
              void lists.readTop();
            }}
          />
        ) : (
          rows.length === 0 && (
            <Unlisted list={read.top} words={words} level={0} says={isSearching ? words.noMatch : undefined} />
          )
        )}
        {rows.map((row) =>
          row.kind === "list" ? (
            <Unlisted
              key={`below ${pathKey(row.parent)}`}
              list={row.list}
              words={words}
              level={1}
              onCheckAgain={() => {
                toField();
                void lists.readBelow([row.parent]);
              }}
            />
          ) : (
            <ContainerLine
              key={pathKey(row.path)}
              row={row}
              choice={choice}
              notes={notesOf(row, choice, words, read.counts.get(pathKey(row.path)))}
              isIndented={row.missing === undefined && row.path.length > 1}
              hasOpeners={depth > 1}
              words={words}
              onChoose={onChoose}
              onOpen={(isOpen) => {
                setPressed(new Map([...pressed, [pathKey(row.path), isOpen]]));
                if (isOpen) void lists.readBelow([row.path]);
              }}
            />
          ),
        )}
      </ul>
      <output data-testid="agent-containers-status" className="block h-10 overflow-y-auto text-xs text-fg-secondary">
        {says.map((sentence) => (
          <span key={sentence} className="block break-words">
            {sentence}
          </span>
        ))}
        {reason !== null && <Quoted>{reason}</Quoted>}
      </output>
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate text-xs text-fg-secondary" title={label}>
          {label}
        </span>
        <span className="flex shrink-0 gap-2">
          {isSearching && read.looking === 0 && unread.length > 0 && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2.5 text-xs"
              onClick={() => {
                toField();
                look();
              }}
            >
              {words.lookIn(unread.length)}
            </Button>
          )}
          <Button type="button" size="sm" className="h-7 px-3 text-xs" onClick={onDone}>
            {BUTTONS.done}
          </Button>
        </span>
      </div>
    </>
  );
}

type ContainerRowShown = Extract<ContainerRow, { kind: "container" }>;

/** What stands beside a name: that it is the default or gone, and what is in it. */
function notesOf(
  { path, isDefault, missing, holds }: ContainerRowShown,
  choice: ContainerChoice,
  words: ChooserWords,
  counts: Parameters<typeof containerHolds>[0] | undefined,
): string {
  const inside = holds?.isOpen === false ? (choice ?? []).filter((chosen) => isBelow(chosen, path)).length : 0;
  return [
    missing === "gone" ? words.notFound : null,
    isDefault ? words.isDefault : null,
    holds === undefined || holds.count === null ? null : words.holds(holds.count),
    inside === 0 ? null : words.chosen(inside),
    counts === undefined ? null : containerHolds(counts),
  ]
    .filter((note) => note !== null)
    .join(", ");
}

function ContainerLine({
  row: { path, missing, holds },
  choice,
  notes,
  isIndented,
  hasOpeners,
  words,
  onChoose,
  onOpen,
}: {
  readonly row: ContainerRowShown;
  readonly choice: ContainerChoice;
  readonly notes: string;
  readonly isIndented: boolean;
  readonly hasOpeners: boolean;
  readonly words: ChooserWords;
  readonly onChoose: (choice: ContainerChoice) => void;
  readonly onOpen: (isOpen: boolean) => void;
}) {
  const isAlone = missing !== undefined || path.length === 1;
  const name = nameTheModelWrote(isAlone ? objectPathLabel(path) : (path.at(-1) as string));
  const isTicked = isChosen(choice, path);
  const covered = isCovered(choice, path);
  const next = toggled(choice, path);
  const hasRoom = isTicked || (next?.length ?? 0) <= AGENT_CHOSEN_CONTAINERS_MAX;
  return (
    <Row
      name={name}
      // Two databases can hold schemas of one name, and the list tells a screen reader nothing of what is above.
      spokenName={isAlone ? undefined : onlyIn(name, nameTheModelWrote(objectPathLabel(path.slice(0, -1))))}
      notes={notes}
      isTicked={isTicked || covered}
      isLocked={covered || !hasRoom || (missing === "gone" && !isTicked)}
      onPress={() => onChoose(next)}
      isIndented={isIndented}
      opener={
        holds === undefined ? (
          hasOpeners && <span aria-hidden className="size-6 shrink-0" />
        ) : (
          <button
            type="button"
            aria-label={words.below(name)}
            aria-expanded={holds.isOpen}
            className="flex size-6 shrink-0 items-center justify-center rounded text-fg-tertiary hover:bg-fill hover:text-fg"
            onClick={() => onOpen(!holds.isOpen)}
          >
            {holds.isOpen ? (
              <ChevronDown aria-hidden strokeWidth={1.5} className="size-3.5" />
            ) : (
              <ChevronRight aria-hidden strokeWidth={1.5} className="size-3.5" />
            )}
          </button>
        )
      }
    />
  );
}

function Row({
  name,
  spokenName,
  notes = "",
  isTicked,
  isLocked,
  isDimmed = isLocked,
  onPress,
  isIndented = false,
  opener,
}: {
  readonly name: string;
  /** Where the drawn name alone does not say which one it is. */
  readonly spokenName?: string;
  readonly notes?: string;
  readonly isTicked: boolean;
  /** It cannot be changed now. Not `disabled`, which would drop the focus of the person who just pressed it. */
  readonly isLocked: boolean;
  readonly isDimmed?: boolean;
  readonly onPress: () => void;
  readonly isIndented?: boolean;
  readonly opener?: ReactNode;
}) {
  const id = useId();
  const beside = useId();
  return (
    <li className={`flex h-8 items-center gap-1.5 px-2 text-sm hover:bg-fill ${isIndented ? "pl-6" : ""}`}>
      {opener}
      <Checkbox
        id={id}
        checked={isTicked}
        aria-disabled={isLocked}
        aria-label={spokenName}
        aria-describedby={notes === "" ? undefined : beside}
        className={isDimmed ? "cursor-not-allowed opacity-50" : undefined}
        onCheckedChange={() => {
          if (!isLocked) onPress();
        }}
      />
      <label htmlFor={id} className="min-w-0 flex-1 truncate" title={name}>
        {name}
      </label>
      <span id={beside} className="max-w-[60%] shrink-0 truncate text-xs text-fg-secondary" title={notes}>
        {notes}
      </span>
    </li>
  );
}

/** What stands where a list would be: that it is being read, that it is empty, or why it could not be read. */
function Unlisted({
  list,
  words,
  level,
  says,
  onCheckAgain,
}: {
  readonly list: ContainerList;
  readonly words: ChooserWords;
  readonly level: number;
  /** Said instead of an empty list. */
  readonly says?: string;
  readonly onCheckAgain?: () => void;
}) {
  const failed = list.state === "unreadable";
  return (
    <li className={`space-y-1.5 px-2 py-1.5 text-xs text-fg-secondary ${level === 0 ? "" : "pl-14"}`}>
      <p>
        {failed ? words.failed(level) : list.state === "read" ? (says ?? words.empty(level)) : words.reading(level)}
      </p>
      {failed && list.sentence !== null && <Quoted>{list.sentence}</Quoted>}
      {failed && (
        <Button type="button" variant="outline" size="sm" className="h-7 px-2.5 text-xs" onClick={onCheckAgain}>
          {ACTIONS["check-again"]}
        </Button>
      )}
    </li>
  );
}
