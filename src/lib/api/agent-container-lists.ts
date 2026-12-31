/**
 * What a person chooses from when they limit a question to schemas or databases: the lists of
 * `POST /api/agent/containers` and the numbers of `POST /api/agent/containers/counts`.
 *
 * Both answer what the admission of such a question accepts (`agent-chosen-containers.ts`): the containers the agent's
 * own user is listed, on the session a run reads its schema on. They start no run and write nothing. A request is
 * checked before anything is opened, a part that cannot be read answers its own sentence beside the others, and nothing
 * is read any more once the request is gone.
 */
import { NextResponse } from "next/server";
import { agentEngineDeclarations } from "@/lib/agent/engine-view";
import type { AgentContainerCounts, AgentContainerListing } from "@/lib/agent/container-lists";
import type { AgentLeftOutKind } from "@/lib/agent/types";
import { containersRefusal, requestedPaths } from "@/lib/api/agent-chosen-containers";
import { type AgentContainersRequest, openAgentContainers, sessionContainer } from "@/lib/api/agent-container-session";
import { admitAgentDatabase, requestedDatabase } from "@/lib/api/agent-database";
import { agentOff } from "@/lib/api/agent-off";
import type { ApiErrorResponse } from "@/lib/api/error-body";
import { createErrorResponse } from "@/lib/api/errors";
import { type PackageAnswers, packageAnswers } from "@/lib/api/package-errors";
import { guardRoute } from "@/lib/api/require-session";
import { dedupePaths } from "@/lib/db/container-walk";
import {
  AGENT_CONTAINER_PARENTS_MAX,
  AGENT_COUNTED_CONTAINERS_MAX,
  AGENT_LISTED_CONTAINERS_MAX,
} from "@/lib/db/inventory-bounds";
import { containerDepth, countedObjects, enumerableKinds } from "@/lib/db/object-kinds";
import { isWithin, pathKey } from "@/lib/db/object-path";
import { connectionTextScrub, type ProviderTextScrub } from "@/lib/db/operations/provider-text";
import type { EngineRecord } from "@/lib/db/server-catalog";
import type { Container } from "@/lib/db/types";
import { isRecord } from "@/lib/is-record";
import { resolveServedConnection } from "@/lib/seed/resolve-connection";

type Path = readonly string[];
type Paths = readonly Path[];
interface Refusal {
  readonly refusal: string;
}

/** What one of the two routes asks for: the paths of its body, checked in two steps, and the reading of them. */
interface ContainersRoute<Paths, Answer> {
  /** The path of the route, for its guard and its log lines. */
  readonly route: string;
  readonly paths: (body: Record<string, unknown>) => { readonly paths: Paths } | Refusal;
  /** Why the engine has none of what is asked, from its record alone, or null. */
  readonly refusal: (engine: EngineRecord, paths: Paths) => string | null;
  readonly read: (request: AgentContainersRequest, paths: Paths) => Promise<Answer>;
}

const badRequest = (error: string): NextResponse => NextResponse.json({ error }, { status: 400 });

async function answerContainers<Asked, Answer>(
  req: Request,
  { route, paths, refusal, read }: ContainersRoute<Asked, Answer>,
): Promise<NextResponse> {
  const guard = await guardRoute({ route: `POST /${route}`, bucket: "query", aiAssistance: true, request: req });
  if ("response" in guard) return guard.response;
  const off = agentOff();
  if (off !== null) return off;

  // Known once the connection resolves, and nothing a provider said can be answered before that.
  let scrub: ProviderTextScrub | undefined;
  let answers: PackageAnswers | undefined;
  try {
    const body: unknown = await req.json().catch(() => undefined);
    if (!isRecord(body)) return badRequest("Request body must be a JSON object");
    const database = requestedDatabase(body);
    if ("refusal" in database) return badRequest(database.refusal);
    const asked = paths(body);
    if ("refusal" in asked) return badRequest(asked.refusal);

    const { connectionId, catalog } = database;
    const { connection, engine } = await resolveServedConnection({ connectionId }, guard.session);
    scrub = connectionTextScrub(connection, undefined, "any");
    const refused = refusal(engine, asked.paths);
    if (refused !== null) return badRequest(refused);

    const caller = req.signal;
    const admitted = await admitAgentDatabase({ session: guard.session, connection, engine, catalog, caller });
    if ("refusal" in admitted) return badRequest(admitted.refusal);
    answers = packageAnswers(engine, scrub, route);
    const request = { session: guard.session, connection: admitted.connection, engine, caller, scrub, answers };
    return NextResponse.json(await read(request, asked.paths));
  } catch (error) {
    return createErrorResponse(error, { route, scrub, logged: answers?.logged(error) });
  }
}

/** What `read` answers, or the sentence of its failure, logged once. A request that is gone ends the whole reading. */
async function orFailure<Answer extends object>(
  { caller, scrub, answers }: AgentContainersRequest,
  read: () => Promise<Answer>,
): Promise<Answer | { readonly failure: string }> {
  try {
    return await read();
  } catch (error) {
    if (caller.aborted) throw error;
    const response = createErrorResponse(error, { route: answers.route, scrub, logged: answers.logged(error) });
    return { failure: ((await response.json()) as ApiErrorResponse).error };
  }
}

const depthOf = (engine: EngineRecord): number => containerDepth(agentEngineDeclarations(engine).capabilities);

/**
 * The top level and what lies below its own container, or what lies below each of `parents`.
 *
 * The top level is read for `parents` too: it says which database the session is in, whose default container alone is
 * where the session is, and it keeps a name that is not listed from the package. Such a parent has nothing below it.
 */
async function listContainers(
  request: AgentContainersRequest,
  parents: Paths | undefined,
): Promise<{ readonly listings: readonly AgentContainerListing[] }> {
  const { engine } = request;
  const reading = await openAgentContainers(request);
  const top = await reading.top();
  const own = sessionContainer({ top, below: [] });
  const listed = new Set(top.map(({ path }) => pathKey(path)));
  const wanted = parents ?? (own === undefined || depthOf(engine) < 2 ? [] : [own]);
  const read: { readonly parent: Path; readonly below: readonly Container[] | { readonly failure: string } }[] = [];
  for (const parent of wanted) {
    const below = listed.has(pathKey(parent))
      ? // oxlint-disable-next-line no-await-in-loop -- one parent at a time, so a request never opens many listings at once.
        await orFailure(request, () => reading.below(parent))
      : [];
    read.push({ parent, below });
  }

  const session = sessionContainer({ top, below: read.flatMap(({ below }) => ("failure" in below ? [] : below)) });
  let room = AGENT_LISTED_CONTAINERS_MAX;
  const listing = (parent: Path, containers: readonly Container[]): AgentContainerListing => {
    const paths = dedupePaths(containers.map(({ path }) => path));
    const named = paths.slice(0, room);
    room -= named.length;
    return {
      parent,
      containers: named.map((path) => ({
        path,
        ...(session !== undefined && isWithin(session, path) ? { isDefault: true } : {}),
      })),
      ...(paths.length === named.length ? {} : { notNamed: paths.length - named.length }),
    };
  };
  return {
    listings: [
      ...(parents === undefined ? [listing([], top)] : []),
      ...read.map(({ parent, below }) =>
        "failure" in below ? { parent, failure: below.failure } : listing(parent, below),
      ),
    ],
  };
}

/** How many relations of each kind each of `containers` holds, one container after the other. */
async function countContainers(
  request: AgentContainersRequest,
  containers: Paths,
): Promise<{ readonly counts: readonly AgentContainerCounts[] }> {
  const { capabilities } = agentEngineDeclarations(request.engine);
  const relations = enumerableKinds(capabilities).filter(({ role }) => role === "relation");
  const reading = await openAgentContainers(request);
  const counts: AgentContainerCounts[] = [];
  for (const container of containers) {
    // oxlint-disable-next-line no-await-in-loop -- one container at a time, as the listing above.
    const read = await orFailure(request, async () => {
      const counted = await reading.count(container);
      const kinds = relations
        // A container that names its kinds is counted for those alone, and has none of another.
        .filter(({ id }) => capabilities.containersNameKinds !== true || Object.hasOwn(counted, id))
        .map(({ id, label, labelPlural }): AgentLeftOutKind => ({
          label,
          labelPlural,
          ...countedObjects(Object.hasOwn(counted, id) ? counted[id] : undefined),
          held: 0,
        }));
      return { kinds };
    });
    counts.push({ container, ...read });
  }
  return { counts };
}

/** Answers `POST /api/agent/containers`. */
export const answerContainerLists = (req: Request): Promise<NextResponse> =>
  answerContainers<Paths | undefined, Awaited<ReturnType<typeof listContainers>>>(req, {
    route: "api/agent/containers",
    paths: (body) => requestedPaths(body, "parents", AGENT_CONTAINER_PARENTS_MAX),
    refusal: (engine, parents = []) => {
      const refusal = containersRefusal(engine, parents, "parents");
      if (refusal !== null) return refusal;
      const last = parents.find(({ length }) => length >= depthOf(engine));
      return last === undefined ? null : `${engine.displayName} has nothing to list below ${JSON.stringify(last)}`;
    },
    read: listContainers,
  });

/** Answers `POST /api/agent/containers/counts`. */
export const answerContainerCounts = (req: Request): Promise<NextResponse> =>
  answerContainers<Paths, Awaited<ReturnType<typeof countContainers>>>(req, {
    route: "api/agent/containers/counts",
    paths: (body) => {
      const { containers } = body;
      const named = Array.isArray(containers) && containers.length === 0 ? {} : { containers };
      const requested = requestedPaths(named, "containers", AGENT_COUNTED_CONTAINERS_MAX);
      if ("refusal" in requested) return requested;
      const { paths } = requested;
      return paths === undefined ? { refusal: "containers must name what is to be counted" } : { paths };
    },
    refusal: (engine, containers) => {
      const refusal = containersRefusal(engine, containers);
      if (refusal !== null) return refusal;
      const above = containers.find(({ length }) => length < depthOf(engine));
      return above === undefined
        ? null
        : `${engine.displayName} counts no objects of ${JSON.stringify(above)}, only of what lies below it`;
    },
    read: countContainers,
  });
