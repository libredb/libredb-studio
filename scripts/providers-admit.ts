#!/usr/bin/env bun
/**
 * The provider installer's child admission: runs the server's own boot admission (`bootAdmission`,
 * src/lib/provider-host/boot.ts) over a bundled providers directory and an operator providers directory, against
 * Studio's grant register and the module languages' MCP statement tools, as the server's boot admits them, and writes
 * the outcome to a result file as one JSON document. The engines in use are those of the operator directory's packages
 * (`operatorEngines`), so a package Studio ships is verified and read by its manifest, and holds every name it holds on a
 * server, but is not imported: a set is judged against what Studio ships, not Studio's own packages again. A shipped
 * package that cannot be imported is therefore not listed here; the server's boot names it, and it never refused a set.
 *
 * It runs in a throwaway process of its own: admission imports the entry of each verified package of the operator
 * directory, runs its top level and registers it in the process's loader registry, and the installer keeps nothing of this process but the result file and the exit code. The installer runs it under Node.js as
 * the module scripts/build-admit-module.mjs builds, `providers-admit.mjs`; a checkout of Studio runs this file under Bun.
 *
 * Arguments, each once, in any order, each as `--flag <value>` or `--flag=<value>`, each an absolute path:
 * `--bundled <directory>`, `--operator <directory>` and `--result <file>`. The result file must not exist: it is
 * created before admission starts, so a path the process cannot create fails before any package code runs.
 *
 * The result (`AdmissionResult`, schema `libredb.provider-admission/1`) names a lock refused as a whole by its
 * directory, code and rule, and each refused package by its directory, name, version, code and rule; never a sentence,
 * so no text a package wrote is in it. Its `admitted` is true when neither lock was refused as a whole and no package of
 * the operator directory was refused: a refused package of the bundled directory is listed, but it is Studio's own
 * and the server's boot would refuse it alike, so it does not refuse what the operator directory holds.
 *
 * Exit codes: 0 admitted, the result written; 3 refused, the result written; 2 any other command line, the usage on
 * standard error and nothing written. Any other failure, the result file existing among them, is raised with its stack,
 * which Node.js ends with exit 1, and the result file it created, if any, is removed first. Admission's own log lines
 * go to standard output and standard error, where a package's top level may write too, which is why the result is a
 * file.
 *
 * The result is only as trustworthy as the code the process ran: a package's top level runs in this process and could
 * write any file or exit with any code. The installer runs it only over packages it verified first.
 *
 * Run: bun scripts/providers-admit.ts --bundled <absolute directory> --operator <absolute directory> --result
 * <absolute file> in a checkout, or node providers-admit.mjs with the same arguments.
 */
import * as fs from "node:fs";
import path from "node:path";
import { MODULE_MCP_TOOLS } from "../src/lib/agent/languages/mcp";
import { STUDIO_GRANT_REGISTER } from "../src/lib/db/claim-grants";
import { type BootAdmission, bootAdmission, PROVIDER_IMPORT_DEADLINE_MS } from "../src/lib/provider-host/boot";
import type { DecideEngines } from "../src/lib/provider-host/engine-choice";

export const USAGE =
  "Usage: providers-admit --bundled <absolute directory> --operator <absolute directory> --result <absolute file>";

/** The exit code of an admission whose result admits the operator directory. */
export const ADMITTED_EXIT = 0;
/** The exit code of a command line that is not the usage. */
export const USAGE_EXIT = 2;
/** The exit code of an admission whose result refuses the operator directory. */
export const REFUSED_EXIT = 3;

/** The schema id of the result document. */
export const ADMISSION_RESULT_SCHEMA = "libredb.provider-admission/1";

const FLAGS = ["--bundled", "--operator", "--result"] as const;

/** What the arguments name. */
export interface AdmitArguments {
  readonly bundled: string;
  readonly operator: string;
  readonly result: string;
}

/** The directory a lock or a package came from. */
type DirectoryKind = "bundled" | "operator";

/** One refusal in the result: a lock's names no package, a package's its name and version. */
export interface AdmissionRefusal {
  readonly directory: DirectoryKind;
  readonly name: string;
  readonly version: string;
  readonly code: string;
  readonly rule: string;
}

/** The result document the command writes. */
export interface AdmissionResult {
  readonly schema: typeof ADMISSION_RESULT_SCHEMA;
  readonly admitted: boolean;
  /** The lock refused as a whole, when one was; the other lock is not read after it. */
  readonly lock: { readonly directory: DirectoryKind; readonly code: string; readonly rule: string } | null;
  /** Each refused package, the bundled directory's first, each directory's by name. */
  readonly refusals: readonly AdmissionRefusal[];
}

/**
 * The three paths the arguments name, or null when they are not each of `FLAGS` exactly once with an absolute value,
 * as `--flag <value>` or `--flag=<value>`.
 */
export function admitArguments(argv: readonly string[]): AdmitArguments | null {
  const values = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index] as string;
    const flag = FLAGS.find((name) => argument === name || argument.startsWith(`${name}=`));
    if (flag === undefined || values.has(flag)) return null;
    let value: string | undefined;
    if (argument === flag) {
      index += 1;
      value = argv[index];
    } else {
      value = argument.slice(flag.length + 1);
    }
    if (value === undefined || !path.isAbsolute(value)) return null;
    values.set(flag, value);
  }
  const [bundled, operator, result] = FLAGS.map((flag) => values.get(flag));
  if (bundled === undefined || operator === undefined || result === undefined) return null;
  return { bundled, operator, result };
}

/** The result document of `admission`; see the module's docblock. */
export function admissionResult(admission: BootAdmission): AdmissionResult {
  if (!admission.read) {
    const { code, rule } = admission.refusal;
    return {
      schema: ADMISSION_RESULT_SCHEMA,
      admitted: false,
      lock: { directory: admission.directory, code, rule },
      refusals: [],
    };
  }
  const refusals = admission.packages.flatMap(({ directory, name, version, refusal }): AdmissionRefusal[] =>
    refusal === null ? [] : [{ directory, name, version, code: refusal.code, rule: refusal.rule }],
  );
  return {
    schema: ADMISSION_RESULT_SCHEMA,
    admitted: refusals.every(({ directory }) => directory === "bundled"),
    lock: null,
    refusals,
  };
}

/**
 * The choice that puts the engines of the operator directory's packages in use, and no other. An engine id a shipped
 * package serves is left out, so that one is not imported either: the package that takes it is refused by its lock.
 */
const operatorEngines: DecideEngines = (packages) => {
  const enginesOf = (kind: DirectoryKind) =>
    packages.filter(({ directory }) => directory === kind).flatMap(({ engines }) => engines);
  const shipped = new Set(enginesOf("bundled"));
  return { source: "variable", unknown: [], types: enginesOf("operator").filter((id) => !shipped.has(id)) };
};

/** Admits the two directories the arguments name and writes the result file; the exit code. */
export async function main(argv: readonly string[]): Promise<number> {
  const parsed = admitArguments(argv);
  if (parsed === null) {
    console.error(USAGE);
    return USAGE_EXIT;
  }
  const descriptor = fs.openSync(parsed.result, "wx");
  let written = false;
  try {
    const admission = await bootAdmission(
      { bundled: parsed.bundled, operator: parsed.operator },
      PROVIDER_IMPORT_DEADLINE_MS,
      STUDIO_GRANT_REGISTER,
      MODULE_MCP_TOOLS,
      operatorEngines,
    );
    const result = admissionResult(admission);
    fs.writeFileSync(descriptor, `${JSON.stringify(result, null, 2)}\n`);
    written = true;
    return result.admitted ? ADMITTED_EXIT : REFUSED_EXIT;
  } finally {
    fs.closeSync(descriptor);
    // A failure leaves no result: the file it created is removed before the failure is raised on.
    if (!written) fs.unlinkSync(parsed.result);
  }
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
