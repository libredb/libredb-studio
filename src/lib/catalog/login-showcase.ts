/**
 * The login page's showcase of engines, the "Supported databases" list and the connection signature's rotation:
 * every served engine, a legacy engine or a provider package's alike, in the order Studio's distribution states.
 *
 * The order is product data, not engine knowledge: distribution/showcase-order.json lists the engine ids the login page
 * advertises, recognisability first, so an evaluator meets the names they already know before the ones they do not.
 * It is deliberately not the connection picker's order (`inPickerOrder` in ./engine-order), which lists a catalog's
 * engines by location and display name and names no engine; the two answer different questions. An id keeps its place
 * across its engine's move into a provider package, since the file names ids, not Studio's code. A served engine the
 * file does not list, an operator's package, follows the listed ones in the picker's order, and a listed id the
 * installed catalog serves no engine of (a refused provider package's engine, or one this build does not bundle) is not
 * drawn. The enabled-provider allowlist (src/lib/db/enabled-providers.ts) removes no record from the served catalog, so
 * an engine it leaves out is still drawn here.
 *
 * Each entry carries what the page draws of the engine, read from its record on the server: its declared display name,
 * whether it is embedded, the icon and colour its presentation declares (null where it declares none and for a legacy
 * engine, whose icon and colour are Studio's `DB_UI_CONFIG` row, both drawn through `presentationOf` in
 * src/lib/engine-presentation.ts), the URI scheme its connection string shows and its form's default port.
 * `loginCatalogFacts` (./served-client-catalog) composes it with the login page's other facts.
 *
 * Pure, and type imports only besides the picker's order. tests/unit/login-showcase.test.ts holds the rule and the
 * committed order.
 */
import type { Presentation } from "@libredb/provider-sdk/manifest";
import type { EngineRecord } from "@/lib/db/server-catalog";
import { inPickerOrder } from "./engine-order";

/** The distribution file stating the showcase order, relative to the repository root. */
export const SHOWCASE_ORDER_FILE = "distribution/showcase-order.json";

/** An engine id's form, the manifest schema's `engineId`: a lower-case letter, then up to 31 letters or digits. */
const ENGINE_ID = /^[a-z][a-z0-9]{0,31}$/;

/** One engine the login page's showcase draws. */
export interface ShowcaseEntry {
  readonly id: string;
  /** The engine declaration's display name. */
  readonly label: string;
  /** Whether the engine is embedded: the pill the hero's engine count leaves out. */
  readonly embedded: boolean;
  /** The icon and colour its presentation declares, by reference, or null where it declares none. */
  readonly presentation: Pick<Presentation, "icon" | "color"> | null;
  /** The URI scheme its connection string shows, or null where it shows none. */
  readonly scheme: string | null;
  /** Its connection form's default port, or null where it states none. */
  readonly port: number | null;
}

/** A showcase order that is not an object holding exactly a list of distinct engine ids. */
export class ShowcaseOrderError extends Error {
  constructor(why: string) {
    super(
      `${SHOWCASE_ORDER_FILE} is not a showcase order: ${why}. It holds one member, engines, a list of distinct engine ids.`,
    );
    this.name = "ShowcaseOrderError";
  }
}

/**
 * The engine ids of the showcase order `value`, the parsed text of {@link SHOWCASE_ORDER_FILE}, in its order.
 *
 * @throws {ShowcaseOrderError} For anything but an object whose only member, `engines`, is a list of distinct strings
 *   each of the engine id form, naming the first fault.
 */
export function readShowcaseOrder(value: unknown): readonly string[] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ShowcaseOrderError("it is not an object");
  }
  const engines = (value as { engines?: unknown }).engines;
  if (!Array.isArray(engines)) throw new ShowcaseOrderError("it holds no engines list");
  for (const key of Object.keys(value)) {
    if (key !== "engines")
      throw new ShowcaseOrderError(`it holds the member ${JSON.stringify(key)}, which a showcase order has not`);
  }
  const seen = new Map<string, number>();
  engines.forEach((id: unknown, index) => {
    if (typeof id !== "string" || !ENGINE_ID.test(id)) {
      throw new ShowcaseOrderError(`the entry at ${index} is not an engine id`);
    }
    const earlier = seen.get(id);
    if (earlier !== undefined) {
      throw new ShowcaseOrderError(`the engine ${JSON.stringify(id)} is listed twice, at ${earlier} and at ${index}`);
    }
    seen.set(id, index);
  });
  return Object.freeze([...(engines as string[])]);
}

/** What the showcase draws of `record`. */
function entryOf(record: EngineRecord): ShowcaseEntry {
  const declared = record.presentation;
  return Object.freeze({
    id: record.id,
    label: record.client.displayName,
    embedded: record.client.location !== "external",
    presentation:
      declared === null
        ? null
        : Object.freeze({
            ...(declared.icon === undefined ? {} : { icon: declared.icon }),
            ...(declared.color === undefined ? {} : { color: declared.color }),
          }),
    scheme: record.client.connectionString.scheme,
    port: record.client.connection.form.defaults.port ?? null,
  });
}

/**
 * The showcase of the served records `records`: each record `order` lists, in its order, then each record it does not
 * list in the picker's order (`inPickerOrder`). An id `order` lists that no record serves is skipped. Frozen. Pure.
 */
export function loginShowcaseOf(records: Iterable<EngineRecord>, order: readonly string[]): readonly ShowcaseEntry[] {
  const served = new Map<string, EngineRecord>();
  for (const record of records) served.set(record.id, record);
  const listed = order.flatMap((id) => {
    const record = served.get(id);
    return record === undefined ? [] : [record];
  });
  const listedIds = new Set(order);
  const unlisted = inPickerOrder([...served.values()].filter(({ id }) => !listedIds.has(id)));
  return Object.freeze([...listed, ...unlisted].map(entryOf));
}
