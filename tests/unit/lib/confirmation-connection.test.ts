import { describe, expect, test } from "bun:test";
import { CONFIRMATION_REFUSED_TITLE, confirmationRefusal, raisedOn } from "@/lib/confirmation-connection";
import type { DatabaseConnection } from "@/lib/types";

/*
 * The rule every confirmation that names a connection follows: it runs only on the connection it was raised on, and
 * the sentence that refuses it names both connections.
 */

const orders: DatabaseConnection = {
  id: "p",
  name: "Orders",
  type: "libredb",
  database: "orders_db",
  createdAt: new Date("2026-11-21T10:00:00.000Z"),
};
const billing: DatabaseConnection = { ...orders, id: "p2", name: "Billing", database: "billing_db" };

describe("raisedOn", () => {
  test("keeps the id, the name and the database of the connection, and nothing else", () => {
    expect(raisedOn(orders)).toEqual({ id: "p", name: "Orders", database: "orders_db" });
  });
});

describe("confirmationRefusal", () => {
  test("answers null while the connection shown now is the one the confirmation was raised on", () => {
    expect(confirmationRefusal(raisedOn(orders), orders)).toBeNull();
  });

  test("answers null for the same id under another name, since an edited connection keeps its id", () => {
    expect(confirmationRefusal(raisedOn(orders), { ...orders, name: "Orders renamed" })).toBeNull();
  });

  test("answers null when neither side has a connection", () => {
    expect(confirmationRefusal(null, null)).toBeNull();
  });

  test("names both connections when another one is shown now", () => {
    expect(confirmationRefusal(raisedOn(orders), billing)).toBe(
      "Nothing was run: this was confirmed for Orders, and the connection selected now is Billing.",
    );
  });

  test("says no connection is selected now when none is", () => {
    expect(confirmationRefusal(raisedOn(orders), null)).toBe(
      "Nothing was run: this was confirmed for Orders, and no connection is selected now.",
    );
  });

  test("says the confirmation was raised with no connection when it was", () => {
    expect(confirmationRefusal(null, billing)).toBe(
      "Nothing was run: this was confirmed with no connection selected, and the connection selected now is Billing.",
    );
  });

  test("writes an empty name as a connection with no name", () => {
    expect(confirmationRefusal(raisedOn({ ...orders, name: "" }), { ...billing, name: "" })).toBe(
      "Nothing was run: this was confirmed for a connection with no name, and the connection selected now is a connection with no name.",
    );
  });

  test("the toast title of a refusal", () => {
    expect(CONFIRMATION_REFUSED_TITLE).toBe("Confirmation Refused");
  });
});
