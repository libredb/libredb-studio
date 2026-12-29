import { describe, expect, test } from "bun:test";
import type { readSchemaObjects } from "@/exports/providers";
import type { DatabaseConnection, DetailedObject, EditorExecutionContext } from "@/exports/types";
import type { StudioWorkspaceProps } from "@/exports/workspace";

/**
 * The schema a host's server answers with `readSchemaObjects` of `@libredb/studio/providers`, named by a package
 * consumer: it takes a `DatabaseConnection` and the `EditorExecutionContext` `getOrCreateProvider` takes, both exported
 * by `@libredb/studio/types`, and its answer is what the workspace's `onSchemaFetch` prop answers (`StudioWorkspaceProps`
 * of `@libredb/studio/workspace`). The assignments are checked by `bun run typecheck`, and the values at run time. This
 * file reads `src/exports/`, not the built `dist/`: the packed library's types are `bun run attw`'s.
 */
describe("the schema objects a package consumer can name", () => {
  test("the answer of readSchemaObjects is what onSchemaFetch answers", async () => {
    const column = { name: "id", type: "integer", nullable: false, isPrimary: true };
    const objects: readonly DetailedObject[] = [
      { name: "orders", kind: "table", path: ["orders"], columns: [column], indexes: [], foreignKeys: [] },
    ];
    const read: typeof readSchemaObjects = async () => objects;
    const connection = { id: "c", name: "C", type: "acme", createdAt: new Date(0) } as DatabaseConnection;
    const context: EditorExecutionContext = { allowExternalFileAccess: true };
    const prop: StudioWorkspaceProps["onSchemaFetch"] = async () => read(connection, context);

    expect(await prop("c")).toBe(objects);
  });
});
