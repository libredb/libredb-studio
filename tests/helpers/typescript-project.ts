/**
 * A TypeScript project read from one configuration file, for the tests that resolve module names or ask the checker.
 *
 * TypeScript 7.1 reads configuration, resolves modules and checks programs only through its API: `typescript/async`
 * starts the native compiler as a child process (`tsc --api`), as scripts/typescript-syntax.mts does for parsing.
 * `withTypeScriptProject` starts one such process for its callback, reads the configuration file through it, and stops
 * it when the callback settles, by returning or by throwing, so a resolution or a checker request after that is
 * refused. A configuration the compiler reports an error in is refused before the callback runs.
 *
 * A test that only parses source reads it through scripts/typescript-syntax.mts instead.
 */
import { dirname } from "node:path";
import {
  API,
  type Checker,
  type CompilerOptions,
  type Program,
  type RawCompilerOptions,
  type ResolvedModule,
} from "typescript/async";
import { withCompilerProcess } from "../../scripts/typescript-process.mjs";

/** A program over root files, and the checker of its project. */
export interface TypeScriptProgram {
  readonly program: Program;
  readonly checker: Checker;
}

/** A project, live for the callback `withTypeScriptProject` gives it to. */
export interface TypeScriptProject {
  /** The compiler options the configuration file states. */
  readonly options: CompilerOptions;
  /**
   * The module the name `specifier`, written in the file `containingFile`, resolves to, or undefined for none. Its
   * `resolvedFileName` is written as the compiler writes a path, with `/` separators.
   */
  resolveModuleName(specifier: string, containingFile: string): Promise<ResolvedModule | undefined>;
  /** A program over `rootFiles` with the configuration's options, each of `overrides` in place of the stated one. */
  createProgram(rootFiles: readonly string[], overrides?: RawCompilerOptions): Promise<TypeScriptProgram>;
}

/**
 * Starts a compiler for `work` over the configuration file `configFile` (an absolute path), and stops it when `work`
 * settles, with the value or the error `work` settles with.
 *
 * @throws {Error} When the compiler reports an error in the configuration file.
 */
export async function withTypeScriptProject<T>(
  configFile: string,
  work: (project: TypeScriptProject) => Promise<T>,
): Promise<T> {
  const api = new API({ cwd: dirname(configFile) });
  return withCompilerProcess(api, async () => {
    const parsed = await api.parseConfigFile(configFile);
    if (parsed.errors.length > 0) {
      throw new Error(`${configFile} cannot be read: ${parsed.errors.map((error) => error.text).join("; ")}`);
    }
    const options: CompilerOptions = parsed.options;
    const resolver = await api.createModuleResolver(options);
    const project: TypeScriptProject = {
      options,
      async resolveModuleName(specifier, containingFile) {
        return (await resolver.resolveModuleName(specifier, dirname(containingFile))).resolvedModule;
      },
      async createProgram(rootFiles, overrides = {}) {
        const program = await api.createProgram(rootFiles, { ...options, ...overrides });
        return { program, checker: program.getProject().checker };
      },
    };
    return work(project);
  });
}
