/**
 * `heldSqlText` is the one lookup of Studio's grammar table by engine id the browser reads a served engine's statement
 * text with: its own row for a bundled engine's id, and none for a provider package's, whose id names no bundled engine
 * (docs/providers/CONTRACT.md, C-106) and whose grammar the browser is never served (C-116). The confirmation gate's
 * `gateHoldsGrammar` is defined by it, so the gate and the client catalog's composer keep one predicate.
 */
import { describe, expect, test } from "bun:test";
import { SQL_GRAMMAR } from "@/lib/db/sql-grammar";
import { gateHoldsGrammar } from "@/lib/sql/dangerous-query";
import { heldSqlText } from "@/lib/sql/held-grammar";

/** A neutral fixture id naming no engine of Studio's, as a package engine's id is. */
const PACKAGE_ID = "acmeheldgrammar";
const PROTOTYPE_KEYS = ["constructor", "__proto__", "toString", "hasOwnProperty"];

describe("heldSqlText", () => {
  test("Studio's grammar table answers its own row for a bundled engine's id, and none for a package engine's id or a prototype key", () => {
    const ids = Object.keys(SQL_GRAMMAR) as (keyof typeof SQL_GRAMMAR)[];
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) expect(heldSqlText(id)).toBe(SQL_GRAMMAR[id]);
    for (const id of [PACKAGE_ID, ...PROTOTYPE_KEYS]) expect(heldSqlText(id)).toBeNull();
  });

  test("the confirmation gate holds a grammar exactly where heldSqlText answers a row", () => {
    for (const id of [...Object.keys(SQL_GRAMMAR), PACKAGE_ID, ...PROTOTYPE_KEYS]) {
      expect(gateHoldsGrammar(id)).toBe(heldSqlText(id) !== null);
    }
  });
});
