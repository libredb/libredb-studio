import { describe, test, expect } from "bun:test";
import type { ObjectModel } from "@libredb/provider-sdk/manifest";
import { offersTestDataGeneration } from "@/lib/db/object-kinds";
import { type EditableEngine, withWritingForms } from "../../helpers/package-catalog";
import { PLANTED_TREE_MODEL } from "../../helpers/package-engine-capabilities";
import { plantedSqlEngine } from "../../helpers/planted-sql-engine";

describe("supportsTestDataGeneration (#1468)", () => {
  // The legacy engines' offered set had LibreDB as its last subject: no engine is served by the legacy path since its
  // move into its provider package (#3182); the package case below reads the offered side (backlog PP398).

  test("a package engine is offered Generate Test Data exactly where its declaration offers it and a kind of its model accepts row writes, and never where it states no SQL writing", () => {
    /** The planted engine declaring `PLANTED_TREE_MODEL`, whose `item` kind accepts row writes, and `edit`. */
    const offeredOnItem = (
      edit: (engine: EditableEngine) => void,
      model: ObjectModel = PLANTED_TREE_MODEL,
      reviewed = true,
    ) => {
      const { capabilities } = plantedSqlEngine({
        reviewed,
        edit: (engine) => {
          (engine as Record<string, unknown>).objects = structuredClone(model);
          edit(engine);
        },
      });
      return offersTestDataGeneration(capabilities, "item");
    };
    const forms = (testData: "offered" | "not-offered") =>
      withWritingForms({ createTable: null, inlineRowEdit: "not-offered", testData });

    expect(offeredOnItem(forms("offered"))).toBe(true);
    expect(offeredOnItem(forms("not-offered"))).toBe(false);
    expect(offeredOnItem(() => undefined)).toBe(false);
    // A kind that leaves row writes out takes none, so it is offered nothing, whatever the declaration offers.
    const readOnly: ObjectModel = {
      ...PLANTED_TREE_MODEL,
      objectKinds: PLANTED_TREE_MODEL.objectKinds.map((kind) => {
        const unwritten = { ...kind };
        delete unwritten.acceptsRowWrites;
        return unwritten;
      }),
    };
    expect(offeredOnItem(forms("offered"), readOnly)).toBe(false);
    // An engine stating no SQL writing has no place to offer it, so its kinds are offered nothing.
    expect(
      offeredOnItem(
        (engine) => {
          const members = engine as Record<string, unknown>;
          members.sqlText = null;
          members.sqlWriting = null;
          members.migrationDdl = null;
        },
        PLANTED_TREE_MODEL,
        false,
      ),
    ).toBe(false);
  });
});
