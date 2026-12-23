"use client";

import { useState } from "react";
import { Bot, ChevronDown } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { ConnectionForm } from "@/hooks/use-connection-form";
import { useEngineCatalog } from "@/hooks/use-client-catalog";
import { columnValuesOf, type MaskingRules } from "@/lib/agent/column-values-masking";
import { servedEngine } from "@/lib/catalog/client-catalog";
import type { OwnConnectionsKnown } from "@/lib/connection-policy";
import {
  AGENT_FIELDS,
  type AgentCredentialFields,
  type AgentCredentialRefusal,
  agentCredentialRefusals,
} from "@/lib/db/credential-form-rules";
import {
  agentFieldLabel,
  OWN_CONNECTIONS_AVAILABLE_SENTENCE,
  ownAgentCredentialSentence,
  ownAgentFieldNotTextSentence,
  ownConnectionsUnavailableSentence,
  ownEngineLimitSentences,
  ownMcpCredentialRequiredSentence,
  ownNoAgentCredentialSentence,
  SEED_COLUMN_VALUES_OFF_SENTENCE,
  SEED_COLUMN_VALUES_ON_SENTENCE,
  SEED_CONNECTION_AI_ACCESS_SENTENCE,
} from "@/lib/own-connections/sentences";
import { cn } from "@/lib/utils";

/**
 * The AI access panel of the standalone app's connection dialog (#3632): whether Agent, Plan and MCP may use a user's
 * own connections on this server, what the chosen engine never allows, the agent credential its grant takes, the tick
 * that lists the connection to the owner's MCP tokens, and the one that sends the values of its columns to the model. `ConnectionModal` draws it only where a shell hands it in
 * (`aiAccessPanel`), which only src/components/studio/StudioOverlays.tsx does, so the published library draws none.
 *
 * Every control stays editable whatever the server answers: the connection still serves the editor, and the server
 * refuses the AI paths by the same rules. A refusal of the agent credential is drawn under its field and never blocks
 * Save. A connection from the operator's seed file shows what is set there and no controls.
 */
export function ConnectionAiAccess({
  form,
  fromSeedFile,
  ownConnections,
  readMasking,
}: {
  readonly form: ConnectionForm;
  readonly fromSeedFile: boolean;
  readonly ownConnections: OwnConnectionsKnown;
  /** The person's masking rules as they are at the call. */
  readonly readMasking: () => MaskingRules;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="space-y-2">
      <button
        type="button"
        data-testid="connection-ai-access-toggle"
        onClick={() => setOpen(!open)}
        className="flex items-center gap-2 w-full px-3 py-2 rounded-lg border border-hairline hover:border-hairline-strong bg-panel text-xs font-medium text-fg-tertiary hover:text-fg transition-all"
      >
        <Bot strokeWidth={1.5} className="w-3.5 h-3.5 text-brand" />
        <span>AI access</span>
        <ChevronDown className={cn("w-3 h-3 ml-auto transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <div
          data-testid="connection-ai-access"
          className="p-3 rounded-lg border border-brand-tint/10 bg-brand-tint/5 space-y-3"
        >
          {fromSeedFile ? (
            <p className="text-xs text-fg-muted">{SEED_CONNECTION_AI_ACCESS_SENTENCE}</p>
          ) : (
            <OwnConnectionAiAccess form={form} ownConnections={ownConnections} />
          )}
          <ColumnValues form={form} fromSeedFile={fromSeedFile} readMasking={readMasking} />
        </div>
      )}
    </div>
  );
}

/**
 * Whether the values of columns go to the agent's model, drawn only for an engine that declares their reading: a tick on
 * a user's own connection, one line on a seed connection, and while it is on, the masking rule that keeps them back.
 */
function ColumnValues({
  form,
  fromSeedFile,
  readMasking,
}: {
  readonly form: ConnectionForm;
  readonly fromSeedFile: boolean;
  readonly readMasking: () => MaskingRules;
}) {
  const engine = servedEngine(useEngineCatalog(), form.type);
  if (!engine.declaredColumnValues) return null;
  const on = form.agentColumnValues;
  const answer = on ? columnValuesOf(readMasking()) : null;
  return (
    <div className="space-y-1">
      {fromSeedFile ? (
        <p className="text-xs text-fg-muted">{on ? SEED_COLUMN_VALUES_ON_SENTENCE : SEED_COLUMN_VALUES_OFF_SENTENCE}</p>
      ) : (
        <>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              data-testid="connection-ai-access-column-values"
              checked={on}
              onChange={(event) => form.setAgentColumnValues(event.target.checked)}
              className="rounded border-edge bg-panel"
            />
            <span className="text-xs font-medium text-fg-secondary">
              Send the values of columns with few different values
            </span>
          </label>
          <p className="text-xs text-fg-muted">
            With Can read data, the agent&apos;s model is sent the values of text columns that hold few different ones,
            such as an order&apos;s statuses, so it can compare with them as they are stored. A value that repeats can
            be sent whatever it is, a person&apos;s name among them. Masked columns are left out.
          </p>
        </>
      )}
      {answer !== null && "refusal" in answer && (
        <p data-testid="connection-ai-access-column-values-refusal" role="alert" className="text-xs text-warning">
          {answer.refusal}
        </p>
      )}
    </div>
  );
}

/** The state line: none while the first policy read is pending, else the available sentence or one per unmet code. */
function StateLine({ ownConnections }: { readonly ownConnections: OwnConnectionsKnown }) {
  if (ownConnections.state === "pending") return null;
  const sentences =
    ownConnections.state === "unread"
      ? [ownConnectionsUnavailableSentence("POLICY_UNREAD")]
      : ownConnections.availability.available
        ? [OWN_CONNECTIONS_AVAILABLE_SENTENCE]
        : ownConnections.availability.unmet.map(ownConnectionsUnavailableSentence);
  return (
    <div data-testid="connection-ai-access-state" className="space-y-1">
      {sentences.map((sentence) => (
        <p key={sentence} className="text-xs text-fg-muted">
          {sentence}
        </p>
      ))}
    </div>
  );
}

/** A refusal of the agent credential in its owner's words, under the field it names. */
function Refusals({
  field,
  refusals,
  sentence,
}: {
  readonly field: AgentCredentialRefusal["field"];
  readonly refusals: readonly AgentCredentialRefusal[];
  readonly sentence: (refusal: AgentCredentialRefusal) => string;
}) {
  return refusals
    .filter((refusal) => refusal.field === field)
    .map((refusal) => (
      <p
        key={refusal.rule}
        data-testid={`connection-ai-access-refusal-${field}`}
        role="alert"
        className="text-xs text-warning"
      >
        {sentence(refusal)}
      </p>
    ));
}

/** The panel of a user's own connection: the state line, the engine's limits, the agent credential and the MCP tick. */
function OwnConnectionAiAccess({
  form,
  ownConnections,
}: {
  readonly form: ConnectionForm;
  readonly ownConnections: OwnConnectionsKnown;
}) {
  const engine = servedEngine(useEngineCatalog(), form.type);
  const label = engine.client.displayName;
  const credential = engine.grants.agentCredential;
  const limits = ownEngineLimitSentences(label, engine.grants);
  // Checked on the connection a save would write, by the server's rules in its order: an agent field that is not text
  // (a stored value the dialog did not write) first, and the engine's form only on a record whose fields are all text.
  const record: Record<string, unknown> = { ...form.buildConnection() };
  const notText = AGENT_FIELDS.filter((field) => record[field] !== undefined && typeof record[field] !== "string");
  const refusals =
    notText.length > 0
      ? []
      : agentCredentialRefusals(
          record as unknown as AgentCredentialFields,
          { credential, connection: () => engine.client.connection },
          () => false,
        );
  const separate = engine.client.connection.fields.filter((field) => field !== "connectionString");
  const credentialForm = credential?.form ?? null;
  const sentence = (refusal: AgentCredentialRefusal) =>
    ownAgentCredentialSentence(refusal, label, separate, credentialForm);
  const values = { agentUser: form.agentUser, agentPassword: form.agentPassword };
  const setters = { agentUser: form.setAgentUser, agentPassword: form.setAgentPassword };
  const taken: readonly (typeof AGENT_FIELDS)[number][] =
    credentialForm === null ? [] : credentialForm === "secret" ? ["agentPassword"] : AGENT_FIELDS;
  // A field the engine's form does not take is drawn while it holds a value, so the refusal under it can be acted on.
  const drawn = AGENT_FIELDS.filter((field) => taken.includes(field) || values[field] !== "");
  // MCP lists a ticked connection unavailable by the server's rule when its engine is read only under an agent
  // credential and the connection a save would write sets no agent field (`ownMcpConnectionUnavailable`).
  const mcpCredentialMissing =
    form.mcp && engine.grants.agentCredentialRequired && AGENT_FIELDS.every((field) => record[field] === undefined);
  return (
    <>
      <StateLine ownConnections={ownConnections} />
      {limits.length > 0 && (
        <div data-testid="connection-ai-access-engine" className="space-y-1">
          {limits.map((limit) => (
            <p key={limit} className="text-xs text-fg-muted">
              {limit}
            </p>
          ))}
        </div>
      )}
      {credential === null && <p className="text-xs text-fg-muted">{ownNoAgentCredentialSentence(label)}</p>}
      {drawn.map((field) => (
        <div key={field} className="space-y-1.5">
          <Label htmlFor={`connection-ai-access-${field}`} className="text-xs font-medium text-fg-muted">
            {agentFieldLabel(field, credentialForm)}
          </Label>
          <Input
            id={`connection-ai-access-${field}`}
            type={field === "agentPassword" ? "password" : "text"}
            value={values[field]}
            onChange={(event) => setters[field](event.target.value)}
            autoComplete={field === "agentPassword" ? "new-password" : "off"}
            spellCheck={false}
            autoCorrect="off"
            autoCapitalize="off"
            className="h-9 bg-panel dark:bg-panel border-hairline focus:border-brand-tint/50 text-xs"
          />
          {notText.includes(field) && (
            <p data-testid={`connection-ai-access-refusal-${field}`} role="alert" className="text-xs text-warning">
              {ownAgentFieldNotTextSentence(field, credentialForm)}
            </p>
          )}
          <Refusals field={field} refusals={refusals} sentence={sentence} />
        </div>
      ))}
      <Refusals field="connectionString" refusals={refusals} sentence={sentence} />
      <label className="flex items-center gap-2 cursor-pointer">
        <input
          type="checkbox"
          data-testid="connection-ai-access-mcp"
          checked={form.mcp}
          onChange={(event) => form.setMcp(event.target.checked)}
          className="rounded border-edge bg-panel"
        />
        <span className="text-xs font-medium text-fg-secondary">Expose to MCP clients</span>
      </label>
      {mcpCredentialMissing && (
        <p data-testid="connection-ai-access-mcp-refusal" role="alert" className="text-xs text-warning">
          {ownMcpCredentialRequiredSentence(label)}
        </p>
      )}
    </>
  );
}
