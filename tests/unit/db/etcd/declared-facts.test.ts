/**
 * etcd's fence tag: describe "fenceTagEngine" > "etcdctl names etcd, the agent's name for the only command language
 * etcd runs", moved out of the shared test tests/unit/lib/sql/fence-tags.test.ts with its title, describe path, inputs
 * and assertions kept, and the bundled fence tags it reads. The rules over every engine stay in that file: "a canonical
 * type-id names its own engine" over every legacy engine, the shell tags' control on the first legacy engine read at run
 * time, and the other languages' aliases. etcd's switch removes tests/unit/db/etcd/ whole and names each title here in
 * its case table.
 */
import { describe, expect, test } from "bun:test";
import { fenceTagEngine, isQueryFenceTag } from "@/lib/sql/fence-tags";
import { BUNDLED_FENCE_TAGS } from "../../../helpers/bundled-fence-tags";

describe("fenceTagEngine", () => {
  test("etcdctl names etcd, the agent's name for the only command language etcd runs", () => {
    expect(fenceTagEngine("etcdctl", BUNDLED_FENCE_TAGS)).toBe("etcd");
    expect(isQueryFenceTag("etcdctl", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("etcd", BUNDLED_FENCE_TAGS)).toBe("etcd");
  });
});
