/**
 * The host page benchmark (docs/TOOLCHAIN.md, "The host page benchmark"): P-21's cases rerun through the provider
 * host's in-process path on whole pages, checked against the owner-signed thresholds T4 and T5. T1 to T3 read the time
 * the host added over the legacy path's median; that path went in M18a (#3204), so there is nothing left to subtract.
 *
 * Run as `bun run bench:host-page [-- --node <path>]`, never by `bun run test`: its timings hold only on an idle
 * reference machine, not on a shared runner. It bundles the case module (scripts/host-page-benchmark/case.ts) with
 * `Bun.build` into a temporary directory under `node_modules/.cache`, so Node resolves the bundle's external packages from
 * the repository's own `node_modules`: Studio's `@/` paths and the workspace packages are bundled from source, and
 * every other package stays external. It then runs one fresh Node child per shape and row count, one at a time, under
 * `--expose-gc --max-old-space-size=3000` with a 300 s timeout, and reads each child's one JSON line.
 *
 * It prints the machine, the runtime, every case and a pass or fail per threshold, and exits 1 when any threshold
 * fails or any case failed. A failed threshold is the owner's decision under AM-1, never a silent change.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BunPlugin } from "bun";
import { workspacePackageSourcePaths } from "./workspace-packages.mjs";
import type { CaseReport, RowCount, Shape } from "./host-page-benchmark/case";

const ROOT = path.resolve(import.meta.dir, "..");
const CASE_MODULE = path.join(ROOT, "scripts", "host-page-benchmark", "case.ts");
const HOST_CORE_MODULE = path.join(ROOT, "src", "lib", "provider-host", "core", "host-core.ts");
const INSTANCE_MODULE = path.join(ROOT, "src", "lib", "provider-host", "instance.ts");
const CHILD_TIMEOUT_MS = 300_000;
const SHAPES: readonly Shape[] = ["narrow", "wide"];
const ROWS: readonly RowCount[] = ["50", "500", "10000", "100000", "max"];

/**
 * The owner-signed thresholds (P-21, signed 2026-11-23) that read the host path alone: T4 in milliseconds, T5 in MiB.
 * Medians and p95 are printed per case under no threshold.
 */
export const THRESHOLDS = Object.freeze({
  /** The longest event-loop slice while the host's execute call runs, every case. */
  T4: 50,
  /** The live heap the host adds beside the rows at a 32 MiB page, either shape. */
  T5: 160,
});

/** Resolves `@/` to Studio's source and each workspace package's exports to its source file, so both are bundled. */
function sourcePlugin(): BunPlugin {
  const packages = workspacePackageSourcePaths(ROOT) as Record<string, string[]>;
  return {
    name: "studio-source",
    setup(context) {
      context.onResolve({ filter: /^@\// }, (args) => ({
        path: Bun.resolveSync(`./${args.path.slice(2)}`, path.join(ROOT, "src")),
      }));
      context.onResolve({ filter: /^@libredb\/provider-sdk/ }, (args) => {
        const target = packages[args.path]?.[0];
        if (target === undefined) throw new Error(`No workspace export for ${args.path}.`);
        return { path: path.join(ROOT, target) };
      });
    },
  };
}

/**
 * The case module bundled with a child entry that runs one case, in `directory`; answers the entry's path. The entry is
 * the child's composition root: it installs the process's host core (src/lib/provider-host/instance.ts) before the
 * case runs, as src/instrumentation.ts does for the server.
 */
async function bundle(directory: string): Promise<string> {
  const entry = path.join(directory, "child.ts");
  writeFileSync(
    entry,
    [
      `import { runCase } from ${JSON.stringify(CASE_MODULE)};`,
      `import { createHostCore } from ${JSON.stringify(HOST_CORE_MODULE)};`,
      `import { installHostCore } from ${JSON.stringify(INSTANCE_MODULE)};`,
      'installHostCore(createHostCore(), "benchmark-case");',
      "const report = await runCase(process.argv.slice(2));",
      'process.stdout.write(JSON.stringify(report) + "\\n");',
      "",
    ].join("\n"),
  );
  const built = await Bun.build({
    entrypoints: [entry],
    outdir: directory,
    naming: "child.mjs",
    target: "node",
    format: "esm",
    packages: "external",
    plugins: [sourcePlugin()],
  });
  if (!built.success) throw new AggregateError(built.logs, "Bundling the benchmark's case module failed.");
  const outfile = path.join(directory, "child.mjs");
  return outfile;
}

type Outcome = { readonly ok: true; readonly report: CaseReport } | { readonly ok: false; readonly failure: string };

/** One case in a fresh Node child. */
function runChild(node: string, child: string, shape: Shape, rows: RowCount): Outcome {
  const spawned = spawnSync(
    node,
    ["--expose-gc", "--max-old-space-size=3000", child, "--shape", shape, "--rows", rows],
    { cwd: ROOT, encoding: "utf8", timeout: CHILD_TIMEOUT_MS, maxBuffer: 1 << 20 },
  );
  if (spawned.status !== 0) {
    const reason = spawned.error?.message ?? `exit ${spawned.status} (signal ${spawned.signal})`;
    return { ok: false, failure: `${reason}: ${(spawned.stderr ?? "").trim().split("\n")[0] ?? ""}` };
  }
  return { ok: true, report: JSON.parse(spawned.stdout.trim().split("\n").at(-1) as string) as CaseReport };
}

/** One threshold's verdict: what it reads, its limit and whether every reading is within it. */
interface Verdict {
  readonly id: keyof typeof THRESHOLDS;
  readonly reads: string;
  readonly value: number;
  readonly pass: boolean;
}

/** The verdicts of T4 and T5 over `reports`, keyed `shape rows`; a missing case fails its threshold. */
export function verdicts(reports: ReadonlyMap<string, CaseReport>): Verdict[] {
  const heap = (shape: Shape) => reports.get(`${shape} max`)?.heapAddedMiB ?? Number.POSITIVE_INFINITY;
  const cases = SHAPES.flatMap((shape) => ROWS.map((rows) => reports.get(`${shape} ${rows}`)));
  const slice = cases.every((report) => report !== undefined)
    ? Math.max(...cases.map((report) => (report as CaseReport).sliceMaxMs))
    : Number.POSITIVE_INFINITY;
  const readings: [Verdict["id"], string, number][] = [
    ["T4", "longest execute slice ms, every case", slice],
    ["T5", "narrow max heap added MiB", heap("narrow")],
    ["T5", "wide max heap added MiB", heap("wide")],
  ];
  return readings.map(([id, reads, value]) => ({ id, reads, value, pass: value <= THRESHOLDS[id] }));
}

async function main(argv: readonly string[]): Promise<number> {
  const nodeAt = argv.indexOf("--node");
  const node = nodeAt === -1 ? "node" : (argv[nodeAt + 1] as string);
  const cache = path.join(ROOT, "node_modules", ".cache");
  mkdirSync(cache, { recursive: true });
  const directory = mkdtempSync(path.join(cache, "host-page-benchmark-"));
  try {
    const child = await bundle(directory);
    const version = spawnSync(node, ["--version"], { encoding: "utf8" }).stdout.trim();
    const cpus = os.cpus();
    console.log(
      `machine: ${cpus[0]?.model ?? "unknown CPU"}, ${cpus.length} logical CPUs, ${os.type()} ${os.release()}`,
    );
    console.log(`runtime: node ${version} (${node})`);
    const reports = new Map<string, CaseReport>();
    const failures: string[] = [];
    for (const shape of SHAPES) {
      for (const rows of ROWS) {
        const outcome = runChild(node, child, shape, rows);
        const key = `${shape} ${rows}`;
        if (outcome.ok) {
          reports.set(key, outcome.report);
          const { report } = outcome;
          console.log(
            `${key}: ${report.rows} rows, ${report.answerBytes} answer bytes, median ${report.medianMs.toFixed(2)} ms, p95 ${report.p95Ms.toFixed(2)} ms, heap added ${report.heapAddedMiB.toFixed(1)} MiB, rows heap ${report.rowsHeapMiB.toFixed(1)} MiB, slice ${report.sliceMaxMs.toFixed(2)} ms`,
          );
        } else {
          failures.push(`${key}: ${outcome.failure}`);
          console.log(`${key}: FAILED ${outcome.failure}`);
        }
      }
    }
    const results = verdicts(reports);
    for (const verdict of results) {
      console.log(
        `${verdict.id} ${verdict.pass ? "pass" : "FAIL"}: ${verdict.reads} ${verdict.value.toFixed(2)} of at most ${THRESHOLDS[verdict.id]}`,
      );
    }
    return failures.length === 0 && results.every((verdict) => verdict.pass) ? 0 : 1;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
