/**
 * The MIB modules this build carries, and the terms each one comes under.
 *
 * WHAT IS HERE AND WHAT IS NOT. Only modules published in an IETF RFC. No vendor module from
 * anybody: their terms differ from one another and most of them do not state a redistribution
 * grant at all, and loading a vendor's module is the user's business anyway. What this build
 * provides is the standard base.
 *
 * THE RULE THIS FILE FOLLOWS ABOUT ITS OWN CLAIMS. A module appears in `BUNDLED` only when the
 * document that publishes it is named and its terms are the ones that document carries. Where
 * that was not certain the module was dropped rather than described loosely, and the reason is
 * recorded beside it in `WITHHELD`. A shorter set is not a defect; a wrong statement about
 * somebody's licence is. Three modules the issue's own list named are withheld here for exactly
 * that reason, and dropping them costs something real, which `WITHHELD` says out loud.
 */
import modules from "./mib-modules.json" with { type: "json" };

export interface MibModule {
  readonly name: string;
  /** The RFC that publishes it. Numbers only, no invented titles. */
  readonly rfc: number;
  /** Who the terms come from. Every entry below is the same answer, and that is the point. */
  readonly terms: "IETF Trust";
  readonly describes: string;
  /** The line THIRD_PARTY_NOTICES.txt and a connection's first result name the module by, as the list states it. */
  readonly notice: string;
}

export interface WithheldModule {
  readonly name: string;
  /** Why it is not shipped. Never "maybe later": a reason that can be checked. */
  readonly reason: string;
  /** What is lost by leaving it out, stated rather than discovered later. */
  readonly cost: string;
}

/**
 * The shipped set. Each one is published in the RFC named, and the terms are that RFC's.
 *
 * The list is data, `mib-modules.json`, because the package's build reads it too: THIRD_PARTY_NOTICES.txt names each
 * module by its `notice` line wherever the bundle carries the catalog derived from them (notices.mjs), and a build
 * script cannot import this TypeScript module, so the line is written once, in the list, and both read it. An entry
 * stating any other terms is refused when the module loads.
 */
export const BUNDLED: readonly MibModule[] = Object.freeze(modules.map(moduleOf));

/** One entry of `mib-modules.json` as the record it is. */
function moduleOf(entry: { name: string; rfc: number; terms: string; describes: string; notice: string }): MibModule {
  if (entry.terms !== "IETF Trust") {
    throw new Error(
      `${entry.name} in mib-modules.json states terms other than the IETF Trust's, which no shipped module has.`,
    );
  }
  return { name: entry.name, rfc: entry.rfc, terms: entry.terms, describes: entry.describes, notice: entry.notice };
}

/**
 * Named, with the reason and the cost, because an absence nobody explains reads as an oversight.
 */
export const WITHHELD: readonly WithheldModule[] = Object.freeze([
  {
    name: "IANAifType-MIB",
    reason:
      "IANA maintains it in a registry rather than publishing it in an RFC, so its terms are IANA's and not the " +
      "ones every other module here carries. Stating otherwise would be a claim about somebody's licence that " +
      "this file has not checked.",
    cost:
      "IF-MIB's ifType column is an IANAifType, so without this module that column reads as a bare integer " +
      "rather than as the interface type it names.",
  },
  {
    name: "IANA-ENTITY-MIB",
    reason: "The same: an IANA registry rather than an RFC.",
    cost: "ENTITY-MIB's physical class column loses its names, which is part of why ENTITY-MIB is withheld too.",
  },
  {
    name: "ENTITY-MIB",
    reason:
      "Its import closure reaches modules withheld above, and a module loaded without its imports is not loaded: " +
      "measured on 13 October 2026, loading it with its imports missing printed `Can not find` lines and then " +
      "threw on the first import from an unknown module.",
    cost: "Physical inventory, the entity table, is not listed. A later phase can add it with its closure intact.",
  },
]);

/** True when `name` is one of the modules this build actually carries. */
export function isBundled(name: string): boolean {
  return BUNDLED.some((entry) => entry.name === name);
}

/** The notice line for one module: the one the module list states, which the build's notices read too. */
export function noticeFor(entry: MibModule): string {
  return entry.notice;
}

/** Every notice, in the order the modules are declared, for the generated notices file. */
export function allNotices(): readonly string[] {
  return BUNDLED.map(noticeFor);
}

/** The withheld module a name this build cannot resolve is written in, or undefined for a name of no known module. */
export function withheldModuleOf(name: string): WithheldModule | undefined {
  return WITHHELD.find((entry) => name.startsWith(entry.name) || name.includes(`${entry.name}::`));
}

/**
 * Why a name this build cannot resolve is not resolved, said in the user's terms.
 *
 * A name from a withheld module gets its own sentence rather than "unknown object", because the
 * two are different: one is a name that does not exist and the other is a name this build chose
 * not to carry.
 */
export function explainUnknown(name: string): string {
  const withheld = withheldModuleOf(name);
  if (withheld !== undefined) {
    return `\`${name}\` is defined in ${withheld.name}, which this build does not carry. ${withheld.reason}`;
  }
  return (
    `\`${name}\` is not in any module this build carries. The bundled set is ${BUNDLED.map((m) => m.name).join(", ")}, ` +
    `and a numeric object identifier can be read without a module.`
  );
}
