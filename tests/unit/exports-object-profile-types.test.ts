import { describe, expect, test } from "bun:test";
import type { ObjectProfileOptions, readObjectProfile } from "@/exports/providers";
import type {
  ColumnProfile,
  DatabaseConnection,
  EditorExecutionContext,
  ObjectProfileInput,
  ProfileData,
} from "@/exports/types";
import type { WorkspaceObjectReader } from "@/exports/workspace";

/**
 * The profile a host's server answers with `readObjectProfile` of `@libredb/studio/providers`, named by a package
 * consumer: it takes a `DatabaseConnection`, an `ObjectProfileInput`, the `EditorExecutionContext` `getOrCreateProvider`
 * takes, all three named by `@libredb/studio/types`, and an `ObjectProfileOptions` holding the caller's signal, named
 * beside `readObjectProfile`, and its answer, a `ProfileData` of `ColumnProfile`s, is what the workspace's `onObjectsFetch.readObjectProfile` answers
 * (`WorkspaceObjectReader` of `@libredb/studio/workspace`). The assignments are checked by `bun run typecheck`, and the
 * values at run time. This file reads `src/exports/`, not the built `dist/`: the packed library's types are
 * `bun run attw`'s.
 */
describe("the object profile a package consumer can name", () => {
  test("the answer of readObjectProfile is what onObjectsFetch.readObjectProfile answers", async () => {
    const column: ColumnProfile = { name: "id", totalRows: 3, nullCount: 0, nullPercent: 0, distinctCount: 3 };
    const profile: ProfileData = { tableName: "orders", totalRows: 3, columns: [column] };
    const read: typeof readObjectProfile = async () => profile;
    const connection = { id: "c", name: "C", type: "acme", createdAt: new Date(0) } as DatabaseConnection;
    const context: EditorExecutionContext = { allowExternalFileAccess: true };
    const options: ObjectProfileOptions = { signal: new AbortController().signal };
    const reader: Required<Pick<WorkspaceObjectReader, "readObjectProfile">> = {
      readObjectProfile: async (_connectionId, input: ObjectProfileInput) => read(connection, input, context, options),
    };

    expect(await reader.readObjectProfile("c", { path: ["orders"], columns: ["id"] })).toBe(profile);
  });
});
