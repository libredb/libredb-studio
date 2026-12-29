import type { ReactNode } from "react";
import type { AdminSettings } from "@/hooks/use-admin-settings";
import { switchValue } from "@/lib/config/switch-value";
import type { NumberControl, SettingRow, SettingsAnswer } from "@/lib/settings/answer";
import { PlaceLink } from "./PlaceLink";
import type { EditedRow, FieldExtras } from "./SettingField";
import { SettingsCard } from "./SettingsCard";
import { SeenAfterReload } from "./SettingsNotices";

const AGENT = "LIBREDB_AGENT_ENABLED";
const OWN_CONNECTIONS = "LIBREDB_AI_ON_USER_CONNECTIONS";
const TURN_TIMEOUT = "AGENT_MODEL_TURN_TIMEOUT_MS";

const FIELD_ORDER = [AGENT, OWN_CONNECTIONS, "LIBREDB_AGENT_THREAD_CONTEXT", TURN_TIMEOUT];

const AGENT_OFF =
  "Once saved, a question under way ends before its next request to the model or its next session on the database. What was answered stays. Everybody has the agent back when it is on again.";
const OWN_CONNECTIONS_OFF =
  "Once saved, the agent and MCP leave these connections alone: a question under way on one ends at its next step, and its owner keeps what was answered.";
const OWN_CONNECTIONS_ON =
  "Once saved, the agent may use the connections people keep on the server. MCP may use those of them that people ticked for it. Both use a connection for its owner alone. A question on such a connection sends the model what it sends on any other connection, such as names from the schema and, where the question may read them, rows and what the server reports about its activity.";

const timeoutRange = ({ min, max }: NumberControl) =>
  `From ${min} to ${max} milliseconds. A model on a machine of your own can need more than the default.`;

const withFullStop = (sentence: string) => (sentence.endsWith(".") ? sentence : `${sentence}.`);

const rowIn = <Row extends SettingRow>(rows: readonly Row[], name: string) => rows.find((row) => row.name === name);

/** What a save of the draft turns the switch to, "true" or "false", or null where it changes nothing. */
function turnsTo(row: EditedRow | undefined, draft: string | undefined): string | null {
  if (row === undefined || row.lockedBy !== null || draft === undefined) return null;
  const next = draft === "" ? row.default : draft;
  return next === row.value ? null : next;
}

/** Whether the operator lets nobody use a connection of their own, as src/lib/config/custom-connections.ts reads it. */
function areOwnConnectionsOff({ settings }: SettingsAnswer): boolean {
  const row = rowIn(settings, "ALLOW_CUSTOM_CONNECTIONS");
  if (row === undefined || !row.isSet) return false;
  // A value that is not shown is none of the switch's spellings, and those count as off.
  return row.value === null || !["on", "unset"].includes(switchValue(row.value));
}

/** Why the switch of AI on users' connections has no effect here, beside what holds the agent off, which its row says. */
function withoutEffect(answer: SettingsAnswer): string[] {
  return [
    ...(areOwnConnectionsOff(answer)
      ? ["Without effect while ALLOW_CUSTOM_CONNECTIONS is off, because nobody can use a connection of their own."]
      : []),
    ...(answer.readOnly?.reason === "settings-local-storage"
      ? ["Without effect while STORAGE_PROVIDER is local, because people's connections then stay in their browsers."]
      : []),
  ];
}

/** Whose connections the agent answers about: nobody's, the operator's alone, or people's own too. */
function reachOf(answer: SettingsAnswer): "none" | "operator" | "own" {
  if (!answer.states.agent.on) return "none";
  const isOn = switchValue(rowIn(answer.settings, OWN_CONNECTIONS)?.value ?? undefined) === "on";
  return isOn && withoutEffect(answer).length === 0 ? "own" : "operator";
}

function fieldExtras(
  edit: AdminSettings,
  rows: readonly EditedRow[],
  ownIdle: readonly string[],
): Record<string, FieldExtras> {
  const turned = (name: string) => turnsTo(rowIn(rows, name), edit.drafts[name]);
  const range = rowIn(rows, TURN_TIMEOUT)?.control;
  const own = turned(OWN_CONNECTIONS);
  return {
    [AGENT]: { notes: turned(AGENT) === "false" ? [AGENT_OFF] : [] },
    [OWN_CONNECTIONS]: {
      hints: ownIdle,
      notes: own === null || ownIdle.length > 0 ? [] : [own === "true" ? OWN_CONNECTIONS_ON : OWN_CONNECTIONS_OFF],
    },
    [TURN_TIMEOUT]: { hints: range?.kind === "number" ? [timeoutRange(range)] : [] },
  };
}

/** Whether the agent works, or the one thing in its way. What a field of the page says already is not said again. */
function AgentState({ answer, modelCard, isOff }: { answer: SettingsAnswer; modelCard: string; isOff: boolean }) {
  const { states, settings } = answer;
  const { ai, agent } = states;
  const own = rowIn(settings, AGENT);
  const toModel = (
    <PlaceLink place={modelCard} className="text-brand underline underline-offset-4 hover:text-brand-bright">
      Go to AI model
    </PlaceLink>
  );

  function reason(): ReactNode {
    // Whatever is wrong with the switch, a hold included, keeps the agent off.
    if (own !== undefined && own.problem !== null) return "The agent does not run. Its switch below says why.";
    if (agent.sentence === null) {
      const why = own?.lockedBy === AGENT ? "The agent is off: the environment of the server switches it off." : null;
      return (
        <>
          {why ?? `The agent is off.${isOff ? "" : " Choose On and save to turn it on."}`}
          {!ai.on && <> It also needs the AI model, which is not ready. {toModel}</>}
        </>
      );
    }
    if (!ai.on) return <>The agent does not run, because the AI model is not ready. {toModel}</>;
    // The context window stops the agent alone.
    const cause = settings.find(({ group, name }) => group === "ai" && agent.sentence?.includes(name));
    if (cause === undefined) return `The agent does not run: ${withFullStop(agent.sentence)}`;
    return (
      <>
        The agent does not run
        {cause.problem === null
          ? `: ${withFullStop(agent.sentence)}`
          : `, because of the value of ${cause.label}.`}{" "}
        {toModel}
      </>
    );
  }

  return agent.on ? (
    <p className="p-4 text-sm break-words text-success">
      {`On. People can ask the agent about the operator's connections${reachOf(answer) === "own" ? " and about their own" : ""}.`}
    </p>
  ) : (
    <p className="p-4 text-sm break-words text-warning">{reason()}</p>
  );
}

/** The agent: its switches and how long it waits for the model. What a switch does is said before it is saved. */
export function AgentCard({
  answer,
  settings,
  modelCard,
  ...card
}: {
  id: string;
  label: string;
  settings: readonly EditedRow[];
  edit: AdminSettings;
  isOff: boolean;
  action?: ReactNode;
  answer: SettingsAnswer;
  /** The id of the heading of the AI model's card. */
  modelCard: string;
}) {
  const { edit, isOff } = card;
  const rows = FIELD_ORDER.flatMap((name) => settings.filter((setting) => setting.name === name));
  const before = edit.notice?.before;
  return (
    <SettingsCard
      {...card}
      settings={rows}
      extras={fieldExtras(edit, rows, withoutEffect(answer))}
      beforeFields={<AgentState answer={answer} modelCard={modelCard} isOff={isOff} />}
      afterSave={before && reachOf(before) !== reachOf(answer) && <SeenAfterReload />}
    />
  );
}
