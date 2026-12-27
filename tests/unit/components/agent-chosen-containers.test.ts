/** What a person limits their questions to, and what the panel calls it. */
import { describe, expect, test } from "bun:test";
import {
  choiceLabel,
  choiceNames,
  type ContainerChoice,
  isChosen,
  isCovered,
  outsideChoice,
  toggled,
} from "@/components/agent/chosen-containers";

const SCHEMA = { label: "Schema", labelPlural: "Schemas" };
const DATABASE = { label: "Database", labelPlural: "Databases" };
const ONE = { levels: [SCHEMA], reads: "all" } as const;
const TWO = { levels: [DATABASE, SCHEMA], reads: "all" } as const;

describe("a press on a row", () => {
  test.each<[string, ContainerChoice, string[], ContainerChoice]>([
    ["the first one", null, ["erp"], [["erp"]]],
    ["another one", [["erp"]], ["ods"], [["erp"], ["ods"]]],
    ["one that is chosen goes out", [["erp"], ["ods"]], ["erp"], [["ods"]]],
    ["the last one out is everything again", [["erp"]], ["erp"], null],
    [
      "a deeper one beside another",
      [["Sales", "erp"]],
      ["Sales", "ods"],
      [
        ["Sales", "erp"],
        ["Sales", "ods"],
      ],
    ],
    [
      "an upper one takes the place of those in it alone",
      [
        ["Sales", "erp"],
        ["Accounting", "dbo"],
        ["Sales", "ods"],
      ],
      ["Sales"],
      [["Accounting", "dbo"], ["Sales"]],
    ],
    ["an upper one goes out", [["Sales"], ["Accounting", "dbo"]], ["Sales"], [["Accounting", "dbo"]]],
    ["a name with a dot is not a path", [["a", "b"]], ["a.b"], [["a", "b"], ["a.b"]]],
  ])("%s", (_, choice, path, after) => {
    expect(toggled(choice, path)).toEqual(after);
  });
});

describe("chosen and covered", () => {
  const choice = [["Sales"], ["Accounting", "dbo"]];
  test.each([
    [["Sales"], true, false],
    [["Sales", "erp"], false, true],
    [["Accounting"], false, false],
    [["Accounting", "dbo"], true, false],
    [["Accounting", "audit"], false, false],
  ])("%j", (path, chosen, covered) => {
    expect([isChosen(choice, path), isCovered(choice, path)]).toEqual([chosen, covered]);
    expect([isChosen(null, path), isCovered(null, path)]).toEqual([false, false]);
  });
});

describe("the words of a choice", () => {
  test.each([
    [ONE, null, "All schemas"],
    [{ ...ONE, reads: "default" } as const, null, "Default schemas only"],
    [ONE, [["erp"]], "Schema: erp"],
    [ONE, [["erp"], ["ods"]], "Schemas: erp, ods"],
    [ONE, [["a"], ["b"], ["c"]], "Schemas: a, b, c"],
    [ONE, [["a"], ["b"], ["c"], ["d"]], "Schemas: a, b, c and 1 more"],
    [ONE, [["a"], ["b"], ["c"], ["d"], ["e"]], "Schemas: a, b, c and 2 more"],
    [ONE, [["a.b"]], "Schema: a.b"],
    [ONE, [["e\u200brp"]], 'Schema: "e\\u{200b}rp"'],
    [TWO, null, "All schemas"],
    [TWO, [["Sales", "erp"]], "Schema: erp in Sales"],
    [
      TWO,
      [
        ["Sales", "erp"],
        ["Sales", "ods"],
      ],
      "Schemas: erp, ods in Sales",
    ],
    [
      TWO,
      [
        ["Sales", "erp"],
        ["Accounting", "dbo"],
      ],
      "Schemas: Sales.erp, Accounting.dbo",
    ],
    [TWO, [["Sales"]], "Database: Sales"],
    [TWO, [["Sales"], ["Accounting"]], "Databases: Sales, Accounting"],
    [TWO, [["Sales", "erp"], ["Accounting"]], "Schemas: Sales.erp, all of Accounting"],
  ])("%j with %j is %s", (containers, choice, label) => {
    expect(choiceLabel(choice, containers)).toBe(label);
  });

  test("under a question the names stand alone", () => {
    expect(
      choiceNames([
        ["Sales", "erp"],
        ["Sales", "ods"],
      ]),
    ).toBe("erp, ods in Sales");
    expect(choiceNames([["erp"]])).toBe("erp");
  });
});

describe("the attached objects a choice leaves out", () => {
  const SHOP = { connectionId: "seed:shop" };
  const SERVER = { ...SHOP, catalog: "shop" };
  const table = (...address: string[]) => ({ kind: "object" as const, address, objectKind: "table" });

  test("each container once, by the object's name in it", () => {
    const attached = [table("crm", "customer"), table("erp", "orders"), table("crm", "lead"), table("loose")];
    const crm = { name: ["crm", "customer"], standsIn: ["crm"], container: ["crm"] };
    expect(outsideChoice([["erp"]], attached, SHOP, 1)).toEqual([crm]);
    expect(outsideChoice(null, attached, SHOP, 1)).toEqual([]);
    expect(outsideChoice([["Sales"]], [table("Sales", "crm", "customer")], SHOP, 2)).toEqual([]);
    expect(outsideChoice([["erp"]], [table("shop", "crm", "customer")], SERVER, 1)).toEqual([crm]);
  });

  test("one that stands above a chosen schema is not outside, as the model is told", () => {
    expect(outsideChoice([["Sales", "erp"]], [table("Sales", "on_login")], SHOP, 2)).toEqual([]);
    expect(outsideChoice([["Sales", "erp"]], [table("Crm", "on_login")], SHOP, 2)).toEqual([
      { name: ["Crm", "on_login"], standsIn: ["Crm"], container: ["Crm"] },
    ]);
  });

  test("one of another database than the open one has no container to add", () => {
    const attached = [table("crm", "public", "customer"), table("crm", "erp", "lead"), table("shop", "crm", "lead")];
    expect(outsideChoice([["erp"]], attached, SERVER, 1)).toEqual([
      { name: ["crm", "public", "customer"], standsIn: ["crm"], container: null },
      { name: ["crm", "lead"], standsIn: ["crm"], container: ["crm"] },
    ]);
  });
});
