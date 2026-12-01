// A served engine catalog holding one admitted provider package's engine beside the legacy records, built in memory
// for the tests of engines/list and the channel's enabled set: the SDK's minimal manifest, read by path and never
// copied, with its engine id, display name and form changed, admitted by the host's validator, frozen as admission
// freezes it, and composed by the server catalog's composer as boot composes one. No file is written and no package is
// imported.
// The repository's own helper (tests/helpers/package-catalog.ts) reads import.meta.dir, which only Bun defines, so the
// unit leg, which runs under Node, has this one.
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ProviderImpl } from "@libredb/provider-sdk/calls";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import type { ServerCatalog } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { hostManifestValidator } from "@/lib/provider-host/admission";

const REPOSITORY_ROOT = join(__dirname, "..", "..", "..");
const SCHEMA_FILE = join(REPOSITORY_ROOT, "packages/provider-sdk/src/manifest/manifest.schema.json");
const MINIMAL_MANIFEST_FILE = join(REPOSITORY_ROOT, "packages/provider-sdk/tests/fixtures/minimal-manifest.json");

/** The planted package engine's id: a fixture id, never one the bundled catalog serves. */
export const PACKAGE_ENGINE = "acmeform";

/** What the planted engine declares of its form, which engines/list must carry as declared. */
export const PACKAGE_FORM = Object.freeze({
  displayName: "Acme Form",
  hostLabel: "Server",
  hostHint: "The name or address of the Acme Form server.",
  hostPlaceholder: "acme.example",
  port: 7000,
});

/** `value` frozen with every object and array it holds, as admission freezes an admitted manifest. */
function deepFrozen<T>(value: T): T {
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const next = pending.pop();
    if (typeof next !== "object" || next === null || Object.isFrozen(next)) continue;
    Object.freeze(next);
    pending.push(...Object.values(next));
  }
  return value;
}

/** The planted engine's declaration as an edit changes it, before validation. */
export type Editable = Record<string, unknown> & {
  connection: Record<string, unknown> & { dialog: Record<string, unknown> };
};

/**
 * The served catalog of the legacy records and one admitted package serving `PACKAGE_ENGINE`: the minimal manifest
 * with `PACKAGE_FORM`'s display name, a declared label, hint and placeholder for `host`, default port 7000 and no TLS
 * mode, then changed by `edit`, which a case hands to state more of the engine before it is validated.
 *
 * @throws {Error} Naming the first refusal, for a manifest the validator refuses.
 */
export function plantedPackageCatalog(edit: (engine: Editable) => void = () => undefined): ServerCatalog {
  const raw = JSON.parse(readFileSync(MINIMAL_MANIFEST_FILE, "utf8")) as Record<string, unknown> & {
    engines: Editable[];
    compatibility: Record<string, unknown>[];
  };
  const engine = raw.engines[0] as Editable;
  engine.id = PACKAGE_ENGINE;
  engine.displayName = PACKAGE_FORM.displayName;
  (raw.compatibility[0] as Record<string, unknown>).engine = PACKAGE_ENGINE;
  engine.connection.defaults = { port: PACKAGE_FORM.port };
  engine.connection.tls = { modes: [] };
  engine.connection.dialog.labels = [{ field: "host", text: PACKAGE_FORM.hostLabel }];
  engine.connection.dialog.hints = [{ field: "host", text: PACKAGE_FORM.hostHint }];
  engine.connection.dialog.placeholders = [{ field: "host", text: PACKAGE_FORM.hostPlaceholder }];
  edit(engine);
  const verdict = hostManifestValidator(readFileSync(SCHEMA_FILE)).validate(raw);
  if (!verdict.admitted) {
    throw new Error(`the planted manifest is refused: ${JSON.stringify(verdict.refusals.slice(0, 3))}`);
  }
  const manifest = deepFrozen(verdict.manifest);
  return composeServerCatalog(
    [
      {
        name: "acme-form",
        version: "1.0.0",
        digest: `sha256:${createHash("sha256").update(randomUUID()).digest("hex")}`,
        directory: join(REPOSITORY_ROOT, "never-read", "acme-form"),
        bundled: false,
        manifest,
        record: {
          contract: "0.1",
          manifest,
          impl: {} as ProviderImpl<unknown>,
          // Studio's copy of a table that exports no function: an empty record per engine, as admission builds one.
          functions: Object.freeze(
            Object.fromEntries(manifest.engines.map((declared) => [declared.id, Object.freeze(Object.create(null))])),
          ),
        },
      },
    ],
    [],
    STUDIO_GRANT_REGISTER,
  );
}

/**
 * An edit of the planted engine into one that opens a local file, named by `database` or by a connection string it
 * accepts, as the file admission reads the name: its one field is the database, it states no default, and its record
 * refuses a tunnel.
 */
export function opensFile(engine: Editable): void {
  engine.connection.fields = ["database"];
  engine.connection.defaults = {};
  engine.connection.opensLocalFile = true;
  (engine.connection.connectionString as Record<string, unknown>).accepted = true;
  engine.connection.sshTunnel = {
    offered: false,
    refusal: "This engine opens a file, so there is no address to forward.",
  };
  engine.connection.dialog.labels = [];
  engine.connection.dialog.hints = [];
  engine.connection.dialog.placeholders = [];
}
