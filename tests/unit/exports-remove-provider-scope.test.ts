import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { removeProvider } from "@/exports/providers";
import { DatabaseConfigError } from "@/lib/db/errors";

/**
 * `removeProvider` of `@libredb/studio/providers` is called by a host's own code, which the library's types do not
 * bind: plain JavaScript, or a cast. A scope that names neither an owner nor a key as text, or names both, is refused
 * before anything is removed, since matching on a missing owner would remove the entries every caller shares, and a
 * scope naming both would be read as one of them. This file reads `src/exports/`, not the built `dist/`.
 */
describe("the removal scope a library caller passes", () => {
  type Scope = Parameters<typeof removeProvider>[1];
  const refusal =
    "removeProvider takes a scope only with the owner whose providers it removes or the cache key of the record whose providers it removes, as a string, and never with both.";

  test("a scope with no owner or key as text, or with both, is refused before anything is removed", async () => {
    const id = `library-${randomUUID()}`;
    const malformed: unknown[] = [
      {},
      { owner: undefined },
      { key: undefined },
      { owner: "alice", key: "frame" },
      { owner: 7 },
      { key: ["frame"] },
    ];
    for (const scope of malformed) {
      const removal = removeProvider(id, scope as Scope);
      await expect(removal).rejects.toBeInstanceOf(DatabaseConfigError);
      await expect(removal).rejects.toThrow(refusal);
    }
  });

  test("a scope of an owner or of a key, as text, is taken", async () => {
    const id = `library-${randomUUID()}`;
    await expect(removeProvider(id, { owner: "alice" })).resolves.toBeUndefined();
    await expect(removeProvider(id, { key: "frame" })).resolves.toBeUndefined();
  });
});
