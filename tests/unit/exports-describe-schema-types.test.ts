import { describe, expect, test } from "bun:test";
import type { describeSchema, SchemaDescriptionOptions } from "@/exports/providers";
import type { SchemaDescriptionInput } from "@/exports/types";
import type { StudioWorkspaceProps } from "@/exports/workspace";

/**
 * The description a host's server answers with `describeSchema` of `@libredb/studio/providers`, named by a package
 * consumer: it takes a `SchemaDescriptionInput` of `@libredb/studio/types`, the input the workspace's `onDescribeSchema`
 * is handed, and a `SchemaDescriptionOptions` holding the caller's signal, and its stream goes whole into a `Response`,
 * whose text is what `onDescribeSchema` answers. The assignments are checked by `bun run typecheck`, and the values at
 * run time. This file reads `src/exports/`, not the built `dist/`: the packed library's types are `bun run attw`'s.
 */
describe("the schema description a package consumer can name", () => {
  test("the text of describeSchema's stream is what onDescribeSchema answers", async () => {
    const asked: SchemaDescriptionInput[] = [];
    const describe: typeof describeSchema = async (input) => {
      asked.push(input);
      return new Response("the documentation").body as ReadableStream<Uint8Array>;
    };
    const options: SchemaDescriptionOptions = { signal: new AbortController().signal };
    const props: Required<Pick<StudioWorkspaceProps, "onDescribeSchema">> = {
      onDescribeSchema: async (input) => new Response(await describe(input, options)).text(),
    };

    const input: SchemaDescriptionInput = { mode: "full", schemaContext: "orders(id)", databaseType: "acme" };
    expect(await props.onDescribeSchema(input)).toBe("the documentation");
    expect(asked).toEqual([input]);
  });
});
