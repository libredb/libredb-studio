#!/usr/bin/env node
/**
 * The launcher of `bun dev` and `bun start` (package.json `dev` and `start`): runs the Next.js CLI with the bundled
 * providers directory it stages for the checkout's inputs and, under `start`, NEXT_MANUAL_SIG_HANDLE=true on Node.js and glibc's fixed
 * mmap threshold on Linux, each as a paragraph below says.
 *
 * Next.js reads the process environment before any .env file and skips a key already there, so this launcher has to
 * know whether a .env file Next.js loads sets one of the variables it reads. To know, it calls Next.js's own loader,
 * loadEnvConfig of @next/env, on its working directory, the project directory under `bun dev` and `bun start`, in the
 * mode Next.js uses for the command: development for `dev`, production for any other, and test when NODE_ENV is test.
 * The loader prints nothing here, and the Next.js CLI gets the caller's environment plus what this launcher sets,
 * never what the loader loaded, so Next.js loads the same files itself and reports one it cannot read. Each of those
 * files is thus read twice, first by this launcher, so a .env that is a named pipe has to serve every read.
 *
 * Under `start`, and only there, the Next.js CLI also gets NEXT_MANUAL_SIG_HANDLE=true when this process runs on Node.js
 * and its caller set none, so Studio's shutdown handler ends the server (docs/DISTRIBUTION.md, "Stopping the server").
 * The CLI runs with this process's own runtime; on Bun nothing is added, and Studio's handler ends the server only when
 * the caller sets `true` on Bun 1.5.0 or later. A value the caller set, the empty one included, is passed on as given.
 * `next dev` supports no manual signal handling, and no other command starts a server. The variable is read from the
 * caller's environment before the .env files are loaded, and a value that only a .env file Next.js loads for `start`
 * sets stops this launcher with exit code 1 before the CLI runs: the documented rule is never to set it in a .env file,
 * and this launcher's own `true` in the process environment would otherwise replace the file's value unseen. The
 * refusal names each file that sets it, from the loader's loadedEnvFiles. It holds on Bun as on Node.js: under
 * `bun start` Bun runs the script's `node`, as Bun itself under `bun --bun run start` or where no Node.js is installed,
 * and loads no .env file into its environment; only a direct `bun scripts/next-with-seed-assets.mjs` run, which no
 * package.json script makes, has Bun load its own .env files first (.env, .env.local and the one for its NODE_ENV,
 * development when unset), so that a value from one of them arrives as the caller's.
 *
 * Under `start`, and only there, the Next.js CLI, which is the server, also gets
 * GLIBC_TUNABLES=glibc.malloc.mmap_threshold=131072 on Linux when its caller set no GLIBC_TUNABLES, as the npx launcher
 * gives its server (mallocTunablesEnv in bin/lib/launcher-utils.mjs says why); a value the caller set, the empty one
 * included, is passed on as given. glibc reads the variable only when a process starts, so a .env file cannot set it
 * and none is consulted for it. It also gets NODE_OPTIONS with `--max-semi-space-size=8` first, followed by the
 * caller's own NODE_OPTIONS when set and non-empty, as the npx launcher gives its server (youngGenerationEnv says why),
 * so a caller's own value of the flag still wins; `dev` and `build` pass the caller's NODE_OPTIONS on as given.
 *
 * Every run also names Studio's bundled providers directory to the Next.js CLI with LIBREDB_BUNDLED_PROVIDERS_DIR, so a
 * checkout's server admits the packages distribution/bundled/package.json lists, as a payload's does
 * (docs/DISTRIBUTION.md, "Bundled providers directory"). The variable is Studio's own, never a caller's: one set in the
 * caller's environment, or in a .env file Next.js loads for the command, stops this launcher with exit code 1 before
 * anything is written, the refusal naming the environment or each file that sets it.
 *
 * Every run also names the checkout's built provider installer, `dist/providers-install.mjs`
 * (`node scripts/build-install-module.mjs` writes it), with LIBREDB_PROVIDER_INSTALLER, which the server runs as a child
 * in provider install store mode (docs/DISTRIBUTION.md, "Provider installer"); it is Studio's own too, and one the
 * caller or a .env file Next.js loads sets stops this launcher the same way.
 *
 * The directory is staged once per input digest, in the checkout's own
 * `node_modules/.cache/libredb-studio/bundled-providers/<digest>/`. The digest is the sha256 over, in this order and
 * each framed by its name and its byte length so no two inputs share one: distribution/bundled/package.json,
 * distribution/bundled/bun.lock, distribution/bundled-providers.json, process.platform, process.arch, and the step's own
 * source, BUNDLED_STEP_SOURCES (scripts/bundled-providers.ts and every repository file it imports statically,
 * transitively). An input that cannot be read is one sentence naming it, exit 1. A directory of that digest that
 * exists is named to the server as it is and the step does not run; the server's boot verifies every file's digest, so
 * a damaged one is refused there.
 *
 * Otherwise the launcher runs `bun scripts/bundled-providers.ts --out <it>` into a temporary sibling,
 * `<digest>.tmp-<pid>-<random>`, with the caller's environment: Bun is found on PATH, with no shell (bun.exe on Windows),
 * since the step runs under Bun and installs the bundled list with Bun's frozen install, so `bun dev` and `bun start`
 * need Bun on PATH. The step's standard output and standard error go to one file beside the temporary directory,
 * `<it>.log`, so the step may print any amount, and that file is removed once the step ends; a file already there, or
 * one that cannot be written, read or removed, is one sentence naming it, exit 1. The step's output is shown only when
 * it fails: a step that cannot start or exits other than 0 has its output printed on standard error with one sentence
 * of its own (no bun found on PATH, any other error starting it, or the exit code or signal it ended with), its
 * temporary directory removed and this launcher exits with 1 before the Next.js CLI runs. A step that succeeds has its
 * temporary directory renamed to `<digest>`. When that rename fails because `<digest>` now exists, a launcher of the
 * same checkout started at the same time having renamed its own first, as several servers of one checkout start at
 * once under Playwright, the temporary directory is removed and the existing one is named to the server; any other
 * rename failure is one sentence naming both, exit 1.
 *
 * What stays: the staged directory outlives the CLI, so the next start reuses it. At every start, before staging, each
 * `<digest>.tmp-<pid>-*` entry whose pid names no running process is removed, the directory and the output file a
 * launcher left when a signal or SIGKILL ended it while its step ran; one whose pid runs is kept, since that launcher
 * may still be staging. After writing a new `<digest>`, the launcher removes every other digest's directory of this
 * checkout, those of older inputs, so a server of the same checkout still running on an older digest loses its
 * directory. A removal that fails is one sentence naming the entry, exit 1.
 *
 * Every argument is passed to the Next.js CLI unchanged. The CLI is the `next` binary named by the `bin` field of the
 * checkout's own node_modules/next/package.json, run with this Node.js, so no shell, no PATH lookup and no package
 * lookup is involved on any OS. @next/env is loaded by path from the first place that holds it, in the order next's
 * own require looks: node_modules/next/node_modules/@next/env; the @next/env beside next's real directory when that
 * directory lies inside the checkout's node_modules, as in bun's isolated store and pnpm's; node_modules/@next/env. A
 * next or an @next/env installed only in a parent directory, through NODE_PATH or in a global folder is never used, a
 * missing one is an error, exit 1, and a link among them, as `bun link` makes, is followed.
 *
 * SIGINT and SIGTERM are forwarded to the Next.js CLI from the moment it exists; this process exits with its exit code,
 * or ends itself with the signal that ended it. The forwarding is installed right before the spawn, in the same
 * synchronous step, and Node.js and Bun run a signal listener only from their event loop, so a signal that reaches this
 * process while the spawn runs is held and forwarded as soon as the CLI exists. One that reaches it earlier, while it
 * finds the Next.js CLI or reads the .env files, takes its default action and ends this process, which has started
 * nothing to forward it to. On Windows, Node.js forwards a signal by ending the process at once: the console delivers a
 * Ctrl+C to the server too, which starts its own graceful stop, and the forwarded one ends it part way through, under
 * `bun start` as under `bun dev`, cutting in-flight requests and the closes of its pools.
 *
 * An inspector set in NODE_OPTIONS, such as --inspect or --inspect-brk, is taken by this process, which starts first,
 * and --inspect-brk waits for a debugger on this process before anything is spawned. The Next.js CLI's own attempt
 * then reports the port in use. Under `bun start` the server is that process, so it has no inspector; under `bun dev`
 * the CLI gives the server it forks the next port, as before this launcher. Debug the server with
 * `bun start --inspect` or `bun run dev --inspect`, which reach the Next.js CLI as arguments.
 *
 * Tested by tests/unit/next-with-seed-assets.test.ts, which spawns it.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
} from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  MALLOC_TUNABLES_VARIABLE,
  MANUAL_SIGNAL_HANDLING_VARIABLE,
  mallocTunablesEnv,
  manualSignalHandlingEnv,
  youngGenerationEnv,
} from "../bin/lib/launcher-utils.mjs";

const CHECKOUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NODE_MODULES = path.join(CHECKOUT, "node_modules");
const NEXT_MANIFEST = path.join(NODE_MODULES, "next", "package.json");
const FORWARDED_SIGNALS = ["SIGINT", "SIGTERM"];
const BUNDLED_VARIABLE = "LIBREDB_BUNDLED_PROVIDERS_DIR";
const BUNDLED_STEP = path.join(CHECKOUT, "scripts", "bundled-providers.ts");
/** Where a checkout's bundled providers directories are staged, each named by the digest of its inputs. */
const BUNDLED_ROOT = path.join(NODE_MODULES, ".cache", "libredb-studio", "bundled-providers");
/** A staged directory's name: its input digest. */
const STAGED_DIGEST = /^[0-9a-f]{64}$/;
/** A temporary sibling a launcher stages into, or the step's output file beside it, with the launcher's pid. */
const STAGING_TEMPORARY = /^[0-9a-f]{64}\.tmp-(\d+)-/;
/** The bundled step's data inputs, read for the input digest before the step's own source. */
const BUNDLED_DATA_INPUTS = [
  "distribution/bundled/package.json",
  "distribution/bundled/bun.lock",
  "distribution/bundled-providers.json",
];
/**
 * The bundled step's own source: scripts/bundled-providers.ts and every repository file it imports statically,
 * transitively, sorted; tests/unit/next-with-seed-assets.test.ts holds it to the real import closure.
 */
const BUNDLED_STEP_SOURCES = [
  "distribution/reserved-engines.json",
  "scripts/bundled-providers.ts",
  "scripts/bundled-set.mjs",
  "scripts/providers-lock.ts",
  "src/lib/grant-register/parse.ts",
  "src/lib/grant-register/register.schema.json",
  "src/lib/grant-register/schema-subset.ts",
  "src/lib/one-line-quote.ts",
  "src/lib/provider-host/lock-refusals.ts",
  "src/lib/provider-host/provider-artifact.ts",
  "src/lib/provider-host/providers-lock-format.ts",
  "src/lib/provider-host/reserved-engines.ts",
];
const BUNDLED_RULE =
  "and it is Studio's own: in a checkout of Studio this launcher sets it to the bundled providers directory it writes";
const INSTALLER_VARIABLE = "LIBREDB_PROVIDER_INSTALLER";
const INSTALLER_RULE =
  "and it is Studio's own: in a checkout of Studio this launcher sets it to the checkout's dist/providers-install.mjs";

/** The Next.js CLI this checkout installs; throws when next is not installed or declares no `next` binary. */
function nextCli() {
  const { bin } = JSON.parse(readFileSync(NEXT_MANIFEST, "utf8"));
  const relative = typeof bin === "string" ? bin : bin?.next;
  if (typeof relative !== "string") throw new Error(`${NEXT_MANIFEST} declares no next binary`);
  return path.join(path.dirname(NEXT_MANIFEST), relative);
}

/** The @next/env this checkout's next loads .env files with; throws when no place holds one. */
function nextEnv() {
  const holder = path.dirname(realpathSync(path.dirname(NEXT_MANIFEST)));
  const inStore = holder.startsWith(realpathSync(NODE_MODULES) + path.sep);
  const places = [
    path.join(path.dirname(NEXT_MANIFEST), "node_modules", "@next", "env"),
    ...(inStore ? [path.join(holder, "@next", "env")] : []),
    path.join(NODE_MODULES, "@next", "env"),
  ];
  const found = places.find((place) => existsSync(path.join(place, "package.json")));
  if (found === undefined) throw new Error(`none of ${places.join(", ")} holds a package`);
  return createRequire(NEXT_MANIFEST)(found);
}

let cli;
let loadEnvConfig;
try {
  cli = nextCli();
} catch (error) {
  console.error(
    `Cannot find this checkout's Next.js CLI (run bun install): ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(1);
}
try {
  ({ loadEnvConfig } = nextEnv());
} catch (error) {
  console.error(
    `Cannot find this checkout's @next/env (run bun install): ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(1);
}

const callerEnv = { ...process.env };
// Read from process.env, which is case-insensitive on Windows, before the loader below writes the .env files into it.
const callerManualSignalHandling = process.env[MANUAL_SIGNAL_HANDLING_VARIABLE];
const callerBundled = process.env[BUNDLED_VARIABLE];
const callerInstaller = process.env[INSTALLER_VARIABLE];
const command = process.argv[2];
const silent = { info() {}, error() {} };
const { combinedEnv, loadedEnvFiles } = loadEnvConfig(process.cwd(), command === "dev", silent);
const start = command === "start";
/** The .env files the loader loaded that set `variable`; Windows compares environment names without letter case. */
function settersOf(variable) {
  const sameName =
    process.platform === "win32" ? (name) => name.toUpperCase() === variable : (name) => name === variable;
  return loadedEnvFiles.filter((file) => Object.keys(file.env).some(sameName)).map((file) => file.path);
}
if (start && callerManualSignalHandling === undefined && combinedEnv[MANUAL_SIGNAL_HANDLING_VARIABLE] !== undefined) {
  const setters = settersOf(MANUAL_SIGNAL_HANDLING_VARIABLE);
  console.error(
    `${MANUAL_SIGNAL_HANDLING_VARIABLE} is set in a .env file Next.js loads for start (${setters.join(", ")}), ` +
      "where it is not honoured: set it in the environment bun start runs in, or remove it from the file " +
      "(docs/DISTRIBUTION.md#stopping-the-server).",
  );
  process.exit(1);
}
if (callerBundled !== undefined) {
  console.error(
    `${BUNDLED_VARIABLE} is set in the environment this launcher runs in, ${BUNDLED_RULE}, so unset it ` +
      "(docs/DISTRIBUTION.md#bundled-providers-directory).",
  );
  process.exit(1);
}
if (combinedEnv[BUNDLED_VARIABLE] !== undefined) {
  console.error(
    `${BUNDLED_VARIABLE} is set in a .env file Next.js loads (${settersOf(BUNDLED_VARIABLE).join(", ")}), ` +
      `${BUNDLED_RULE}, so remove it from the file (docs/DISTRIBUTION.md#bundled-providers-directory).`,
  );
  process.exit(1);
}
if (callerInstaller !== undefined) {
  console.error(
    `${INSTALLER_VARIABLE} is set in the environment this launcher runs in, ${INSTALLER_RULE}, so unset it ` +
      "(docs/DISTRIBUTION.md#provider-installer).",
  );
  process.exit(1);
}
if (combinedEnv[INSTALLER_VARIABLE] !== undefined) {
  console.error(
    `${INSTALLER_VARIABLE} is set in a .env file Next.js loads (${settersOf(INSTALLER_VARIABLE).join(", ")}), ` +
      `${INSTALLER_RULE}, so remove it from the file (docs/DISTRIBUTION.md#provider-installer).`,
  );
  process.exit(1);
}

/** The sha256 of the step's inputs, each part framed by its name and its length; a missing input stops the launcher. */
function inputDigest() {
  const hash = createHash("sha256");
  const part = (name, bytes) => {
    hash.update(`${name}\0${bytes.length}\0`);
    hash.update(bytes);
  };
  for (const input of BUNDLED_DATA_INPUTS) part(input, readInput(input));
  part("process.platform", Buffer.from(process.platform));
  part("process.arch", Buffer.from(process.arch));
  for (const input of BUNDLED_STEP_SOURCES) part(input, readInput(input));
  return hash.digest("hex");
}
/** The bytes of the checkout's `input`, a repository path in POSIX form; one that cannot be read stops the launcher. */
function readInput(input) {
  const file = path.join(CHECKOUT, ...input.split("/"));
  try {
    return readFileSync(file);
  } catch (error) {
    console.error(
      `Could not read ${file}, an input of the bundled providers directory: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  }
}

/** Whether the process `pid` runs: signal 0 tests it, ESRCH says none does, EPERM that one runs as another user. */
function running(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === "ESRCH") return false;
    if (error.code === "EPERM") return true;
    throw error;
  }
}

/** Removes the staging entry `name`, a directory or a step's output file; a removal that fails stops the launcher. */
function removeStaged(name) {
  const entry = path.join(BUNDLED_ROOT, name);
  try {
    rmSync(entry, { recursive: true, force: true });
  } catch (error) {
    console.error(
      `Could not remove ${entry} from the bundled providers staging directory: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  }
}

/**
 * Runs the bundled step into a temporary sibling of `bundled` and renames it into place, then removes the directories of
 * every other digest; a concurrent launcher that renamed its own first wins, and this one's is removed.
 */
async function stageBundled() {
  const temporary = `${bundled}.tmp-${process.pid}-${randomBytes(8).toString("hex")}`;
  mkdirSync(temporary);
  // The step's output goes to a file beside the directory, never to a pipe, so its size has no cap; "wx" refuses a
  // file already there.
  const stepOutput = `${temporary}.log`;
  let step;
  let printed;
  try {
    const output = openSync(stepOutput, "wx");
    try {
      step = spawnSync("bun", [BUNDLED_STEP, "--out", temporary], {
        env: callerEnv,
        stdio: ["ignore", output, output],
      });
    } finally {
      closeSync(output);
    }
    printed = readFileSync(stepOutput);
    rmSync(stepOutput);
  } catch (error) {
    console.error(
      `The bundled providers step's output file ${stepOutput} could not be written, read or removed: ${error instanceof Error ? error.message : String(error)}`,
    );
    removeStaged(path.basename(temporary));
    process.exit(1);
  }
  if (step.error !== undefined || step.status !== 0) {
    // Awaited: a write to a pipe may still be pending when process.exit runs, which would cut the output short.
    await new Promise((resolve, reject) => {
      process.stderr.write(printed, (error) => (error ? reject(error) : resolve()));
    });
    console.error(
      step.error?.code === "ENOENT"
        ? "Could not find bun on PATH to run the bundled providers step (bun scripts/bundled-providers.ts): bun dev and bun start need Bun on PATH."
        : step.error !== undefined
          ? `Could not run the bundled providers step (bun scripts/bundled-providers.ts): ${step.error.message}.`
          : `The bundled providers step (bun scripts/bundled-providers.ts) exited with ${step.status ?? step.signal}, so no server is started.`,
    );
    removeStaged(path.basename(temporary));
    process.exit(1);
  }
  try {
    renameSync(temporary, bundled);
  } catch (error) {
    // POSIX refuses a rename onto a directory that holds files with ENOTEMPTY or EEXIST, Windows with EPERM.
    if (!["ENOTEMPTY", "EEXIST", "EPERM"].includes(error.code) || !existsSync(bundled)) {
      console.error(
        `Could not rename the bundled providers directory ${temporary} to ${bundled}: ${error instanceof Error ? error.message : String(error)}`,
      );
      removeStaged(path.basename(temporary));
      process.exit(1);
    }
    removeStaged(path.basename(temporary));
    return;
  }
  for (const name of readdirSync(BUNDLED_ROOT)) {
    if (name !== digest && STAGED_DIGEST.test(name)) removeStaged(name);
  }
}

const digest = inputDigest();
const bundled = path.join(BUNDLED_ROOT, digest);
mkdirSync(BUNDLED_ROOT, { recursive: true });
// A launcher that ended while its step ran left its temporary directory and the step's output file beside it.
for (const name of readdirSync(BUNDLED_ROOT)) {
  const pid = STAGING_TEMPORARY.exec(name)?.[1];
  if (pid !== undefined && !running(Number(pid))) removeStaged(name);
}
if (!existsSync(bundled)) await stageBundled();

const env = {
  ...callerEnv,
  ...(start ? manualSignalHandlingEnv(process.versions, callerManualSignalHandling) : {}),
  ...(start ? mallocTunablesEnv(process.platform, callerEnv[MALLOC_TUNABLES_VARIABLE]) : {}),
  ...(start ? youngGenerationEnv(callerEnv.NODE_OPTIONS) : {}),
  [BUNDLED_VARIABLE]: bundled,
  [INSTALLER_VARIABLE]: path.join(CHECKOUT, "dist", "providers-install.mjs"),
};
// Installed before the spawn, so no signal falls between the server existing and its forwarding; the listener cannot
// run before `child` is set, since Node.js and Bun run it only from the event loop, after this synchronous step.
const forward = (signal) => child.kill(signal);
for (const signal of FORWARDED_SIGNALS) process.on(signal, forward);
const child = spawn(process.execPath, [cli, ...process.argv.slice(2)], { env, stdio: "inherit" });
child.on("error", (error) => {
  console.error(`Could not start the Next.js CLI: ${error.message}`);
  process.exit(1);
});
// Node.js reports exactly one of the two.
child.on("exit", (code, signal) => {
  if (signal === null) process.exit(code);
  // End with the same signal, so whatever started this process sees what ended the Next.js CLI; with the forwarding
  // listeners gone, the signal takes its default action.
  for (const forwarded of FORWARDED_SIGNALS) process.off(forwarded, forward);
  process.kill(process.pid, signal);
});
