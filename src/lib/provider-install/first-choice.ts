/**
 * The choice of engines a new server begins with: version 1 of a server store this start creates from nothing, written by
 * the store in the transaction that creates it (src/lib/storage/first-version.ts). A store that exists is never given
 * one, nor is one a process without a server boot creates.
 *
 * None is made where something else decides the engines in use, and none where the operator brings connections of their
 * own, which may be of any engine.
 */
import { packagesOfLocks } from "@/lib/provider-host/boot";
import { hasSeedSource } from "@/lib/seed/seed-sources";
import { recordFirstVersion } from "@/lib/storage/first-version";
import firstEngines from "../../../distribution/first-engines.json";
import { isDecidedElsewhere } from "./newest-set";
import { choiceDocument } from "./set";

/**
 * The packages of the list by npm name, as an entry of a choice has it: the file's `prefix` and each listed name. The
 * file keeps the two apart because a package's whole name in the built server is read as a package that was compiled into
 * it (scripts/check-build-output.ts). tests/unit/first-engines.test.ts holds each against the bundled set.
 */
const FIRST_ENGINES: ReadonlySet<string> = new Set(firstEngines.inUse.map((name) => `${firstEngines.prefix}${name}`));

/**
 * The first choice over the packages the two locks name: of Studio's own the listed ones in use, of the operator's every
 * one. Null where that leaves none in use, which no choice may: every engine is in use then.
 */
export function firstChoice(bundled: readonly string[], operator: readonly string[]) {
  const own = new Set(bundled);
  const choice = [
    ...bundled.map((name) => ({ package: name, inUse: FIRST_ENGINES.has(name) })),
    // One that has the name of a package of Studio is refused, and the entry is that package's.
    ...operator.filter((name) => !own.has(name)).map((name) => ({ package: name, inUse: true })),
  ];
  return choice.some(({ inUse }) => inUse) ? choiceDocument({ catalog: null, packages: [], choice }) : null;
}

/**
 * Makes that choice ready before the start opens the store. False where a providers lock cannot be read, which has
 * stopped the start: before the store exists, so that none is created without its list.
 */
export function prepareFirstChoiceAtBoot(): boolean {
  if (isDecidedElsewhere() || hasSeedSource()) return true;
  const packages = packagesOfLocks();
  if (packages === false) return false;
  recordFirstVersion(firstChoice(packages.bundled, packages.operator));
  return true;
}
