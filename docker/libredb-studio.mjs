#!/usr/bin/env node
/**
 * The image's `libredb-studio` command (docs/DISTRIBUTION.md, "Docker"): it serves two subcommands.
 * `libredb-studio providers lock --dir <absolute directory> [--grants <absolute file>]` writes the lock of a
 * providers directory, with an operator's grants when given (docs/PROVIDER_HOST.md, "The lock").
 * `libredb-studio providers install --set <absolute file> --out <absolute directory> ...` installs a provider set
 * from the npm registry into a new providers directory, checked against the image's bundled providers directory,
 * which LIBREDB_BUNDLED_PROVIDERS_DIR names (docs/PROVIDER_HOST.md, "Installing a package").
 *
 * It imports the two command modules beside it, /usr/local/lib/libredb-studio/providers-lock.mjs and
 * providers-install.mjs, which the builder stage builds from scripts/providers-lock.ts and scripts/providers-install.ts
 * (scripts/build-lock-module.mjs, scripts/build-install-module.mjs), and runs the subcommand's `main` with the arguments
 * after it; the exit code is the command's. The installer's module is imported only for `providers install`, so the
 * lock command loads none of its Sigstore code, and it runs its child admission, providers-admit.mjs, from beside
 * itself. Any other argument prints the usage, which lists both, on stderr, exit 2, and runs nothing. It never starts
 * the server.
 *
 * Each Dockerfile copies it next to the modules, root-owned, makes it executable and links it as
 * /usr/local/bin/libredb-studio. Node.js runs a main module reached through a link by its real path,
 * so the imports below resolve beside this file. Like bind-address.mjs it lives outside the standalone
 * payload and imports only what sits beside it.
 */
import { main as lock, USAGE } from "./providers-lock.mjs";

const [command, subcommand, ...rest] = process.argv.slice(2);
if (command === "providers" && subcommand === "lock") {
  process.exitCode = lock(rest);
} else if (command === "providers" && subcommand === "install") {
  const { main: install } = await import("./providers-install.mjs");
  process.exitCode = await install(rest);
} else {
  console.error(USAGE);
  process.exitCode = 2;
}
