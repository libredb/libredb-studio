// The engine facts an integration case expects, read from the records the built child serves: this process admits
// the extension's shipped packages, dist/providers, through the backend's own admission step (`admitChannelEngines`
// in src/backend/channel.ts), so `servedEngineRecord` answers here the record the child answers from. No test-only
// registry and no mock of the host: the same packages, the same admission, the same catalog composition.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { admitChannelEngines } from "../../src/backend/channel";

const EXTENSION_ROOT = join(__dirname, "..", "..");
const BUNDLED_DIRECTORY_VARIABLE = "LIBREDB_BUNDLED_PROVIDERS_DIR";

let admission: Promise<void> | undefined;

/** One admission: the variable set for its length only, then removed. */
async function admit(): Promise<void> {
  if (process.env[BUNDLED_DIRECTORY_VARIABLE] !== undefined) {
    throw new Error(
      `${BUNDLED_DIRECTORY_VARIABLE} is already set in the test process; the integration leg admits dist/providers itself, as the backend's fork options name it, and refuses an inherited directory`,
    );
  }
  const directory = join(EXTENSION_ROOT, "dist", "providers");
  if (!existsSync(directory)) {
    throw new Error(`${directory} does not exist: run npm run build in vscode-extension before the integration leg`);
  }
  process.env[BUNDLED_DIRECTORY_VARIABLE] = directory;
  try {
    if (!(await admitChannelEngines())) {
      throw new Error(`the backend's admission step refused the bundled lock of ${directory}`);
    }
  } finally {
    delete process.env[BUNDLED_DIRECTORY_VARIABLE];
  }
}

/**
 * Admits the extension's shipped packages (dist/providers) into this test process as the backend's start does, so a
 * case reads an engine's facts from the record the child serves. Runs once per process, because mocha loads every
 * integration file into one process and the enabled set refuses a second set (`setEnabledProviders`): each file's
 * `before` calls it and every call after the first answers the first one's promise. The directory variable is set only
 * for the admission and removed after it, so the backend's fork options, which refuse an inherited one, never see it.
 *
 * @throws {Error} Naming the variable, when `LIBREDB_BUNDLED_PROVIDERS_DIR` is already set in this process; naming
 *   `npm run build`, when dist/providers does not exist (boot would otherwise end the mocha process with no report);
 *   naming the directory, when the admission step refuses its bundled lock.
 */
export function admitShippedPackages(): Promise<void> {
  admission ??= admit();
  return admission;
}
