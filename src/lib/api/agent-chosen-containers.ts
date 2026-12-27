/**
 * The containers a question is limited to, checked before its run exists: the schemas, databases or keyspaces a request
 * names, as the engine's record words them.
 *
 * It is not a permission. What the agent's user may read is decided by the database; a choice only says what the
 * question is about.
 *
 * Nothing is opened before the request's own shape and the engine's levels are checked. Then the names are held to the
 * container listing on a read-only session of the agent's own user, where the connection has one, and never of the
 * person: the names of the containers beside the chosen ones go to the model's provider, so they must be names the
 * agent's user sees.
 */
import { agentEngineDeclarations } from "@/lib/agent/engine-view";
import type { AgentChosenContainers, AgentPermission } from "@/lib/agent/types";
import {
  type AgentContainersRequest,
  type ListedContainers,
  openAgentContainers,
  sessionContainer,
} from "@/lib/api/agent-container-session";
import { assertContainerDepth, ObjectRouteError, optionalContainerList } from "@/lib/api/object-route";
import { dedupePaths } from "@/lib/db/container-walk";
import { errorCode, errorKind } from "@/lib/db/error-record";
import { ExecutionProfileError, isDatabaseError } from "@/lib/db/errors";
import {
  AGENT_CHOSEN_CONTAINER_NAME_MAX_CHARACTERS,
  AGENT_CHOSEN_CONTAINERS_MAX,
  AGENT_LISTED_CONTAINERS_MAX,
} from "@/lib/db/inventory-bounds";
import { declaredLevels } from "@/lib/db/object-kinds";
import { isWithin, objectPathLabel, pathKey } from "@/lib/db/object-path";
import { type QuestionLimit, questionLimitOf } from "@/lib/db/question-limit";
import type { EngineConnection, EngineRecord } from "@/lib/db/server-catalog";
import type { Container } from "@/lib/db/types";
import { logger } from "@/lib/logger";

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
 * The container paths `body` names under `name`, at most `max` of them, without a repeat, or why the request is refused.
 * Undefined where it names none.
 */
export function requestedPaths(
  body: Record<string, unknown>,
  name: string,
  max: number,
): { readonly paths: Paths | undefined } | Refusal {
  const sent = body[name];
  if (sent === undefined) return { paths: undefined };
  if (Array.isArray(sent) && sent.length > max) {
    return { refusal: `${name} names at most ${max} containers, and this one has ${sent.length}` };
  }
  return refusable(() => {
    const paths = dedupePaths(optionalContainerList(body, name) as Paths);
    if (paths.some((path) => path.length === 0 || path.includes(""))) {
      return {
        refusal: `${name} names each container by its parts, such as a database and a schema, and none of them may be empty`,
      };
    }
    const long = paths.flat().find((part) => part.length > AGENT_CHOSEN_CONTAINER_NAME_MAX_CHARACTERS);
    if (long !== undefined) {
      return {
        refusal: `${name} holds a name of ${long.length} characters, and at most ${AGENT_CHOSEN_CONTAINER_NAME_MAX_CHARACTERS} fit`,
      };
    }
    return { paths };
  });
}

/**
 * The containers `body` limits a question to, without one that lies in another chosen one, or why the request is
 * refused. Undefined where it names none, which is a question about everything.
 */
export function requestedContainers(
  body: Record<string, unknown>,
  permission: AgentPermission,
): { readonly containers: Paths | undefined } | Refusal {
  if (body.containers !== undefined && permission === "server-activity") {
    return { refusal: "containers goes only with the permissions read-data and suggest-only" };
  }
  const requested = requestedPaths(body, "containers", AGENT_CHOSEN_CONTAINERS_MAX);
  if ("refusal" in requested) return requested;
  const { paths } = requested;
  return {
    containers: paths?.filter((path) => !paths.some((other) => other !== path && isWithin(path, other))),
  };
}

/** Why a question on `engine` cannot be limited to `containers`, sent as `name`, from its record alone, or null. */
export function containersRefusal(engine: EngineRecord, containers: Paths, name = "containers"): string | null {
  const { capabilities } = agentEngineDeclarations(engine);
  const limit = questionLimitOf(engine);
  if (limit.kind === "none") return NOT_LIMITED[limit.why](engine.displayName, declaredLevels(capabilities));
  const checked = refusable(() => {
    for (const path of containers) assertContainerDepth(capabilities, engine.displayName, name, path);
    return {};
  });
  return "refusal" in checked ? checked.refusal : null;
}

/** What the admission of a choice is made of. */
interface ChosenContainersRequest extends AgentContainersRequest {
  readonly permission: AgentPermission;
  /** The containers the request names, checked by `requestedContainers` and `containersRefusal`. */
  readonly containers: Paths;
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

/** Lists the top level and, below it, each distinct parent of a chosen container once. */
async function listBeside({ containers, ...request }: ChosenContainersRequest): Promise<ListedContainers> {
  const listing = await openAgentContainers(request);
  const top = await listing.top();
  const parents = new Set(containers.filter(({ length }) => length > 1).map((path) => pathKey(path.slice(0, -1))));
  const below: Container[] = [];
  for (const { path } of top) {
    // oxlint-disable-next-line no-await-in-loop -- one parent at a time, so a request never opens as many listings as it names.
    if (parents.delete(pathKey(path))) below.push(...(await listing.below(path)));
  }
  return { top, below };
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
