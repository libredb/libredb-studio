import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { editorExecutionContext, sessionOwner } from "@/lib/api/execution-context";
import { SETTINGS_REGISTRY } from "@/lib/governance/settings-registry";
import { recordGovernanceSnapshot, resetGovernanceState } from "@/lib/governance/state";
import { filterByRoles } from "@/lib/seed/connection-filter";
import { KUBERNETES_REVIEWED_ROLE, seedRolesOf } from "@/lib/seed/roles";
import type { SeedConnection } from "@/lib/seed/types";
import type { DatabaseConnection } from "@/lib/types";
import { grantedSnapshot } from "../../../helpers/governance/granted-snapshot";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { servingCommittedPackages } from "../../../helpers/committed-package-catalog";

// The seed projection reads the connection's engine record, the embedded store's committed package's since LibreDB, the
// last legacy engine, moved into it (#3182).
beforeAll(() => installServerCatalog(servingCommittedPackages("provider-libredb")));
afterAll(forgetServerCatalog);

/**
 * The one place the DuckDB editor file-access posture is decided (non-admin DuckDB file access).
 *
 * The requester decides it on a connection only its requester uses: an admin keeps the full editor
 * reach and every other role is denied. A seed record is different, because every role the operator's
 * configuration offers it to resolves the SAME record, and one record is one cached handle: DuckDB
 * serves one file through one read-write handle per process, and a second one beside it loses
 * committed writes. So on a seed a non-admin role can use, every requester, admin included, gets the
 * deny posture, and the record keeps one cache key and one handle. The posture reads no engine fact, so the connections
 * here are LibreDB ones, its provider package's engine, standing in for any engine that opens a file.
 */

// The audience rules below are read where the server lets an administrator reach every file; the last describe reads
// the server's default.
let savedAccess: string | undefined;
beforeEach(() => {
  savedAccess = process.env.LIBREDB_ADMIN_FILE_ACCESS;
  process.env.LIBREDB_ADMIN_FILE_ACCESS = "full";
});
afterEach(() => {
  if (savedAccess === undefined) delete process.env.LIBREDB_ADMIN_FILE_ACCESS;
  else process.env.LIBREDB_ADMIN_FILE_ACCESS = savedAccess;
});

const ADMIN = { role: "admin" };
const USER = { role: "user" };

function seed(roles: string[]): DatabaseConnection {
  return {
    id: "seed:warehouse",
    name: "Warehouse",
    type: "libredb",
    database: "/srv/data/warehouse.libredb",
    createdAt: new Date(0),
    managed: true,
    seedId: "warehouse",
    roles,
  } as DatabaseConnection;
}

const INLINE: DatabaseConnection = {
  id: "my-store",
  name: "My LibreDB",
  type: "libredb",
  database: "/srv/data/mine.libredb",
  createdAt: new Date(0),
};

describe("control 3.17: editorExecutionContext on a connection only its requester uses", () => {
  test("an admin keeps the full editor reach on an inline connection", () => {
    expect(editorExecutionContext(ADMIN, INLINE)).toEqual({ allowExternalFileAccess: true });
  });

  test("every other role is denied on an inline connection", () => {
    expect(editorExecutionContext(USER, INLINE)).toEqual({ allowExternalFileAccess: false });
    expect(editorExecutionContext({ role: "analyst" }, INLINE)).toEqual({ allowExternalFileAccess: false });
  });

  test("an admin keeps the full reach on a seed only admins can use", () => {
    expect(editorExecutionContext(ADMIN, seed(["admin"]))).toEqual({ allowExternalFileAccess: true });
  });

  test("an inline connection keeps the requester posture whatever roles its body carries", () => {
    // A body is the caller's own text: roles on it decide nothing, and an inline connection is
    // one requester's, so the audience rule never reads them. Only the seed namespace, which
    // resolveServedConnection fills from the operator's configuration, carries an audience.
    const claimed = { ...INLINE, roles: ["*"], managed: true } as DatabaseConnection;

    expect(editorExecutionContext(ADMIN, claimed)).toEqual({ allowExternalFileAccess: true });
    expect(editorExecutionContext(USER, claimed)).toEqual({ allowExternalFileAccess: false });
  });
});

describe("control 3.17: editorExecutionContext on a seed a non-admin role can use", () => {
  test.each([[["*"]], [["user"]], [["admin", "user"]], [["user", "admin"]]])(
    "every requester, admin included, gets the deny posture on a seed for %p",
    (roles) => {
      expect(editorExecutionContext(ADMIN, seed(roles))).toEqual({ allowExternalFileAccess: false });
      expect(editorExecutionContext(USER, seed(roles))).toEqual({ allowExternalFileAccess: false });
    },
  );

  // Every session the Kubernetes access review allows resolves the same record, as with `*`.
  test("a Kubernetes-discovered seed set apart for the access review is shared too, so every requester gets the deny posture", () => {
    expect(editorExecutionContext(ADMIN, seed([KUBERNETES_REVIEWED_ROLE]))).toEqual({ allowExternalFileAccess: false });
    expect(editorExecutionContext(USER, seed([KUBERNETES_REVIEWED_ROLE]))).toEqual({ allowExternalFileAccess: false });
  });

  test("an unmanaged seed resolves to the same shared record, so it is decided the same way", () => {
    // A `managed: false` seed is copied into each browser with its `seed:` id kept, and
    // resolveServedConnection still answers that id with the operator's one record.
    const unmanaged = { ...seed(["*"]), managed: false } as DatabaseConnection;

    expect(editorExecutionContext(ADMIN, unmanaged)).toEqual({ allowExternalFileAccess: false });
  });

  test("a record in the seed namespace with no roles on it is decided by the requester", () => {
    const bare = { ...seed(["*"]), roles: undefined } as DatabaseConnection;

    expect(editorExecutionContext(ADMIN, bare)).toEqual({ allowExternalFileAccess: true });
    expect(editorExecutionContext(USER, bare)).toEqual({ allowExternalFileAccess: false });
  });
});

/**
 * The record a route or an MCP acquisition hands editorExecutionContext is the caller's own copy of the seed, built by
 * filterByRoles, which keeps only the roles that caller holds: an admin's copy of a seed offered to ["admin", "user"]
 * names ["admin"] alone. The posture must still be the one the operator's list decides, the same for every caller.
 */
describe("control 3.17: editorExecutionContext on the copy each caller resolves of one seed", () => {
  /** The operator's entry: a LibreDB seed offered to `roles`. */
  const entry = (roles: string[]): SeedConnection => ({
    id: "warehouse",
    name: "Warehouse",
    // A package engine's type, which the seed schema's bundled type union cannot name since LibreDB, the last legacy
    // engine, moved into its provider package (#3182): the loader admits it by the served catalog.
    type: "libredb" as SeedConnection["type"],
    database: "/srv/data/warehouse.libredb",
    roles,
  });

  /** The copy `caller` resolves, through the product's projection. */
  function copyFor(caller: { role: string; claimRoles?: readonly string[] }, roles: string[]): DatabaseConnection {
    const [copy] = filterByRoles([entry(roles)], seedRolesOf(caller));
    if (copy === undefined)
      throw new Error(`a ${caller.role} caller cannot resolve a seed offered to ${roles.join(", ")}`);
    return copy;
  }

  test.each([[["*"]], [["admin", "user"]], [["user", "admin"]]])(
    "an admin's and a user's copies of a seed offered to %p both get the deny posture",
    (roles) => {
      expect(editorExecutionContext(ADMIN, copyFor(ADMIN, roles))).toEqual({ allowExternalFileAccess: false });
      expect(editorExecutionContext(USER, copyFor(USER, roles))).toEqual({ allowExternalFileAccess: false });
    },
  );

  test("an admin's copy of a seed offered to admins only keeps the full reach", () => {
    expect(editorExecutionContext(ADMIN, copyFor(ADMIN, ["admin"]))).toEqual({ allowExternalFileAccess: true });
  });

  describe("with OIDC claim roles", () => {
    let savedPrefix: string | undefined;

    beforeEach(() => {
      savedPrefix = process.env.OIDC_ROLE_PREFIX;
      process.env.OIDC_ROLE_PREFIX = "team-";
    });

    afterEach(() => {
      if (savedPrefix === undefined) delete process.env.OIDC_ROLE_PREFIX;
      else process.env.OIDC_ROLE_PREFIX = savedPrefix;
    });

    test("every caller of a seed offered to admin and a team gets the deny posture, an admin without the team's role included", () => {
      const roles = ["admin", "team-a"];
      const callers = [ADMIN, { role: "admin", claimRoles: ["team-a"] }, { role: "user", claimRoles: ["team-a"] }];
      for (const caller of callers) {
        expect(editorExecutionContext(caller, copyFor(caller, roles))).toEqual({ allowExternalFileAccess: false });
      }
    });
  });
});

/**
 * The owner of a per-user provider (docs/GOVERNANCE.md#per-user-providers). Under governance every user of a connection
 * gets a provider of their own: the context names the session's identity provider subject as `owner`, which the
 * provider cache key and the transaction key frame, and `ownerPoolMax`, the pool size of that user's provider. Without
 * governance neither field is set, so the factory keys, pools and shares providers exactly as before.
 */
describe("control 0.9: editorExecutionContext names the owner under governance", () => {
  const SUBJECT_MISSING = "Under governance every provider belongs to one user";
  /** An OIDC session: the username for display, the subject for identity. The subject of an LDAP-federated user. */
  const ALICE = { role: "user", username: "alice@example.com", idpSubject: "f:ldap-1:alice" };

  let savedSource: string | undefined;

  beforeEach(() => {
    savedSource = process.env.GOVERNANCE_SOURCE;
    delete process.env.GOVERNANCE_SOURCE;
  });

  afterEach(() => {
    resetGovernanceState();
    if (savedSource === undefined) delete process.env.GOVERNANCE_SOURCE;
    else process.env.GOVERNANCE_SOURCE = savedSource;
  });

  test("under governance the context carries the session's idpSubject as owner and ownerPoolMax 3, and without governance neither field is set", () => {
    // Strict: an owner key that is present but undefined would still be a field the factory reads.
    expect(editorExecutionContext(ALICE, INLINE)).toStrictEqual({ allowExternalFileAccess: false });
    expect(editorExecutionContext({ ...ALICE, role: "admin" }, INLINE)).toStrictEqual({
      allowExternalFileAccess: true,
    });

    process.env.GOVERNANCE_SOURCE = "postgres";
    expect(editorExecutionContext(ALICE, INLINE)).toStrictEqual({
      allowExternalFileAccess: false,
      owner: "f:ldap-1:alice",
      ownerPoolMax: 3,
    });
    // The posture is decided exactly as before: the owner is added to it and changes nothing in it.
    expect(editorExecutionContext({ ...ALICE, role: "admin" }, INLINE)).toStrictEqual({
      allowExternalFileAccess: true,
      owner: "f:ldap-1:alice",
      ownerPoolMax: 3,
    });
    // An invalid GOVERNANCE_SOURCE counts as governance, so the server fails closed.
    process.env.GOVERNANCE_SOURCE = "postgress";
    expect(editorExecutionContext(ALICE, INLINE).owner).toBe("f:ldap-1:alice");
  });

  test("ownerPoolMax is the default of the runtime setting provider.poolMaxPerUser", () => {
    process.env.GOVERNANCE_SOURCE = "postgres";
    const setting = SETTINGS_REGISTRY.find((definition) => definition.key === "provider.poolMaxPerUser");

    expect(setting?.default).toBe(3);
    expect(editorExecutionContext(ALICE, INLINE).ownerPoolMax).toBe(setting?.default as number);
  });

  test("provider.poolMaxPerUser=5 gives ownerPoolMax 5", () => {
    process.env.GOVERNANCE_SOURCE = "postgres";
    recordGovernanceSnapshot({
      ...grantedSnapshot([], []),
      settings: { values: new Map([["provider.poolMaxPerUser", 5]]), ignored: [], malformed: 0 },
    });

    expect(editorExecutionContext(ALICE, INLINE)).toStrictEqual({
      allowExternalFileAccess: false,
      owner: "f:ldap-1:alice",
      ownerPoolMax: 5,
    });

    // A snapshot that set no value hands the next provider the default again.
    recordGovernanceSnapshot(grantedSnapshot([], []));
    expect(editorExecutionContext(ALICE, INLINE).ownerPoolMax).toBe(3);
  });

  test("with governance off a recorded poolMaxPerUser changes nothing", () => {
    recordGovernanceSnapshot({
      ...grantedSnapshot([], []),
      settings: { values: new Map([["provider.poolMaxPerUser", 5]]), ignored: [], malformed: 0 },
    });

    expect(editorExecutionContext(ALICE, INLINE)).toStrictEqual({ allowExternalFileAccess: false });
  });

  test("under governance a session without an identity provider subject is refused, never handed a shared provider", () => {
    process.env.GOVERNANCE_SOURCE = "postgres";

    expect(() => editorExecutionContext({ role: "user" }, INLINE)).toThrow(SUBJECT_MISSING);
    // openid-client accepts `sub: ""`, so an empty subject counts as missing.
    expect(() => editorExecutionContext({ role: "admin", idpSubject: "" }, INLINE)).toThrow(SUBJECT_MISSING);
  });

  test("sessionOwner is the owner the context names: the subject under governance, and none without it", () => {
    // `POST /api/db/disconnect` removes the providers of this owner, so it must be the one their keys frame.
    expect(sessionOwner(ALICE)).toBeUndefined();
    expect(sessionOwner({})).toBeUndefined();

    process.env.GOVERNANCE_SOURCE = "postgres";
    expect(sessionOwner(ALICE)).toBe("f:ldap-1:alice");
    expect(sessionOwner(ALICE)).toBe(editorExecutionContext(ALICE, INLINE).owner);
    expect(() => sessionOwner({})).toThrow(SUBJECT_MISSING);
    expect(() => sessionOwner({ idpSubject: "" })).toThrow(SUBJECT_MISSING);
  });
});

describe("control 3.17: editorExecutionContext where the server keeps an administrator to the database", () => {
  test.each([undefined, "", "database"])("an admin is confined on a connection no other role can use (%p)", (value) => {
    if (value === undefined) delete process.env.LIBREDB_ADMIN_FILE_ACCESS;
    else process.env.LIBREDB_ADMIN_FILE_ACCESS = value;
    const confined = { allowExternalFileAccess: false, confinedAdministrator: true as const };
    expect(editorExecutionContext(ADMIN, INLINE)).toStrictEqual(confined);
    expect(editorExecutionContext(ADMIN, seed(["admin"]))).toStrictEqual(confined);
  });

  test("a shared seed and every other role are denied as before, never marked", () => {
    delete process.env.LIBREDB_ADMIN_FILE_ACCESS;
    expect(editorExecutionContext(ADMIN, seed(["*"]))).toStrictEqual({ allowExternalFileAccess: false });
    expect(editorExecutionContext(USER, INLINE)).toStrictEqual({ allowExternalFileAccess: false });
  });

  test("a value it cannot read refuses an administrator's request", () => {
    process.env.LIBREDB_ADMIN_FILE_ACCESS = "true";
    expect(() => editorExecutionContext(ADMIN, INLINE)).toThrow("Invalid LIBREDB_ADMIN_FILE_ACCESS");
  });
});
