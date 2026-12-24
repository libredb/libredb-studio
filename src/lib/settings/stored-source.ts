/**
 * What the stored settings answer for each name, and what keeps a stored value out of force. The service (./stored.ts)
 * answers its readers from here, and whoever judges a change before it is saved can ask the same of a record of its own.
 *
 * The environment comes before all of this (`settingSource` in ./values.ts), and that module knows its own variables.
 * The private network guard is added here, because the npm library reaches ./values.ts and never this module.
 */
import { EGRESS_VARIABLE, egressDecision } from "@/lib/db/egress-decision";
import { acceptedText } from "./accepted";
import type { StoredSettingName } from "./definitions";
import { readModelKey, type StoredRecord } from "./model-key";
import { environmentText, lockedBy, type SettingReading, type SettingSource } from "./values";

/** The variable that keeps a stored value of `name` out of force, or null. */
export function lockOf(name: StoredSettingName): string | null {
  return lockedBy(name) ?? (name === "LLM_API_URL" && egressDecision().blocksPrivateHosts ? EGRESS_VARIABLE : null);
}

/**
 * Whether the guard holds back an address the store decides: a stored one, and that of a stored provider which runs on
 * the own network (`ollama`) or has no address of its own (`custom`). A provider in the environment is asked where it
 * always was.
 */
function holdsAddress(values: StoredRecord["values"]): boolean {
  if (!egressDecision().blocksPrivateHosts) return false;
  if (values.LLM_API_URL !== undefined) return true;
  const provider = environmentText("LLM_PROVIDER") === undefined ? values.LLM_PROVIDER : undefined;
  return provider === "ollama" || provider === "custom";
}

function storedReading(record: StoredRecord, name: StoredSettingName): SettingReading {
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
    const accepted = acceptedText(name, reading.text);
    // A save stores the accepted text, so another spelling of it is not one: the reader, the guard and the destination
    // of the key could each take it for something else.
    return "text" in accepted && accepted.text === reading.text ? reading : { from: "unknown", reason: "invalid" };
  };
}
