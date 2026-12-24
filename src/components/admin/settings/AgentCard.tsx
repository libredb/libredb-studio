import type { ReactNode } from "react";
import type { AdminSettings } from "@/hooks/use-admin-settings";
import { switchValue } from "@/lib/config/switch-value";
import type { SettingRow, SettingsAnswer } from "@/lib/settings/answer";
import type { EditedRow, FieldExtras } from "./SettingField";
import { SettingsCard } from "./SettingsCard";
import { SeenAfterReload } from "./SettingsNotices";

const AGENT = "LIBREDB_AGENT_ENABLED";
const OWN_CONNECTIONS = "LIBREDB_AI_ON_USER_CONNECTIONS";
const TURN_TIMEOUT = "AGENT_MODEL_TURN_TIMEOUT_MS";

const FIELD_ORDER = [AGENT, OWN_CONNECTIONS, "LIBREDB_AGENT_THREAD_CONTEXT", TURN_TIMEOUT];

/** What the browser asks once, when a page of the editor opens. */
const ASKED_ONCE = [AGENT, OWN_CONNECTIONS];

const AGENT_OFF =
  "Once saved, a question under way ends before its next request to the model or its next session on the database, what was answered stays, and everybody has the agent back when it is on again.";
const OWN_CONNECTIONS_OFF =
  "Once saved, the agent and MCP leave these connections alone: a question under way on one ends at its next step, and its owner keeps what was answered.";
const OWN_CONNECTIONS_ON =
  "Once saved, the agent may use the connections people keep on the server, and MCP those they ticked for it, each for its owner alone. A question on one sends the model what it sends on any other connection: names from the schema and, with Can read data, rows.";

const withFullStop = (sentence: string) => (sentence.endsWith(".") ? sentence : `${sentence}.`);

/** What a save of the draft turns the switch to, "true" or "false", or null where it changes nothing. */
function turnsTo(row: EditedRow | undefined, draft: string | undefined): string | null {
  if (row === undefined || row.lockedBy !== null || draft === undefined) return null;
  const next = draft === "" ? row.default : draft;
  return next === row.value ? null : next;
}

/** Whether the operator lets nobody use a connection of their own, as src/lib/config/custom-connections.ts reads it. */
function areOwnConnectionsOff(settings: readonly SettingRow[]): boolean {
  const row = settings.find(({ name }) => name === "ALLOW_CUSTOM_CONNECTIONS");
  if (row === undefined || !row.isSet) return false;
  // A value that is not shown is none of the switch's spellings, and those count as off.
  return row.value === null || !["on", "unset"].includes(switchValue(row.value));
}

/** Why the switch of AI on users' connections has no effect here, or null. */
function withoutEffect(settings: readonly SettingRow[], isHeld: boolean): string | null {
  if (isHeld) return "Without effect while the agent is held off.";
  return areOwnConnectionsOff(settings)
    ? "Without effect while ALLOW_CUSTOM_CONNECTIONS is off, because nobody can use a connection of their own."
    : null;
}

function fieldExtras(
  edit: AdminSettings,
  rows: readonly EditedRow[],
  isHeld: boolean,
  ownIdle: string | null,
): Record<string, FieldExtras> {
  const rowOf = (name: string) => rows.find((row) => row.name === name);
  const turned = (name: string) => turnsTo(rowOf(name), edit.drafts[name]);
  const held = isHeld && {
    isClosed: true,
    savedBehind: "What is saved here is used once nothing holds the agent off.",
  };
  const range = rowOf(TURN_TIMEOUT)?.control;
  const own = turned(OWN_CONNECTIONS);
  return {
    // The problem of the row says what holds the agent off.
    [AGENT]: { ...held, lock: null, notes: turned(AGENT) === "false" ? [AGENT_OFF] : [] },
    [OWN_CONNECTIONS]: {
      ...held,
      hints: ownIdle === null ? [] : [ownIdle],
      notes: own === null || ownIdle !== null ? [] : [own === "true" ? OWN_CONNECTIONS_ON : OWN_CONNECTIONS_OFF],
    },
    [TURN_TIMEOUT]: {
      hints:
        range?.kind === "number"
          ? [`From ${range.min} to ${range.max} milliseconds. A model on a machine of your own can need longer.`]
          : [],
    },
  };
}

/** Whether the agent works, or the one thing in its way. What a field of the page says already is not said again. */
function AgentState({
  answer: { states, settings },
  modelCard,
  isOff,
}: {
  answer: SettingsAnswer;
  modelCard: string;
  isOff: boolean;
}) {
  const { ai, agent } = states;
  const says = ({ problem }: SettingRow) =>
    problem !== null && agent.sentence !== null && problem === withFullStop(agent.sentence);
  const own = settings.find(({ name }) => name === AGENT);
  const toModel = (
    <a href={`#${modelCard}`} className="text-brand hover:underline">
      Go to AI model
    </a>
  );

  function reason(): ReactNode {
    if (agent.sentence === null) {
      if (own?.lockedBy === AGENT) return "The agent is off: the environment of the server switches it off.";
      return `The agent is off.${isOff ? "" : " Choose On and save to turn it on."}`;
    }
    if (own !== undefined && says(own)) return "The agent does not run. Its switch below says why.";
    if (!ai.on) return <>The agent does not run, because the AI model is not ready. {toModel}</>;
    // The context window stops the agent alone.
    const cause = settings.find(({ group, name }) => group === "ai" && agent.sentence?.includes(name));
    if (cause === undefined) return `The agent does not run: ${withFullStop(agent.sentence)}`;
    const why = says(cause) ? `because of the value of ${cause.label}.` : withFullStop(agent.sentence);
    return (
      <>
        The agent does not run{says(cause) ? ", " : ": "}
        {why} {toModel}
      </>
    );
  }

  return agent.on ? (
    <p className="p-4 text-sm break-words text-success">Ready. Everybody who signs in can ask the agent.</p>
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
  answer: SettingsAnswer;
  /** The id of the heading of the AI model's card. */
  modelCard: string;
}) {
  const { edit, isOff } = card;
  const lockedBy = settings.find(({ name }) => name === AGENT)?.lockedBy ?? null;
  // Another variable than its own keeps the switch out of force only where that one holds the agent off.
  const isHeld = lockedBy !== null && lockedBy !== AGENT;
  const rows = FIELD_ORDER.flatMap((name) => settings.filter((setting) => setting.name === name));
  const isSeenLater = edit.notice?.names.some((name) => ASKED_ONCE.includes(name));
  return (
    <SettingsCard
      {...card}
      settings={rows}
      extras={fieldExtras(edit, rows, isHeld, withoutEffect(answer.settings, isHeld))}
      beforeFields={<AgentState answer={answer} modelCard={modelCard} isOff={isOff} />}
      afterSave={isSeenLater && <SeenAfterReload />}
    />
  );
}
