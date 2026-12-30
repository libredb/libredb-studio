import { expect, test } from "bun:test";
import { SCHEMA_TOOL_DEFINITIONS } from "@/lib/agent/schema-tools";

/*
  Measured on Qwen3.6-35B-A3B at 32,768 tokens: with "up to 20 names" in the two descriptions, "Show the 200 highest
  current salaries" was queried with LIMIT 20 in nine of nine reads, and with LIMIT 200 in fifteen of fifteen without it.
  The limit stands in the input schema, and an answer that was cut says so.
*/
test("the descriptions of the schema tools state no number a model could copy into its query (#3888)", () => {
  for (const { description } of Object.values(SCHEMA_TOOL_DEFINITIONS)) expect(description).not.toMatch(/\d/);
});

test("the model is told that a schema's name finds its tables", () => {
  expect(SCHEMA_TOOL_DEFINITIONS.search_schema.description).toContain(
    "Where the schema inventory has several schemas, the name of one counts too, and alone it finds the tables in it, unless as many tables carry that word themselves.",
  );
});
