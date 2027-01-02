/** What the connection dialog and the notice of a refused pick say of adding an engine. */
import { unreadLists } from "@/components/admin/engines/engines-model";
import { connectionsText, joined, unreadTexts } from "@/components/admin/engines/engines-texts";
import type { EnginesAnswer } from "@/lib/provider-install/engines-answer-types";
import { type ReadOnlyAccess, readOnlySentence } from "@/lib/provider-install/engines-sentences";
import type { RestartStops } from "./adding-model";

/** The most connections or engines a sentence names. */
const NAMED = 3;

export const unusedCountText = (count: number) => `${count} ${count === 1 ? "engine" : "engines"} not in use`;
export const ADDED_LATER = "An added engine can be used after Studio restarts.";
export const waitsText = (names: readonly string[]) => `Restart Studio to use ${joined(names)}.`;
export const runningText = (name: string) => `${name} is in use now. Load this page again to use it.`;
export const OUT_OF_DATE = "This page is out of date";
export const MOVED = "Somebody else changed the engines just now. Press Add again.";

/** What stands in place of the engines not in use once the server uses `names`, some of those the page lists. */
export function outOfDateText(names: readonly string[]): string {
  const listed =
    names.length > NAMED ? `${names.slice(0, NAMED).join(", ")} and ${names.length - NAMED} more` : joined(names);
  return `${OUT_OF_DATE}: ${listed} ${names.length === 1 ? "is" : "are"} in use now. Load it again.`;
}

/** Why no engine can be added here. */
export function notAddableText(access: ReadOnlyAccess, answer: EnginesAnswer): string {
  switch (access.reason) {
    case "variable":
      return "LIBREDB_ENABLED_PROVIDERS decides which engines are in use. Change it in the environment of the server and restart Studio.";
    case "choice-unreadable":
      return `Version ${answer.newest} of the choice cannot be read, so no engine can be added here. An earlier version can be brought back under Admin, Engines.`;
    default:
      return readOnlySentence(access, answer);
  }
}

/** What else the restart does that an added engine waits for. */
export function asksText({ goes, connections }: RestartStops, answer: EnginesAnswer): string {
  const names = connections.map(({ name, owner }) => `${name} (${owner ?? "set up by the operator"})`);
  const count = `${connectionsText(names.length)} ${names.length === 1 ? "stops" : "stop"}`;
  return [
    `The next restart also takes ${joined(goes)} out of use.`,
    ...(names.length === 0 ? [] : [names.length > NAMED ? `${count}.` : `${count}: ${names.join(", ")}.`]),
    ...unreadTexts(unreadLists(answer)),
  ].join(" ");
}
