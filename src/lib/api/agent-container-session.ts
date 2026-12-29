/**
 * The containers of a database as the agent is listed them: its schemas, databases or keyspaces, read on the read-only
 * metadata session a run reads its schema on.
 *
 * The session opens as the agent's own user where the connection has one, and never as the person: the names go to the
 * model's provider, so they must be names the agent's user sees. The admission of a limited question
 * (`agent-chosen-containers.ts`) and the lists the panel chooses from (`agent-container-lists.ts`) read here, so what
 * can be chosen is what is admitted.
 */
import { readOnlyMetadataSession } from "@/lib/api/editor-provider";
import { openWithinBudget } from "@/lib/api/editor-query";
import { containerListing, objectTree } from "@/lib/api/object-tree";
import type { PackageAnswers } from "@/lib/api/package-errors";
import { raisedByTreeRead, type RaisedBy, recordingRaised, type TreeTarget } from "@/lib/api/session-target";
import { sessionDefaultContainer } from "@/lib/db/container-walk";
import { DatabaseConfigError } from "@/lib/db/errors";
import { isWithin } from "@/lib/db/object-path";
import { type ProviderTextScrub, providerSentence } from "@/lib/db/operations/provider-text";
import type { EngineConnection, EngineRecord } from "@/lib/db/server-catalog";
import type { Container, KindCount } from "@/lib/db/types";
import { packageConnectBudget } from "@/lib/provider-host/open-context";

/** Whose containers are read, for which request. */
export interface AgentContainersRequest {
  /** The person's verified session, under which the agent's session opens as a run's does. */
  readonly session: { readonly role: string; readonly idpSubject?: string };
  /** The connection the run reads: on a server-level connection the one that names the question's database. */
  readonly connection: EngineConnection;
  readonly engine: EngineRecord;
  /** The request's signal. */
  readonly caller: AbortSignal;
  readonly scrub: ProviderTextScrub;
  /** The request's record of the package's failures, so each is answered in the words the engine is granted. */
  readonly answers: PackageAnswers;
}

/** The reads of one open session. Each waits until its own deadline and ends with the request. */
interface AgentContainers {
  /** The top level. @throws Also where the package says that its inventory needs configuration first. */
  readonly top: () => Promise<readonly Container[]>;
  readonly below: (parent: readonly string[]) => Promise<readonly Container[]>;
  readonly count: (container: readonly string[]) => Promise<Readonly<Record<string, KindCount>>>;
}

/** Opens the session, within the engine's connect budget. */
export async function openAgentContainers({
  session,
  connection,
  engine,
  caller,
  scrub,
  answers,
}: AgentContainersRequest): Promise<AgentContainers> {
  const raised = new Map<unknown, RaisedBy>();
  let tree: TreeTarget;
  try {
    ({ tree } = await openWithinBudget(caller, packageConnectBudget(engine), (wait) =>
      readOnlyMetadataSession(session, connection, engine, wait),
    ));
  } catch (error) {
    throw answers.answer("open", error);
  }
  const target = recordingRaised(tree, raised);
  const read = async <Answer>(ask: () => Promise<Answer>): Promise<Answer> => {
    try {
      return await ask();
    } catch (error) {
      throw raisedByTreeRead(raised, error) ? answers.answer("tree read", error) : error;
    }
  };
  const list = (parent?: readonly string[]) => read(() => containerListing(target, caller, answers.route)(parent));
  return {
    top: async () => {
      const { containers, needsConfiguration } = await list();
      if (needsConfiguration !== undefined) {
        const words = { scrub, ownWords: engine.grants.ownWords, route: answers.route };
        throw new DatabaseConfigError(providerSentence(words, needsConfiguration));
      }
      return containers;
    },
    below: async (parent) => (await list(parent)).containers,
    count: (container) => read(() => objectTree(target, caller, answers.route).countObjects(container)),
  };
}

/** The containers of the top level, and those listed below some of them. */
export interface ListedContainers {
  readonly top: readonly Container[];
  readonly below: readonly Container[];
}

/** The container the session is in, as deep as the listings mark one. */
export function sessionContainer({ top, below }: ListedContainers): readonly string[] | undefined {
  const own = sessionDefaultContainer(top);
  // A package marks a default in every database it lists, and only the one in the session's own is where it is.
  return sessionDefaultContainer(own === undefined ? below : below.filter(({ path }) => isWithin(path, own))) ?? own;
}
