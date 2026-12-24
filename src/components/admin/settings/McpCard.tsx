import { type KeyboardEvent, type MouseEvent, type ReactNode, useState } from "react";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { type AdminSettings, changesOf } from "@/hooks/use-admin-settings";
import { useReturnFocus } from "@/hooks/use-return-focus";
import { getBasePath, withBasePath } from "@/lib/config/base-path";
import { mcpSwitch } from "@/lib/mcp/setting-rules";
import { newMcpTokenLabel } from "@/lib/mcp/token-label";
import type { FeatureState, SettingsAnswer } from "@/lib/settings/answer";
import { endsMcpTokens, isMcpSwitchedOn, MCP_ADDRESS, MCP_ENABLED, MCP_LABEL, mcpSuggestions } from "./mcp-change";
import { type EditedRow, type FieldExtras, settingFieldId } from "./SettingField";
import { SettingsCard } from "./SettingsCard";

const TOKEN_PAGE = "/settings/mcp";
const SIGN_IN = "Changing the address or the label needs a sign-in from the last 10 minutes.";
const TURN_ON_CLOSED = "Turning it on now also saves the address or the label, which needs that sign-in.";
const QUIET_BUTTON = "border-hairline-strong dark:border-hairline-strong text-fg-tertiary";

/**
 * Whether a click is the second of a double click. Once the first is answered the button under the pointer is the
 * opposite one, which nobody pressed. The keyboard counts no clicks.
 */
const isSecondClick = (event: MouseEvent) => event.detail > 1;

/** Enter that is held down presses the button again and again, also once it is the opposite one. */
const ignoreHeldEnter = (event: KeyboardEvent) => {
  if (event.repeat && event.key === "Enter") event.preventDefault();
};

/** Whether MCP works, and where a person gets a token for it. */
function McpState({ state, address, isOff }: { state: FeatureState; address: string | null; isOff: boolean }) {
  const page = withBasePath(TOKEN_PAGE);
  return (
    <div className="space-y-1 p-4 text-sm break-words">
      <p className="text-fg-secondary">
        {"Lets people connect an AI client of their own to Studio. Each person makes a token for it on the "}
        <a
          href={page}
          target="_blank"
          rel="noreferrer"
          className="text-brand underline underline-offset-4 hover:text-brand-bright"
        >
          MCP page
        </a>
        {` of their own settings (${page}).`}
      </p>
      {state.on && (
        <p className="text-success">{address === null ? "Ready." : `Ready. Clients connect to ${address}.`}</p>
      )}
      {!state.on && isOff && <p className="text-fg-secondary">MCP is off.</p>}
      {!state.on && !isOff && <p className="text-warning">{state.sentence}</p>}
    </div>
  );
}

/** The question before a change that ends the tokens made so far. */
function TokensEndConfirm({ onConfirm, onCancel }: { onConfirm: () => void; onCancel: () => void }) {
  const returnFocus = useReturnFocus();
  return (
    <AlertDialog open onOpenChange={(open) => !open && onCancel()}>
      <AlertDialogContent className="border-hairline-strong bg-surface sm:max-w-md" {...returnFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle className="text-fg">End every MCP token?</AlertDialogTitle>
          <AlertDialogDescription className="text-fg-tertiary">
            Every MCP token made so far stops working. Change it?
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel
            type="button"
            className="border-hairline-strong dark:border-hairline-strong text-fg-tertiary"
          >
            Cancel
          </AlertDialogCancel>
          <Button type="button" className="bg-brand-solid text-white hover:bg-brand-solid-hover" onClick={onConfirm}>
            Change it
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/**
 * MCP: its switch, and what its tokens are bound to. Turning it on saves an address and a label with it where there are
 * none, for which it then needs a recent sign-in too, and a change that ends the tokens made so far asks first.
 */
export function McpCard({
  answer,
  onReadAgain,
  ...card
}: {
  id: string;
  label: string;
  settings: readonly EditedRow[];
  edit: AdminSettings;
  isOff: boolean;
  intro?: string;
  action?: ReactNode;
  answer: SettingsAnswer;
  onReadAgain: () => void;
}) {
  const { settings, edit, isOff } = card;
  const { drafts } = edit;
  const { signedInRecently: isRecent } = answer;
  const state = answer.states.mcp;
  const [newLabel] = useState(newMcpTokenLabel);
  /** Sends the change the question is about. */
  const [asked, setAsked] = useState<{ readonly go: () => void } | null>(null);

  const enabled = settings.find(({ name }) => name === MCP_ENABLED);
  const isOn = isMcpSwitchedOn(settings);
  // Said by the state above: what holds MCP off, or that its switch is not known.
  const isTold = enabled !== undefined && enabled.problem !== null && enabled.problem === state.sentence;
  // What the switch is set to, which a hold does not change; null for a text that is neither, or a value nobody knows.
  const setTo = enabled?.value == null ? null : mcpSwitch(enabled.value);
  const setText = setTo === null ? (enabled?.value ?? "Not on") : setTo === "on" ? "On" : "Off";
  const canSwitch = enabled?.lockedBy === null;
  const isGoingToDefault = canSwitch && drafts[MCP_ENABLED] !== undefined;
  // A person who puts the switch on its default is about to turn MCP off.
  const isSaveSuggesting = isOn && isRecent && !isGoingToDefault;
  const all = mcpSuggestions(settings, { origin: window.location.origin, basePath: getBasePath(), label: newLabel });
  const isSuggesting = !isOff && (isSaveSuggesting || (canSwitch && !isOn));
  const suggestions = Object.fromEntries(
    Object.entries(all).filter(([name]) => isSuggesting && (drafts[name] ?? "").trim() === ""),
  );

  const turnOn = { ...suggestions, [MCP_ENABLED]: "true" };
  const { set, unset } = changesOf({ ...drafts, ...turnOn }, settings);
  const isTurnOnClosed =
    canSwitch &&
    !isOn &&
    !isOff &&
    !isRecent &&
    settings.some(({ name, needsRecentSignIn }) => needsRecentSignIn && (name in set || unset.includes(name)));

  const how = `${isOn ? "Save" : "Turn on"} takes it unless you type another one.`;
  const suggest = (name: string, what: string): FieldExtras => {
    const text = suggestions[name];
    return text === undefined ? {} : { suggestion: text, hints: [`Suggested: ${text}${what}. ${how}`] };
  };
  const label = suggest(MCP_LABEL, "");
  const address = suggest(MCP_ADDRESS, ", the address in your browser");
  const lockOf = (name: string) => settings.find((row) => row.name === name)?.lockedBy;
  const isLabelOpen = !isOff && lockOf(MCP_LABEL) === null;
  // The server cannot replace a label of the environment, so there the address alone tells the tokens apart.
  const isAddressAlone = !isOff && lockOf(MCP_ADDRESS) === null && lockOf(MCP_LABEL) === MCP_LABEL;
  const extras: Record<string, FieldExtras> = {
    [MCP_ENABLED]: {
      lock: isTold ? null : undefined,
      hints: isTurnOnClosed ? [TURN_ON_CLOSED] : [],
      control: (shared, save) => (
        <>
          <span className="text-sm text-fg">{isGoingToDefault ? "Off, the default" : setText}</span>
          {/* Both in one place, so that the button and the keyboard on it stay when its word changes. */}
          {canSwitch &&
            (isOn ? (
              <Button
                {...shared}
                type="button"
                size="sm"
                variant="outline"
                aria-invalid={undefined}
                aria-label="Turn off MCP"
                aria-disabled={edit.saving}
                className={`${QUIET_BUTTON} aria-disabled:opacity-50`}
                onKeyDown={ignoreHeldEnter}
                onClick={(event) => !isSecondClick(event) && save({ [MCP_ENABLED]: "false" }, [MCP_ENABLED])}
              >
                Turn off
              </Button>
            ) : (
              <Button
                {...shared}
                type="button"
                size="sm"
                aria-invalid={undefined}
                aria-label="Turn on MCP"
                aria-disabled={edit.saving || isTurnOnClosed}
                className="bg-brand-solid text-white hover:bg-brand-solid-hover aria-disabled:opacity-50"
                onKeyDown={ignoreHeldEnter}
                onClick={(event) => !isSecondClick(event) && !isTurnOnClosed && save(turnOn)}
              >
                Turn on
              </Button>
            ))}
          {isGoingToDefault && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label={`Keep the saved ${enabled.label}`}
              className={QUIET_BUTTON}
              onClick={() => {
                edit.setDraft(MCP_ENABLED, null);
                document.getElementById(settingFieldId(MCP_ENABLED))?.focus();
              }}
            >
              Keep it
            </Button>
          )}
        </>
      ),
    },
    [MCP_ADDRESS]: {
      ...address,
      hints: [
        ...(address.hints ?? []),
        ...(isAddressAlone ? ["An address used before makes its old tokens work again."] : []),
      ],
    },
    [MCP_LABEL]: {
      ...label,
      hints: [...(label.hints ?? []), ...(isLabelOpen ? ["A label used before makes its old tokens work again."] : [])],
    },
  };

  return (
    <>
      <SettingsCard
        {...card}
        settings={settings.map((row) => (row === enabled && isTold ? { ...row, problem: null } : row))}
        extras={extras}
        signIn={{ sentence: SIGN_IN, isRecent, onBack: onReadAgain }}
        given={isSaveSuggesting ? suggestions : undefined}
        beforeChange={(change, go) => (endsMcpTokens(settings, change) ? setAsked({ go }) : go())}
        beforeFields={
          <McpState
            state={state}
            address={settings.find(({ name }) => name === MCP_ADDRESS)?.value ?? null}
            // A server that was never set up also lists what is missing, which turning it on brings along.
            isOff={setTo === "off" && !isTold}
          />
        }
      />
      {asked !== null && (
        <TokensEndConfirm
          onCancel={() => setAsked(null)}
          onConfirm={() => {
            setAsked(null);
            asked.go();
          }}
        />
      )}
    </>
  );
}
