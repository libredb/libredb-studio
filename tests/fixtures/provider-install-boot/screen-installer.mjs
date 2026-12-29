// A stand-in for the installer module for tests/integration/provider-install-routes.test.ts, run as a program by the
// install screen's real child runner, never reading the registry and running no package.
// - `catalog --report <file>`: writes a read catalog report holding one row, the @libredb/provider-prometheus the
//   checkout's bundled install placed (`bun run bundled:install`), installable.
// - `install --trial --set <file> --out <directory> --report <file>`: writes a would-write trial report of `--set`, each
//   package passed with its engine ungranted, the lock digest the row would be keyed by, and that package's
//   verified manifest, the bundled prometheus manifest's bytes.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { providerSetDigest } from "../../../src/lib/provider-install/set.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const SOURCE = path.join(ROOT, "distribution", "bundled", "node_modules", "@libredb", "provider-prometheus");
const [command, ...args] = process.argv.slice(2);
const value = (flag) => args[args.indexOf(flag) + 1];
const { version } = JSON.parse(readFileSync(path.join(SOURCE, "package.json"), "utf8"));
const startedAt = new Date().toISOString();

if (command === "catalog") {
  writeFileSync(
    value("--report"),
    JSON.stringify({
      schema: "libredb.provider-catalog-report/1",
      outcome: "read",
      catalog: { version: "1.3.1", sequence: 15, integrity: `sha512-${"C".repeat(85)}A==` },
      rows: [
        {
          name: "@libredb/provider-prometheus",
          version,
          row: {
            integrity: `sha512-${"P".repeat(85)}A==`,
            contract: "0.1",
            engines: ["prometheus"],
            native: false,
            stateDirectory: false,
            unpackedSize: 1000,
            withdrawn: null,
            review: null,
          },
          installable: true,
          reasons: [],
        },
      ],
      refusals: [],
      timing: { startedAt, durationMs: 5 },
    }),
  );
} else if (command === "install" && args[0] === "--trial") {
  const setFile = value("--set");
  const set = JSON.parse(readFileSync(setFile, "utf8"));
  const manifest = readFileSync(path.join(SOURCE, "libredb-provider.json")).toString("base64");
  writeFileSync(
    value("--report"),
    JSON.stringify({
      schema: "libredb.provider-install-report/1",
      mode: "trial",
      outcome: "would-write",
      set: setFile,
      out: value("--out"),
      setDigest: `sha256:${providerSetDigest(set)}`,
      catalog: { pinned: { version: "1.3.1", sequence: 15 }, newest: { version: "1.3.1", sequence: 15 } },
      packages: set.packages.map((pkg) => ({
        name: pkg.name,
        version: pkg.version,
        integrity: pkg.integrity,
        outcome: "passed",
        engines: ["prometheus"],
        unpackedSize: 1000,
        native: false,
        stateDirectory: false,
        ungrantedEngines: ["prometheus"],
        lockDigest: `sha256:${"1".repeat(64)}`,
        manifest,
      })),
      refusals: [],
      timing: { startedAt, durationMs: 40, admissionMs: 10 },
    }),
  );
} else {
  process.exit(64);
}
