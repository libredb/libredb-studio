#!/usr/bin/env node
/**
 * The image's `libredb-studio` command (docs/DISTRIBUTION.md, "Docker"): it serves three subcommands.
 * `libredb-studio providers lock --dir <absolute directory> [--grants <absolute file>] [--reserved-engines <absolute
 * file>]` writes the lock of a providers directory, with an operator's grants and the reserved engine ids handed over
 * when given (docs/PROVIDER_HOST.md, "The lock").
 * `libredb-studio providers install --set <absolute file> --out <absolute directory> ...` installs a provider set
 * from the npm registry into a new providers directory, checked against the image's bundled providers directory,
 * which LIBREDB_BUNDLED_PROVIDERS_DIR names (docs/PROVIDER_HOST.md, "Installing a package").
 * `libredb-studio providers catalog --report <absolute file>` writes a report of the registry's newest verified
 * provider catalog, each row installable in this image or not, through the installer module's `catalog`.
 *
 * It imports the two command modules beside it, /usr/local/lib/libredb-studio/providers-lock.mjs and
 * providers-install.mjs, which the builder stage builds from scripts/providers-lock.ts and scripts/providers-install.ts
 * (scripts/build-lock-module.mjs, scripts/build-install-module.mjs), and runs the subcommand's `main` with the arguments
 * after it; the exit code is the command's. The installer's module is imported only for `providers install` and
 * `providers catalog`, so the lock command loads none of its Sigstore code, and it runs its child admission,
 * providers-admit.mjs, from beside itself. Any other argument prints the usage, which lists all three, on stderr, exit
 * 2, and runs nothing. It never starts the server.
 *
 * Only the image names its bundled providers directory: each Dockerfile's ENV sets LIBREDB_BUNDLED_PROVIDERS_DIR to
 * /app/providers, and `providers install` and `providers catalog` refuse any other value, none and the empty one
 * included, exit 1, before the installer runs, as the npm launcher refuses a value its caller set (bin/studio.js), so
 * a `-e` naming another directory never decides which bundled names and engine ids an installed package is checked
 * against.
 *
 * Each Dockerfile copies it next to the modules, root-owned, makes it executable and links it as
 * /usr/local/bin/libredb-studio. Node.js runs a main module reached through a link by its real path,
 * so the imports below resolve beside this file. Like bind-address.mjs it lives outside the standalone
 * payload and imports only what sits beside it.
 */
import { main as lock, USAGE } from "./providers-lock.mjs";

/** The variable that names Studio's bundled providers directory, and the image's own value of it. */
const BUNDLED_PROVIDERS_VARIABLE = "LIBREDB_BUNDLED_PROVIDERS_DIR";
const IMAGE_BUNDLED_PROVIDERS = "/app/providers";

const [command, subcommand, ...rest] = process.argv.slice(2);
if (command === "providers" && subcommand === "lock") {
  process.exitCode = lock(rest);
} else if (command === "providers" && (subcommand === "install" || subcommand === "catalog")) {
  if (process.env[BUNDLED_PROVIDERS_VARIABLE] === IMAGE_BUNDLED_PROVIDERS) {
    const { main: install, catalog } = await import("./providers-install.mjs");
    process.exitCode = await (subcommand === "install" ? install : catalog)(rest);
  } else {
    console.error(
      `libredb-studio: ${BUNDLED_PROVIDERS_VARIABLE} is not ${IMAGE_BUNDLED_PROVIDERS} in this container, and only the image sets it: start the container without setting it (docs/DISTRIBUTION.md#bundled-providers-directory).`,
    );
    process.exitCode = 1;
  }
} else {
  console.error(USAGE);
  process.exitCode = 2;
}
