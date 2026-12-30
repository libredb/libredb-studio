/**
 * The language guard: every declared `sourceLanguage` is an id the installed editor registers (#789).
 *
 * WHAT GOES WRONG WITHOUT THIS, and it is silent. `ObjectKindSpec.sourceLanguage` is handed
 * straight to Monaco as a model language. Monaco does not raise on an id it never registered: it
 * falls back to plaintext, so a Source tab opens, shows the definition, and is simply not
 * highlighted. Nothing goes red, and no provider suite can catch it, because a provider suite
 * asserts the string its own declaration carries. Only a check against the INSTALLED bundle can.
 *
 * THE VACUITY TRAP THIS FILE IS BUILT AROUND, because the obvious spelling of the guard asserts a
 * value it typed itself. The ids come from two places and not one:
 *
 * - The 89 BASIC languages are registered by one call per language inside
 *   `basic-languages/monaco.contribution.js`. `sql`, `pgsql`, `mysql` and `lua` are all
 *   there, and `plsql`, `tsql` and `cql` are NOT, which is the whole reason Oracle, SQL Server and
 *   Cassandra declare `sql` rather than their own dialect.
 * - The four RICH languages (`css`, `html`, `json`, `typescript`) are separate worker-backed
 *   modules under `vs/language/`, each giving its id a full language service rather than the
 *   tokenizer a basic contribution registers. Three of those four ids are ALSO registered by the
 *   basic contribution, and `json` IS THE ONE THAT IS NOT: measured on 0.57.0, of the 89 basic ids
 *   `css`, `html` and `typescript` are present and `json` is absent. That single absence is the
 *   whole reason the rich half of this guard is load-bearing, because `json` is the declared
 *   language of twenty-three source-bearing kinds across the two search products, MongoDB, Prometheus,
 *   and the streaming, key-value and vector stores, and a guard that extracted only the 89 would report all
 *   twenty-three as unregistered.
 *
 *   CORRECTED IN FIX ROUND 1 AND THE OLD WORDING IS RECORDED HERE ON PURPOSE. This paragraph
 *   previously said all four rich ids were absent from the 89, which is false for three of them.
 *   A maintainer who checked that sentence, found `css` in `basic`, and concluded the paragraph
 *   was wrong about the mechanism could delete the `readdirSync` half, which silently unregisters
 *   `json` and un-guards those twenty-three kinds. The four `basic.has(...)` assertions in the first test
 *   below now pin each of the four ids individually, so the sentence cannot go stale again in
 *   silence: a monaco bump that moves any of them fails here rather than in prose.
 *
 * So both sets are EXTRACTED from their own location, and the extraction is proved non-empty and
 * proved to contain what it should BEFORE any membership assertion runs.
 *
 * A THIRD PLACE, THE EDITOR CORE, FOR ONE ID (#1089 4.4, R13 D11). Monaco's core registers
 * `plaintext` itself, in `min/vs/editor-*.js`, so neither set above holds it. It is counted because the
 * conformance helper admits it as the one language a source part may carry in place of its kind's
 * declared one (`SOURCE_PART_FALLBACK_LANGUAGE`), which a key-value store's key uses for a value that is not JSON.
 * It is extracted from the core's own files like the other two sets and never written into a hand
 * list, and the first test below pins it as the only id the core registers that way.
 *
 * WHY THIS READS `node_modules/monaco-editor/min/vs` AND NOT THE SERVED COPY. The plan's snippet
 * said `public/monaco/vs/language`. MEASURED, and the plan is wrong: `/public/monaco/` is
 * gitignored (`.gitignore:30`) and is produced by `scripts/copy-monaco.mjs`, which is wired into
 * the `dev` and `build` scripts only. The CI test shards run `bun run test --coverage` with no staging
 * step, so on a fresh checkout that directory does not exist and a test reading it would either
 * fail in CI or be written to skip and pass vacuously. `stageMonacoAssets` copies
 * `node_modules/monaco-editor/min/vs` verbatim into `public/monaco/vs`, and the two copies of the
 * contribution file were measured byte-identical with `cmp`, so the package directory is the same
 * bundle one step earlier and it is the one that is always on disk after `bun install`.
 *
 * Measured on monaco-editor 0.57.0, 2026-09-28: 89 basic ids, 4 rich ids, and exactly one of the
 * four rich ids (`json`) absent from the 89, the same counts 0.56.0 gave on 2026-09-13; and on
 * 2026-09-30 one core id, `plaintext`, in the one `min/vs/editor-*.js` file the package ships.
 * Measured again on monaco-editor 0.58.0, 2026-12-12: the same 89 basic ids, 4 rich ids, `json` the one
 * rich id absent from the basic ones, and `plaintext` the one core id.
 *
 * THE FLEET IT READS. It built every legacy provider through the REAL `createDatabaseProvider` and read the kinds each
 * declared, which is why it lives under `tests/isolated/`: every file under `tests/api/` mocks the factory. No legacy
 * engine is left since LibreDB moved into its provider package (#3182), so the fleet is every shipped engine's committed
 * declaration (tests/helpers/shipped-engines.ts), whose object model states each kind's `sourceLanguage` as the browser
 * is handed it.
 *
 * A LANGUAGE THE ENGINE BRINGS. A package may state a tokenizer or a console as data under an id of its own, and a kind
 * of the same engine may then declare that id. Studio registers it before the source viewer mounts
 * (`tests/components/object-source/ObjectSourceView.test.tsx` holds that), so it is counted for that engine alone.
 */
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { beforeAll, describe, expect, test } from "bun:test";
import { MONACO_OWN_LANGUAGES } from "@/lib/editor/monaco-languages.generated";
import { SOURCE_PART_FALLBACK_LANGUAGE } from "../helpers/object-surface-conformance";
import { shippedEngines } from "../helpers/shipped-engines";

/**
 * The installed package, located through the resolver rather than by spelling out a path.
 *
 * `"node_modules/monaco-editor"` is relative to the cwd, and both reads below run at MODULE
 * scope: a process that did not start in the repo root fails this file with ENOENT before a
 * single test registers, which reads as a missing bundle rather than as a wrong cwd. Resolving
 * from `import.meta.url` also follows a hoisted or nested install instead of assuming the flat
 * one. `join` rather than string concatenation, so the separator is the platform's.
 *
 * monaco-editor's `exports` map has no `./package.json` entry, so this leans on bun's resolver
 * answering it anyway (verified: it returns the installed package's own manifest). If that ever
 * stops being true the failure is a named resolution error here, not a silent wrong path.
 */
const MONACO_ROOT = dirname(createRequire(import.meta.url).resolve("monaco-editor/package.json"));
const BASIC_CONTRIBUTION = join(MONACO_ROOT, "min/vs/basic-languages/monaco.contribution.js");
const RICH_LANGUAGE_DIR = join(MONACO_ROOT, "min/vs/language");
/** The editor core's own bundle, whose file name carries a build hash: `min/vs/editor-<hash>.js`. */
const EDITOR_CORE_DIR = join(MONACO_ROOT, "min/vs");

/**
 * The version the two counts below are counts OF.
 *
 * A bare 89 in an assertion is a digit with no basis, and the repair when it moves is to
 * re-measure rather than to edit the digit. Read from the installed package so a dependency bump
 * fails here first, with the old and the new version both on screen.
 */
const MONACO_VERSION = "0.58.0";
const BASIC_LANGUAGE_COUNT = 89;

/**
 * Pulls every language id out of the minified basic-languages contribution.
 *
 * Each language is registered by one call taking an object literal whose first key is `id`,
 * followed by one of the descriptor keys. The trailing key is part of the pattern deliberately:
 * matching a bare `{id:"..."` would also catch unrelated object literals in the same bundle, and
 * the count assertion is what tells us this pattern found the registrations rather than something
 * that merely looks like them.
 */
function extractBasicLanguageIds(source: string): ReadonlySet<string> {
  const ids = new Set<string>();
  const pattern = /\{id:"([A-Za-z0-9_.+-]+)",(?:extensions|aliases|firstLine|mimetypes|loader):/g;
  for (const match of source.matchAll(pattern)) {
    const [, id] = match;
    if (id !== undefined) ids.add(id);
  }
  return ids;
}

/**
 * Pulls the ids the editor CORE registers itself out of its minified bundle (R13 D11).
 *
 * The core names each such id once as a constant and registers it through that constant, measured on
 * 0.57.0 as `const wn="plaintext";ac.registerLanguage({id:wn,extensions:[".txt"],...`. The pattern
 * requires the same constant in both places, so the public API's own `registerLanguage(o)` wrapper in
 * the same file, which takes an argument, is not read as a registration.
 */
function extractCoreLanguageIds(source: string): ReadonlySet<string> {
  const ids = new Set<string>();
  const pattern = /const ([A-Za-z_$][\w$]*)="([A-Za-z0-9_.+-]+)";[A-Za-z_$][\w$]*\.registerLanguage\(\{id:\1,/g;
  for (const match of source.matchAll(pattern)) {
    const [, , id] = match;
    if (id !== undefined) ids.add(id);
  }
  return ids;
}

const basic = extractBasicLanguageIds(readFileSync(BASIC_CONTRIBUTION, "utf8"));
const rich: readonly string[] = readdirSync(RICH_LANGUAGE_DIR).sort();
const core = extractCoreLanguageIds(
  readdirSync(EDITOR_CORE_DIR)
    .filter((name) => /^editor-[A-Za-z0-9_-]+\.js$/.test(name))
    .map((name) => readFileSync(join(EDITOR_CORE_DIR, name), "utf8"))
    .join("\n"),
);

/** The id `declaration`'s engine brings a tokenizer or a console for as data, which Studio registers; else undefined. */
function broughtLanguage(declaration: ReturnType<typeof shippedEngines>[number]["declaration"]): string | undefined {
  const language = declaration.editor.language;
  return language?.tokenizerData !== undefined || language?.consoleData !== undefined ? language.monacoId : undefined;
}

/**
 * Every `sourceLanguage` a shipped engine's committed declaration states for a kind of its object model, with the kind
 * it came from and whether its own engine brings that language.
 */
function everyDeclaredSourceLanguage(): readonly {
  readonly where: string;
  readonly language: string;
  readonly brought: boolean;
}[] {
  return shippedEngines().flatMap(({ id, declaration }) =>
    (declaration.objects?.objectKinds ?? []).flatMap((kind) =>
      typeof kind.sourceLanguage === "string"
        ? [
            {
              where: `${id}/${kind.id}`,
              language: kind.sourceLanguage,
              brought: kind.sourceLanguage === broughtLanguage(declaration),
            },
          ]
        : [],
    ),
  );
}

describe("the installed editor's language ids", () => {
  test("the extraction found the bundle, so every membership assertion below is not vacuous", () => {
    const installed: string = JSON.parse(readFileSync(`${MONACO_ROOT}/package.json`, "utf8")).version;
    expect(installed).toBe(MONACO_VERSION);
    expect(basic.size).toBe(BASIC_LANGUAGE_COUNT);
    // Positive controls first. A broken pattern makes the size wrong, and these say the ids it did
    // find are language ids rather than whatever else the minified bundle holds.
    for (const id of ["sql", "pgsql", "mysql", "lua"]) expect([...basic]).toContain(id);

    // The negative half, which is only meaningful next to the positives above: these three are the
    // dialects the fleet WOULD declare if the editor knew them, and the reason Oracle, SQL Server
    // and Cassandra all render under `sql` instead. If a monaco bump ever adds one, this fails and
    // the repair is to reconsider those three declarations, not to delete the line.
    for (const id of ["plsql", "tsql", "cql"]) expect([...basic]).not.toContain(id);

    // The rich languages, read from their own directory rather than assumed into the set above.
    // `json` lives here, and it is the declared language of twenty-one source-bearing kinds.
    expect(rich).toEqual(["css", "html", "json", "typescript"]);
    // Each of the four rich ids pinned INDIVIDUALLY against the basic set, which is the assertion
    // that would have caught the false sentence this docblock used to carry. Three of the four are
    // registered by the basic contribution as well; `json` is the one that is not, and that single
    // absence is why the rich half of `registered` below is load-bearing at all. A monaco bump that
    // adds a basic `json`, or that drops one of the other three, fails here by id.
    expect({
      css: basic.has("css"),
      html: basic.has("html"),
      json: basic.has("json"),
      typescript: basic.has("typescript"),
    }).toEqual({ css: true, html: true, json: false, typescript: true });

    // The editor core's own registrations, the third place (R13 D11): exactly `plaintext`, which neither
    // set above holds, so the third extraction is load-bearing for it as `vs/language/` is for `json`.
    expect([...core]).toEqual(["plaintext"]);
    expect({ basic: basic.has("plaintext"), rich: rich.includes("plaintext") }).toEqual({ basic: false, rich: false });
  });

  test("the conformance helper's one fallback part language is an id the installed editor's core registers (R13 D11)", () => {
    // The helper admits this one id beside a kind's declared language, so it has to be one the editor
    // renders: read from the core's own files, never from the constant it is checked against.
    expect(core.has(SOURCE_PART_FALLBACK_LANGUAGE)).toBe(true);
  });

  // The census of the console languages legacy engines stated (none since the last console engine moved into its
  // provider package) left with the census modules when LibreDB, the last legacy engine, moved into its provider package
  // (#3182, PP398): a language a package states as data under one of the editor's own ids is refused at admission
  // instead, held by the test after this comment.

  test("the generated list of the editor's own languages is every id the served bundle registers", () => {
    // Admission refuses a language stated as data under one of these ids (`HeldNames.editorOwnLanguages`). The
    // generator reads them from the ESM entry's `getLanguages()`; the browser loads this `min/vs` bundle, so the list
    // is held to the bundle's three places too.
    expect([...MONACO_OWN_LANGUAGES]).toEqual([...new Set([...basic, ...rich, ...core])].sort());
  });

  describe("over the shipped fleet", () => {
    let declared: ReturnType<typeof everyDeclaredSourceLanguage> = [];

    // It sits in this describe so a declaration that cannot be read stops only the test that reads it.
    beforeAll(() => {
      declared = everyDeclaredSourceLanguage();
    });

    test("every declared sourceLanguage is an id the installed editor registers, or one its own engine brings", () => {
      const registered = new Set([...basic, ...rich, ...core]);

      // The zero-iteration case of the loop below certifies NOTHING about the fleet, and a fleet
      // read that reached no declaration would produce exactly that, so it is refused by name. This is what makes the
      // membership assertion below non-vacuous, so it comes first. The count the legacy census modules stated left with
      // the last legacy engine (#3182): the declarations read here are the population itself.
      if (declared.length === 0) {
        throw new Error("the language guard inspected 0 declared languages, so it certifies nothing about the fleet");
      }

      const unregistered = declared.filter((entry) => !registered.has(entry.language) && !entry.brought);
      // Named, so a failure says which kind on which engine declared what, rather than false. This
      // is the assertion the whole file exists for, and it is asserted BEFORE the content control
      // below on purpose: MEASURED, with the control first, declaring `plsql` on Oracle died on the
      // control instead and the membership check never ran, which would have read as a kill of a
      // guard that had not executed.
      expect(unregistered.map((entry) => `${entry.where}: ${entry.language}`)).toEqual([]);

      // Non-vacuous in CONTENT and not only in count: a population that reached only the SQL engines fails here rather
      // than passing a membership loop that never saw `json`, the one rich id the basic set lacks. `xml` is declared by
      // the kinds whose object IS an XML document, which is why the Source tab shows the provider's own bytes rather than
      // a re-encoding of them. And a kind whose text is in a language the bundle registers no grammar for declares an
      // ABSENCE rather than a language: `plaintext` says so instead of pretending. The editor CORE registers it, which is
      // why it passes the membership check above (#1724). The census modules' stated languages were this control's
      // other side until the last legacy engine left (#3182).
      const languages = new Set(declared.map((entry) => entry.language));
      for (const language of ["sql", "json", "xml", "plaintext"]) expect([...languages]).toContain(language);
      expect(declared.filter(({ brought }) => brought).map(({ where }) => where)).toContain("surrealdb/table");
    });
  });
});
