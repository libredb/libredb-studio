/**
 * The legacy adapter's open (issue #2537): the open of an engine whose record offers a legacy provider, and the only
 * core module that builds a legacy provider, through the engine's own build. `openEngine` (../open-engine) calls `openLegacyEngine` after the
 * one ordered open check (`assertOpenable` in src/lib/db/open-check.ts) passed the connection, so nothing here repeats
 * what that check refuses; the provider factory's entry points (src/lib/db/factory.ts) open through `openEngine`.
 *
 * After two host defect guards, in this order:
 * 1. the process's egress decision, which the check took, read again to hand to the provider
 *    (src/lib/db/egress-decision.ts);
 * 2. the copy the provider is built from (`providerConnection` in src/lib/db/provider-connection.ts);
 * 3. the local file and the host paths core admits (`admittedFileConnection` and `admittedHostPathConnection` in
 *    src/lib/db/provider-files.ts), each refused by name before any provider exists;
 * 4. the build context: a copy of the execution context with core's egress decision and, for an engine whose record's
 *    `connection.readsTrustMaterial` is true, core's trust material (src/lib/db/trust-material.ts);
 * 5. the log line `[DB] Creating <type> provider for "<name>"`;
 * 6. the options: the connection's query timeout unless the caller's options name one, and an owner's pool;
 * 7. the build: the engine's provider build, loaded from the generated legacy provider index
 *    (src/lib/db/engine-catalog/legacy-providers.generated.ts) and called with the connection's copy, the options, the
 *    build context and core's host (`LegacyProviderHost` in src/lib/db/types.ts), built after the build is loaded: a
 *    frozen object whose `stateDirectory` is the root of the state directory the record declares
 *    (`stateDirectoryRoot` in src/lib/db/provider-files.ts, a relative variable refused by name), or undefined where it
 *    declares none. A build connects nothing: the caller connects the provider it is answered.
 *
 * The open imports no provider module and names no engine. The index is a record over `BundledEngineId`, one thunk per
 * legacy engine, so the record's id (`legacyProviderType` in src/lib/db/server-catalog.ts), which the guards held equal
 * to the connection's type, always has a row, and a bundled engine id without one fails the typecheck at the generated
 * module. Each row's dynamic import names the engine's entry module by a literal specifier, which every build output
 * (Next.js, the library build and the VS Code backend child) traces into a chunk of its own and loads on demand; the
 * build itself is declared in that module, with the arguments its class takes, so it leaves with the engine. The
 * published `DatabaseType` is wider: it keeps the id of an engine a provider package serves until the one release.
 */
import { egressDecision } from "@/lib/db/egress-decision";
import { LEGACY_PROVIDERS } from "@/lib/db/engine-catalog/legacy-providers.generated";
import { providerConnection } from "@/lib/db/provider-connection";
import { admittedFileConnection, admittedHostPathConnection, stateDirectoryRoot } from "@/lib/db/provider-files";
import { type EngineConnection, type EngineRecord, legacyProviderType } from "@/lib/db/server-catalog";
import { trustMaterial } from "@/lib/db/trust-material";
import { quoteTypeId } from "@/lib/db/type-id";
import type {
  DatabaseProvider,
  LegacyProviderBuild,
  LegacyProviderHost,
  ProviderBuildContext,
  ProviderExecutionContext,
  ProviderOptions,
} from "@/lib/db/types";
import type { DatabaseConnection, DatabaseType } from "@/lib/types";

/** Strips the control characters a log line's framing is made of from a caller-supplied value. */
const sanitize = (value: string) => value.replace(/[\r\n]/g, " ").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "");

/**
 * Whether `connection` is a connection of `type`: its type is the one member by which an `EngineConnection` differs
 * from a `DatabaseConnection` (src/lib/db/server-catalog.ts).
 */
function namesType(connection: EngineConnection, type: DatabaseType): connection is DatabaseConnection {
  return connection.type === type;
}

/**
 * Builds the legacy provider of `engine` for `given`, unconnected; see the module's docblock for the steps. The caller
 * ran the one ordered open check on `given` and `execution`.
 *
 * @throws {Error} A host defect, before anything is read or built: when `engine`'s record offers no legacy provider, or
 * when `given`'s type is not the record's id.
 * @throws {DatabaseConfigError} When the local file or a host path the connection names is refused, when the trust
 * material an engine that reads it needs is invalid, or when the record declares a state directory whose variable is
 * set to a relative path; or a provider build's own error.
 */
export async function openLegacyEngine(
  engine: EngineRecord,
  given: EngineConnection,
  execution: ProviderExecutionContext,
  options: ProviderOptions,
): Promise<DatabaseProvider> {
  const type = legacyProviderType(engine);
  if (type === undefined) {
    throw new Error(
      `The engine ${quoteTypeId(engine.id)} offers no legacy provider, so the legacy adapter opens nothing for it: a caller that opens it here is a host defect.`,
    );
  }
  if (!namesType(given, type)) {
    throw new Error(
      `A connection of type ${quoteTypeId(given.type)} reached the legacy adapter's open of the engine ${quoteTypeId(engine.id)}: a caller that opens a connection through another engine's record is a host defect.`,
    );
  }
  // The decision the check took, read again to hand to the provider: the process keeps it.
  const egress = egressDecision();
  // Every provider is built from the connection `providerConnection` answers: a copy holding only the fields its engine
  // declares and core's markers, the tunnel's route under `TUNNEL_ROUTE` for a record that carries a tunnel, so no
  // provider receives the tunnel or its password, private key or passphrase, the agent credential or a field its engine
  // does not declare (FND-2, docs/SECURITY.md 3.41). When core opens a tunnel (getOrCreateProvider,
  // acquireExecutionProfileProvider, withOneShotTunnel), it dials with those before it calls this function; a tunnel
  // that is on and was not opened was refused by the check, except for readProviderDeclarations, which never hands its
  // provider out.
  let connection: DatabaseConnection = providerConnection(given);
  // A connection whose engine record grants `opensLocalFile` is handed the file core
  // admitted, resolved against the working directory now; one of Studio's own storage files, a path in a providers
  // directory or in a state directory a served engine record declares, a path the reserved check cannot read, a NUL
  // byte, a connection string that names no file after `file:` or a name that is not text is refused here, by name,
  // before any provider exists (FND-2 slice 3, docs/SECURITY.md 3.45). Every other connection passes unchanged.
  connection = admittedFileConnection(connection);
  // The files on Studio's host the fields its engine record's `hostPathFields` grant names (fields the engine declares
  // for itself with no dialog) are admitted the same way, each refused by name with its field, and handed to the
  // provider as absolute paths.
  connection = admittedHostPathConnection(connection);
  // What every provider that takes a context is handed: a copy of the caller's execution context, plain data as the
  // open check checked it, the process's egress decision, which a guarded provider hands its guard, and, for an engine
  // whose record's `connection.readsTrustMaterial` is true, the trust material core read from the file
  // NODE_EXTRA_CA_CERTS names, which that provider's own TLS library would never read (FND-2, the provider plugins
  // design section 0.1). The material is read only for such an engine, so an invalid bundle refuses that build here,
  // before the log line, and no other. One rule for every build, and never a caller's `egress` or `trust`: both are
  // set here, last.
  const context: ProviderBuildContext = {
    ...execution,
    egress,
    trust: engine.connection.readsTrustMaterial ? trustMaterial() : undefined,
  };
  console.log(`[DB] Creating ${sanitize(connection.type)} provider for "${sanitize(connection.name || "")}"`);

  // Explicit overrides (such as the connectivity probe) take precedence over saved settings.
  options = { ...options, queryTimeout: options.queryTimeout ?? connection.queryTimeout };
  // An owned provider serves one user (docs/GOVERNANCE.md#per-user-providers): its pool opens nothing until that user
  // asks, and never more than the user's share, whatever size the caller's options name. The rest of the caller's pool
  // options stand.
  if (execution.owner !== undefined) {
    options = { ...options, pool: { ...options.pool, min: 0, max: execution.ownerPoolMax } };
  }

  const load: () => Promise<LegacyProviderBuild> = LEGACY_PROVIDERS[type];
  const build = await load();
  // The root of the state directory the record declares, resolved now, after the build is loaded and before it runs,
  // so a relative variable is refused here, by name, and the root survives a later change of the variable.
  const declared = engine.stateDirectory;
  const host: LegacyProviderHost = Object.freeze({
    stateDirectory: declared === null ? undefined : stateDirectoryRoot(declared, type),
  });
  return build(connection, options, context, host);
}
