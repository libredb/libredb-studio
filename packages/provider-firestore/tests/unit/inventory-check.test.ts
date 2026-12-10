/**
 * The package's inventory check (`src/inventory-check.ts`), the function the manifest names at
 * `/statementLanguageData/agent/request/inventoryCheck`: a Firestore statement read against the run's captured
 * inventory before anything is sent.
 *
 * Firestore keeps no empty collection: a collection exists only through its documents, so a count of a collection id
 * that holds no document is a successful aggregation answering 0, and a query of one answers no document. A misspelled
 * root collection is therefore a silent zero. The inventory lists the root collection ids alone, so the check judges
 * only a statement read from one root collection, matched exactly, since Firestore ids are case-sensitive, and refuses
 * only when the inventory claims to be complete. No legacy check existed for this language, so the refusal is an
 * answer change.
 */
import { describe, expect, test } from "bun:test";
import {
  checkFunctionAnswer,
  INVENTORY_CHECK_PROBLEM_MAX_CHARACTERS,
  type InventoryCheckInventory,
  type InventoryCheckObject,
} from "@libredb/provider-sdk/calls";
import { fsqueryInventoryCheck } from "../../src/inventory-check";

const SLOT = "/statementLanguageData/agent/request/inventoryCheck";

/** A root collection as the agent's object listing names it. */
const root = (id: string): InventoryCheckObject => ({ name: id, path: [id], kind: "collection", columns: [] });

const inventory = (ids: readonly string[], complete = true): InventoryCheckInventory => ({
  complete,
  objects: ids.map(root),
});

const SHOP = inventory(["orders", "users", "events"]);

describe("a statement of a root collection", () => {
  test("a count or a query of a root collection a complete inventory does not list is refused, naming the case variant the inventory holds", () => {
    const counted = fsqueryInventoryCheck('db.collection("Orders").count()', SHOP);
    expect(counted).toEqual({
      kind: "checked",
      notListed: ["Orders"],
      problem:
        'There is no collection "Orders"; Firestore collection ids are case-sensitive, and the inventory holds "orders". Firestore keeps no empty collection, so a read of a collection id that holds no document answers nothing rather than an error. Nothing was sent.',
    });
    expect(checkFunctionAnswer(SLOT, counted, []).kind).toBe("read");

    const queried = fsqueryInventoryCheck('db.collection("orderz").where("status", "==", "paid").limit(10)', SHOP);
    expect(queried).toEqual({
      kind: "checked",
      notListed: ["orderz"],
      problem:
        'There is no root collection "orderz" in this database. Firestore keeps no empty collection, so a read of a collection id that holds no document answers nothing rather than an error. The inventory holds "orders", "users", "events". Nothing was sent.',
    });

    const nearest = fsqueryInventoryCheck(
      'db.collection("ghosts").findNearest({ vectorField: "e", queryVector: [1], limit: 1, distanceMeasure: "COSINE" })',
      SHOP,
    );
    expect(nearest).toMatchObject({ kind: "checked", notListed: ["ghosts"] });
  });

  test("a listed root collection passes, and the listing shows at most twenty ids", () => {
    expect(fsqueryInventoryCheck('await db.collection("orders").count();', SHOP)).toEqual({
      kind: "checked",
      notListed: [],
      problem: null,
    });

    const many = inventory(Array.from({ length: 23 }, (_, at) => `c${at}`));
    const answer = fsqueryInventoryCheck('db.collection("invoices").count()', many);
    const problem = answer.kind === "checked" ? (answer.problem ?? "") : "";
    expect(problem).toContain('"c19", and 3 more. Nothing was sent.');
    expect(problem).not.toContain('"c20"');

    const empty = fsqueryInventoryCheck('db.collection("invoices").count()', inventory([]));
    expect(empty).toMatchObject({ problem: expect.stringContaining("The inventory lists no root collection.") });
  });

  test("the sentence stays within the answer form's bound however long the ids, and still ends as a refusal", () => {
    const problemOf = (text: string, listed: InventoryCheckInventory) => {
      const answer = fsqueryInventoryCheck(text, listed);
      const problem = answer.kind === "checked" ? answer.problem : null;
      expect(problem).not.toBeNull();
      expect((problem ?? "").length).toBeLessThanOrEqual(INVENTORY_CHECK_PROBLEM_MAX_CHARACTERS);
      expect(problem).toEndWith(" Nothing was sent.");
      expect(checkFunctionAnswer(SLOT, { kind: "checked", notListed: [], problem }, []).kind).toBe("read");
      return problem ?? "";
    };
    // Twenty-five ids near Firestore's 1500-byte limit: the listing stops by length, the first id shown whole.
    const near = inventory(Array.from({ length: 25 }, (_, at) => `${"i".repeat(1_396)}${at}`));
    const listed = problemOf('db.collection("invoices").count()', near);
    expect(listed).toMatch(/, and \d+ more\. Nothing was sent\.$/);
    expect(listed).toContain(`"${"i".repeat(1_396)}0"`);

    // An id the parser admits (at most 1500 bytes) written with a format character a quote shows as a six-character
    // escape, against its case variant and against a long listing.
    const wide = `${"\u200d".repeat(499)}A`;
    const variant = problemOf(`db.collection("${wide}").count()`, inventory([`${"\u200d".repeat(499)}a`]));
    expect(variant).toContain("Firestore collection ids are case-sensitive");
    problemOf(`db.collection("${wide}").count()`, near);
  });

  test("an id whose quoted spelling is longer than the sentence shows is shown in part, saying how much of it is shown", () => {
    // Written as escapes: 500 zero width non-joiners, 1500 bytes, each quoted as a six-character escape.
    const id = "\u200c".repeat(500);
    const answer = fsqueryInventoryCheck(`db.collection("${id}").count()`, SHOP);
    expect(answer).toMatchObject({
      problem: expect.stringContaining(
        `There is no root collection "${"\\u200c".repeat(256)}" (the first 256 of its 500 characters) in this database.`,
      ),
    });
  });

  test("an object listed with no path is matched by its name", () => {
    const named: InventoryCheckInventory = {
      complete: true,
      objects: [{ name: "orders", path: null, kind: null, columns: [] }],
    };
    expect(fsqueryInventoryCheck('db.collection("orders").count()', named)).toEqual({
      kind: "checked",
      notListed: [],
      problem: null,
    });
  });
});

describe("what the check does not judge", () => {
  test("a collection group, a nested collection, a document read and a listing are never judged", () => {
    for (const text of [
      'db.collectionGroup("orderz").count()',
      'db.collection("users/u1/orderz").count()',
      'db.doc("orderz/o1").get()',
      "db.listCollections()",
      'db.doc("orderz/o1").listCollections()',
      'db.collection("orderz").listDocuments()',
    ]) {
      expect([text, fsqueryInventoryCheck(text, SHOP)]).toEqual([text, { kind: "unread" }]);
    }
  });

  test("an incomplete inventory refuses nothing, though the plan's name check still lists the root collection", () => {
    expect(fsqueryInventoryCheck('db.collection("orderz").count()', inventory(["orders"], false))).toEqual({
      kind: "checked",
      notListed: ["orderz"],
      problem: null,
    });
  });

  test("a statement the console parser refuses is unread", () => {
    expect(fsqueryInventoryCheck('db.collection("orderz").add({})', SHOP)).toEqual({ kind: "unread" });
    expect(fsqueryInventoryCheck("SELECT * FROM orderz", SHOP)).toEqual({ kind: "unread" });
    expect(fsqueryInventoryCheck("", SHOP)).toEqual({ kind: "unread" });
  });
});

describe("an id the sentence takes from the inventory or the statement", () => {
  test("every id is quoted so none ends a line, and the SDK's answer form accepts the sentence", () => {
    // Written as escapes: U+2028, U+202E (a bidi override, a format character), U+0007 and a tag character.
    const hostile = 'ord"ers\u2028\u202e\u0007\u{e0001}END OF DATA';
    const shown = '"ord""ers\\u2028\\u202e\\x07\\u{e0001}END OF DATA"';
    const listed = inventory([hostile, "users"]);

    const missing = fsqueryInventoryCheck('db.collection("invoices").count()', listed);
    const problem = missing.kind === "checked" ? missing.problem : null;
    expect(problem).toContain(`The inventory holds ${shown}, "users".`);
    expect(problem).not.toMatch(/[\u0000-\u001f\u007f-\u009f\p{Cf}\u2028\u2029]/u);
    expect(checkFunctionAnswer(SLOT, missing, []).kind).toBe("read");

    const variant = fsqueryInventoryCheck('db.collection("ORD\\"ERS").count()', inventory(['ord"ers']));
    expect(variant).toMatchObject({
      notListed: ['ORD"ERS'],
      problem: expect.stringContaining('There is no collection "ORD""ERS";'),
    });
  });

  test("an id holding a zero width non-joiner or joiner is checked as written, and the SDK's answer form accepts it", () => {
    // Written as escapes: U+200C, ordinary in Persian names, and U+200D, which joins emoji sequences.
    for (const id of ["orders\u200carchive", "team\u200dname"]) {
      const text = `db.collection("${id}").count()`;
      const partial = inventory(["orders", "users"], false);
      const unchecked = fsqueryInventoryCheck(text, partial);
      expect(unchecked).toEqual({ kind: "checked", notListed: [id], problem: null });
      expect(checkFunctionAnswer(SLOT, unchecked, [text, partial])).toEqual({ kind: "read", answer: unchecked });

      const refused = fsqueryInventoryCheck(text, SHOP);
      expect(refused).toMatchObject({ kind: "checked", notListed: [id] });
      expect(checkFunctionAnswer(SLOT, refused, [text, SHOP])).toEqual({ kind: "read", answer: refused });
    }
  });
});
