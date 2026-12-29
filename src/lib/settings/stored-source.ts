/**
 * What the stored settings answer for each name. The service (./stored.ts) answers its readers from here, and whoever judges a change before it is saved can ask the same of a record of its own.
 *
 * The environment comes before all of this (`settingSource` in ./values.ts), and that module knows its own variables.
 * The private network guard is added here, because the npm library reaches ./values.ts and never this module.
 */
import { EGRESS_VARIABLE, egressDecision } from "@/lib/db/egress-decision";
import { acceptedText } from "./accepted";
import type { EditableSettingName } from "./definitions";
import { readModelKey, type StoredRecord } from "./model-key";
import { unknownSettingSentence } from "./unknown";
import { environmentText, lockingVariables, type SettingReading, type SettingSource } from "./values";

/** Whether the private network guard is on, which leaves the address of the model to the environment. */
export function guardHoldsAddresses(): boolean {
  return egressDecision().blocksPrivateHosts;
}

/**
 * The variables that are asked before a stored value of `name`, in their order. What holds a whole feature off is not
 * asked here, because that means the readers, which stand above this (./locks.ts).
 */
export function variablesBefore(name: EditableSettingName): readonly string[] {
  const variables = lockingVariables(name);
  return name === "LLM_API_URL" && guardHoldsAddresses() ? [...variables, EGRESS_VARIABLE] : variables;
}

/** The first of them, or null. */
export function variableBefore(name: EditableSettingName): string | null {
  return variablesBefore(name)[0] ?? null;
}

/** Whether a provider is on the own network (`ollama`) or has no address of its own (`custom`). */
export function needsAddress(provider: string | undefined): boolean {
  return provider === "ollama" || provider === "custom";
}

/**
 * Whether the guard holds back an address the store decides: a stored one, and that of a stored provider that needs
 * one. A provider in the environment is asked where it always was.
 */
function holdsAddress(values: StoredRecord["values"]): boolean {
  if (!guardHoldsAddresses()) return false;
  if (values.LLM_API_URL !== undefined) return true;
  return environmentText("LLM_PROVIDER") === undefined && needsAddress(values.LLM_PROVIDER);
}

/** What this version makes of a stored text. */
export interface StoredText {
  /** The text a save would store, or null where it would refuse the stored one. */
  readonly text: string | null;
  /** Why no reader is given the stored text, or null where it is used. */
  readonly problem: string | null;
}

/**
 * The one judgement of a stored text. A save stores the accepted text, so another spelling of it is not used: the
 * reader, the guard and the destination of the key could each take it for something else.
 */
export function judgeStoredText(name: EditableSettingName, text: string): StoredText {
  const accepted = acceptedText(name, text);
  if ("problem" in accepted) return { text: null, problem: accepted.problem };
  return { text: accepted.text, problem: accepted.text === text ? null : unknownSettingSentence(name, "invalid") };
}

function storedReading(record: StoredRecord, name: EditableSettingName): SettingReading {
  if (name === "LLM_API_KEY") return readModelKey(record);
  // A stored secret is never "not set", also where this version has no use for it.
  if (Object.hasOwn(record.secrets, name)) return { from: "unknown", reason: "invalid" };
  if (name === "LLM_API_URL" && holdsAddress(record.values)) return { from: "unknown", reason: "address-held" };
  const text = record.values[name];
  return text === undefined ? { from: "default" } : { from: "store", text };
}

/** The stored settings of a record whose signature was checked. */
export function storedSource(record: StoredRecord): SettingSource {
  return (name) => {
    const reading = storedReading(record, name);
    if (reading.from !== "store") return reading;
    return judgeStoredText(name, reading.text).problem === null ? reading : { from: "unknown", reason: "invalid" };
  };
}
