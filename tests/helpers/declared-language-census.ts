/**
 * The census of a statement language some engine declares as data: the declared request form, read by the one
 * engine-neutral admission, the SDK's (`admitDeclaredRequest` in
 * packages/provider-sdk/src/manifest/declared-request-form.ts), and the provider's own reader, which reads every
 * request before it sends anything, must answer every request of a corpus alike, admitted or refused with the same code
 * and the same sentence. The form is the agent's admission and the reader is the provider's, so a form that drifted
 * from its reader would tell the model one thing and the engine another; the census names every such request instead.
 *
 * A language a provider package's manifest states is censused in that package, against the package's own reader (each
 * package's tests/unit/agent-read-census.test.ts), since core imports no package code; the declared language admission
 * test (tests/unit/lib/agent/declared-language-admission.test.ts) holds {@link censusDisagreements} itself.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { AgentRequestForm, StatementLanguageData } from "@libredb/provider-sdk/manifest";
import { admitDeclaredRequest, type DeclaredRequestRefusal } from "@libredb/provider-sdk/manifest";
import { providerPackageDirectories } from "../../scripts/workspace-packages.mjs";

/** What a provider's reader answers for one request: admitted, or refused with a code and a sentence. */
export type ProviderReading =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: string; readonly message: string };

/** A provider's own reader of a request in its language. */
export type ProviderReader = (text: string) => ProviderReading;

const REPOSITORY_ROOT = path.resolve(import.meta.dir, "../..");
/** The manifest's file name at a provider package's root. */
const MANIFEST_FILE = "libredb-provider.json";

/** An engine's declared statement language data, and the provider package that states it. */
export interface ShippedStatementLanguage {
  readonly engine: string;
  /** The provider package's directory, repository-relative. */
  readonly directory: string;
  readonly data: NonNullable<StatementLanguageData>;
}

/** The engines a JSON file states, each with its id and its statement language data, absent when the file omits it. */
type StatedEngine = { id: string; statementLanguageData?: StatementLanguageData };

/**
 * The statement language data every engine under `root` states, the null ones left out: every provider package
 * (`providerPackageDirectories`) in directory order, each engine of its `libredb-provider.json` in the manifest's
 * order. A language a package states is read the day the package lands.
 *
 * @throws {Error} Naming the directory, for a provider package without its manifest; naming the file, for a manifest
 * whose `engines` is not an array; naming the file and the engine, for an engine that states no
 * `statementLanguageData` member, since an engine with no statement language states it as null.
 */
export function shippedStatementLanguages(root: string = REPOSITORY_ROOT): ShippedStatementLanguage[] {
  const packages = providerPackageDirectories(root).map((directory: string) => {
    const file = `${directory}/${MANIFEST_FILE}`;
    if (!existsSync(path.join(root, file))) {
      throw new Error(
        `The provider package ${directory} has no ${MANIFEST_FILE}: a provider package states its manifest at ${file}.`,
      );
    }
    const { engines } = JSON.parse(readFileSync(path.join(root, file), "utf8")) as { engines: unknown };
    if (!Array.isArray(engines)) throw new Error(`${file} has no engines array, so its engines cannot be read.`);
    return { directory, file, engines: engines as StatedEngine[] };
  });
  return packages.flatMap(({ directory, file, engines }) =>
    engines.flatMap(({ id, statementLanguageData: data }) => {
      if (data === undefined) {
        throw new Error(
          `${file} states no statementLanguageData for the engine ${id}: an engine states its statement language data, null when it has none.`,
        );
      }
      return data === null ? [] : [{ engine: id, directory, data }];
    }),
  );
}

/** The statement language data of {@link shippedStatementLanguages}, in its order. */
export function shippedLanguageData(root: string = REPOSITORY_ROOT): NonNullable<StatementLanguageData>[] {
  return shippedStatementLanguages(root).map(({ data }) => data);
}

/** One answer in words: admitted, or the code and the sentence it was refused with. */
function described(answer: DeclaredRequestRefusal | null): string {
  return answer === null ? "admitted" : `refused ${answer.code} ${JSON.stringify(answer.message)}`;
}

/**
 * One line for each request of `corpus` that the declared form of `language` and `reader` answer differently, naming
 * the language, the request as a JSON string and both answers; empty where they agree on every request. A request
 * longer than the form's bound is passed over: that refusal is the agent's own, which the reader never meets.
 */
export function censusDisagreements(
  language: string,
  form: AgentRequestForm,
  reader: ProviderReader,
  corpus: Iterable<string>,
): string[] {
  const lines: string[] = [];
  for (const text of corpus) {
    if (text.length > form.maxCharacters) continue;
    const declared = admitDeclaredRequest(form, text);
    const reading = reader(text);
    const read = reading.ok ? null : { code: reading.code, message: reading.message };
    if (described(declared) !== described(read)) {
      lines.push(
        `${language}: ${JSON.stringify(text)} is ${described(declared)} by the declared form and ${described(read)} by the provider's reader`,
      );
    }
  }
  return lines;
}
