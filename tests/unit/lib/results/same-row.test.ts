import { describe, expect, test } from "bun:test";
import { keepJsonTexts } from "@/lib/results/json-texts";
import { keyColumnOf, sameEditedRow, sameRow } from "@/lib/results/same-row";

/** One document cell as a tab holds it: parsed, with the engine's text kept beside it. */
const documentRow = (text: string) =>
  keepJsonTexts({
    rows: [{ id: 1, doc: { n: 0.1 } }],
    fields: ["id", "doc"],
    rowCount: 1,
    executionTime: 1,
    jsonTexts: [{ row: 0, column: 1, text }],
  }).rows[0];

describe("sameRow", () => {
  test("holds for the same row read again, documents, nulls and big integers included", () => {
    const read = () => ({ id: 1, doc: { tags: ["a"] }, note: null, big: BigInt("9007199254740993"), at: [BigInt(2)] });
    expect(sameRow(read(), read())).toBe(true);
  });

  test("tells a row that names another column, or one more, from the row it is compared with", () => {
    expect(sameRow({ id: 1 }, { id: 1, note: "x" })).toBe(false);
    expect(sameRow({ id: 1, note: "x" }, { id: 1 })).toBe(false);
    expect(sameRow({ id: 1, a: undefined }, { id: 1, b: undefined })).toBe(false);
  });

  test("tells a value from its text, and an absent one from an empty one", () => {
    expect(sameRow({ id: 1 }, { id: "1" })).toBe(false);
    expect(sameRow({ id: null }, { id: "" })).toBe(false);
    expect(sameRow({ id: null }, { id: {} })).toBe(false);
  });

  test("compares a document by the engine's text, whose digits the parse rounded", () => {
    expect(sameRow(documentRow('{"n":0.10000000000000000001}'), documentRow('{"n":0.10000000000000000001}'))).toBe(
      true,
    );
    expect(sameRow(documentRow('{"n":0.10000000000000000001}'), documentRow('{"n":0.10000000000000000002}'))).toBe(
      false,
    );
  });
});

describe("sameEditedRow", () => {
  const fields = ["ID", "user_id", "status", "seen"];
  const row = { ID: 1, user_id: 5, status: "open", seen: 1 };

  test("reads the key as the first column called `id` or `*_id`, in any case", () => {
    expect(keyColumnOf(fields)).toBe("ID");
    expect(keyColumnOf(["status", "User_Id", "org_id"])).toBe("User_Id");
    expect(keyColumnOf(["status", "paid"])).toBeUndefined();
  });

  test("holds while the key and the edited cell do, whatever another column became", () => {
    expect(sameEditedRow(row, { ...row, seen: 2, user_id: 6 }, "status", fields)).toBe(true);
    expect(sameEditedRow(row, { ...row, ID: 2 }, "status", fields)).toBe(false);
    expect(sameEditedRow(row, { ...row, status: "paid" }, "status", fields)).toBe(false);
  });

  test("compares the whole row where no column is the key, or where the row holds no key value", () => {
    const keyless = { status: "open", seen: 1 };
    expect(sameEditedRow(keyless, { ...keyless }, "status", ["status", "seen"])).toBe(true);
    expect(sameEditedRow(keyless, { ...keyless, seen: 2 }, "status", ["status", "seen"])).toBe(false);
    for (const ID of [null, undefined]) {
      expect(sameEditedRow({ ...row, ID }, { ...row, ID }, "status", fields)).toBe(true);
      expect(sameEditedRow({ ...row, ID }, { ...row, ID, seen: 2 }, "status", fields)).toBe(false);
    }
  });

  test("compares the row's own `id` beside an earlier `*_id`, which is the key of the UPDATE", () => {
    const named = ["tenant_id", "id", "status", "owner_id"];
    const cart = { tenant_id: 7, id: 100, status: "active", owner_id: 1 };
    expect(sameEditedRow(cart, { ...cart, owner_id: 2 }, "status", named)).toBe(true);
    expect(sameEditedRow(cart, { ...cart, id: 101 }, "status", named)).toBe(false);
    expect(sameEditedRow(cart, { ...cart, tenant_id: 8 }, "status", named)).toBe(false);
    expect(sameEditedRow({ ...cart, id: null }, { ...cart, id: null, owner_id: 2 }, "status", named)).toBe(false);
  });

  test("compares every `*_id` where no column is called `id`", () => {
    const named = ["order_id", "Product_Id", "qty", "seen"];
    const line = { order_id: 5, Product_Id: 11, qty: 1, seen: 1 };
    expect(sameEditedRow(line, { ...line, seen: 2 }, "qty", named)).toBe(true);
    expect(sameEditedRow(line, { ...line, Product_Id: 12 }, "qty", named)).toBe(false);
    expect(sameEditedRow(line, { ...line, order_id: 6 }, "qty", named)).toBe(false);
  });
});
