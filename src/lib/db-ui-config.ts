import type { LucideIcon } from "lucide-react";
import type { HostUriScheme } from "@/lib/connection-host-uri";
import { type ConnectionFormSpec, connectionFormOf } from "@/lib/db/connection-form";
import { type ClientCatalog, servedEngine } from "@/lib/catalog/client-catalog";

export {
  connectionFieldHint,
  connectionFieldLabel,
  connectionFieldPlaceholder,
  connectionFieldPlacement,
  READ_ONLY_FIXED_HINT,
  READ_ONLY_TOGGLE_HINT,
  sslPanelOffered,
} from "@/lib/db/connection-form";
// The dialog's field rule evaluators are the shared core module's own, which the test-connection path reads too.
export { connectionFieldRefusal, connectionFieldShown } from "@/lib/db/connection-field-rules";

// DB brand icons share the same interface as LucideIcon (className + SVG props)
export type DBIcon = LucideIcon | React.FC<React.SVGAttributes<SVGSVGElement> & { className?: string }>;

export type { ConnectionField } from "@/lib/db/connection-fields";

/**
 * The connection form of the served engine `type` names in `catalog`, composed from its catalog entry
 * (`connectionFormOf` in src/lib/db/connection-form.ts): the one read of an engine's form the connection dialog and its
 * form hook make. A value the catalog does not serve is
 * refused as the server refuses it (`servedEngine`).
 *
 * @throws {UnknownProviderError} For an absent, malformed or unknown value, with the FND-1 sentence.
 * @throws {ProviderUnavailableError} For an id only refused packages name, with the server's sentence and codes.
 */
export function engineConnectionForm(catalog: ClientCatalog, type: string): ConnectionFormSpec {
  return connectionFormOf(servedEngine(catalog, type));
}

/**
 * A file-based provider carries only a filesystem path (no host/port/credentials).
 * Derived from the form's connectionFields so callers never hard-code provider type ids.
 */
export function isFileBased(config: Pick<ConnectionFormSpec, "connectionFields">): boolean {
  const fields = config.connectionFields;
  return fields.length === 1 && fields[0] === "database";
}

const NO_HOST_URI_SCHEMES: readonly HostUriScheme[] = Object.freeze([]);

/**
 * The schemes the Host box takes as a whole address for the form `config`: its `hostAcceptsUri`, or none.
 *
 * One rule, two readers in `useConnectionForm`, as `offersSshTunnel` has: the host setter it returns, which
 * splits a pasted address on arrival, and `buildConnection`, which splits one that was typed and which no path
 * to a tested or saved connection bypasses. Loading a connection to edit reads neither, so its host shows as it
 * was saved.
 */
export function hostUriSchemes(config: Pick<ConnectionFormSpec, "hostAcceptsUri">): readonly HostUriScheme[] {
  return config.hostAcceptsUri ?? NO_HOST_URI_SCHEMES;
}

/**
 * Whether this engine's connections may carry an SSH tunnel: true exactly where Studio's grant of its tunnel claim,
 * read from the engine's entry in the page's engine catalog (`grants.sshTunnel`), is null, so the dialog offers a
 * tunnel exactly where core takes one (FND-2 slice 5). Each other engine's grant holds the sentence that says why it
 * takes none. A type the catalog does not serve is refused by name (`servedEngine`).
 *
 * One rule, two readers, as the engine's field list is: the connection modal renders the SSH
 * toggle only when this says so, and `buildConnection` writes `sshTunnel` only when this says
 * so. The second reader is the one that matters: the dialog keeps a tunnel switched on under
 * another type in its state, and a hidden panel would leave no control to turn it off, so a tunnel left there is
 * never written onto a connection whose engine takes none, which core would refuse.
 */
export function offersSshTunnel(catalog: ClientCatalog, type: string): boolean {
  return servedEngine(catalog, type).grants.sshTunnel === null;
}
