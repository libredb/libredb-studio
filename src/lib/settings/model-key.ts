/**
 * The stored key of the AI model. It belongs to the provider and the address it was typed for, and it is given out for
 * those alone: this module decides which they are, seals the key for them and opens it for them, and nothing else does.
 *
 * What is not certain gives no key and a reason, and never "no key": some providers are asked without one, and a request
 * without it would hide that something is wrong.
 */
import { addressIdentity, providerOf } from "@/lib/llm/model-defaults";
import type { SettingDestination } from "@/lib/storage/envelope-binding";
import { openSetting, sealedDigest, sealSetting } from "@/lib/storage/settings-record";
import type { ModelSettingName } from "./definitions";
import { environmentText, type SettingReading } from "./values";

/** What the store holds, once its signature was checked. */
export interface StoredRecord {
  /** The text of each setting that is no secret. */
  readonly values: Readonly<Record<string, string>>;
  /** The name of each secret, with the digest of its sealed text. */
  readonly secrets: Readonly<Record<string, string>>;
  /** The sealed texts that lie beside the record, by name, whether it names them or not. */
  readonly sealed: Readonly<Record<string, string>>;
}

const KEY = "LLM_API_KEY" satisfies ModelSettingName;

/**
 * The provider and the address a key saved with these values is for, with the environment before them as a request has
 * it. A key in the environment and the private network guard do not count: they decide whether a stored key or address is
 * used, and not for whom the key was typed.
 */
export function modelDestination(values: StoredRecord["values"]): SettingDestination {
  const variable = environmentText("LLM_PROVIDER");
  // A stored name this version does not know stands for itself, so that a change away from it is a change.
  const provider = variable === undefined ? (values.LLM_PROVIDER ?? providerOf(undefined)) : providerOf(variable);
  const address = environmentText("LLM_API_URL") ?? values.LLM_API_URL ?? "";
  return { provider, address: addressIdentity(address, provider) };
}

/** Whether a key saved with the values `a` is for the same provider and address as one saved with `b`. */
export function sameDestination(a: StoredRecord["values"], b: StoredRecord["values"]): boolean {
  const [one, other] = [modelDestination(a), modelDestination(b)];
  return one.provider === other.provider && one.address === other.address;
}

/** Seals `key` for the destination of `values`, and answers the digest the record names it with. */
export function sealModelKey(
  key: string,
  values: StoredRecord["values"],
): { readonly sealed: string; readonly digest: string } {
  const sealed = sealSetting(KEY, key, modelDestination(values));
  return { sealed, digest: sealedDigest(sealed) };
}

/** The stored key, opened at each call: the text is kept nowhere. */
export function readModelKey({ values, secrets, sealed }: StoredRecord): SettingReading {
  const digest = secrets[KEY];
  if (digest === undefined) return { from: "default" };
  const row = sealed[KEY];
  // Before it is opened, since an older key of the same place would open.
  if (row === undefined || sealedDigest(row) !== digest) return { from: "unknown", reason: "key-gone" };
  const text = openSetting(KEY, row, modelDestination(values));
  return text === null ? { from: "unknown", reason: "key-elsewhere" } : { from: "store", text };
}
