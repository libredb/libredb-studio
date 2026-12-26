/** The body of a save or a model test as the page sends it: with a typed key goes whom the page showed it is for. */
import type { SettingsSave } from "@/lib/settings/answer";
import { MODEL_KEY, modelDestination } from "@/lib/settings/model-key";

type Change = Partial<SettingsSave>;

/**
 * `change` with the `keyFor` of a page that shows `values` and what the server's environment holds now. For tests of
 * other things than the comparison, which tests/api/admin/settings-key-place.test.ts holds.
 */
export function withKeyFor<C extends Change>(change: C, values: Readonly<Record<string, string>>): C {
  const { set = {}, unset = [], startOver = false } = change;
  if (!Object.hasOwn(set, MODEL_KEY) || change.keyFor !== undefined) return change;
  const kept = Object.entries(startOver ? {} : values).filter(([name]) => !unset.includes(name));
  return { ...change, keyFor: modelDestination({ ...Object.fromEntries(kept), ...set }) };
}
