import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { getManagedConnections, resetCache } from "@/lib/seed";
import { KUBERNETES_REVIEWED_ROLE, seedRolesOf } from "@/lib/seed/roles";
import { LiteralSeedEntrySchema } from "@/lib/seed/types";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { servingCommittedPackages } from "../../helpers/committed-package-catalog";

describe("seedRolesOf", () => {
  const originalEnv = process.env.OIDC_ROLE_PREFIX;

  beforeEach(() => {
    delete process.env.OIDC_ROLE_PREFIX;
  });

  afterEach(() => {
    if (originalEnv !== undefined) {
      process.env.OIDC_ROLE_PREFIX = originalEnv;
    } else {
      delete process.env.OIDC_ROLE_PREFIX;
    }
  });

  test("returns only principal.role when OIDC_ROLE_PREFIX is unset", () => {
    delete process.env.OIDC_ROLE_PREFIX;
    expect(seedRolesOf({ role: "user", claimRoles: ["team-billing", "team-dev"] })).toEqual(["user"]);
    expect(seedRolesOf({ role: "admin", claimRoles: ["team-billing"] })).toEqual(["admin"]);
  });

  test("returns only principal.role when OIDC_ROLE_PREFIX is empty", () => {
    process.env.OIDC_ROLE_PREFIX = "";
    expect(seedRolesOf({ role: "user", claimRoles: ["team-billing"] })).toEqual(["user"]);
  });

  test("combines principal.role with claim roles matching prefix", () => {
    process.env.OIDC_ROLE_PREFIX = "team-";
    const result = seedRolesOf({
      role: "user",
      claimRoles: ["team-billing", "team-dev"],
    });
    expect(result).toEqual(["user", "team-billing", "team-dev"]);
  });

  test("filters out claim roles that do not match current prefix (e.g. prefix changed or removed)", () => {
    process.env.OIDC_ROLE_PREFIX = "dept-";
    const result = seedRolesOf({
      role: "user",
      claimRoles: ["team-billing", "dept-eng", "team-ops"],
    });
    expect(result).toEqual(["user", "dept-eng"]);
  });

  test("prefix matching is strictly case-sensitive", () => {
    process.env.OIDC_ROLE_PREFIX = "Team-";
    const result = seedRolesOf({
      role: "user",
      claimRoles: ["Team-Alpha", "team-alpha"],
    });
    expect(result).toEqual(["user", "Team-Alpha"]);
  });

  test("excludes reserved names (*, admin, user) case-insensitively even if matching prefix", () => {
    process.env.OIDC_ROLE_PREFIX = "a";
    const result = seedRolesOf({
      role: "user",
      claimRoles: ["admin", "Admin", "ADMIN", "analytics"],
    });
    expect(result).toEqual(["user", "analytics"]);

    process.env.OIDC_ROLE_PREFIX = "";
    // If prefix is empty it's already tested, but test prefix '*' or 'u'
    process.env.OIDC_ROLE_PREFIX = "u";
    expect(seedRolesOf({ role: "admin", claimRoles: ["user", "USER", "users"] })).toEqual(["admin", "users"]);

    process.env.OIDC_ROLE_PREFIX = "*";
    expect(seedRolesOf({ role: "user", claimRoles: ["*", "*star"] })).toEqual(["user", "*star"]);
  });

  test("drops empty strings and strings exceeding 64 bytes in UTF-8", () => {
    process.env.OIDC_ROLE_PREFIX = "t-";
    const longRole = "t-" + "x".repeat(63); // 65 bytes
    const maxRole = "t-" + "x".repeat(62); // 64 bytes
    const multiByteOver = "t-" + "ü".repeat(32); // 2 + 64 = 66 bytes (>64 bytes, 34 chars)
    const multiByteValid = "t-" + "ü".repeat(31); // 2 + 62 = 64 bytes
    const result = seedRolesOf({
      role: "user",
      claimRoles: ["", "t-", longRole, maxRole, multiByteOver, multiByteValid],
    });
    expect(result).toEqual(["user", "t-", maxRole, multiByteValid]);
  });

  test("drops non-string or malformed items in claimRoles", () => {
    process.env.OIDC_ROLE_PREFIX = "t-";
    const result = seedRolesOf({
      role: "user",
      claimRoles: [123, null, undefined, {}, false, "t-valid"] as unknown as string[],
    });
    expect(result).toEqual(["user", "t-valid"]);
  });

  test("handles non-array or missing claimRoles gracefully", () => {
    process.env.OIDC_ROLE_PREFIX = "t-";
    expect(seedRolesOf({ role: "user" })).toEqual(["user"]);
    expect(seedRolesOf({ role: "user", claimRoles: null })).toEqual(["user"]);
    expect(seedRolesOf({ role: "user", claimRoles: "t-invalid" as unknown as string[] })).toEqual(["user"]);
    expect(seedRolesOf({ role: "user", claimRoles: 42 as unknown as string[] })).toEqual(["user"]);
  });

  test("deduplicates claim roles and duplicate of principal.role", () => {
    process.env.OIDC_ROLE_PREFIX = "t-";
    const result = seedRolesOf({
      role: "t-billing",
      claimRoles: ["t-billing", "t-dev", "t-dev"],
    });
    expect(result).toEqual(["t-billing", "t-dev"]);
  });
});

describe("control 3.28: KUBERNETES_REVIEWED_ROLE", () => {
  const originalPrefix = process.env.OIDC_ROLE_PREFIX;
  const originalSeedPath = process.env.SEED_CONFIG_PATH;

  afterEach(() => {
    if (originalPrefix === undefined) delete process.env.OIDC_ROLE_PREFIX;
    else process.env.OIDC_ROLE_PREFIX = originalPrefix;
    if (originalSeedPath === undefined) delete process.env.SEED_CONFIG_PATH;
    else process.env.SEED_CONFIG_PATH = originalSeedPath;
    resetCache();
  });

  test("is the review's name behind a NUL, so no file, variable or session can hold it", () => {
    expect(KUBERNETES_REVIEWED_ROLE).toBe("\u0000libredb:kubernetes-access-review");
  });

  test("seedRolesOf never returns it, nor a claim role holding a C0 or C1 control character or DEL", () => {
    process.env.OIDC_ROLE_PREFIX = "libredb:";
    const roles = seedRolesOf({
      role: "user",
      claimRoles: [
        "libredb:kubernetes-access-review",
        KUBERNETES_REVIEWED_ROLE,
        "libredb:ops\u007f",
        "libredb:tab\tops",
        "libredb:nul\u0000",
        "libredb:c1\u0085",
        "libredb:c1-last\u009f",
        "libredb:nbsp\u00a0",
      ],
    });
    expect(roles).toEqual(["user", "libredb:kubernetes-access-review", "libredb:nbsp\u00a0"]);
    expect(roles).not.toContain(KUBERNETES_REVIEWED_ROLE);
  });

  // The entry is LibreDB's, parsed by its provider package's seed schema under the catalog serving it (#3182): the legacy
  // seed schema, which read it before the move, serves no type since (backlog PP398).
  test("seedRolesOf drops exactly the claim roles whose characters the seed schema refuses in a role name", () => {
    installServerCatalog(servingCommittedPackages("provider-libredb"));
    try {
      rolesParity();
    } finally {
      forgetServerCatalog();
    }
  });

  function rolesParity(): void {
    process.env.OIDC_ROLE_PREFIX = "libredb:";
    const notable = [0x061c, 0x180e, 0x200b, 0x200e, 0x2028, 0x2029, 0x202e, 0x2066, 0xfeff, 0xfff9, 0xffff];
    const verdicts = [...Array.from({ length: 0x300 }, (_, codePoint) => codePoint), ...notable].map((codePoint) => {
      const role = `libredb:a${String.fromCodePoint(codePoint)}b`;
      return {
        codePoint,
        kept: seedRolesOf({ role: "user", claimRoles: [role] }).includes(role),
        accepted: LiteralSeedEntrySchema.safeParse({ id: "parity", name: "Parity", type: "libredb", roles: [role] })
          .success,
      };
    });
    expect(verdicts.filter(({ kept, accepted }) => kept !== accepted)).toEqual([]);
    // C0, then DEL and C1: the parity above is not two filters that both keep everything.
    expect(verdicts.filter(({ kept }) => !kept).map(({ codePoint }) => codePoint)).toEqual([
      ...Array.from({ length: 0x20 }, (_, codePoint) => codePoint),
      ...Array.from({ length: 0x21 }, (_, offset) => 0x7f + offset),
    ]);
  }

  test("a seed file declaring it is refused at load", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "reserved-role-"));
    try {
      const file = path.join(dir, "seed.json");
      const connection = { id: "reserved", name: "Reserved", type: "postgres", host: "localhost" };
      writeFileSync(
        file,
        JSON.stringify({ version: "1", connections: [{ ...connection, roles: [KUBERNETES_REVIEWED_ROLE] }] }),
      );
      process.env.SEED_CONFIG_PATH = file;
      resetCache();

      await expect(getManagedConnections(["admin"])).rejects.toThrow(
        `Invalid seed config at ${file}: connections.0.roles.0: Role name cannot contain control characters`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
