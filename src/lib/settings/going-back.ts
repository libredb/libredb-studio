/**
 * Going back to an earlier version of the stored settings: a new version with the values of the older one. What it
 * changes is worked out in one place, for the preview and for the write, by the rules of every other change
 * (./change.ts). A version holds no key, so the only one that can stay is the key that is stored now.
 */
import {
  type ChangedSettings,
  changedSettings,
  decidesAboutASecret,
  differing,
  type PlannedChange,
  plannedChange,
  startingRecord,
} from "./change";
import { isEditableSetting } from "./definitions";
import type { SettingsDocument } from "./document";
import { MODEL_KEY } from "./model-key";
import { storesSecret } from "./screen";
import type { SettingsSnapshot } from "./stored";

type Texts = Readonly<Record<string, string>>;

export interface GoingBack {
  readonly planned: PlannedChange;
  /** What becomes of the model's key. */
  readonly key: "none" | "stays" | "removed";
  readonly needsRecentSignIn: boolean;
}

const picked = (texts: Texts, keeps: (name: string) => boolean): Texts =>
  Object.fromEntries(Object.entries(texts).filter(([name]) => keeps(name)));

const isUnknown = (name: string): boolean => !isEditableSetting(name);

/**
 * What the store holds after going back to `target`. Over a record that is not in force this is a decision about it like
 * starting over, so what neither the version nor the kept key accounts for goes.
 */
export function goingBackTo(target: SettingsDocument, state: SettingsSnapshot): GoingBack {
  const start = startingRecord(state);
  const startOver = state.refused !== null;
  // A text that is the stored one already is no part of the change, so what was wrong with it holds nothing up.
  const set = picked(
    target.values,
    (name) => isEditableSetting(name) && (startOver || start.values[name] !== target.values[name]),
  );
  const unset = Object.keys(start.values).filter(
    (name) => isEditableSetting(name) && target.values[name] === undefined,
  );
  const known = changedSettings(
    { ...start, values: picked(start.values, isEditableSetting) },
    { set, unset, startOver },
  );
  // The names this Studio does not know are the version's too, as they stand.
  const values = { ...known.record.values, ...picked(target.values, isUnknown) };
  const changed: ChangedSettings = { ...known, record: { ...known.record, values } };

  const stays = changed.record.secrets[MODEL_KEY] !== undefined;
  const key = stays ? "stays" : storesSecret(MODEL_KEY, state) ? "removed" : "none";
  const needsRecentSignIn =
    startOver || key === "removed" || differing(start.values, target.values).some(decidesAboutASecret);
  return { planned: plannedChange(state, changed), key, needsRecentSignIn };
}
