import { useState } from "react";
import type { AdminSettings } from "@/hooks/use-admin-settings";
import { AGENT_MINIMUM_WINDOW } from "@/lib/agent/context/window/ranges";
import { providerOf } from "@/lib/llm/model-defaults";
import type { LLMProviderType } from "@/lib/llm/types";
import type { SettingsAnswer } from "@/lib/settings/answer";
import { modelDraftsAfter, modelProvider, removingTakesKey, savingRemovesKey } from "./model-drafts";
import type { EditedRow, FieldExtras } from "./SettingField";
import { SettingsCard } from "./SettingsCard";
import { SignInAgain } from "./SignInAgain";

/** What a person needs to know to fill the card in for a provider. */
interface ProviderText {
  readonly label: string;
  /** Its name in a sentence. */
  readonly name: string;
  readonly key: string;
  readonly address: readonly string[];
  readonly model: string | null;
}

const OWN_ADDRESS = "Leave it empty unless a proxy stands between.";
const IN_A_CONTAINER =
  "Where Studio runs in a container, localhost is that container: type the name of the other machine.";

const PROVIDER_TEXTS: Readonly<Record<LLMProviderType, ProviderText>> = {
  gemini: {
    label: "Google Gemini (gemini)",
    name: "Google Gemini",
    key: "Needed. You make one in Google AI Studio.",
    address: [OWN_ADDRESS],
    model: null,
  },
  openai: {
    label: "OpenAI (openai)",
    name: "OpenAI",
    key: "Needed. You make one on the OpenAI platform, under API keys.",
    address: [OWN_ADDRESS],
    model: null,
  },
  ollama: {
    label: "Ollama (ollama)",
    name: "Ollama",
    key: "Ollama needs none. Type one only where a proxy in front of it asks for it.",
    address: [`It ends in /v1. ${IN_A_CONTAINER}`],
    model: "The name as the command ollama list shows it.",
  },
  custom: {
    label: "OpenAI-compatible server (custom)",
    name: "an OpenAI-compatible server",
    key: "Type one if the server asks for it.",
    address: [`Needed. It usually ends in /v1, such as http://localhost:8000/v1. ${IN_A_CONTAINER}`],
    model: "The name the server lists under /v1/models.",
  },
};

const PROVIDER_LABELS = Object.fromEntries(Object.entries(PROVIDER_TEXTS).map(([name, { label }]) => [name, label]));

/** In the order a person fills them in. */
const FIELD_ORDER = [
  "LLM_PROVIDER",
  "LLM_API_URL",
  "LLM_MODEL",
  "LLM_API_KEY",
  "LLM_MODEL_EFFORT",
  "LLM_CONTEXT_WINDOW",
];
const SIGN_IN = "Changing the key, the provider or the address needs a sign-in from the last 10 minutes.";

/** Why the key's variable closes the field of `name`: what is saved for it is not used, and what is used in its place. */
function lockedByKey(name: string, saved: string, used: string | null): string {
  const how = used === null ? `Set ${name} there.` : `Studio uses ${used}. Set ${name} there for another one.`;
  return `LLM_API_KEY is set in the environment, so ${saved} saved here is not used. ${how}`;
}

/** What the fields say because of the others: the hints of the provider, and what a save would do to saved values. */
function fieldTexts(edit: AdminSettings, rows: readonly EditedRow[], isOff: boolean) {
  const { drafts } = edit;
  const rowOf = (name: string) => rows.find((row) => row.name === name);
  const isOpen = (name: string) => !isOff && rowOf(name)?.lockedBy === null;
  const hint = (name: string, ...texts: readonly (string | null | undefined)[]) =>
    isOpen(name) ? texts.filter((text): text is string => text != null) : [];

  const provider = modelProvider(drafts, rows);
  const isOther = provider !== modelProvider({}, rows);
  const texts = Object.hasOwn(PROVIDER_TEXTS, provider) ? PROVIDER_TEXTS[provider as LLMProviderType] : undefined;
  const cleared = rows.filter(({ name, stored }) => stored !== null && drafts[name] === "" && name !== "LLM_PROVIDER");
  const key = rowOf("LLM_API_KEY");
  /** Marks a field the note under the provider speaks of. */
  const told = (name: string): FieldExtras =>
    isOther && cleared.some((row) => row.name === name) ? { isClearingTold: true } : {};

  const providerNotes =
    isOther && cleared.length > 0
      ? [`Saving also clears what was saved for the other provider: ${cleared.map(({ label }) => label).join(", ")}.`]
      : [];
  const keyNotes: string[] = [];
  if (edit.isKeyTakenOut) {
    keyNotes.push("The key you typed was taken out, because the provider or the address changed. Type it again.");
  }
  const isKeyGoing = savingRemovesKey(drafts, rows);
  if (isKeyGoing) {
    const elsewhere = isOther
      ? "The saved key was typed for another provider."
      : "The saved key was typed for another address. Type it again.";
    keyNotes.push(
      key?.stored?.inForce
        ? `${elsewhere} Saving removes the saved key.`
        : "Saving removes the saved key, unless it was typed for this provider and address.",
    );
  }
  const behindKey = (name: string, saved: string, used: string | null): FieldExtras => ({
    ...(rowOf(name)?.lockedBy === "LLM_API_KEY" && { lock: lockedByKey(name, saved, used) }),
    ...(removingTakesKey(name, rows) && { goesWithIt: "The saved key goes with it." }),
  });
  return {
    LLM_PROVIDER: {
      ...behindKey("LLM_PROVIDER", "a provider", PROVIDER_TEXTS[providerOf(provider)].name),
      valueLabels: PROVIDER_LABELS,
      notes: providerNotes,
    },
    LLM_API_URL: {
      ...told("LLM_API_URL"),
      ...behindKey("LLM_API_URL", "an address", rowOf("LLM_API_URL")?.default ?? null),
      hints: hint("LLM_API_URL", ...(texts?.address ?? []), "Studio does not check where a host name leads."),
    },
    LLM_MODEL: { ...told("LLM_MODEL"), hints: hint("LLM_MODEL", texts?.model) },
    LLM_API_KEY: {
      hints: key?.stored === null || isOther ? hint("LLM_API_KEY", texts?.key) : [],
      notes: keyNotes,
      isSecretGoing: isKeyGoing,
    },
    LLM_MODEL_EFFORT: {
      ...told("LLM_MODEL_EFFORT"),
      hints: hint("LLM_MODEL_EFFORT", provider === "openai" ? null : "Only OpenAI models take an effort."),
    },
    LLM_CONTEXT_WINDOW: {
      ...told("LLM_CONTEXT_WINDOW"),
      hints: hint("LLM_CONTEXT_WINDOW", `The agent starts at ${AGENT_MINIMUM_WINDOW.toLocaleString("en-US")} tokens.`),
    },
  } satisfies Record<string, FieldExtras>;
}

/**
 * What Studio asks, or what is missing, and what the agent lacks beside it. It does not say that the model works, which
 * the settings alone cannot tell.
 */
function ModelState({ answer, isOff }: { answer: SettingsAnswer; isOff: boolean }) {
  const { ai, agent } = answer.states;
  const valueOf = (name: string) => answer.settings.find((setting) => setting.name === name)?.value ?? null;
  const model = valueOf("LLM_MODEL");
  const provider = PROVIDER_TEXTS[providerOf(valueOf("LLM_PROVIDER") ?? undefined)].name;
  return (
    <div className="space-y-1 p-4 text-sm break-words">
      <p className="text-fg-secondary">
        The model the agent and the AI features ask.{!isOff && " Choose a provider, fill in what it needs and save."}
      </p>
      {ai.on ? (
        <p className="text-fg-secondary">{`Set up. Studio asks ${model === null ? provider : `${model} at ${provider}`}.`}</p>
      ) : (
        <p className="text-warning">{ai.sentence}</p>
      )}
      {ai.on && !agent.on && <p className="text-warning">{`The agent does not run: ${agent.sentence}`}</p>}
    </div>
  );
}

/** What a save of the model leaves to know: that it cannot be asked yet, or who sees the change later. */
function AfterSave({ ai }: { ai: SettingsAnswer["states"]["ai"] }) {
  return ai.on ? (
    <p className="text-sm break-words text-fg-secondary">
      People who have Studio open see the change to the agent after they load the page again.
    </p>
  ) : (
    <p className="text-sm break-words text-warning">{`The model cannot be asked yet: ${ai.sentence}`}</p>
  );
}

/**
 * The AI model: provider, address, model and key in one save. The provider and the address decide whose key it is, so
 * the card says what a change of them does to the rest before anything is saved.
 */
export function ModelCard({
  answer,
  settings,
  onReadAgain,
  ...card
}: {
  id: string;
  label: string;
  settings: readonly EditedRow[];
  edit: AdminSettings;
  isOff: boolean;
  answer: SettingsAnswer;
  onReadAgain: () => void;
}) {
  const { edit, isOff } = card;
  const { signedInRecently, warnings } = answer;
  // The key, the provider and the address.
  const guarded = settings.filter(({ needsRecentSignIn }) => needsRecentSignIn);
  // The fields are closed only for a sign-in that was too old before anybody typed. One that grows old meanwhile leaves
  // them open, also over a visit to another section: closing a field takes the text out of the person's hands.
  const [wasRecent, setWasRecent] = useState(
    signedInRecently || guarded.some(({ name }) => edit.drafts[name] !== undefined),
  );
  if (signedInRecently && !wasRecent) setWasRecent(true);

  const rows = FIELD_ORDER.flatMap((name) => settings.filter((setting) => setting.name === name));
  const names = rows.map(({ name }) => name);
  const provider = modelProvider(edit.drafts, rows);
  const shown = rows.map((row): EditedRow => {
    if (row.defaultsByProvider === null) return row;
    const byDefault = row.defaultsByProvider[provider] ?? null;
    return {
      ...row,
      default: byDefault,
      source: byDefault === null && row.source === "default" ? "unset" : row.source,
    };
  });

  function type(name: string, text: string | null) {
    const after = modelDraftsAfter({ name, text }, edit.drafts, rows, edit.saving);
    const hadKey = edit.drafts.LLM_API_KEY !== undefined;
    if (name === "LLM_API_KEY") edit.tellKeyTakenOut(false);
    else if (hadKey && after.LLM_API_KEY === undefined) edit.tellKeyTakenOut(true);
    edit.changeTexts(name === "LLM_PROVIDER" ? names : [name], (drafts, isRunning) =>
      modelDraftsAfter({ name, text }, drafts, rows, isRunning),
    );
  }

  const texts = fieldTexts(edit, shown, isOff);
  const canChangeKey = guarded.some(({ lockedBy, stored }) => lockedBy === null || stored !== null);
  const needsSignIn = !signedInRecently && !isOff && canChangeKey && edit.notice?.next !== "sign-in";
  const isClosed = !signedInRecently && !wasRecent;
  const beside = warnings.find(({ id }) => id === "key-beside-store")?.sentence;
  const isEffortUnused =
    provider !== "openai" && !rows.some(({ name, stored }) => name === "LLM_MODEL_EFFORT" && stored);
  const extras: Record<string, FieldExtras> = {
    ...texts,
    LLM_API_KEY: { ...texts.LLM_API_KEY, warning: beside },
    LLM_MODEL_EFFORT: { ...texts.LLM_MODEL_EFFORT, isClosed: isEffortUnused },
  };
  for (const { name } of guarded) extras[name] = { ...extras[name], isClosed };

  const signIn = needsSignIn && (
    <div className="p-4">
      <SignInAgain
        sentence={SIGN_IN}
        onSignedOut={Object.keys(edit.drafts).length > 0 ? edit.signedOut : undefined}
        onBack={onReadAgain}
      />
    </div>
  );

  return (
    <SettingsCard
      {...card}
      settings={shown}
      extras={extras}
      onType={type}
      beforeFields={
        <>
          <ModelState answer={answer} isOff={isOff} />
          {!wasRecent && signIn}
        </>
      }
      beforeSave={wasRecent && signIn}
      afterSave={<AfterSave ai={answer.states.ai} />}
    />
  );
}
