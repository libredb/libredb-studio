// A stand-in for the installer module for tests/integration/provider-install-boot.test.ts, run as a program by the
// boot install's real child runner: `<runtime> copy-installer.mjs install --set <file> --out <directory> ... --report
// <file>`. It installs without the registry: it copies the @libredb/provider-prometheus the checkout's bundled install
// placed (`bun run bundled:install`) into `--out`, writes the lock with the lock command, and writes a written report
// of `--set`'s digest. Each run appends a line to `runs.log` in the install directory, the parent of the replica's directory that holds
// `--out`, which a boot clears, so a test counts the runs.
import { appendFileSync, cpSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { main as lock } from "../../../scripts/providers-lock.ts";
import { providerSetDigest } from "../../../src/lib/provider-install/set.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const [command, ...args] = process.argv.slice(2);
const value = (flag) => args[args.indexOf(flag) + 1];
if (command !== "install") process.exit(64);
const out = value("--out");
appendFileSync(path.join(path.dirname(path.dirname(out)), "runs.log"), `${out}\n`);
const source = path.join(ROOT, "distribution", "bundled", "node_modules", "@libredb", "provider-prometheus");
const { version } = JSON.parse(readFileSync(path.join(source, "package.json"), "utf8"));
cpSync(source, path.join(out, "@libredb", "provider-prometheus", version), { recursive: true });
const locked = lock(["--dir", out]);
if (locked !== 0) process.exit(locked);
const digest = providerSetDigest(JSON.parse(readFileSync(value("--set"), "utf8")));
writeFileSync(
  value("--report"),
  JSON.stringify({
    schema: "libredb.provider-install-report/1",
    mode: "install",
    outcome: "written",
    set: value("--set"),
    out,
    setDigest: `sha256:${digest}`,
    catalog: { pinned: { version: "1.1.0", sequence: 1 }, newest: { version: "1.1.0", sequence: 1 } },
    packages: [],
    refusals: [],
    timing: { startedAt: new Date().toISOString(), durationMs: 1, admissionMs: 1 },
  }),
);
