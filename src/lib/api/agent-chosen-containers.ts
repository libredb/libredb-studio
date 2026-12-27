/**
 * The containers a question is limited to, checked before its run exists: the schemas, databases or keyspaces a request
 * names, as the engine's record words them.
 *
 * It is not a permission. What the agent's user may read is decided by the database; a choice only says what the
 * question is about.
 *
 * Nothing is opened before the request's own shape and the engine's levels are checked. Then the names are held to the
 * container listing on a read-only session of the agent's own user, where the connection has one, and never of the
 * person: the names of the containers beside the chosen ones go to the model's provider, so
 * they must be names the agent's user sees.
 */
import { agentEngineDeclarations } from "@/lib/agent/engine-view";
import type { AgentChosenContainers, AgentPermission } from "@/lib/agent/types";
import { readOnlyMetadataSession } from "@/lib/api/editor-provider";
import { openWithinBudget } from "@/lib/api/editor-query";
import { assertContainerDepth, ObjectRouteError, optionalContainerList } from "@/lib/api/object-route";
import { containerListing } from "@/lib/api/object-tree";
import type { PackageAnswers } from "@/lib/api/package-errors";
import { raisedByTreeRead, type RaisedBy, recordingRaised, type TreeTarget } from "@/lib/api/session-target";
import { dedupePaths, sessionDefaultContainer } from "@/lib/db/container-walk";
import { errorCode, errorKind } from "@/lib/db/error-record";
import { DatabaseConfigError, ExecutionProfileError, isDatabaseError } from "@/lib/db/errors";
import {
  AGENT_CHOSEN_CONTAINER_NAME_MAX_CHARACTERS,
  AGENT_CHOSEN_CONTAINERS_MAX,
  AGENT_LISTED_CONTAINERS_MAX,
} from "@/lib/db/inventory-bounds";
import { declaredLevels } from "@/lib/db/object-kinds";
import { isWithin, objectPathLabel, pathKey } from "@/lib/db/object-path";
import { type ProviderTextScrub, providerSentence } from "@/lib/db/operations/provider-text";
import { type QuestionLimit, questionLimitOf } from "@/lib/db/question-limit";
import type { EngineConnection, EngineRecord } from "@/lib/db/server-catalog";
import type { Container } from "@/lib/db/types";
import { logger } from "@/lib/logger";
import { packageConnectBudget } from "@/lib/provider-host/open-context";

type Paths = readonly (readonly string[])[];
interface Refusal {
  readonly refusal: string;
}

/** How many containers a refusal names. */
const NAMED_MAX = 5;

/** Why an engine takes no choice, by its name and its levels. */
const NOT_LIMITED: Readonly<
  Record<
    Extract<QuestionLimit, { kind: "none" }>["why"],
    (engine: string, levels: ReturnType<typeof declaredLevels>) => string
  >
> = {
  "no-levels": (engine) => `${engine} has no schemas or databases that a question could be limited to`,
  "not-listed": (engine) =>
    `${engine} lists nothing for the agent, so a question cannot be limited to a part of the database`,
  "names-not-read": (engine, levels) =>
    `Studio cannot tell which ${levels.map(({ labelPlural }) => labelPlural.toLowerCase()).join(" and ")} a ${engine} request reads, so a question on it cannot be limited to a part of the database`,
};

/** `check`'s answer, or the sentence of the refusal the object routes' own checks throw. */
function refusable<T extends object>(check: () => T): T | Refusal {
  try {
    return check();
  } catch (error) {
    if (!(error instanceof ObjectRouteError)) throw error;
    return { refusal: error.message };
  }
}

/**
 * The containers `body` names, without a repeat and without one that lies in another chosen one, or why the request is
 * refused. Undefined where it names none, which is a question about everything.
 */
export function requestedContainers(
  body: Record<string, unknown>,
  permission: AgentPermission,
): { readonly containers: Paths | undefined } | Refusal {
  const { containers } = body;
  if (containers === undefined) return { containers };
  if (permission === "server-activity") {
    return { refusal: "containers goes only with the permissions read-data and suggest-only" };
  }
  if (Array.isArray(containers) && containers.length > AGENT_CHOSEN_CONTAINERS_MAX) {
    return {
      refusal: `containers names at most ${AGENT_CHOSEN_CONTAINERS_MAX} containers, and this one has ${containers.length}`,
    };
  }
  return refusable(() => {
    const paths = dedupePaths(optionalContainerList(body, "containers") as Paths);
    if (paths.some((path) => path.length === 0 || path.includes(""))) {
      return {
        refusal:
          "containers names each container by its parts, such as a database and a schema, and none of them may be empty",
      };
    }
    const long = paths.flat().find((name) => name.length > AGENT_CHOSEN_CONTAINER_NAME_MAX_CHARACTERS);
    if (long !== undefined) {
      return {
        refusal: `containers holds a name of ${long.length} characters, and at most ${AGENT_CHOSEN_CONTAINER_NAME_MAX_CHARACTERS} fit`,
      };
    }
    return { containers: paths.filter((path) => !paths.some((other) => other !== path && isWithin(path, other))) };
  });
}

/** Why a question on `engine` cannot be limited to `containers`, from its record alone, or null. */
export function containersRefusal(engine: EngineRecord, containers: Paths): string | null {
  const { capabilities } = agentEngineDeclarations(engine);
  const limit = questionLimitOf(engine);
  if (limit.kind === "none") return NOT_LIMITED[limit.why](engine.displayName, declaredLevels(capabilities));
  const checked = refusable(() => {
    for (const path of containers) assertContainerDepth(capabilities, engine.displayName, "containers", path);
    return {};
  });
  return "refusal" in checked ? checked.refusal : null;
}

/** What the admission of a choice is made of. */
interface ChosenContainersRequest {
  /** The person's verified session, under which the agent's session opens as a run's does. */
  readonly session: { readonly role: string; readonly idpSubject?: string };
  /** The connection the run reads: on a server-level connection the one that names the question's database. */
  readonly connection: EngineConnection;
  readonly engine: EngineRecord;
  readonly permission: AgentPermission;
  /** The containers the request names, checked by `requestedContainers` and `containersRefusal`. */
  readonly containers: Paths;
  /** The request's signal. */
  readonly caller: AbortSignal;
  readonly scrub: ProviderTextScrub;
  /** The request's record of the package's failures, so each is answered in the words the engine is granted. */
  readonly answers: PackageAnswers;
}

/**
 * What the run records of a choice, or the refusal of one the agent's user is not listed.
 *
 * Where the listing cannot be read, a question that reads data is refused with that failure, since its run would fail
 * the same way. One that only suggests a query is answered without a schema too, so it goes on with the choice as it
 * was sent, and the run's own reading says why it has no schema.
 *
 * @throws The failure of the listing, for a question that reads data, and a defect of Studio's own for either.
 * @throws {QueryCancelledError} When the client left, for either.
 */
export async function admitChosenContainers(
  request: ChosenContainersRequest,
): Promise<{ readonly chosen: AgentChosenContainers } | Refusal> {
  const { containers, permission, caller, engine, connection, answers } = request;
  let listed: ListedContainers;
  try {
    listed = await listBeside(request);
  } catch (error) {
    // A failure of neither the connection nor the package is a defect of Studio, and is not passed over.
    const isTheirs = isDatabaseError(error) || error instanceof ExecutionProfileError || answers.logged(error);
    if (permission !== "suggest-only" || caller.aborted || !isTheirs) throw error;
    logger.warn("The containers a question was limited to could not be checked", {
      route: answers.route,
      connectionId: connection.id,
      kind: errorKind(error),
      code: errorCode(error),
    });
    return { chosen: { containers } };
  }
  const known = new Set([...listed.top, ...listed.below].map(({ path }) => pathKey(path)));
  const missing = containers.filter((path) => !known.has(pathKey(path)));
  if (missing.length > 0) return { refusal: notListed(engine, connection, missing) };

  // Neither a chosen container nor one above it is another one, and nothing below a chosen one was listed.
  const others = dedupePaths([...listed.top, ...listed.below].map(({ path }) => path)).filter(
    (path) => !containers.some((chosen) => isWithin(chosen, path)),
  );
  const notNamed = others.length - AGENT_LISTED_CONTAINERS_MAX;
  const session = sessionContainer(listed);
  return {
    chosen: {
      containers,
      others: others.slice(0, AGENT_LISTED_CONTAINERS_MAX),
      ...(notNamed <= 0 ? {} : { othersNotNamed: notNamed }),
      ...(session === undefined ? {} : { session }),
    },
  };
}

/** The containers of the top level, and those listed below the parents of the chosen ones. */
interface ListedContainers {
  readonly top: readonly Container[];
  readonly below: readonly Container[];
}

/**
 * Lists the top level and, below it, each distinct parent of a chosen container once, on the read-only metadata session
 * a run reads its schema on. The open waits within the engine's connect budget, and each listing until its own deadline.
 */
async function listBeside({
  session,
  connection,
  engine,
  containers,
  caller,
  scrub,
  answers,
}: ChosenContainersRequest): Promise<ListedContainers> {
  const raised = new Map<unknown, RaisedBy>();
  let tree: TreeTarget;
  try {
    ({ tree } = await openWithinBudget(caller, packageConnectBudget(engine), (wait) =>
      readOnlyMetadataSession(session, connection, engine, wait),
    ));
  } catch (error) {
    throw answers.answer("open", error);
  }
  try {
    const list = containerListing(recordingRaised(tree, raised), caller, answers.route);
    const top = await list();
    if (top.needsConfiguration !== undefined) {
      const words = { scrub, ownWords: engine.grants.ownWords, route: answers.route };
      throw new DatabaseConfigError(providerSentence(words, top.needsConfiguration));
    }
    const parents = new Set(containers.filter(({ length }) => length > 1).map((path) => pathKey(path.slice(0, -1))));
    const below: Container[] = [];
    for (const { path } of top.containers) {
      // oxlint-disable-next-line no-await-in-loop -- one parent at a time, so a request never opens as many listings as it names.
      if (parents.delete(pathKey(path))) below.push(...(await list(path)).containers);
    }
    return { top: top.containers, below };
  } catch (error) {
    throw raisedByTreeRead(raised, error) ? answers.answer("tree read", error) : error;
  }
}

/** The container the session is in, as deep as the listings mark one. */
function sessionContainer({ top, below }: ListedContainers): readonly string[] | undefined {
  const own = sessionDefaultContainer(top);
  // A package marks a default in every database it lists, and only the one in the session's own is where it is.
  return sessionDefaultContainer(own === undefined ? below : below.filter(({ path }) => isWithin(path, own))) ?? own;
}

/** The refusal of chosen containers that are not listed, each named by the word of its level. */
function notListed(engine: EngineRecord, connection: EngineConnection, missing: Paths): string {
  const who = connection.agentUser === undefined ? "This connection" : "This connection's agent user";
  const named = missing.slice(0, NAMED_MAX);
  const groups = declaredLevels(agentEngineDeclarations(engine).capabilities).flatMap((level, at) => {
    const names = named.filter(({ length }) => length === at + 1).map((path) => JSON.stringify(objectPathLabel(path)));
    if (names.length === 0) return [];
    return [`no ${(names.length === 1 ? level.label : level.labelPlural).toLowerCase()} named ${names.join(", ")}`];
  });
  const more = missing.length - named.length;
  return `${who} sees ${groups.join(" and ")}${more === 0 ? "" : ` and ${more} more`}`;
}
