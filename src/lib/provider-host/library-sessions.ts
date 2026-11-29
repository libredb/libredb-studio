/**
 * The published library's sessions: `openSession`, which the providers entry exports (src/exports/providers.ts), opens
 * a session of any engine the server catalog serves, a bundled provider package's included, for the connection a host
 * hands it, and answers a `LibrarySession` that reads the session's object tree through the host core, as Studio's
 * object routes and the VS Code backend's tree calls read it (vscode-extension/src/backend/handlers.ts). The provider
 * factory builds no provider for a package's engine (`PackageEngineUnsupportedError`), so this is how a library host
 * reaches one.
 *
 * `librarySessions(admission).openSession(connection, execution)`, under Node:
 * 1. runs the admission's open guard (`admitFor` in ./library-admission): it reserves the library's bundled providers
 *    directory against connection paths, and admits it when the connection's type, or an id the enabled set lists,
 *    names no engine the bundled records serve;
 * 2. installs the host core once from the `library` composition root (`installHostCore` in ./instance), never at
 *    import, so a host that never opens a session installs none. A core another root installed first, Studio's server
 *    or a test's, is refused by name (`HostCoreBootOrderError`) and nothing opens; a second library instance, or the
 *    other module format's copy, keeps the installed core;
 * 3. reads the engine's record from the served catalog (`servedEngineRecord`), an unknown or unavailable type refused
 *    by name as the factory refuses it;
 * 4. opens the connection's metadata session through the factory's opener of any record (`getOrCreateMetadataSession`
 *    in src/lib/db/factory.ts), which checks, keys, pools and caches it as it does for the routes; a legacy record's
 *    session opens through its provider, a package's through its package;
 * 5. answers the session, frozen, its `objectModel` the session's model where it offers `objects.tree`, else null.
 *
 * Each read first refuses a closed session by name (`LibrarySessionClosedError`), then reads the engine's record and the
 * metadata session again, the cached one, or a new open after the factory's idle sweep closed the old one, and makes
 * one host core tree call (`objectTree` in src/lib/api/object-tree.ts) under the host's signal, or none that ever
 * aborts. A failure is answered as the backend's `failedAs` and `readTree` answer it: a value the session's own tree
 * function raised, or a host defect, as the tree read's (`packageFailureAnswer` in src/lib/api/package-errors.ts), an
 * open's failure as the open's, not-sent, and any other failure, such as the host core's own timeout or a cancel, or
 * the facade's refusal of a session that offers no tree, as raised. Then, as the backend's `answeringFor` does, a
 * failure whose text holds a credential of the connection is replaced by the withheld error
 * (`withholdProviderError`), so no failure leaves a session in a server's words that carry one.
 *
 * `close()` marks the session closed and removes the connection's providers from the factory's caches
 * (`removeProvider`), every cache entry of its id, one the factory's `getOrCreateProvider` opened for the same id
 * included; a second close does nothing more.
 *
 * Only the object tree's containers and objects are read here; counts, descriptions and statements carry provider
 * sentences each caller scrubs per call, and are not part of the library session yet. Like the factory's entry points,
 * a session holds no Studio session, listing or review: the host's code is the caller.
 */
import { checkObjectsFacet } from "@libredb/provider-sdk/calls";
import type { ObjectModel } from "@libredb/provider-sdk/manifest";
import { type ObjectTree, objectTree } from "@/lib/api/object-tree";
import { type PackageCall, packageFailureAnswer } from "@/lib/api/package-errors";
import { entryTreeTarget, type ObjectRead, recordingRaised } from "@/lib/api/session-target";
import { type CachedSession, getOrCreateMetadataSession, removeProvider } from "@/lib/db/factory";
import { providerTextScrub, withholdProviderError } from "@/lib/db/operations/provider-text";
import { type EngineRecord, servedEngineRecord } from "@/lib/db/server-catalog";
import type { Container, DatabaseConnection, DatabaseObject, EditorExecutionContext } from "@/lib/db/types";
import { HostDefectError } from "./access";
import { createHostCore } from "./core/host-core";
import { installHostCore } from "./instance";
import { LIBRARY_ADMISSION, type LibraryAdmission } from "./library-admission";

/** A read of a library session after its `close()`. */
export class LibrarySessionClosedError extends Error {
  constructor(connectionId: string) {
    super(`The library session of connection ${connectionId} is closed: open a new session to read it again.`);
    this.name = "LibrarySessionClosedError";
  }
}

/** A session `openSession` answers; see the module's docblock. */
export interface LibrarySession {
  /** The engine id the connection's type names. */
  readonly engine: string;
  /** The object model the session states where it offers `objects.tree`, else null. */
  readonly objectModel: ObjectModel | null;
  /** The containers under `parent`, the top level when it is left out. */
  listContainers(parent?: readonly string[], signal?: AbortSignal): Promise<readonly Container[]>;
  /** The objects of `kind` in `container`. */
  listObjects(container: readonly string[], kind: string, signal?: AbortSignal): Promise<readonly DatabaseObject[]>;
  /** Closes the connection's sessions; a second call does nothing more. */
  close(): Promise<void>;
}

/** The library's session opener over one admission. */
export interface LibrarySessions {
  openSession(connection: DatabaseConnection, execution?: EditorExecutionContext): Promise<LibrarySession>;
}

/** The signal of a read whose host handed none: it never aborts. */
const NEVER_ABORTED = new AbortController().signal;

/** The route each call is logged under. */
const ROUTES = {
  open: "library/open",
  listContainers: "library/listContainers",
  listObjects: "library/listObjects",
} as const;

/** The library's session opener whose opens `admission` guards; see the module's docblock. */
export function librarySessions(admission: LibraryAdmission): LibrarySessions {
  /** `error`, a failure of `call` of `engine`'s session, answered as the routes answer it, its credentials withheld. */
  const answered = (
    connection: DatabaseConnection,
    engine: EngineRecord,
    call: PackageCall,
    error: unknown,
    route: string,
  ): unknown => {
    const scrub = providerTextScrub(connection, "any");
    return withholdProviderError(scrub, packageFailureAnswer(engine, call, error, scrub, route));
  };

  /** The connection's metadata session, a failure of its open answered as the open's. */
  const openEntry = async (
    connection: DatabaseConnection,
    engine: EngineRecord,
    execution: EditorExecutionContext,
    route: string,
  ): Promise<CachedSession> => {
    try {
      return await getOrCreateMetadataSession(connection, engine, execution);
    } catch (error) {
      throw answered(connection, engine, "open", error, route);
    }
  };

  return Object.freeze({
    async openSession(connection: DatabaseConnection, execution: EditorExecutionContext = {}): Promise<LibrarySession> {
      await admission.admitFor(connection.type);
      installHostCore(createHostCore(), "library");
      const opened = servedEngineRecord(connection.type);
      const entry = await openEntry(connection, opened, execution, ROUTES.open);
      const target = entryTreeTarget(entry, connection);
      const objectModel =
        checkObjectsFacet(target.session.calls, "tree").length === 0
          ? objectTree(target, NEVER_ABORTED, ROUTES.open).objectModel
          : null;
      let closed = false;

      /** `read` on the tree of the connection's metadata session, as the module's docblock states. */
      const readTree = async <T>(
        route: string,
        signal: AbortSignal | undefined,
        read: (tree: ObjectTree) => Promise<T>,
      ): Promise<T> => {
        if (closed) throw new LibrarySessionClosedError(connection.id);
        const engine = servedEngineRecord(connection.type);
        const current = await openEntry(connection, engine, execution, route);
        const raised = new Map<unknown, ObjectRead>();
        try {
          return await read(
            objectTree(recordingRaised(entryTreeTarget(current, connection), raised), signal ?? NEVER_ABORTED, route),
          );
        } catch (error) {
          if (raised.has(error) || error instanceof HostDefectError) {
            throw answered(connection, engine, "tree read", error, route);
          }
          throw withholdProviderError(providerTextScrub(connection, "any"), error);
        }
      };

      return Object.freeze({
        engine: opened.id,
        objectModel,
        listContainers: (parent?: readonly string[], signal?: AbortSignal) =>
          readTree(ROUTES.listContainers, signal, (tree) => tree.listContainers(parent)),
        listObjects: (container: readonly string[], kind: string, signal?: AbortSignal) =>
          readTree(ROUTES.listObjects, signal, (tree) => tree.listObjects(container, kind)),
        async close(): Promise<void> {
          if (closed) return;
          closed = true;
          await removeProvider(connection.id);
        },
      });
    },
  });
}

/**
 * Opens a session of `connection`'s engine, any engine the server catalog serves, a bundled provider package's included,
 * after the published library's admission, and answers it; see the module's docblock.
 *
 * @throws {LibraryProvidersLockError} When the admission the open asks for refuses the bundled lock as a whole.
 * @throws {HostCoreBootOrderError} When another composition root installed the process's host core.
 * @throws {UnknownProviderError} When the type names no engine the server knows.
 * @throws {ProviderUnavailableError} When every package naming the engine was refused.
 * @throws The open's failure, answered as the routes answer it.
 */
export const openSession = librarySessions(LIBRARY_ADMISSION).openSession;
