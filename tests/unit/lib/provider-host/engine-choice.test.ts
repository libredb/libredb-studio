/**
 * The record of which engines are in use and why (src/lib/provider-host/engine-choice.ts): what each source
 * makes of the packages on the server, and the one record a process keeps of it.
 */
import { afterEach, describe, expect, test } from "bun:test";
import {
  decideEngines,
  type EngineChoice,
  engineChoice,
  enginesOfEntries,
  forgetEngineChoice,
  inUse,
  type PackageOnServer,
  recordEngineChoice,
} from "@/lib/provider-host/engine-choice";
import type { NewestSet } from "@/lib/provider-install/stored-set";
import type { EngineEntry } from "@/lib/provider-install/set";

afterEach(() => forgetEngineChoice());

/** A package of the bundled directory, or of the operator's. */
const bundled = (name: string, ...engines: string[]): PackageOnServer => ({ directory: "bundled", name, engines });
const operators = (name: string, ...engines: string[]): PackageOnServer => ({ directory: "operator", name, engines });
const entry = (name: string, isInUse: boolean): EngineEntry => ({ package: name, inUse: isInUse });

const SERVER = [
  bundled("@acme/one", "acmeone"),
  bundled("@acme/pair", "acmepair", "acmesecond"),
  operators("@own/two", "acmetwo"),
];
const DIGEST = "a".repeat(64);

/** A newest version that was read and holds `choice`, null for one of the first form. */
function read(choice: readonly EngineEntry[] | null): NewestSet {
  const row = { version: 7, digest: DIGEST, author: "a", action: "choose", subject: "x", createdAt: "t", document: "" };
  return { kind: "read", row, content: { catalog: null, packages: [], choice } } as NewestSet;
}

/** The facts of a start that nothing decides before the store, changed by `facts`. */
function decided(facts: Partial<Parameters<typeof decideEngines>[0]>, packages = SERVER) {
  const nothing = { listed: null, governed: false, browserStorage: false, newest: { kind: "none" } } as const;
  return decideEngines({ ...nothing, ...facts })(packages);
}

describe("decideEngines", () => {
  test("a list is parted into the engines the server knows and the entries it does not, each in the order given", () => {
    expect(decided({ listed: ["nosuch", "acmetwo", "AcmeOne", "acmeone"] })).toEqual({
      source: "variable",
      types: ["acmetwo", "acmeone"],
      unknown: ["nosuch", "AcmeOne"],
    });
    expect(decided({ listed: [] })).toEqual({ source: "variable", types: [], unknown: [] });
  });

  test("the first source that applies decides: the list, governance, browser storage, then what the store held", () => {
    const newest = read([entry("@acme/one", true)]);
    const source = (facts: Parameters<typeof decided>[0]) => decided({ newest, ...facts }).source;
    expect(source({ listed: ["acmeone"], governed: true, browserStorage: true })).toBe("variable");
    expect(source({ governed: true, browserStorage: true })).toBe("governance");
    expect(source({ browserStorage: true })).toBe("browser-storage");
    expect(source({})).toBe("stored");
  });

  test("no version, a version of the first form and a start that asked no store put every engine in use", () => {
    for (const newest of [{ kind: "none" } as const, read(null), null]) {
      expect(decided({ newest })).toEqual({ source: "none" });
    }
  });

  test("a store that did not answer and a version that cannot be read each say what happened", () => {
    expect(decided({ newest: { kind: "unreadable", attempts: 6, sentence: "the store is down" } })).toEqual({
      source: "store-unreadable",
      sentence: "the store is down",
      attempts: 6,
    });
    const refusals = [{ rule: "set-digest", sentence: "version 7 is not its digest's" }];
    expect(decided({ newest: { kind: "refused", version: 7, digest: DIGEST, refusals } })).toEqual({
      source: "choice-unreadable",
      version: 7,
      digest: DIGEST,
      refusals,
    });
  });

  test("a saved choice answers the engines of its entries, with its version and digest", () => {
    expect(decided({ newest: read([entry("@acme/gone", true), entry("@acme/pair", true)]) })).toEqual({
      source: "stored",
      version: 7,
      digest: DIGEST,
      types: ["acmepair", "acmesecond", "acmetwo"],
      newEngines: ["acmeone"],
      absent: ["@acme/gone"],
    });
  });
});

describe("enginesOfEntries", () => {
  const of = (entries: readonly EngineEntry[], packages: readonly PackageOnServer[]) =>
    enginesOfEntries(entries, packages);
  const NOTHING = { types: [], newEngines: [], absent: [] };

  test("an entry decides for its package, whichever directory it lies in", () => {
    for (const lies of [bundled, operators]) {
      expect(of([entry("@acme/one", true)], [lies("@acme/one", "acmeone")])).toEqual({
        ...NOTHING,
        types: ["acmeone"],
      });
      expect(of([entry("@acme/one", false)], [lies("@acme/one", "acmeone")])).toEqual(NOTHING);
    }
  });

  test("a package without an entry is new and not in use where Studio ships it, and in use where the operator put it there", () => {
    expect(of([], [bundled("@acme/one", "acmeone"), operators("@own/two", "acmetwo")])).toEqual({
      types: ["acmetwo"],
      newEngines: ["acmeone"],
      absent: [],
    });
  });

  test("an entry of a package that is not on the server is named where it is in use, and nowhere where it is not", () => {
    expect(of([entry("@acme/gone", true), entry("@acme/left", false)], [])).toEqual({
      ...NOTHING,
      absent: ["@acme/gone"],
    });
  });

  test("an operator's package adds no engine a bundled package names, which its own entry decides", () => {
    const packages = [bundled("@acme/one", "acmeone"), operators("@own/two", "acmeone", "acmetwo")];
    expect(of([entry("@acme/one", false), entry("@own/two", true)], packages)).toEqual({
      ...NOTHING,
      types: ["acmetwo"],
    });
    expect(of([entry("@acme/one", false)], packages)).toEqual({ ...NOTHING, types: ["acmetwo"] });
  });
});

describe("inUse", () => {
  test("every engine is in use where nothing narrows them", () => {
    expect(inUse({ source: "none" }, "postgres")).toBe(true);
    expect(inUse({ source: "none" }, "nosuch")).toBe(true);
    expect(inUse({ source: "store-unreadable", sentence: "down", attempts: 6 }, "postgres")).toBe(true);
  });

  test("a choice that carries types puts those in use and no other", () => {
    const choice: EngineChoice = { source: "variable", types: ["postgres"], unknown: ["nosuch"] };
    expect(inUse(choice, "postgres")).toBe(true);
    expect(inUse(choice, "acmeone")).toBe(false);
    expect(inUse(choice, "nosuch")).toBe(false);
  });
});

describe("the record", () => {
  test("is null before a start made it, the last one recorded after, frozen, and null again once forgotten", () => {
    expect(engineChoice()).toBeNull();
    recordEngineChoice({ source: "variable", types: ["postgres"], unknown: [] });
    recordEngineChoice({ source: "none" });
    expect(engineChoice()).toEqual({ source: "none" });
    expect(Object.isFrozen(engineChoice())).toBe(true);
    forgetEngineChoice();
    expect(engineChoice()).toBeNull();
  });
});
