/**
 * Which discovered CapRover services are databases, and the seed connection each one becomes.
 *
 * Studio names no engine here. Each provider package states, in its manifest's container discovery (`discovery` on an
 * engine), the image repositories and the env keys that recognise its engine's variants, and names the function of its
 * own that builds the connection's fields from the container's environment. Detection reads those declarations from
 * every engine Studio serves (`servedEngines`), in catalog order and each engine's variants in manifest order, and the
 * mapping calls the matched engine's function through the provider host (`readPackageDiscoveredConnection`), which hands
 * it only the env keys the engine declares.
 *
 * Detection reads the image repository first; the env match applies only to an image CapRover built itself
 * (img-captain-*), because many client apps carry the same keys, and the loader lists such a match only after a TCP
 * probe answers. An image no served engine recognises is then compared with the images of the engines that are on this
 * server and not in use (`notInUseEngines`), so such a database is skipped with the sentence saying so; an env key alone
 * never names one, for the reason above. A container two engines both claim, by image or by env, is skipped with a reason naming them, never
 * given to one of them: a second package cannot take another engine's services silently.
 *
 * Every connection is built here with its access fields forced in code: managed, the admin role, no MCP opt-in, no
 * read-only mode, no connection string, TLS off, the discovered host and the engine's default port
 * (`connection.defaults.port`, which a manifest stating discovery states). Nothing in the file or the package's answer
 * can change them. Each is parsed as the same entry written in a seed file read in literal mode is
 * (`LiteralSeedEntrySchema` in ./types.ts): by the serving package's seed schema, which refuses a mapped member the
 * package does not state. A service whose engine no admitted package serves is refused, naming that. The literal
 * marker is not set here: the seed schema would strip it, so it is added after filterByRoles (src/lib/seed/index.ts).
 *
 * A refusal names a field, an env key or an engine id, never a value: the values are database passwords.
 */
import { absentReading } from "@libredb/provider-sdk/absent-readings";
import type { EngineDiscovery } from "@libredb/provider-sdk/manifest";
import { admitted } from "@/lib/db/admitted";
import { composeFormEntry } from "@/lib/db/connection-compose";
import { type EngineRecord, notInUseEngines, servedEngines } from "@/lib/db/server-catalog";
import { notInUseTypeSentence } from "@/lib/db/type-id-sentences";
import { readPackageDiscoveredConnection } from "@/lib/provider-host/package-functions";
import type { DiscoveredService } from "./discovery-export";
import { isSeedConnection, LiteralSeedEntrySchema, type SeedFileConnection } from "./types";

export const DISCOVERY_ID_PREFIX = "caprover-";
export const DISCOVERY_GROUP = "CapRover";
/** A CapRover service name or network alias: lowercase letters, digits and inner hyphens, at most 253. */
export const HOST_PATTERN = /^[a-z0-9]([a-z0-9-]{0,251}[a-z0-9])?$/;

/** A service recognised as one variant of a served engine: the engine's id, the variant's label and how. */
export interface EngineMatch {
  engine: string;
  label: string;
  via: "image" | "env";
}

/**
 * What detection made of a service: a match, a skip with its reason where several engines claim it or its engine is not
 * in use, or null where no engine recognises it, which the loader ignores without counting it as skipped.
 */
export type Detection = { ok: true; match: EngineMatch } | { ok: false; reason: string } | null;

/** The repository prefix of an image CapRover built from a template's dockerfileLines. */
const BUILT_IMAGE_PREFIX = "img-captain-";

/** One variant an engine's discovery declares. */
interface DeclaredVariant {
  readonly engine: string;
  readonly label: string;
  readonly images: readonly string[];
  readonly envMatch: string | null;
}

/** The container discovery engine `record`'s declaration states, or undefined where it states none. */
function discoveryOf(record: EngineRecord): EngineDiscovery | undefined {
  return record.declaration.discovery;
}

/**
 * Every variant the discoveries of `engines` declare, in their order, each engine's in manifest order: the one
 * composer of the authored discovery, so a variant that leaves its images or its env match out reads as listing no
 * image or matching no env key (`absentReading`).
 */
function variantsOf(
  engines: Iterable<{ readonly id: string; readonly discovery: EngineDiscovery | null | undefined }>,
): DeclaredVariant[] {
  return [...engines].flatMap(({ id, discovery }) =>
    (discovery?.variants ?? []).map((variant) => ({
      engine: id,
      label: variant.label,
      images: variant.images ?? absentReading("engines[].discovery.variants[].images"),
      envMatch: variant.envMatch ?? absentReading("engines[].discovery.variants[].envMatch"),
    })),
  );
}

/**
 * The image's repository without registry, tag, digest or the library/ namespace:
 * "docker.io/library/nginx:1.27@sha256:..." becomes "nginx".
 */
export function parseImageRepository(image: string): string {
  const at = image.indexOf("@");
  let reference = at === -1 ? image : image.slice(0, at);
  const colon = reference.lastIndexOf(":");
  if (colon > reference.lastIndexOf("/")) reference = reference.slice(0, colon);
  const parts = reference.split("/");
  const first = parts[0];
  if (parts.length > 1 && (first.includes(".") || first.includes(":") || first === "localhost")) parts.shift();
  if (parts.length > 1 && parts[0] === "library") parts.shift();
  return parts.join("/");
}

/** The first variant of each engine among `variants`, in their order. */
function firstOfEachEngine(variants: readonly DeclaredVariant[]): DeclaredVariant[] {
  const engines = new Set<string>();
  return variants.filter((variant) => {
    if (engines.has(variant.engine)) return false;
    engines.add(variant.engine);
    return true;
  });
}

/**
 * The served engine variant `service` is: the variant that lists its image repository, else, on an image CapRover
 * built, the first variant in order whose env match key the service's environment holds (an empty value counts as
 * held, so the mapping names the missing value). A service two engines both claim is skipped with a reason naming
 * them, and one no served engine recognises whose image an engine not in use lists, with that engine's sentence. An
 * image CapRover built is named after its app, so no engine not in use is looked up by it.
 */
export function detectEngine(service: DiscoveredService): Detection {
  const variants = variantsOf(
    [...servedEngines().values()].map((record) => ({ id: record.id, discovery: discoveryOf(record) })),
  );
  const repository = parseImageRepository(service.image);
  const byImage = firstOfEachEngine(variants.filter((variant) => variant.images.includes(repository)));
  if (byImage.length > 1) {
    const engines = byImage.map((variant) => variant.engine).join(", ");
    return { ok: false, reason: `the image ${repository} is declared by more than one engine: ${engines}` };
  }
  if (byImage.length === 1)
    return { ok: true, match: { engine: byImage[0].engine, label: byImage[0].label, via: "image" } };

  const lastSegment = repository.slice(repository.lastIndexOf("/") + 1);
  if (!lastSegment.startsWith(BUILT_IMAGE_PREFIX)) return notInUseByImage(repository);
  const byEnv = firstOfEachEngine(
    variants.filter((variant) => variant.envMatch !== null && Object.hasOwn(service.env, variant.envMatch)),
  );
  if (byEnv.length > 1) {
    const engines = byEnv.map((variant) => `${variant.engine} (${variant.envMatch})`).join(", ");
    return { ok: false, reason: `the environment matches more than one engine: ${engines}` };
  }
  if (byEnv.length === 1) return { ok: true, match: { engine: byEnv[0].engine, label: byEnv[0].label, via: "env" } };
  return null;
}

/**
 * The skip of a service whose image `repository` an engine on this server lists that is not in use, the first in catalog
 * order, or null where none does. It reads the manifests alone: no package is called for an engine no one uses.
 */
function notInUseByImage(repository: string): Detection {
  const unused = [...notInUseEngines().values()].find((engine) =>
    variantsOf([engine]).some((variant) => variant.images.includes(repository)),
  );
  return unused === undefined ? null : { ok: false, reason: notInUseTypeSentence(unused.name) };
}

/**
 * What the mapping made of a matched service: a connection, a skip with its reason, or, where the engine's function
 * answered that the container is none of its engine's, nothing, which the loader ignores as it ignores an unknown
 * image.
 */
export type MappingResult =
  { ok: true; connection: SeedFileConnection } | { ok: false; reason: string } | { ok: false; notMatched: true };

/** The refusal of a service whose engine no admitted provider package serves. */
function unserved(engine: string): MappingResult {
  return { ok: false, reason: `no admitted provider package serves the ${engine} engine` };
}

/**
 * The seed connection of `service`, matched as `match`: the host is checked first, then the engine's discovery
 * function builds the connection's fields from the env keys it declares, and the entry, with the forced members, the
 * discovered host and the engine's default port, is parsed by the serving package's seed schema.
 *
 * @throws {Error} A host defect: the serving engine states discovery but no default port, which admission refuses
 * (`discovery-without-default-port`).
 */
export function mapToSeedConnection(service: DiscoveredService, match: EngineMatch): MappingResult {
  if (!HOST_PATTERN.test(service.host)) {
    return { ok: false, reason: "the host is not a CapRover service name (lowercase letters, digits and hyphens)" };
  }
  // The catalog may have changed since detection, and the two are exported to be called apart.
  const record = servedEngines().get(match.engine);
  const discovery = record === undefined ? undefined : discoveryOf(record);
  if (record === undefined || discovery === undefined) return unserved(match.engine);
  const port = admitted(
    composeFormEntry(record.client.connection.form).defaults.port,
    "discovery-without-default-port",
    `The ${record.id} engine's discovery`,
  );

  const answer = readPackageDiscoveredConnection(record, discovery, {
    variant: match.label,
    matchedBy: match.via,
    env: service.env,
    commandPasswordVariable: service.requirepassEnv,
  });
  switch (answer.kind) {
    case "failed":
      return { ok: false, reason: `the ${record.id} provider package's discovery function failed` };
    case "missing":
      return { ok: false, reason: `${answer.key} is missing or empty` };
    case "not-matched":
      return { ok: false, notMatched: true };
    case "connection":
      break;
  }

  const result = LiteralSeedEntrySchema.safeParse({
    ...answer.fields,
    id: `${DISCOVERY_ID_PREFIX}${service.appName}`,
    name: `${service.appName} (${match.label})`,
    type: record.id,
    host: service.host,
    port,
    group: DISCOVERY_GROUP,
    ssl: { mode: "disable" },
    managed: true,
    roles: ["admin"],
  });
  if (!result.success) {
    const fields = result.error.issues.map((issue) => `${issue.path.join(".")} (${issue.code})`).join(", ");
    return { ok: false, reason: `the connection is not valid: ${fields}` };
  }
  if (!isSeedConnection(result.data)) return unserved(record.id);
  return { ok: true, connection: result.data };
}
