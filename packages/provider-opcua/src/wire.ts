/**
 * The driver chunk's entry: the one module the record imports, by one literal `import("./wire")`, when a session is
 * first opened, so the package's entry loads no OPC UA library (the boot budget rule, build-steps.mjs).
 *
 * Its FIRST import installs the guard over `dns.lookupService` (hostname-guard.ts), and only then is the library bridge
 * evaluated: ES modules are evaluated in import order, and the library resolves this host's name when it is evaluated.
 * No other module of the package value-imports the bridge, so the guard is in place before the library on every path.
 */
import "./hostname-guard";
import { openLibrarySession } from "./library";

export { openLibrarySession };
