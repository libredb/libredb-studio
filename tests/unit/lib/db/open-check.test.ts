/**
 * The one ordered open check (src/lib/db/open-check.ts): every session of every engine is checked by its engine's
 * record before anything is read from the host, keyed or opened, a legacy record and a package record told apart only
 * by their offers and grants, each refusal with the sentence, the class and the `provider` its source answered before
 * the check was one, and not-sent.
 *
 * Records are read by data: the legacy record is LibreDB's package record crafted to offer a legacy provider and take an
 * SSH tunnel, and the package record is composed in memory (tests/helpers/package-catalog.ts). A crafted
 * record is a frozen spread with one member changed, so the answer can only be the record's. Every fabricated secret is
 * generated at run time.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { forgetEgressDecision } from "@/lib/db/egress-decision";
import { DatabaseConfigError } from "@/lib/db/errors";
import { errorOutcome } from "@/lib/db/error-record";
import {
  ADMINISTRATOR_NOT_CONFINED_SENTENCE,
  assertClaimsGranted,
  assertOpenable,
  assertOpenableBeforeTunnel,
  assertOwnerPoolHonoured,
  assertProviderEnabled,
  assertReadOnlyHonoured,
} from "@/lib/db/open-check";
import {
  type EngineConnection,
  type EngineRecord,
  forgetServerCatalog,
  installServerCatalog,
} from "@/lib/db/server-catalog";
import {
  STUDIO_GRANT_REGISTER,
  UNGRANTED_HOST_PATH_SENTENCE,
  UNGRANTED_SSH_TUNNEL_SENTENCE,
  UNGRANTED_STATE_DIRECTORY_SENTENCE,
} from "@/lib/db/claim-grants";
import { composeFormEntry } from "@/lib/db/connection-compose";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { absentReading } from "@libredb/provider-sdk/absent-readings";
import { TUNNEL_FAR_END } from "@/lib/types";
import { parseGrantRegister } from "@/lib/grant-register";
import {
  admittedFor,
  admittedManifest,
  type EditableEngine,
  packageRow,
  hostPathGrants,
  PLANTED_HOST_PATH_FIELDS,
  withHostEndpoint,
  withHostPathFields,
  withStateDirectory,
} from "../../../helpers/package-catalog";
import {
  DECLARED_FIELD_GRANTS,
  DECLARING_ENGINE,
  PHRASE_REQUIRED,
  withPlantedDeclaredFields,
} from "../../../helpers/planted-declared-fields";
import { publishedPackagesAdmitted } from "../../../helpers/planted-client-catalog";
import { committedPackageEngine, servingCommittedPackagesBeside } from "../../../helpers/committed-package-catalog";

/** LibreDB's record, served from its provider package: the shipped engine the cases read as it is. */
const LIBREDB = committedPackageEngine("provider-libredb", "libredb").record;

/**
 * A legacy record that enforces no read-only mode, takes an SSH tunnel and admits host files, as every legacy record
 * did: LibreDB's package record, crafted to offer a legacy provider, a tunnel and host files, since no legacy engine is
 * left once LibreDB moved into its provider package (#3182). The open check reads the record's grants and offers, so the crafted ones are what it answers from; its
 * legacy branch goes with the legacy adapter (PP398).
 */
const LEGACY = Object.freeze({
  ...LIBREDB,
  grants: Object.freeze({ ...LIBREDB.grants, sshTunnel: null }),
  offers: Object.freeze({ ...LIBREDB.offers, sshTunnel: true, hostFiles: true }),
}) as EngineRecord;

/** The catalog serving the package record below, composed in memory, beside LibreDB's committed package. */
const PACKAGE_CATALOG = servingCommittedPackagesBeside(
  [admittedFor("acme-open-check", admittedManifest("acmeopencheck"))],
  [],
  "provider-libredb",
);

/** A package record, composed in memory: it offers no legacy provider, tunnel or host file. */
const PACKAGE = PACKAGE_CATALOG.engines.get("acmeopencheck") as EngineRecord;

/**
 * The id of the other record of the two below, for a `LIBREDB_ENABLED_PROVIDERS` that leaves `engine` out: the package
 * record's id or LibreDB's, each read with `PACKAGE_CATALOG` installed, which serves both.
 */
const otherId = (engine: EngineRecord): string => (engine.id === LEGACY.id ? PACKAGE.id : LEGACY.id);

/** Runs `read` with `PACKAGE_CATALOG` installed, so a list naming either record's id names a served engine. */
function withPackageServed<T>(read: () => T): T {
  installServerCatalog(PACKAGE_CATALOG);
  try {
    return read();
  } finally {
    forgetServerCatalog();
  }
}

/** The two records every row runs against. */
const SOURCES: readonly (readonly ["legacy" | "package", EngineRecord])[] = [
  ["legacy", LEGACY],
  ["package", PACKAGE],
];

/** `engine` with `change` applied: a crafted, frozen record. */
function crafted(engine: EngineRecord, change: Partial<Record<keyof EngineRecord, unknown>>): EngineRecord {
  return Object.freeze({ ...engine, ...change }) as EngineRecord;
}

/** `engine` with its grants changed by `grants`. */
function granted(engine: EngineRecord, grants: Record<string, unknown>): EngineRecord {
  return crafted(engine, { grants: Object.freeze({ ...engine.grants, ...grants }) });
}

/** `engine` with its offers changed by `offers`. */
function offering(engine: EngineRecord, offers: Record<string, unknown>): EngineRecord {
  return crafted(engine, { offers: Object.freeze({ ...engine.offers, ...offers }) });
}

/** A connection of `engine` that passes every check, with `fields`. */
function connectionOf(engine: EngineRecord, fields: Record<string | symbol, unknown> = {}): EngineConnection {
  return { id: `open-${randomUUID()}`, name: "open", type: engine.id, ...fields } as unknown as EngineConnection;
}

/** A tunnel that is on and well formed. */
function tunnelOn(): Record<string, unknown> {
  return {
    enabled: true,
    host: "bastion.internal",
    port: 22,
    username: "jump",
    authMethod: "password",
    password: randomUUID(),
  };
}

/** The error `run` throws, or a failure when it throws nothing. */
function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("nothing was thrown");
}

/** What a refusal answers: its class, sentence, provider and outcome. */
function answerOf(error: unknown): { kind: string; message: string; provider: unknown; outcome: string } {
  const refusal = error as DatabaseConfigError;
  return {
    kind: refusal.constructor.name,
    message: refusal.message,
    provider: refusal.provider,
    outcome: errorOutcome(error),
  };
}

/** What `assertOpenable` refuses `connection` of `engine` with, under `execution`, to connect. */
function openRefusal(
  engine: EngineRecord,
  connection: EngineConnection,
  execution: Record<string, unknown> = {},
  purpose: "connect" | "declarations" = "connect",
): ReturnType<typeof answerOf> {
  return answerOf(thrownBy(() => assertOpenable(engine, connection, execution, purpose)));
}

/**
 * The answer a refusal of an open of `engine` with `message` gives, naming no provider: every record is a package's, and
 * the legacy record's type it named went with the legacy machinery in M18a (#3204).
 */
function refusal(engine: EngineRecord, message: string): ReturnType<typeof answerOf> {
  return {
    kind: "DatabaseConfigError",
    message,
    provider: undefined,
    outcome: "not-sent",
  };
}

/** The same answer with no provider: the plain-data refusals name none for either source. */
function unnamed(message: string): ReturnType<typeof answerOf> {
  return { kind: "DatabaseConfigError", message, provider: undefined, outcome: "not-sent" };
}

class NotPlain {
  readonly id = "not-plain";
}

const NOT_OPENED =
  "This connection's SSH tunnel is on and no tunnel was opened for it, so no provider was built and nothing was sent: build the provider inside withOneShotTunnel, or get it from getOrCreateProvider, which open the tunnel first.";
const TUNNEL_TEXT = "The connection's sshTunnel.host and sshTunnel.username must be text; nothing was sent.";

/** The refusal of `field`, a host path field set on a record that offers no host file (step 9). */
const ungrantedHostFile = (field: string) =>
  `No grant of this LibreDB Studio admits a host file for this provider package's engine, so it does not hand on ${field}.`;

afterEach(() => {
  delete process.env.LIBREDB_ENABLED_PROVIDERS;
  delete process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS;
  forgetEgressDecision();
});

describe("the one ordered open check", () => {
  test("each check reads the record and answers today's sentence for each source", () => {
    for (const [source, engine] of SOURCES) {
      const id = engine.id;
      // 1. A set LIBREDB_ENABLED_PROVIDERS that leaves the record's id out; one that names it passes this check.
      process.env.LIBREDB_ENABLED_PROVIDERS = otherId(engine);
      expect(withPackageServed(() => openRefusal(engine, connectionOf(engine)))).toEqual(
        refusal(engine, `The ${id} provider is not available in this distribution of LibreDB Studio.`),
      );
      // The list names any engine the installed catalog serves, so either record's id passes once it is served.
      process.env.LIBREDB_ENABLED_PROVIDERS = id;
      withPackageServed(() => expect(() => assertOpenable(engine, connectionOf(engine), {}, "connect")).not.toThrow());
      delete process.env.LIBREDB_ENABLED_PROVIDERS;

      // 2. A read-only mode that is not a boolean, and one the record does not enforce; a record that enforces it passes.
      expect(openRefusal(engine, connectionOf(engine, { readOnly: "yes" }))).toEqual(
        refusal(engine, "readOnly must be true or false."),
      );
      expect(openRefusal(engine, connectionOf(engine, { readOnly: true }))).toEqual(
        refusal(
          engine,
          `readOnly: true is refused for ${id}: its provider package's engine does not enforce a read-only mode in this LibreDB Studio, so the connection would open able to write. Remove readOnly from the connection, or connect with a database role that cannot write.`,
        ),
      );
      expect(() =>
        assertOpenable(
          granted(engine, { readOnlyEnforced: true }),
          connectionOf(engine, { readOnly: true }),
          {},
          "connect",
        ),
      ).not.toThrow();

      // 3. A claim the record's grants leave refused.
      expect(
        openRefusal(granted(engine, { ungrantedRefusals: "Refused by its grants." }), connectionOf(engine)),
      ).toEqual(refusal(engine, "Refused by its grants."));

      // 4. and 5. A connection, then an execution context, that is not plain data.
      expect(openRefusal(engine, new NotPlain() as unknown as EngineConnection)).toEqual(
        unnamed("A connection must be a plain object of data fields; no provider was built."),
      );
      expect(openRefusal(engine, connectionOf(engine), Object.create({ allowExternalFileAccess: true }))).toEqual(
        unnamed("The execution context must be a plain object of data fields; no provider was built."),
      );

      // 6. An owner without a whole pool size.
      expect(openRefusal(engine, connectionOf(engine), { owner: "o" })).toEqual(
        refusal(
          engine,
          `ownerPoolMax must be a whole number from 1 when an owner is given: it is the most connections the owner's session may open.`,
        ),
      );

      // 7. A denied file-access posture where the record's grant refuses one; a record with no such grant passes.
      const denied = { allowExternalFileAccess: false };
      expect(
        openRefusal(
          granted(engine, { deniedFileAccessRefusal: "Denied by its grants." }),
          connectionOf(engine),
          denied,
        ),
      ).toEqual(refusal(engine, "Denied by its grants."));
      expect(() =>
        assertOpenable(granted(engine, { deniedFileAccessRefusal: null }), connectionOf(engine), denied, "connect"),
      ).not.toThrow();

      // 7a. The same posture of an administrator only the setting denies: open where the package confines the handle.
      const confined = { ...denied, confinedAdministrator: true as const };
      const administrators = { deniedFileAccessRefusal: "Denied by its grants." };
      expect(() =>
        assertOpenable(
          granted(engine, { ...administrators, confinesDeniedFileAccess: true }),
          connectionOf(engine),
          confined,
          "connect",
        ),
      ).not.toThrow();
      expect(
        openRefusal(
          granted(engine, { ...administrators, confinesDeniedFileAccess: true }),
          connectionOf(engine),
          denied,
        ),
      ).toEqual(refusal(engine, "Denied by its grants."));
      expect(
        openRefusal(
          granted(engine, { ...administrators, confinesDeniedFileAccess: false }),
          connectionOf(engine),
          confined,
        ),
      ).toEqual(refusal(engine, ADMINISTRATOR_NOT_CONFINED_SENTENCE));

      // 9. A host path field the grants name, set, is refused only for a record that offers no host file.
      const [hostPath] = PLANTED_HOST_PATH_FIELDS;
      const hostFiles = granted(engine, { hostPathFields: Object.freeze([hostPath]) });
      const withPath = connectionOf(engine, { [hostPath]: "/etc/client.pem" });
      if (source === "legacy") {
        expect(() => assertOpenable(hostFiles, withPath, {}, "connect")).not.toThrow();
      } else {
        expect(openRefusal(hostFiles, withPath)).toEqual(refusal(engine, ungrantedHostFile(hostPath)));
      }

      // 10. The process's egress decision: an invalid setting is refused, as the decision refuses it.
      process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS = "maybe";
      forgetEgressDecision();
      const egress = answerOf(thrownBy(() => assertOpenable(engine, connectionOf(engine), {}, "connect")));
      delete process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS;
      forgetEgressDecision();
      expect(egress.kind).toBe("DatabaseConfigError");
      expect(egress.message).toContain("DB_HTTP_BLOCK_PRIVATE_HOSTS");
      expect(egress.outcome).toBe("not-sent");

      // 12. A field the record refuses by name, set.
      const refusing = crafted(engine, {
        connection: Object.freeze({
          ...engine.connection,
          refused: Object.freeze({ database: "This engine takes no database." }),
        }),
      });
      expect(openRefusal(refusing, connectionOf(engine, { database: "d" }))).toEqual(
        refusal(engine, "This engine takes no database."),
      );
      for (const value of [undefined, null, ""]) {
        expect(() => assertOpenable(refusing, connectionOf(engine, { database: value }), {}, "connect")).not.toThrow();
      }

      // 13. A required secret the record's field rules declare, left blank.
      const secret = crafted(engine, {
        fieldRules: Object.freeze({
          connectionFields: ["password"],
          fieldRules: { password: { required: "Enter the password. Nothing was sent." } },
        }),
      });
      expect(openRefusal(secret, connectionOf(engine, { password: " " }))).toEqual(
        refusal(engine, "Enter the password. Nothing was sent."),
      );
      expect(() =>
        assertOpenable(secret, connectionOf(engine, { password: randomUUID() }), {}, "connect"),
      ).not.toThrow();
    }
  });

  test("a tunnel that is on is refused for a record that offers no tunnel with its grant's sentence, and opened by core for one that offers it", () => {
    const on = (engine: EngineRecord, fields: Record<string | symbol, unknown> = {}) =>
      connectionOf(engine, { host: "db.internal", port: 5432, sshTunnel: tunnelOn(), ...fields });
    const farEnd = { [TUNNEL_FAR_END]: { remoteHost: "db.internal", remotePort: 5432 } };

    // A record that offers a tunnel: core decides it, and an opened tunnel is required to connect.
    expect(openRefusal(LEGACY, on(LEGACY))).toEqual(refusal(LEGACY, NOT_OPENED));
    expect(() => assertOpenable(LEGACY, on(LEGACY, farEnd), {}, "connect")).not.toThrow();
    expect(() => assertOpenable(LEGACY, on(LEGACY), {}, "declarations")).not.toThrow();
    expect(openRefusal(granted(LEGACY, { sshTunnel: "This engine takes no tunnel." }), on(LEGACY))).toEqual(
      refusal(LEGACY, "This engine takes no tunnel."),
    );
    expect(openRefusal(LEGACY, on(LEGACY, { sshTunnel: { ...tunnelOn(), enabled: "yes" } }))).toEqual(
      refusal(LEGACY, "The connection's sshTunnel.enabled must be true or false; nothing was sent."),
    );

    // A record that offers none: a tunnel that is on is refused with its grant's sentence, one that is off must frame
    // its route.
    expect(openRefusal(PACKAGE, on(PACKAGE))).toEqual(refusal(PACKAGE, UNGRANTED_SSH_TUNNEL_SENTENCE));
    expect(openRefusal(PACKAGE, on(PACKAGE, farEnd))).toEqual(refusal(PACKAGE, UNGRANTED_SSH_TUNNEL_SENTENCE));
    expect(openRefusal(PACKAGE, connectionOf(PACKAGE, { sshTunnel: { enabled: false } }))).toEqual(
      refusal(PACKAGE, TUNNEL_TEXT),
    );
    expect(() =>
      assertOpenable(PACKAGE, connectionOf(PACKAGE, { sshTunnel: { ...tunnelOn(), enabled: false } }), {}, "connect"),
    ).not.toThrow();

    // The crafted cross cases: the grant decides, never the source. A package record offering a tunnel, with a grant
    // that takes one, is decided by core as a legacy one is; a legacy record offering none is refused with its
    // grant's sentence.
    const tunnelledPackage = granted(offering(PACKAGE, { sshTunnel: true }), { sshTunnel: null });
    expect(openRefusal(tunnelledPackage, on(PACKAGE))).toEqual(refusal(PACKAGE, NOT_OPENED));
    expect(() => assertOpenable(tunnelledPackage, on(PACKAGE, farEnd), {}, "connect")).not.toThrow();
    const sentence = `This engine takes no tunnel: ${randomUUID()}.`;
    const untunnelledLegacy = granted(offering(LEGACY, { sshTunnel: false }), { sshTunnel: sentence });
    expect(openRefusal(untunnelledLegacy, on(LEGACY, farEnd))).toEqual(refusal(LEGACY, sentence));
  });

  test("a package engine whose declaration offers a tunnel and whose grant leaves it offered is not refused for a tunnel that is on", () => {
    const declarationSentence = `This engine refuses a tunnel: ${randomUUID()}.`;
    const refusing = (engine: EditableEngine) => {
      (engine.connection as Record<string, unknown>).sshTunnel = { offered: false, refusal: declarationSentence };
    };
    const grantedPkg = admittedFor("acme-tunnel-granted", admittedManifest("acmetunnelgranted"));
    const ungrantedPkg = admittedFor("acme-tunnel-ungranted", admittedManifest("acmetunnelungranted"));
    const declaredPkg = admittedFor("acme-tunnel-declared", admittedManifest("acmetunneldeclared", refusing));
    const catalog = composeServerCatalog(
      [grantedPkg, ungrantedPkg, declaredPkg],
      [],
      STUDIO_GRANT_REGISTER.withPackageRows([
        packageRow(grantedPkg, "acmetunnelgranted", { sshTunnel: null }),
        packageRow(declaredPkg, "acmetunneldeclared", { sshTunnel: null }),
      ]),
    );
    const record = (id: string) => catalog.engines.get(id) as EngineRecord;
    const GRANTED = record("acmetunnelgranted");
    const UNGRANTED = record("acmetunnelungranted");
    const DECLARED = record("acmetunneldeclared");
    const on = (engine: EngineRecord, fields: Record<string | symbol, unknown> = {}) =>
      connectionOf(engine, { host: "db.internal", port: 5432, sshTunnel: tunnelOn(), ...fields });
    const farEnd = { [TUNNEL_FAR_END]: { host: "db.internal", port: 5432 } };
    const beforeTunnel = (engine: EngineRecord, connection: EngineConnection) =>
      answerOf(thrownBy(() => assertOpenableBeforeTunnel(engine, connection, {})));

    // Granted: the check before the tunnel takes a tunnel that is on and not yet opened; the open's own check requires
    // it opened, and a read of declarations never does.
    expect(() => assertOpenableBeforeTunnel(GRANTED, on(GRANTED), {})).not.toThrow();
    expect(openRefusal(GRANTED, on(GRANTED))).toEqual(refusal(GRANTED, NOT_OPENED));
    expect(() => assertOpenable(GRANTED, on(GRANTED, farEnd), {}, "connect")).not.toThrow();
    expect(() => assertOpenable(GRANTED, on(GRANTED), {}, "declarations")).not.toThrow();

    // Ungranted and declaration-refused: the grant's sentence, by every form of the check, naming no engine (`refusal`
    // answers no provider for a package record).
    for (const [engine, sentence] of [
      [UNGRANTED, UNGRANTED_SSH_TUNNEL_SENTENCE],
      [DECLARED, declarationSentence],
    ] as const) {
      expect(beforeTunnel(engine, on(engine))).toEqual(refusal(engine, sentence));
      expect(openRefusal(engine, on(engine))).toEqual(refusal(engine, sentence));
      expect(openRefusal(engine, on(engine), {}, "declarations")).toEqual(refusal(engine, sentence));
    }

    // Granted, and refused by core's decision before any tunnel: a malformed field, nothing to forward to.
    expect(beforeTunnel(GRANTED, on(GRANTED, { sshTunnel: { ...tunnelOn(), port: 0 } }))).toEqual(
      refusal(GRANTED, "The connection's sshTunnel.port must be a whole number from 1 to 65535; nothing was sent."),
    );
    expect(beforeTunnel(GRANTED, connectionOf(GRANTED, { port: 5432, sshTunnel: tunnelOn() }))).toEqual(
      refusal(
        GRANTED,
        "This connection's SSH tunnel is on, but the connection names no Host and Port for the tunnel to forward to, so no tunnel was opened and nothing was sent. Fill in Host and Port, or turn the tunnel off.",
      ),
    );
    // A tunnel that is off with a host that is not text: the text sentence, as before.
    expect(beforeTunnel(UNGRANTED, connectionOf(UNGRANTED, { sshTunnel: { enabled: false, host: 7 } }))).toEqual(
      refusal(UNGRANTED, TUNNEL_TEXT),
    );
  });

  test("the open check refuses a blank required declared secret of a package engine with its declared sentence", () => {
    const pkg = admittedFor("acme-open-declared", admittedManifest(DECLARING_ENGINE, withPlantedDeclaredFields));
    const catalog = composeServerCatalog(
      [pkg],
      [],
      STUDIO_GRANT_REGISTER.withPackageRows([packageRow(pkg, DECLARING_ENGINE, DECLARED_FIELD_GRANTS)]),
    );
    const DECLARING = catalog.engines.get(DECLARING_ENGINE) as EngineRecord;
    const open = (fields: Record<string, unknown>) =>
      connectionOf(DECLARING, { host: "db.internal", port: 5432, ...fields });

    expect(openRefusal(DECLARING, open({ tenantPhrase: "   " }))).toEqual(refusal(DECLARING, PHRASE_REQUIRED));
    expect(openRefusal(DECLARING, open({}))).toEqual(refusal(DECLARING, PHRASE_REQUIRED));
    expect(() => assertOpenable(DECLARING, open({ tenantPhrase: randomUUID() }), {}, "connect")).not.toThrow();
    // A read of declarations never connects, so it is not refused for a blank secret.
    expect(() => assertOpenable(DECLARING, open({}), {}, "declarations")).not.toThrow();
  });

  test("a package that states a state directory and is not one Studio's distribution ships is refused at the claims step", () => {
    const stated = admittedManifest(
      "acmeopenstated",
      undefined,
      [],
      withStateDirectory("acme-state", "ACME_STATE_ROOT"),
    );
    const recordOf = (bundled: boolean) =>
      composeServerCatalog(
        [admittedFor("acme-open-stated", stated, { bundled })],
        [],
        STUDIO_GRANT_REGISTER,
      ).engines.get("acmeopenstated") as EngineRecord;
    const operator = recordOf(false);

    expect(openRefusal(operator, connectionOf(operator))).toEqual(
      refusal(operator, UNGRANTED_STATE_DIRECTORY_SENTENCE),
    );
    // Step 3 answers before step 4, so a connection that is not plain data is refused with the claim's sentence.
    expect(openRefusal(operator, new NotPlain() as unknown as EngineConnection)).toEqual(
      refusal(operator, UNGRANTED_STATE_DIRECTORY_SENTENCE),
    );
    const shipped = recordOf(true);
    expect(() => assertOpenable(shipped, connectionOf(shipped), {}, "connect")).not.toThrow();
  });

  test("the checks run in one order: a connection two checks refuse answers the earlier one", () => {
    // Read-only, then the tunnel.
    const malformedTunnel = { sshTunnel: { ...tunnelOn(), enabled: "yes" } };
    expect(openRefusal(LEGACY, connectionOf(LEGACY, { readOnly: "yes", ...malformedTunnel }))).toEqual(
      refusal(LEGACY, "readOnly must be true or false."),
    );
    // The connection's plain data, then the owner's pool.
    for (const [, engine] of SOURCES) {
      expect(openRefusal(engine, new NotPlain() as unknown as EngineConnection, { owner: "o" })).toEqual(
        unnamed("A connection must be a plain object of data fields; no provider was built."),
      );
    }
    // A host path field, then a refused field, for a record that offers no host file.
    const [hostPath] = PLANTED_HOST_PATH_FIELDS;
    const both = crafted(granted(PACKAGE, { hostPathFields: Object.freeze([hostPath]) }), {
      connection: Object.freeze({ ...PACKAGE.connection, refused: Object.freeze({ database: "No database." }) }),
    });
    expect(openRefusal(both, connectionOf(PACKAGE, { [hostPath]: "/etc/c.pem", database: "d" }))).toEqual(
      refusal(PACKAGE, ungrantedHostFile(hostPath)),
    );
    // A refused field, then a required secret.
    const refusedAndSecret = crafted(LEGACY, {
      connection: Object.freeze({ ...LEGACY.connection, refused: Object.freeze({ database: "No database." }) }),
      fieldRules: Object.freeze({
        connectionFields: ["password"],
        fieldRules: { password: { required: "Enter the password. Nothing was sent." } },
      }),
    });
    expect(openRefusal(refusedAndSecret, connectionOf(LEGACY, { database: "d", password: "" }))).toEqual(
      refusal(LEGACY, "No database."),
    );
  });

  test("a connection built only to read its declarations is not refused for a refused field, a blank required secret or a tunnel core did not open", () => {
    const engine = crafted(LEGACY, {
      connection: Object.freeze({ ...LEGACY.connection, refused: Object.freeze({ database: "No database." }) }),
      fieldRules: Object.freeze({
        connectionFields: ["password"],
        fieldRules: { password: { required: "Enter the password. Nothing was sent." } },
      }),
    });
    const connection = connectionOf(LEGACY, {
      database: "d",
      password: "",
      host: "db.internal",
      port: 5432,
      sshTunnel: tunnelOn(),
    });
    expect(() => assertOpenable(engine, connection, {}, "declarations")).not.toThrow();
    expect(openRefusal(engine, connection)).toEqual(refusal(LEGACY, NOT_OPENED));
  });

  test("the steps the factory runs ahead of its key mark nothing, and assertOpenable marks every refusal not-sent", () => {
    process.env.LIBREDB_ENABLED_PROVIDERS = otherId(LEGACY);
    const steps: unknown[] = [
      withPackageServed(() => thrownBy(() => assertProviderEnabled(LEGACY))),
      thrownBy(() => assertReadOnlyHonoured(LEGACY, connectionOf(LEGACY, { readOnly: "yes" }))),
      thrownBy(() => assertClaimsGranted(granted(LEGACY, { ungrantedRefusals: "Refused." }))),
      thrownBy(() => assertOwnerPoolHonoured(LEGACY, { owner: "o" })),
    ];
    for (const error of steps) {
      expect(error).toBeInstanceOf(DatabaseConfigError);
      expect(errorOutcome(error)).toBe("unknown");
    }
    expect(openRefusal(LEGACY, connectionOf(LEGACY)).outcome).toBe("not-sent");
  });
});

describe("a connection that sets a field its engine refuses is refused, to connect, with the sentence its record states (FND-2 slice 6c)", () => {
  /** The package record with a crafted refused row of three fields, each sentence generated at run time. */
  const refused: Readonly<Record<string, string>> = Object.freeze({
    database: `No database here (${randomUUID()}).`,
    namespaces: `No namespaces here (${randomUUID()}).`,
    tlsServerName: `No TLS server name here (${randomUUID()}).`,
  });
  const REFUSING = crafted(PACKAGE, { connection: Object.freeze({ ...PACKAGE.connection, refused }) });

  /** The sentence the open check refuses `fields` of `engine` with, to connect, or undefined when it opens. */
  function refusedWith(engine: EngineRecord, fields: Record<string, unknown>): string | undefined {
    try {
      assertOpenable(engine, connectionOf(engine, fields), {}, "connect");
      return undefined;
    } catch (error) {
      return (error as Error).message;
    }
  }

  test("the first set field in the row's order answers its sentence", () => {
    expect(refusedWith(REFUSING, { tlsServerName: "a", database: "b" })).toBe(refused.database);
    expect(refusedWith(REFUSING, { tlsServerName: "a", namespaces: "b" })).toBe(refused.namespaces);
    expect(refusedWith(REFUSING, { tlsServerName: "a" })).toBe(refused.tlsServerName);
  });

  test("undefined, null and empty text are not set", () => {
    for (const value of [undefined, null, ""]) {
      expect(refusedWith(REFUSING, { database: value, namespaces: value, tlsServerName: value })).toBeUndefined();
    }
    expect(refusedWith(REFUSING, {})).toBeUndefined();
  });

  test("whitespace, zero, false and an object are set", () => {
    for (const value of [" ", 0, false, {}]) expect(refusedWith(REFUSING, { database: value })).toBe(refused.database);
  });

  test("an engine whose row is empty answers undefined, whatever the connection holds", () => {
    expect(Object.keys(LIBREDB.connection.refused)).toEqual([]);
    expect(refusedWith(LIBREDB, { user: "u", database: "d", apiKeyId: "k" })).toBeUndefined();
  });

  test("a package engine whose declaration leaves its refused fields out refuses no field by name", () => {
    // The member left out, the declaration's only spelling of an engine that refuses no field (#3252).
    const leftOut = composeServerCatalog(
      [
        admittedFor(
          "acme-norefused",
          admittedManifest("acmenorefused", (engine) => {
            delete (engine.connection as { refused?: unknown }).refused;
          }),
        ),
      ],
      [],
      STUDIO_GRANT_REGISTER,
    ).engines.get("acmenorefused") as EngineRecord;

    expect(leftOut.connection.refused).toEqual({});
    expect(refusedWith(leftOut, { database: "d", apiKeyId: "k", namespaces: "n" })).toBeUndefined();
  });

  test("OpenSearch refuses each half of the API key pair Elasticsearch declares for itself, with its package's sentence (#3309)", () => {
    const opensearch = committedPackageEngine("provider-elasticsearch", "opensearch").record;
    const elasticsearch = committedPackageEngine("provider-elasticsearch", "elasticsearch").record;
    const address = { host: "search.internal", port: 9200 };
    for (const half of ["apiKeyId", "apiKeySecret"]) {
      const sentence = opensearch.connection.refused[half];
      expect(sentence).toStartWith("OpenSearch does not accept API key authentication.");
      expect(refusedWith(opensearch, { ...address, [half]: randomUUID() })).toBe(sentence);
      // The engine that declares the pair takes it.
      expect(refusedWith(elasticsearch, { ...address, [half]: randomUUID() })).toBeUndefined();
    }
  });
});

describe("a package's host and port", () => {
  const INVALID_HOST = "Invalid host: expected a hostname, an IPv4 address or an IPv6 address";
  const INVALID_PORT = "Invalid port: expected an integer from 1 to 65535";

  test("a package's host and port are checked before its open, by name and not-sent", () => {
    for (const host of ["a b", "[::1%eth0]", "a".repeat(300), "", 5432]) {
      expect(openRefusal(PACKAGE, connectionOf(PACKAGE, { host }))).toEqual(unnamed(INVALID_HOST));
    }
    for (const port of [0, 65536, "9092x", "", true]) {
      expect(openRefusal(PACKAGE, connectionOf(PACKAGE, { host: "db.local", port }))).toEqual(unnamed(INVALID_PORT));
    }
    for (const host of ["db.local", "10.0.0.1", "[::1]", "::1", undefined, null]) {
      for (const port of [1, 65535, "9092", undefined, null]) {
        expect(() => assertOpenable(PACKAGE, connectionOf(PACKAGE, { host, port }), {}, "connect")).not.toThrow();
      }
    }

    // A record whose connection fields name neither does not check them, and a legacy record's provider checks its own.
    const unnamedFields = crafted(PACKAGE, {
      connection: Object.freeze({ ...PACKAGE.connection, fields: Object.freeze(["user", "password", "database"]) }),
    });
    const malformed = { host: "a b", port: "9092x" };
    expect(() => assertOpenable(unnamedFields, connectionOf(PACKAGE, malformed), {}, "connect")).not.toThrow();
    expect(() => assertOpenable(LEGACY, connectionOf(LEGACY, malformed), {}, "connect")).not.toThrow();
    // It runs to connect only, and after every other check: a blank required secret answers first.
    expect(() => assertOpenable(PACKAGE, connectionOf(PACKAGE, malformed), {}, "declarations")).not.toThrow();
    const secret = crafted(PACKAGE, {
      fieldRules: Object.freeze({
        connectionFields: ["password"],
        fieldRules: { password: { required: "Enter the password. Nothing was sent." } },
      }),
    });
    expect(openRefusal(secret, connectionOf(PACKAGE, { ...malformed, password: "" }))).toEqual(
      refusal(PACKAGE, "Enter the password. Nothing was sent."),
    );
  });

  test("a package record's host holding a user name or password is refused with the userinfo sentence, not sent, and never repeated", () => {
    const USERINFO =
      "Invalid host: a user name or password belongs in the connection's user and password fields, not in the host";
    const marker = randomUUID();
    for (const host of [
      `neo4j:${marker}@db.local`,
      `${marker}@db.local`,
      `bolt://neo4j:${marker}@db.local:7687`,
      `${marker}@`,
      `a b:${marker}@db.local`,
    ]) {
      const answer = openRefusal(PACKAGE, connectionOf(PACKAGE, { host }));
      expect({ host, answer }).toEqual({ host, answer: unnamed(USERINFO) });
      expect(answer.message).not.toContain(marker);
      expect(
        answerOf(thrownBy(() => assertOpenableBeforeTunnel(PACKAGE, connectionOf(PACKAGE, { host }), {}))),
      ).toEqual(unnamed(USERINFO));
    }
    // The narrower rule does not swallow the form rule: another invalid character still answers its sentence.
    for (const host of [`db-${marker}.local/x`, `db ${marker}.local`]) {
      const answer = openRefusal(PACKAGE, connectionOf(PACKAGE, { host }));
      expect({ host, answer }).toEqual({ host, answer: unnamed(INVALID_HOST) });
    }
    // A legacy record's provider checks its own host.
    expect(() =>
      assertOpenable(LEGACY, connectionOf(LEGACY, { host: `neo4j:${marker}@db.local` }), {}, "connect"),
    ).not.toThrow();
  });

  test("a package record's bare host holding a scheme or a port is refused with the sentence that says where they go, by the fields and the TLS modes its record takes", () => {
    const FULL = "Host takes a name or address only; put the port in Port and choose TLS under SSL / TLS.";
    const NO_TLS = "Host takes a name or address only; put the port in Port.";
    const NO_PORT = "Host takes a name or address only, with no scheme or port.";
    const noTls = crafted(PACKAGE, {
      connection: Object.freeze({ ...PACKAGE.connection, tlsModes: Object.freeze([]) }),
    });
    const noPort = crafted(PACKAGE, {
      connection: Object.freeze({ ...PACKAGE.connection, fields: Object.freeze(["host", "user", "password"]) }),
    });
    const marker = randomUUID().slice(0, 8);
    for (const host of [
      `https://db-${marker}.local`,
      `db-${marker}.local:2379`,
      "127.0.0.1:2379",
      "[::1]:5432",
      `http://db-${marker}.local:2379/`,
    ]) {
      expect({ host, answer: openRefusal(PACKAGE, connectionOf(PACKAGE, { host })) }).toEqual({
        host,
        answer: unnamed(FULL),
      });
      expect(
        answerOf(thrownBy(() => assertOpenableBeforeTunnel(PACKAGE, connectionOf(PACKAGE, { host }), {}))),
      ).toEqual(unnamed(FULL));
      expect(openRefusal(noTls, connectionOf(PACKAGE, { host }))).toEqual(unnamed(NO_TLS));
      expect(openRefusal(noPort, connectionOf(PACKAGE, { host }))).toEqual(unnamed(NO_PORT));
    }
    // An IPv6 literal holds colons and is no endpoint.
    for (const host of ["::1", "[::1]", "fe80::1"]) {
      expect(() => assertOpenable(PACKAGE, connectionOf(PACKAGE, { host }), {}, "connect")).not.toThrow();
    }
  });

  test("a package record's bare host ending in one / opens as the host without it, and a longer path is still refused", () => {
    for (const host of ["127.0.0.1/", "db.local/", "[::1]/", "::1/"]) {
      expect(() => assertOpenable(PACKAGE, connectionOf(PACKAGE, { host }), {}, "connect")).not.toThrow();
      expect(() => assertOpenableBeforeTunnel(PACKAGE, connectionOf(PACKAGE, { host }), {})).not.toThrow();
    }
    for (const host of ["/", "127.0.0.1//", "db.local/x/", "db.local/x"]) {
      expect({ host, answer: openRefusal(PACKAGE, connectionOf(PACKAGE, { host })) }).toEqual({
        host,
        answer: unnamed(INVALID_HOST),
      });
    }
  });

  test("the published etcd, Milvus, Oxia and Spark records refuse a scheme or a port in Host with the Host sentence, and the MongoDB and SQL Server records open a host ending in /, as 1.3.0 did", () => {
    const FULL = "Host takes a name or address only; put the port in Port and choose TLS under SSL / TLS.";
    for (const [directory, id] of [
      ["provider-etcd", "etcd"],
      ["provider-milvus", "milvus"],
      ["provider-oxia", "oxia"],
      ["provider-spark", "spark"],
    ] as const) {
      const engine = committedPackageEngine(directory, id).record;
      for (const host of ["https://127.0.0.1", "127.0.0.1:2379"]) {
        expect({ id, host, answer: openRefusal(engine, connectionOf(engine, { host })) }).toEqual({
          id,
          host,
          answer: unnamed(FULL),
        });
      }
    }
    for (const [directory, id] of [
      ["provider-mongodb", "mongodb"],
      ["provider-mssql", "mssql"],
    ] as const) {
      const engine = committedPackageEngine(directory, id).record;
      const required = Object.fromEntries(
        Object.entries(engine.fieldRules.fieldRules ?? {})
          .filter(([, rule]) => rule?.required !== undefined)
          .map(([field]) => [field, randomUUID()]),
      );
      const connection = connectionOf(engine, { ...required, host: "127.0.0.1/", port: 27017 });
      expect(() => assertOpenable(engine, connection, {}, "connect")).not.toThrow();
    }
  });
});

describe("a package's host read by its declared host reading", () => {
  const SNOWFLAKE = committedPackageEngine("provider-snowflake", "snowflake").record;
  /** A Snowflake connection with `host`, every required field but the Account filled. */
  const snowflakeConnection = (host: unknown) =>
    connectionOf(SNOWFLAKE, { host, user: "studio_svc", role: "STUDIO_RO", privateKey: randomUUID() });

  test("Snowflake's record opens with an account identifier, its host and its https:// URL, which 1.3.0 took", () => {
    for (const host of [
      "myorg-myacct",
      "MYORG-MYACCT",
      "myorg-myacct.snowflakecomputing.com",
      "https://myorg-myacct.snowflakecomputing.com",
      "https://myorg-myacct.snowflakecomputing.com/",
      "https://app.snowflake.com/myorg/myacct/",
      "xy12345.eu-central-1.aws",
    ]) {
      expect(() => assertOpenable(SNOWFLAKE, snowflakeConnection(host), {}, "connect")).not.toThrow();
    }
  });

  test("Snowflake's record leaves a text no form reads to the package, whose own open refuses it, and holds a host that is no text to the host rule", () => {
    // The library load check opens every engine at 127.0.0.1, which no account form reads: the refusal it proves must be
    // the package's own (scripts/check-lib-load.mjs), so the core open check lets such a text through to the package.
    for (const host of [
      "127.0.0.1",
      "jdbc:snowflake://myorg-myacct.snowflakecomputing.com/?warehouse=WH2",
      "snowflake://myorg-myacct",
      "not an account!!",
      "https://attacker.example/",
    ]) {
      expect(() => assertOpenable(SNOWFLAKE, snowflakeConnection(host), {}, "connect")).not.toThrow();
    }
    expect(openRefusal(SNOWFLAKE, snowflakeConnection(5432))).toEqual(
      unnamed("Invalid host: expected a hostname, an IPv4 address or an IPv6 address"),
    );
  });
});

describe("a package's host stated as an endpoint URL", () => {
  const INVALID_HOST = "Invalid host: expected a hostname, an IPv4 address or an IPv6 address";
  const INVALID_PORT = "Invalid port: expected an integer from 1 to 65535";
  const NOT_AN_ENDPOINT =
    "Invalid host: expected an endpoint URL of the form scheme://host:port/path, of a scheme this connection type takes: acme.tcp://";
  const ENDPOINT = composeServerCatalog(
    [admittedFor("acme-endpoint", admittedManifest("acmeendpoint", withHostEndpoint()))],
    [],
    STUDIO_GRANT_REGISTER,
  ).engines.get("acmeendpoint") as EngineRecord;

  test("a planted package record whose host is an endpoint URL opens with one, and a bad host, a bad port and an unnamed scheme are refused by sentence, naming no provider, not-sent", () => {
    for (const host of [
      "acme.tcp://plc.example.net:4840/milo",
      "acme.tcp://plc.example.net",
      "ACME.TCP://[::1]:4841/",
      undefined,
      null,
    ]) {
      expect(() => assertOpenable(ENDPOINT, connectionOf(ENDPOINT, { host }), {}, "connect")).not.toThrow();
      expect(() => assertOpenableBeforeTunnel(ENDPOINT, connectionOf(ENDPOINT, { host }), {})).not.toThrow();
    }

    const marker = randomUUID();
    const cases: [host: unknown, sentence: string][] = [
      ["acme.tcp://127.1:4840/milo", INVALID_HOST],
      [`acme.tcp://a..${marker}:4840/milo`, INVALID_HOST],
      ["acme.tcp:///milo", INVALID_HOST],
      ["acme.tcp://plc.example.net:0/milo", INVALID_PORT],
      ["acme.tcp://plc.example.net:65536/milo", INVALID_PORT],
      [`opc.tcp://plc-${marker}.example.net:4840/milo`, NOT_AN_ENDPOINT],
      [`plc-${marker}.example.net`, NOT_AN_ENDPOINT],
      [`acme.tcp://u:${marker}@plc.example.net:4840/`, NOT_AN_ENDPOINT],
      [`acme.tcp://plc.example.net:4840/milo?token=${marker}`, NOT_AN_ENDPOINT],
      [5432, NOT_AN_ENDPOINT],
    ];
    for (const [host, sentence] of cases) {
      const answer = openRefusal(ENDPOINT, connectionOf(ENDPOINT, { host }));
      expect({ host, answer }).toEqual({ host, answer: unnamed(sentence) });
      expect(answer.message).not.toContain(marker);
    }

    // It runs to connect only, and after every other check: a blank required secret answers first.
    const bare = { host: "plc.example.net" };
    expect(() => assertOpenable(ENDPOINT, connectionOf(ENDPOINT, bare), {}, "declarations")).not.toThrow();
    const secret = crafted(ENDPOINT, {
      fieldRules: Object.freeze({
        connectionFields: ["password"],
        fieldRules: { password: { required: "Enter the password. Nothing was sent." } },
      }),
    });
    expect(openRefusal(secret, connectionOf(ENDPOINT, { ...bare, password: "" }))).toEqual(
      refusal(ENDPOINT, "Enter the password. Nothing was sent."),
    );
    // A record that states no host endpoint still holds its host to the bare host rule, which says where a scheme and
    // a port go.
    expect(openRefusal(PACKAGE, connectionOf(PACKAGE, { host: "acme.tcp://plc.example.net:4840/milo" }))).toEqual(
      unnamed("Host takes a name or address only; put the port in Port and choose TLS under SSL / TLS."),
    );
  });
});

/**
 * The published packages' records, composed from their committed manifests as boot admits the distribution's list
 * (bundled, so a package that states a state directory passes the claims step), each opened with the host its
 * connection form shows as the example: an example is what a reader types first, so a record core refuses it for could
 * never open. Which engines have one is read from each manifest's `connection.dialog.placeholders`, never named here.
 */
describe("the published packages' records", () => {
  test("a published package record opens through the open check with the host its connection form shows as the example, with a tunnel on and without one", () => {
    const { admitted, rows } = publishedPackagesAdmitted({ bundled: true });
    const catalog = composeServerCatalog(admitted, [], STUDIO_GRANT_REGISTER.withPackageRows(rows));
    const opened: string[] = [];
    for (const { manifest } of admitted) {
      for (const declared of manifest.engines) {
        const placeholders =
          declared.connection.dialog?.placeholders ?? absentReading("engines[].connection.dialog.placeholders");
        const example = placeholders.find(({ field }) => field === "host")?.text;
        if (example === undefined) continue;
        const engine = catalog.engines.get(declared.id) as EngineRecord;
        const defaultPort = composeFormEntry(engine.client.connection.form).defaults.port;
        const port = engine.connection.fields.includes("port") && defaultPort !== null ? { port: defaultPort } : {};
        // Every other field the engine's rules declare required holds a value, so the required secret check passes.
        const required = Object.fromEntries(
          (declared.connection.fieldRules ?? [])
            .filter(({ field, required }) => required !== undefined && field !== "host" && field !== "port")
            .map(({ field }) => [field, randomUUID()]),
        );
        const fields = { ...required, host: example, ...port };
        expect(() => assertOpenable(engine, connectionOf(engine, fields), {}, "connect")).not.toThrow();
        if (engine.offers.sshTunnel) {
          const on = connectionOf(engine, { ...fields, sshTunnel: tunnelOn() });
          expect(() => assertOpenableBeforeTunnel(engine, on, {})).not.toThrow();
        }
        opened.push(declared.id);
      }
    }
    // Not vacuous: at least one published engine shows an example host.
    expect(opened.length).toBeGreaterThan(0);
  });
});

describe("a package engine's host path fields", () => {
  const granted = admittedFor("acme-hostfiles", admittedManifest("acmehostgranted", withHostPathFields()));
  const noRow = admittedFor("acme-hostfiles-norow", admittedManifest("acmehostnorow", withHostPathFields()));
  const partial = admittedFor("acme-hostfiles-partial", admittedManifest("acmehostpartial", withHostPathFields()));
  const sealed = admittedFor("acme-hostfiles-sealed", admittedManifest("acmehostsealed", withHostPathFields()));
  const catalog = composeServerCatalog(
    [granted, noRow, partial, sealed],
    [],
    parseGrantRegister(
      [
        packageRow(granted, "acmehostgranted", hostPathGrants()),
        // A row that grants both fields their class and names one of the two as a host path field.
        packageRow(partial, "acmehostpartial", {
          ...hostPathGrants(),
          hostPathFields: [PLANTED_HOST_PATH_FIELDS[0]],
        }),
        // A row that names both, granting each no class other than secret: the path would be stored sealed.
        packageRow(sealed, "acmehostsealed", { hostPathFields: [...PLANTED_HOST_PATH_FIELDS] }),
      ],
      [],
    ),
  );
  const record = (id: string) => catalog.engines.get(id) as EngineRecord;

  test("a package engine's granted host path field is admitted as a legacy engine's, and refused without the grant", () => {
    for (const field of PLANTED_HOST_PATH_FIELDS) {
      // Granted: the check refuses nothing here, since the open admits each file by name after it.
      const GRANTED = record("acmehostgranted");
      const withPath = connectionOf(GRANTED, { [field]: "/etc/acme/client.pem" });
      expect(() => assertOpenable(GRANTED, withPath, {}, "connect")).not.toThrow();
      expect(() => assertOpenableBeforeTunnel(GRANTED, withPath, {})).not.toThrow();

      // No row, or a row that names one field of two: refused at step 9, naming no provider, not-sent.
      for (const id of ["acmehostnorow", "acmehostpartial"]) {
        const engine = record(id);
        expect(openRefusal(engine, connectionOf(engine, { [field]: "/etc/acme/client.pem" }))).toEqual(
          refusal(engine, ungrantedHostFile(field)),
        );
        expect(
          answerOf(thrownBy(() => assertOpenableBeforeTunnel(engine, connectionOf(engine, { [field]: "x" }), {}))),
        ).toEqual(refusal(engine, ungrantedHostFile(field)));
        // Unset, the field is no host file to refuse.
        for (const unset of [undefined, null, ""]) {
          expect(() => assertOpenable(engine, connectionOf(engine, { [field]: unset }), {}, "connect")).not.toThrow();
        }
      }
    }
    // Before a refused field or a required secret, as the one order puts step 9.
    const ungranted = crafted(record("acmehostnorow"), {
      connection: Object.freeze({
        ...record("acmehostnorow").connection,
        refused: Object.freeze({ database: "No database." }),
      }),
    });
    const [, keyPath] = PLANTED_HOST_PATH_FIELDS;
    expect(openRefusal(ungranted, connectionOf(ungranted, { [keyPath]: "/etc/acme/k.pem", database: "d" }))).toEqual(
      refusal(ungranted, ungrantedHostFile(keyPath)),
    );
  });

  test("a host path grant on a field its record does not store readable refuses every open at the claims step, before any file is read", () => {
    const engine = record("acmehostsealed");
    // A connection that sets no path is refused too, so no connection of the engine opens.
    expect(openRefusal(engine, connectionOf(engine))).toEqual(refusal(engine, UNGRANTED_HOST_PATH_SENTENCE));
    for (const field of PLANTED_HOST_PATH_FIELDS) {
      expect(openRefusal(engine, connectionOf(engine, { [field]: "/etc/acme/client.pem" }))).toEqual(
        refusal(engine, UNGRANTED_HOST_PATH_SENTENCE),
      );
    }
    // Step 3 answers before step 4, so a connection that is not plain data is refused with the claim's sentence.
    expect(openRefusal(engine, new NotPlain() as unknown as EngineConnection)).toEqual(
      refusal(engine, UNGRANTED_HOST_PATH_SENTENCE),
    );
    expect(engine.offers.hostFiles).toBe(true);
  });
});
