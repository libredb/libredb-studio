/**
 * The record of which engines are in use and why (src/lib/provider-host/engine-choice.ts): what a list makes of the
 * engines the server knows, and the one record a process keeps of it.
 */
import { afterEach, describe, expect, test } from "bun:test";
import {
  type EngineChoice,
  engineChoice,
  engineChoiceOf,
  forgetEngineChoice,
  inUse,
  recordEngineChoice,
} from "@/lib/provider-host/engine-choice";

afterEach(() => forgetEngineChoice());

describe("engineChoiceOf", () => {
  const known = new Set(["postgres", "acmeone", "acmetwo"]);

  test("no list narrows nothing", () => {
    expect(engineChoiceOf(null, known)).toEqual({ source: "none" });
  });

  test("a list is parted into the engines the server knows and the entries it does not, each in the order given", () => {
    expect(engineChoiceOf(["nosuch", "postgres", "Postgres", "acmeone"], known)).toEqual({
      source: "variable",
      types: ["postgres", "acmeone"],
      unknown: ["nosuch", "Postgres"],
    });
  });

  test("a list of no entry is a choice that names nothing", () => {
    expect(engineChoiceOf([], known)).toEqual({ source: "variable", types: [], unknown: [] });
  });
});

describe("inUse", () => {
  test("every engine is in use where nothing narrows them", () => {
    expect(inUse({ source: "none" }, "postgres")).toBe(true);
    expect(inUse({ source: "none" }, "nosuch")).toBe(true);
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
