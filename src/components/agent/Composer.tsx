import { attachmentPlace } from "@/lib/agent/attachments";
import { Paperclip, Plus, X } from "lucide-react";
import { type KeyboardEvent, type RefObject, useId, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { AgentPermission } from "@/lib/agent/types";
import type { Draft } from "./conversation-memory";
import { ATTACH, BUTTONS, NAMES, removeAttachment, sendName, WAITING_TO_SEND } from "./copy";
import type { EditorDesk } from "./editor-desk";
import { ContainerChooser } from "./ContainerChooser";
import { PermissionMenu } from "./PermissionMenu";
import type { PermissionChoice } from "./permissions";
import { onTouchKeyboard } from "./touch-keyboard";

/** Safari ends a composition before the Enter that ended it, and still marks that Enter with this code. */
const COMPOSING_KEY_CODE = 229;

/**
 * Attaches the text of the open tab, or the part of it that is selected, and names it as it is now. It is not there while
 * the question carries that very text.
 */
function AttachButton({
  editor,
  attached,
  onPress,
}: {
  readonly editor: EditorDesk;
  readonly attached: Draft["attachments"];
  readonly onPress: () => void;
}) {
  const place = useSyncExternalStore(editor.subscribe, () => editor.offered(attached));
  if (place === null) return null;
  return (
    <button
      type="button"
      data-testid="agent-attach"
      className="flex max-w-full items-center gap-1 rounded-md border border-dashed border-hairline-strong px-1.5 py-0.5 text-xs text-fg-secondary hover:bg-fill hover:text-fg"
      onClick={onPress}
    >
      <Plus aria-hidden strokeWidth={1.5} className="size-3 shrink-0" />
      <span className="sr-only">{ATTACH} </span>
      <span className="truncate" title={place}>
        {place}
      </span>
    </button>
  );
}

/** The box, what the question carries, what the agent may do with it, and the one button: Send, or Stop. */
export function Composer({
  box,
  draft,
  placeholder,
  choices,
  permission,
  chooser,
  working,
  stopping,
  canSend,
  describedBy,
  editor,
  onAttach,
  onChange,
  onChoose,
  onSend,
  onStop,
}: {
  readonly box: RefObject<HTMLTextAreaElement | null>;
  readonly draft: Draft;
  readonly placeholder: string;
  readonly choices: readonly PermissionChoice[];
  readonly permission: AgentPermission;
  /** What the question is about, left out where it cannot be limited. */
  readonly chooser?: Omit<Parameters<typeof ContainerChooser>[0], "locked">;
  /** A question is being answered, so the button stops it and the text waits. */
  readonly working: boolean;
  readonly stopping: boolean;
  /** False while a question is on its way, and where the model's window is too small to ask at all. */
  readonly canSend: boolean;
  /** The elements that say why nothing can be sent. */
  readonly describedBy?: string;
  /** The editor beside the panel, whose text the button above the box attaches. */
  readonly editor?: EditorDesk;
  readonly onAttach?: () => void;
  readonly onChange: (draft: Partial<Draft>) => void;
  readonly onChoose: (permission: AgentPermission) => void;
  readonly onSend: () => void;
  readonly onStop: () => void;
}) {
  const hint = useId();
  const waiting = useId();
  const { text, attachments } = draft;
  const isBlank = text.trim() === "";
  const waits = working && !isBlank;
  // Its Enter adds the line, and the button sends.
  const touch = onTouchKeyboard();

  const send = (): void => {
    if (!isBlank && !working && canSend) onSend();
    box.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing || event.keyCode === COMPOSING_KEY_CODE) return;
    const commands = event.ctrlKey || event.metaKey;
    if (!commands && (event.shiftKey || event.altKey || onTouchKeyboard())) return;
    event.preventDefault();
    // The editor's run command listens to the same keys.
    event.stopPropagation();
    // A key held down is one press.
    if (!event.repeat) send();
  };

  return (
    <div className="space-y-1.5 border-t border-hairline px-3 py-2">
      <div className="flex flex-wrap gap-1.5 empty:hidden">
        {attachments.length > 0 && (
          <ul aria-label={NAMES.attached} className="contents">
            {attachments.map((attachment, index) => {
              const name = attachmentPlace(attachment);
              return (
                <li
                  key={index}
                  className="flex max-w-full items-center gap-1 rounded-md border border-hairline-strong py-0.5 pr-0.5 pl-1.5 text-xs text-fg-secondary"
                >
                  <Paperclip aria-hidden strokeWidth={1.5} className="size-3 shrink-0" />
                  <span className="truncate" title={name}>
                    {name}
                  </span>
                  <button
                    type="button"
                    aria-label={removeAttachment(name)}
                    className="rounded p-0.5 text-fg-tertiary hover:bg-fill hover:text-fg"
                    onClick={() => {
                      onChange({ attachments: attachments.filter((_, other) => other !== index) });
                      box.current?.focus();
                    }}
                  >
                    <X aria-hidden strokeWidth={1.5} className="size-3" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {editor !== undefined && onAttach !== undefined && (
          <AttachButton editor={editor} attached={attachments} onPress={onAttach} />
        )}
      </div>
      <Textarea
        ref={box}
        data-testid="agent-box"
        aria-label={placeholder}
        aria-describedby={[hint, waits ? waiting : undefined, describedBy].filter(Boolean).join(" ")}
        placeholder={placeholder}
        value={text}
        rows={2}
        className="max-h-40 min-h-14 resize-none px-2.5 py-2"
        onChange={(event) => onChange({ text: event.target.value })}
        onKeyDown={onKeyDown}
      />
      <p id={hint} className="sr-only">
        {touch ? NAMES.buttonSends : NAMES.enterSends}
      </p>
      {waits && (
        <p id={waiting} className="text-xs text-fg-secondary">
          {WAITING_TO_SEND}
        </p>
      )}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-1">
          <PermissionMenu choices={choices} permission={permission} locked={working} onChange={onChoose} />
          {chooser !== undefined && <ContainerChooser {...chooser} locked={working} />}
        </div>
        {working ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="agent-stop"
            className="h-7 px-3 text-xs aria-disabled:opacity-50"
            aria-disabled={stopping}
            onClick={() => {
              onStop();
              box.current?.focus();
            }}
          >
            {BUTTONS.stop}
          </Button>
        ) : (
          <Button
            type="button"
            size="sm"
            data-testid="agent-send"
            className="h-7 px-3 text-xs aria-disabled:opacity-50"
            aria-label={sendName(permission)}
            // Not `disabled`, so that it can say why, and keeps the focus of the person who pressed it.
            aria-disabled={isBlank || !canSend}
            aria-describedby={describedBy}
            onClick={send}
          >
            {BUTTONS.send}
          </Button>
        )}
      </div>
    </div>
  );
}
